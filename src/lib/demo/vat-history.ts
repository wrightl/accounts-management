import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  hmrcConnections,
  taxSubmissions,
  vatFiledReturns,
  vatLiabilities,
  vatObligations,
  vatPayments,
} from "@/db/schema";
import { at } from "@/lib/demo/calendar";
import { lockDemoReset } from "@/lib/demo/wipe";
import type { DemoVatQuarter } from "@/lib/demo/generate";
import { hmrcEnvironment } from "@/lib/hmrc/config";
import { hmrcVatReturnBody } from "@/lib/vat-return/calc";
import { getVatReturn } from "@/lib/vat-return/queries";
import { demoVatReceipt } from "@/lib/vat-return/submit";

/** Not a sealed token: nothing opens it (see getHmrcAccessToken). */
const DEMO_TOKEN_PLACEHOLDER = "demo-placeholder-not-a-token";

/** HMRC only lets Alfa read about a year of liabilities and payments. */
const ACCOUNT_LOOKBACK_DAYS = 364;

/** A period key in HMRC's shape ("26A3"): the year the quarter ends, and which quarter of it. */
export function demoPeriodKey(periodEnd: string): string {
  const quarter = Math.ceil(Number(periodEnd.slice(5, 7)) / 3);
  return `${periodEnd.slice(2, 4)}A${quarter}`;
}

/**
 * What HMRC would hold for the demo company, so the VAT returns page shows a
 * filing history instead of worked-out quarters:
 *
 *  - a stand-in connection: it marks the company as synced, and its tokens
 *    are placeholders that are never read, because getHmrcAccessToken
 *    refuses a demo company, so any HMRC call fails as "not connected";
 *  - an obligation for every quarter, met for those filed;
 *  - for each filed quarter, the return as Alfa submitted it (with a DEMO-
 *    receipt) and HMRC's copy, both with the app's own figures, so no earlier
 *    return shows an error;
 *  - the last year of liabilities and payments, the payments being what left
 *    the bank, so they match the bank lines.
 *
 * Runs after the books are committed, because the figures come from
 * getVatReturn, which reads them.
 */
export async function writeDemoVatHistory(params: {
  companyId: string;
  quarters: DemoVatQuarter[];
  submittedByUserId: string;
  today: string;
  now?: Date;
}): Promise<void> {
  const { companyId, quarters, submittedByUserId, today } = params;
  const now = params.now ?? new Date();
  const environment = hmrcEnvironment();
  const lookbackFrom = new Date(`${today}T00:00:00Z`);
  lookbackFrom.setUTCDate(lookbackFrom.getUTCDate() - ACCOUNT_LOOKBACK_DAYS);
  const accountFrom = lookbackFrom.toISOString().slice(0, 10);

  const filed: Array<{ quarter: DemoVatQuarter; periodKey: string; boxes: Awaited<ReturnType<typeof boxesFor>> }> = [];
  for (const quarter of quarters) {
    if (!quarter.paidOn) continue;
    filed.push({ quarter, periodKey: demoPeriodKey(quarter.periodEnd), boxes: await boxesFor(companyId, quarter) });
  }

  const first = quarters[0]?.periodStart ?? today;
  const grantExpires = new Date(now);
  grantExpires.setUTCMonth(grantExpires.getUTCMonth() + 18);

  await getDb().transaction(async (tx) => {
    // Under the reset's lock, and starting clean, so a second reset running
    // at the same time takes its turn and the last one leaves one history.
    await lockDemoReset(tx, companyId);
    await tx.delete(hmrcConnections).where(eq(hmrcConnections.companyId, companyId));
    await tx.delete(vatObligations).where(eq(vatObligations.companyId, companyId));
    await tx.delete(vatFiledReturns).where(eq(vatFiledReturns.companyId, companyId));
    await tx.delete(vatLiabilities).where(eq(vatLiabilities.companyId, companyId));
    await tx.delete(vatPayments).where(eq(vatPayments.companyId, companyId));
    await tx
      .delete(taxSubmissions)
      .where(and(eq(taxSubmissions.companyId, companyId), eq(taxSubmissions.kind, "vat_return")));
    await tx.insert(hmrcConnections).values({
      companyId,
      environment,
      scopes: "read:vat write:vat",
      // Placeholders: an active connection must hold tokens, but
      // getHmrcAccessToken refuses a demo company before reading them.
      accessTokenSealed: DEMO_TOKEN_PLACEHOLDER,
      refreshTokenSealed: DEMO_TOKEN_PLACEHOLDER,
      accessTokenExpiresAt: now,
      grantExpiresAt: grantExpires,
      connectedByUserId: submittedByUserId,
      connectedAt: at(first, 9),
      vatObligationsSyncedAt: now,
      vatAccountSyncedAt: now,
    });

    if (quarters.length) {
      await tx.insert(vatObligations).values(
        quarters.map((q) => ({
          companyId,
          environment,
          periodKey: demoPeriodKey(q.periodEnd),
          periodStart: q.periodStart,
          periodEnd: q.periodEnd,
          dueDate: q.dueDate,
          status: q.paidOn ? ("fulfilled" as const) : ("open" as const),
          receivedOn: q.paidOn,
          syncedAt: now,
        })),
      );
    }

    for (const { quarter, periodKey, boxes } of filed) {
      if (!boxes) continue;
      const submittedAt = at(quarter.paidOn!, 10);
      const id = randomUUID();
      const receipt = demoVatReceipt(id, boxes.netVatPence, submittedAt);
      await tx.insert(taxSubmissions).values({
        id,
        companyId,
        kind: "vat_return",
        environment,
        periodKey,
        periodStart: quarter.periodStart,
        periodEnd: quarter.periodEnd,
        request: hmrcVatReturnBody(periodKey, boxes.boxes, true),
        response: receipt,
        httpStatus: 201,
        receiptId: receipt.formBundleNumber,
        submittedByUserId,
        submittedAt,
        lockedThrough: quarter.periodEnd,
      });
      await tx.insert(vatFiledReturns).values({
        companyId,
        environment,
        periodKey,
        boxes: boxes.boxes as unknown as Record<string, number>,
        fetchedAt: now,
      });

      if (quarter.dueDate < accountFrom) continue;
      const owed = boxes.netVatPence;
      if (owed > 0) {
        await tx.insert(vatLiabilities).values({
          companyId,
          environment,
          type: "VAT Return Debit Charge",
          periodStart: quarter.periodStart,
          periodEnd: quarter.periodEnd,
          originalAmountPence: owed,
          outstandingAmountPence: Math.max(0, owed - quarter.paidPence),
          dueDate: quarter.dueDate,
          syncedAt: now,
        });
      }
      if (quarter.paidPence > 0) {
        await tx.insert(vatPayments).values({
          companyId,
          environment,
          amountPence: quarter.paidPence,
          receivedOn: quarter.paidOn,
          syncedAt: now,
        });
      }
    }
  });
}

/** The quarter's boxes as the app works them out, or null if it can't. */
async function boxesFor(companyId: string, quarter: DemoVatQuarter) {
  const result = await getVatReturn(companyId, quarter);
  return result.ok ? { boxes: result.boxes, netVatPence: result.netVatPence } : null;
}
