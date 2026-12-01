import "server-only";
import { and, desc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditLog,
  companies,
  taxSubmissions,
  type TaxSubmission,
} from "@/db/schema";
import type { HmrcEnvironment } from "@/lib/hmrc/config";

const SECRET_KEY = /token|secret|password|authori[sz]ation|api[-_]?key|cookie/i;
export const REDACTED = "[removed]";

/** A copy with any value under a secret-looking key replaced, at any depth. */
export function redactSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redactSecrets) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? REDACTED : redactSecrets(v)]),
    ) as T;
  }
  return value;
}

export interface RecordTaxSubmissionInput {
  companyId: string;
  kind: TaxSubmission["kind"];
  environment: HmrcEnvironment;
  periodKey: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  request: Record<string, unknown>;
  response: Record<string, unknown> | null;
  httpStatus: number | null;
  /** HMRC's receipt; null when HMRC didn't accept the submission. */
  receiptId: string | null;
  /**
   * HMRC holds the return although this attempt has no receipt: an earlier
   * attempt went unanswered and HMRC, asked afterwards, had it. The books are
   * locked as for an accepted submission.
   */
  confirmedFiled?: boolean;
  correlationId?: string | null;
  submittedByUserId: string | null;
  /**
   * The pending row {@link beginTaxSubmission} wrote before sending: it is
   * filled in rather than a new row being added.
   */
  submissionId?: string;
  /**
   * Lock the books up to and including this date once HMRC accepts the
   * submission, usually the period's last day. The lock only ever moves
   * forward here; an earlier date leaves it where it is.
   */
  lockThrough?: string | null;
}

/**
 * Record a submission to HMRC and, when HMRC accepted it, move the books
 * lock forward, in one transaction so a filed period can't be left unlocked.
 * Both changes are audited. Request and response are stored with secrets
 * removed.
 *
 * If HMRC accepts a second submission for a period that already has one, the
 * new row is kept without a receipt (only one row per period may hold one)
 * and the receipt goes in the audit log as "tax.duplicate_accepted", rather
 * than the whole record being rolled back and HMRC's answer lost.
 */
export async function recordTaxSubmission(input: RecordTaxSubmissionInput): Promise<TaxSubmission> {
  const db = getDb();
  const { companyId } = input;
  return db.transaction(async (tx) => {
    // Lock the company row first, so two accepted submissions for a period are
    // recorded one after the other and the second sees the first.
    if (input.receiptId || input.confirmedFiled) {
      await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
    }
    const [earlier] = input.receiptId
      ? await tx
          .select({ id: taxSubmissions.id, receiptId: taxSubmissions.receiptId })
          .from(taxSubmissions)
          .where(
            and(
              eq(taxSubmissions.companyId, companyId),
              eq(taxSubmissions.environment, input.environment),
              eq(taxSubmissions.kind, input.kind),
              eq(taxSubmissions.periodKey, input.periodKey),
              isNotNull(taxSubmissions.receiptId),
              input.submissionId ? ne(taxSubmissions.id, input.submissionId) : undefined,
            ),
          )
          .limit(1)
      : [];
    const receiptId = earlier ? null : input.receiptId;

    let lockedThrough: string | null = null;
    if ((input.receiptId || input.confirmedFiled) && input.lockThrough) {
      const [company] = await tx
        .select({ lockedThrough: companies.booksLockedThrough })
        .from(companies)
        .where(eq(companies.id, companyId))
        .for("update");
      if (!company) throw new Error("Company not found");
      const previous = company.lockedThrough;
      lockedThrough = previous && previous >= input.lockThrough ? previous : input.lockThrough;
      if (lockedThrough !== previous) {
        await tx
          .update(companies)
          .set({ booksLockedThrough: lockedThrough, updatedAt: new Date() })
          .where(eq(companies.id, companyId));
        await tx.insert(auditLog).values({
          companyId,
          actorUserId: input.submittedByUserId,
          action: "books.lock",
          entityType: "company",
          entityId: companyId,
          meta: { from: previous, to: lockedThrough, reason: "tax_submission", periodKey: input.periodKey },
        });
      }
    }

    const values = {
      companyId,
      kind: input.kind,
      environment: input.environment,
      periodKey: input.periodKey,
      periodStart: input.periodStart ?? null,
      periodEnd: input.periodEnd ?? null,
      request: redactSecrets(input.request),
      response: input.response ? redactSecrets(input.response) : null,
      httpStatus: input.httpStatus,
      receiptId,
      correlationId: input.correlationId ?? null,
      submittedByUserId: input.submittedByUserId,
      lockedThrough,
    };
    const [row] = input.submissionId
      ? await tx
          .update(taxSubmissions)
          .set(values)
          .where(and(eq(taxSubmissions.id, input.submissionId), eq(taxSubmissions.companyId, companyId)))
          .returning()
      : await tx.insert(taxSubmissions).values(values).returning();
    if (!row) throw new Error("Tax submission not found");

    await tx.insert(auditLog).values({
      companyId,
      actorUserId: input.submittedByUserId,
      action: earlier
        ? "tax.duplicate_accepted"
        : input.receiptId
          ? "tax.submitted"
          : input.confirmedFiled
            ? "tax.confirmed_filed"
            : "tax.submission_failed",
      entityType: "tax_submission",
      entityId: row.id,
      meta: {
        kind: input.kind,
        periodKey: input.periodKey,
        status: input.httpStatus,
        receiptId: input.receiptId,
        ...(earlier ? { earlierSubmissionId: earlier.id, earlierReceiptId: earlier.receiptId } : {}),
      },
    });
    return row;
  });
}


