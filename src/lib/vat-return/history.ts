import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { taxSubmissions, users } from "@/db/schema";
import { hmrcEnvironment } from "@/lib/hmrc/config";

/** Every attempt to submit one period's VAT return from Alfa, newest first. */
export async function listVatReturnSubmissions(companyId: string, periodKey: string) {
  const rows = await getDb()
    .select({
      id: taxSubmissions.id,
      submittedAt: taxSubmissions.submittedAt,
      httpStatus: taxSubmissions.httpStatus,
      receiptId: taxSubmissions.receiptId,
      correlationId: taxSubmissions.correlationId,
      request: taxSubmissions.request,
      response: taxSubmissions.response,
      lockedThrough: taxSubmissions.lockedThrough,
      submittedByName: users.name,
      submittedByEmail: users.email,
    })
    .from(taxSubmissions)
    // Not filtered on users.companyId: that is only the company the person has
    // open now. See JOIN_UNCHECKED in eslint-rules/tenant-scope.mjs.
    .leftJoin(users, eq(users.id, taxSubmissions.submittedByUserId))
    .where(
      and(
        eq(taxSubmissions.companyId, companyId),
        eq(taxSubmissions.environment, hmrcEnvironment()),
        eq(taxSubmissions.kind, "vat_return"),
        eq(taxSubmissions.periodKey, periodKey),
      ),
    )
    .orderBy(desc(taxSubmissions.submittedAt));
  return rows.map((r) => {
    const response = (r.response ?? {}) as Record<string, unknown>;
    const outcome: "accepted" | "already_filed" | "failed" = r.receiptId
      ? "accepted"
      : response.confirmedByRetrieval
        ? "already_filed"
        : "failed";
    return {
      id: r.id,
      submittedAt: r.submittedAt,
      submittedBy: r.submittedByName ?? r.submittedByEmail ?? null,
      outcome,
      httpStatus: r.httpStatus,
      receiptId: r.receiptId,
      correlationId: r.correlationId,
      processingDate: typeof response.processingDate === "string" ? response.processingDate : null,
      paymentIndicator: typeof response.paymentIndicator === "string" ? response.paymentIndicator : null,
      chargeRefNumber: typeof response.chargeRefNumber === "string" ? response.chargeRefNumber : null,
      errorCode: typeof response.code === "string" ? response.code : null,
      errorMessage: typeof response.message === "string" ? response.message : null,
      sent: r.request,
      lockedThrough: r.lockedThrough,
    };
  });
}

export type VatReturnSubmission = Awaited<ReturnType<typeof listVatReturnSubmissions>>[number];
