import { NextResponse } from "next/server";
import { requirePermission, ForbiddenError } from "@/lib/auth";
import { isDemoCompany } from "@/lib/demo/guard";
import { loadSampleStatementInput } from "@/lib/demo/bank-sample";
import { buildSampleStatementCsv, sampleStatementFilename } from "@/lib/demo/bank-csv";
import { todayIsoDate } from "@/lib/dates";

export const dynamic = "force-dynamic";

/** A sample Starling statement to try the bank import with, for demo companies only. */
export async function GET() {
  let user;
  try {
    user = await requirePermission("accounts:write");
  } catch (e) {
    if (e instanceof ForbiddenError) {
      return NextResponse.json({ error: e.message }, { status: 403 });
    }
    throw e;
  }
  if (!user.companyId) {
    return NextResponse.json({ error: "Complete onboarding first" }, { status: 403 });
  }
  if (!(await isDemoCompany(user.companyId))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const today = todayIsoDate();
  const csv = buildSampleStatementCsv(await loadSampleStatementInput(user.companyId, today));

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${sampleStatementFilename(today)}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
