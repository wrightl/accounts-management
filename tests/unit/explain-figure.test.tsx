// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { FigureExplanation } from "@/lib/explain/figure-ids";

const explainFigureAction = vi.hoisted(() => vi.fn());
vi.mock("@/actions/explain", () => ({ explainFigureAction }));

const { ExplainFigure, FigureExplanationView, askAboutQuestion } = await import(
  "@/components/ui/explain-figure"
);

afterEach(() => {
  cleanup();
  explainFigureAction.mockReset();
});

const profit: FigureExplanation = {
  id: "dashboard.profit",
  title: "Profit",
  term: "netProfit",
  valuePence: 250_000,
  periodLabel: "December 2026",
  sentence: "In December 2026 the business earned £2,500.00 more than it spent.",
  why: "Profit is what tax is worked out from.",
  parts: [
    { label: "Invoiced, before VAT", pence: 400_000, href: "/invoices?from=2026-12-01&to=2026-12-31" },
    { label: "Costs, before VAT", pence: -150_000, href: "/expenses" },
  ],
  notes: ["Uses the invoice date."],
  source: { label: "Reports", href: "/reports" },
};

describe("the figure explanation", () => {
  it("shows the sentence, workings with signs, and the total", () => {
    render(<FigureExplanationView explanation={profit} askAvailable={false} />);
    expect(screen.getByText(profit.sentence)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Invoiced, before VAT" }).getAttribute("href")).toBe(
      "/invoices?from=2026-12-01&to=2026-12-31",
    );
    expect(screen.getByText("− £1,500.00")).toBeTruthy();
    expect(screen.getAllByText("£2,500.00")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Open Reports" }).getAttribute("href")).toBe("/reports");
    expect(screen.queryByRole("link", { name: /Ask a question/ })).toBeNull();
  });

  it("offers the Ask box with a question about the figure when AI is available", () => {
    render(<FigureExplanationView explanation={profit} askAvailable />);
    const href = screen.getByRole("link", { name: /Ask a question/ }).getAttribute("href")!;
    expect(href.startsWith("/bookkeeper?ask=")).toBe(true);
    expect(decodeURIComponent(href.split("=")[1]!)).toBe(askAboutQuestion(profit));
    expect(askAboutQuestion(profit)).toBe(
      "Explain my Profit figure of £2,500.00 for December 2026. What's behind it?",
    );
  });
});

describe("the explain button", () => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };

  it("loads the explanation for its figure and period when opened", async () => {
    explainFigureAction.mockResolvedValue({ ok: true, explanation: profit, askAvailable: false });
    render(<ExplainFigure figure="dashboard.profit" period="fy" label="Profit" />);
    fireEvent.click(screen.getByRole("button", { name: "Where does Profit come from?" }));
    expect(explainFigureAction).toHaveBeenCalledWith("dashboard.profit", "fy");
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(within(dialog).getByText(profit.sentence)).toBeTruthy());
    expect(within(dialog).getByRole("heading", { name: "Profit" })).toBeTruthy();
  });

  it("says when the figure can't be worked out", async () => {
    explainFigureAction.mockResolvedValue({ ok: false, error: "That figure is only for limited companies." });
    render(<ExplainFigure figure="safe_to_pay.now" label="Safe to pay" />);
    fireEvent.click(screen.getByRole("button", { name: "Where does Safe to pay come from?" }));
    await waitFor(() =>
      expect(screen.getByText("That figure is only for limited companies.")).toBeTruthy(),
    );
  });
});
