import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { expenses } from "@/db/schema";
import { isUniqueViolation } from "@/lib/db-errors";
import { writeAudit } from "@/lib/audit";
import { createExpenseRecord } from "@/lib/expenses/create";
import { listExpenses } from "@/lib/expenses/queries";
import { parseLabelIds } from "@/lib/labels/params";
import { parseExpenseInput } from "@/lib/expenses/schema";
import { requireMobileAuth } from "@/lib/mobile-auth";
import { parseClientRequestId } from "@/lib/mobile/client-request";
import { toMobileExpense } from "@/lib/mobile/expense-payload";
import {
  loadMobileExpense,
  pendingPaymentSources,
  receiptsByExpense,
} from "@/lib/mobile/expenses";
import { pageProbe, pageResult, parseMobilePage } from "@/lib/mobile/paging";
import { ensureLocalUser } from "@/lib/users";

export async function GET(request: NextRequest) {
  try {
    const authz = await requireMobileAuth("accounts:read");
    if (!authz.ok) return authz.response;
    const { user } = authz;

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || undefined;
    const labels = parseLabelIds(searchParams.getAll("label"));
    const page = parseMobilePage(searchParams);

    const { items: rows, hasMore } = pageResult(
      await listExpenses(user.companyId, { status, labels }, pageProbe(page)),
      page,
    );
    const [receipts, paymentSources] = await Promise.all([
      receiptsByExpense(user.companyId, rows.map((row) => row.id)),
      pendingPaymentSources(user.companyId, rows),
    ]);

    return NextResponse.json({
      success: true,
      data: rows.map((row) =>
        toMobileExpense({
          ...row,
          companyId: user.companyId,
          paymentSource: paymentSources.get(row.id) ?? null,
          receipts: (receipts.get(row.id) ?? []).map((r) => ({
            id: r.id,
            filename: r.filename,
            sizeBytes: r.sizeBytes,
            uploadedAt: r.uploadedAt,
          })),
        }),
      ),
      hasMore,
    });
  } catch (error) {
    console.error("Expenses list error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}

function optionalString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function optionalNumberString(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return optionalString(value);
}

/**
 * Map the mobile JSON body onto the web form's fields. For a foreign expense
 * the app sends `currency` and `originalAmount` (e.g. "12.50") and leaves
 * `amountPence` out, so the server converts at the Bank of England rate.
 */
function expenseRawFromJson(body: Record<string, unknown>): Record<string, unknown> {
  const pence = body.amountPence;
  return {
    description: optionalString(body.description),
    category: optionalString(body.category),
    spentAt: optionalString(body.expenseDate),
    amountPounds:
      typeof pence === "number" && Number.isFinite(pence)
        ? (pence / 100).toFixed(2)
        : "",
    currency: optionalString(body.currency),
    originalAmount: optionalNumberString(body.originalAmount),
    status: optionalString(body.status),
    billable: body.billable === true ? "true" : "",
    clientId: optionalString(body.clientId),
    orderId: optionalString(body.orderId),
    paidByUserId: optionalString(body.paidByUserId),
    taxCode: optionalString(body.taxCode),
    vatRate: typeof body.vatRate === "number" ? String(body.vatRate) : "0",
    // The VAT read from the receipt ("receipt") or typed ("manual"). Left out
    // when the app sends neither, so the server works it out from the rate.
    vatPounds: optionalNumberString(body.vatPounds) || undefined,
    vatSource: optionalString(body.vatSource) || undefined,
    useMileage: body.useMileage === true ? "true" : "",
    mileageMiles: typeof body.mileageMiles === "number" ? String(body.mileageMiles) : "",
    // Left out by app versions that don't ask, which means a car or van.
    vehicleType: optionalString(body.vehicleType),
    mileageRatePence:
      typeof body.mileageRatePence === "number" ? String(body.mileageRatePence) : "",
  };
}

async function findByClientRequestId(
  companyId: string,
  clientRequestId: string | null,
): Promise<string | null> {
  if (!clientRequestId) return null;
  const [row] = await getDb()
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(eq(expenses.companyId, companyId), eq(expenses.clientRequestId, clientRequestId)))
    .limit(1);
  return row?.id ?? null;
}

// Same validation and saving as the web form (createExpense).
export async function POST(request: NextRequest) {
  try {
    const authz = await requireMobileAuth("accounts:write", { checkSuspended: true });
    if (!authz.ok) return authz.response;
    const { user } = authz;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { success: false, error: "Invalid JSON" },
        { status: 400 }
      );
    }

    const parsed = parseExpenseInput(expenseRawFromJson(body));
    if (!parsed.ok) {
      return NextResponse.json(
        { success: false, error: parsed.error, fieldErrors: parsed.fieldErrors },
        { status: 400 }
      );
    }

    // An expense queued offline carries its own id; a retry returns the one
    // already saved instead of saving it again.
    const clientRequestId = parseClientRequestId(body.clientRequestId);
    const earlier = await findByClientRequestId(user.companyId, clientRequestId);
    if (earlier) {
      return NextResponse.json({
        success: true,
        duplicate: true,
        data: await loadMobileExpense(user.companyId, earlier),
      });
    }

    const localUserId = await ensureLocalUser(user);
    let result;
    try {
      result = await createExpenseRecord(
        { companyId: user.companyId, localUserId },
        parsed.data,
        { clientRequestId },
      );
    } catch (error) {
      // Two retries raced; the other one saved it.
      const raced = isUniqueViolation(error)
        ? await findByClientRequestId(user.companyId, clientRequestId)
        : null;
      if (!raced) throw error;
      return NextResponse.json({
        success: true,
        duplicate: true,
        data: await loadMobileExpense(user.companyId, raced),
      });
    }
    if (!result.ok || !result.id) {
      return NextResponse.json(
        {
          success: false,
          error: result.ok ? "Could not create expense" : result.error,
          fieldErrors: result.ok ? undefined : result.fieldErrors,
        },
        { status: 400 }
      );
    }

    await writeAudit({
      companyId: user.companyId,
      actorUserId: localUserId,
      action: "expense.create",
      entityType: "expense",
      entityId: result.id,
      meta: { source: "mobile" },
    });

    return NextResponse.json(
      { success: true, data: await loadMobileExpense(user.companyId, result.id) },
      { status: 201 }
    );
  } catch (error) {
    console.error("Create expense error:", error);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 }
    );
  }
}
