import { describe, it, expect, vi } from "vitest";
import type { z } from "zod";

vi.mock("server-only", () => ({}));

const { ASSISTANT_TOOLS, assistantToolsFor } = await import("@/lib/assistant/tools/catalog");
const { FIGURE_PERMISSIONS } = await import("@/lib/explain/figure-ids");
const { can } = await import("@/lib/roles");

const names = (role: Parameters<typeof assistantToolsFor>[0]["role"], isLtd: boolean) =>
  assistantToolsFor({ role, isLtd }).map((t) => t.name);

describe("assistant tools by role", () => {
  it("gives founders of a limited company every tool", () => {
    const all = ASSISTANT_TOOLS.map((t) => t.name);
    expect(names("admin", true)).toEqual(all);
    expect(names("user", true)).toEqual(all);
  });

  it("leaves reserves, safe to pay and director's loans out for sole traders", () => {
    const soleTrader = names("admin", false);
    expect(soleTrader).not.toContain("reserves_and_corporation_tax");
    expect(soleTrader).not.toContain("safe_to_pay_yourself");
    expect(soleTrader).not.toContain("directors_loans");
    expect(soleTrader).not.toContain("directors_loan_entries");
    expect(soleTrader).toContain("profit_and_loss");
  });

  it("gives accountants only what their screens show", () => {
    expect(names("accountant", true).sort()).toEqual([
      "accountant_queries",
      "company_overview",
      "directors_loan_entries",
      "directors_loans",
      "expenses_by_category",
      "explain_report_figure",
      "get_credit_note",
      "get_expense",
      "get_invoice",
      "get_reimbursement",
      "income_by_month",
      "money_owed_by_clients",
      "profit_and_loss",
      "recurring_invoices",
      "reserves_and_corporation_tax",
      "search_bank_payments",
      "search_credit_notes",
      "search_expenses",
      "search_invoices",
      "search_reimbursements",
      "upcoming_deadlines",
      "vat_summary",
    ]);
  });

  it("gives pending and unknown roles nothing", () => {
    expect(names("pending", true)).toEqual([]);
    expect(names("platform_admin", true)).toEqual([]);
    expect(names(null, true)).toEqual([]);
  });

  it("names every tool once", () => {
    const all = ASSISTANT_TOOLS.map((t) => t.name);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("figure explanations through the assistant", () => {
  it("require the permission of every figure they offer", () => {
    for (const tool of ASSISTANT_TOOLS) {
      const figure = (tool.inputSchema as z.ZodObject<{ figure?: z.ZodEnum }>).shape?.figure;
      if (!figure) continue;
      for (const id of figure.options as (keyof typeof FIGURE_PERMISSIONS)[]) {
        expect(FIGURE_PERMISSIONS[id], `${tool.name}: ${id}`).toBe(tool.permission);
      }
    }
  });

  it("never give a role a figure its screens don't show", () => {
    const roles = ["admin", "user", "accountant", "pending"] as const;
    for (const role of roles) {
      for (const tool of assistantToolsFor({ role, isLtd: true })) {
        const figure = (tool.inputSchema as z.ZodObject<{ figure?: z.ZodEnum }>).shape?.figure;
        if (!figure) continue;
        for (const id of figure.options as (keyof typeof FIGURE_PERMISSIONS)[]) {
          expect(can(role, FIGURE_PERMISSIONS[id]), `${role} via ${tool.name}: ${id}`).toBe(true);
        }
      }
    }
  });

  it("keep Safe to pay figures out of the Overview tool and away from sole traders", () => {
    expect(names("admin", false)).toContain("explain_figure");
    expect(names("admin", false)).not.toContain("explain_safe_to_pay_figure");
    expect(names("accountant", true)).not.toContain("explain_figure");
    expect(names("accountant", true)).not.toContain("explain_safe_to_pay_figure");
  });

  it("give accountants the Reports and VAT figures but not the forecast", () => {
    expect(names("accountant", true)).toContain("explain_report_figure");
    expect(names("accountant", true)).not.toContain("explain_forecast_figure");
    expect(names("user", false)).toContain("explain_forecast_figure");
  });
});