/**
 * Drop a claim that never reached HMRC: something failed before the request
 * was made (no connection, no access token), so there is nothing to check.
 */
export async function releaseTaxSubmission(companyId: string, submissionId: string): Promise<void> {
  await getDb()
    .delete(taxSubmissions)
    .where(
      and(
        eq(taxSubmissions.id, submissionId),
        eq(taxSubmissions.companyId, companyId),
        isNull(taxSubmissions.httpStatus),
        isNull(taxSubmissions.response),
      ),
    );
}

/** A pending submission younger than this is taken to be still on its way to HMRC. */
export const IN_FLIGHT_MS = 2 * 60_000;

export type BeginTaxSubmissionResult =
  | {
      ok: true;
      /** The pending row to pass to recordTaxSubmission as `submissionId`. */
      submissionId: string;
      /** An earlier attempt got no answer or a server error, so HMRC may already have the return. */
      earlierUnanswered: boolean;
    }
  | { ok: false; reason: "already_filed" | "in_flight" };

/**
 * Claim a period before anything is sent to HMRC: a pending row (no status,
 * no response) is written under the company row lock. A second attempt
 * meanwhile, from a double click or another admin, waits for the lock, sees
 * the claim and is refused. If the process dies after sending, the pending
 * row is still there, so the next attempt knows to ask HMRC first.
 */
export async function beginTaxSubmission(input: {
  companyId: string;
  kind: TaxSubmission["kind"];
  environment: HmrcEnvironment;
  periodKey: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  request: Record<string, unknown>;
  submittedByUserId: string | null;
  now?: Date;
}): Promise<BeginTaxSubmissionResult> {
  const now = input.now ?? new Date();
  const { companyId } = input;
  return getDb().transaction(async (tx) => {
    await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
    const attempts = await tx
      .select({
        receiptId: taxSubmissions.receiptId,
        httpStatus: taxSubmissions.httpStatus,
        response: taxSubmissions.response,
        submittedAt: taxSubmissions.submittedAt,
      })
      .from(taxSubmissions)
      .where(
        and(
          eq(taxSubmissions.companyId, companyId),
          eq(taxSubmissions.environment, input.environment),
          eq(taxSubmissions.kind, input.kind),
          eq(taxSubmissions.periodKey, input.periodKey),
        ),
      )
      .orderBy(desc(taxSubmissions.submittedAt));
    // Filed: HMRC gave a receipt, or confirmed it held the return.
    const filed = attempts.some(
      (a) => a.receiptId || (a.response as { confirmedByRetrieval?: unknown } | null)?.confirmedByRetrieval,
    );
    if (filed) return { ok: false as const, reason: "already_filed" as const };
    // Still on its way: a claim with nothing recorded yet, made in the last few minutes.
    const inFlight = attempts.some(
      (a) => a.httpStatus === null && a.response === null && now.getTime() - a.submittedAt.getTime() < IN_FLIGHT_MS,
    );
    if (inFlight) return { ok: false as const, reason: "in_flight" as const };
    const [row] = await tx
      .insert(taxSubmissions)
      .values({
        companyId,
        kind: input.kind,
        environment: input.environment,
        periodKey: input.periodKey,
        periodStart: input.periodStart ?? null,
        periodEnd: input.periodEnd ?? null,
        request: redactSecrets(input.request),
        response: null,
        httpStatus: null,
        receiptId: null,
        submittedByUserId: input.submittedByUserId,
        submittedAt: now,
      })
      .returning({ id: taxSubmissions.id });
    // An attempt HMRC never answered, or answered with a server error (5xx:
    // HMRC may have processed it anyway), may have reached it.
    const mayHaveReached = attempts.some((a) => a.httpStatus === null || a.httpStatus >= 500);
    return { ok: true as const, submissionId: row!.id, earlierUnanswered: mayHaveReached };
  });
}
