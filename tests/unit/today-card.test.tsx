// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { TodayItem } from "@/lib/today/rank";

const snoozeTodayItemAction = vi.hoisted(() => vi.fn());
vi.mock("@/actions/today", () => ({ snoozeTodayItemAction }));
const sendInvoiceReminderNow = vi.hoisted(() => vi.fn());
const createInvoiceFromOrder = vi.hoisted(() => vi.fn());
const markDeadlineDone = vi.hoisted(() => vi.fn());
vi.mock("@/actions/invoice-chase", () => ({ sendInvoiceReminderNow }));
vi.mock("@/actions/orders", () => ({ createInvoiceFromOrder }));
vi.mock("@/actions/deadlines", () => ({ markDeadlineDone }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/toast-store", () => ({ toast }));

const { TodayCard } = await import("@/components/today/today-card");
const { NextStep } = await import("@/components/today/next-step");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function item(key: string, title: string, over: Partial<TodayItem> = {}): TodayItem {
  return {
    key,
    kind: "chase",
    title,
    href: `/x/${key}`,
    actionLabel: `Do ${key}`,
    dueInDays: null,
    amountPence: 0,
    minutes: 5,
    score: 1,
    why: `Why ${key}`,
    ...over,
  };
}

describe("the Today card", () => {
  it("shows each item with one button to where it's done, the first one strongest", () => {
    render(
      <TodayCard
        list={{
          items: [
            item("chase:1", "Chase Acme for £1,200.00", { detail: "Invoice INV-1, 12 days late" }),
            item("bank", "Match 4 bank transactions"),
          ],
          nextDeadline: null,
        }}
      />,
    );
    const rows = within(screen.getByRole("list", { name: "Things to do today" })).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Invoice INV-1, 12 days late")).toBeTruthy();
    const first = within(rows[0]!).getByRole("link", { name: "Do chase:1" });
    expect(first.getAttribute("href")).toBe("/x/chase:1");
    expect(first.className).toContain("bg-navy");
    expect(within(rows[1]!).getByRole("link", { name: "Do bank" }).className).not.toContain("bg-navy");
  });

  it("hides an item with Not now", async () => {
    snoozeTodayItemAction.mockResolvedValue({ ok: true });
    render(<TodayCard list={{ items: [item("bank", "Match 4 bank transactions")], nextDeadline: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now: Match 4 bank transactions" }));
    await waitFor(() => expect(snoozeTodayItemAction).toHaveBeenCalledWith("bank"));
  });

  it("says when Not now didn't work", async () => {
    snoozeTodayItemAction.mockResolvedValue({ ok: false, error: "You do not have permission to do that." });
    render(<TodayCard list={{ items: [item("bank", "Match")], nextDeadline: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now: Match" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("You do not have permission to do that."));
  });

  it("says you're up to date, with the next deadline", () => {
    render(
      <TodayCard
        list={{ items: [], nextDeadline: { label: "VAT return", dueDate: "2027-02-07" } }}
      />,
    );
    expect(screen.getByText(/You're up to date\./).textContent).toMatch(/Next: VAT return on 07\/02\/2027\./);
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("finishes an item where it is when Alfa can, keeping the link as well", async () => {
    sendInvoiceReminderNow.mockResolvedValue({ ok: true, id: "inv-1" });
    render(
      <TodayCard
        list={{
          items: [item("chase:inv-1", "Chase Acme", { quick: { type: "remind", invoiceId: "inv-1" } })],
          nextDeadline: null,
        }}
      />,
    );
    const send = screen.getByRole("button", { name: "Send reminder: Chase Acme" });
    // The one-tap button is the strong one; the link steps back.
    expect(send.className).toContain("bg-navy");
    expect(screen.getByRole("link", { name: "Do chase:inv-1" }).className).not.toContain("bg-navy");
    fireEvent.click(send);
    await waitFor(() => expect(sendInvoiceReminderNow).toHaveBeenCalledWith("inv-1"));
    expect(toast).toHaveBeenCalledWith("Reminder sent.");
    expect(router.refresh).toHaveBeenCalled();
  });

  it("opens a new draft invoice for checking", async () => {
    createInvoiceFromOrder.mockResolvedValue({ ok: true, id: "inv-9" });
    const quick = { type: "invoice_milestone" as const, orderId: "ord-1", milestoneId: "ms-1" };
    render(<TodayCard list={{ items: [item("milestone:x", "Invoice ORD-1", { quick })], nextDeadline: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "Create invoice: Invoice ORD-1" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/invoices/inv-9"));
    const [orderId, form] = createInvoiceFromOrder.mock.calls[0]!;
    expect(orderId).toBe("ord-1");
    expect(Object.fromEntries((form as FormData).entries())).toEqual({ mode: "milestone", milestoneId: "ms-1" });
  });

  it("marks a deadline done, and says when an action didn't work", async () => {
    markDeadlineDone.mockResolvedValue({ ok: false, error: "Unknown deadline" });
    const quick = { type: "deadline_done" as const, deadlineKind: "confirmation_statement", dueDate: "2027-01-31" };
    render(<TodayCard list={{ items: [item("deadline:x", "Confirmation statement", { quick })], nextDeadline: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "Already done: Confirmation statement" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Unknown deadline"));
    expect(markDeadlineDone).toHaveBeenCalledWith("confirmation_statement", "2027-01-31");
    expect(router.refresh).not.toHaveBeenCalled();
  });
});

describe("What should I do next?", () => {
  const list = {
    items: [
      item("chase:1", "Chase Acme for £1,200.00", { why: "It's 12 days late.", quick: { type: "remind" as const, invoiceId: "inv-1" } }),
      item("bank", "Match 4 bank transactions", { why: "Your figures are only right once the bank is matched." }),
    ],
    nextDeadline: null,
  };

  it("shows the top of the Today list with why, then the next on Something else", () => {
    render(<NextStep list={list} />);
    fireEvent.click(screen.getByRole("button", { name: "What should I do next?" }));
    const panel = screen.getByRole("region", { name: "What to do next" });
    expect(within(panel).getByText("Chase Acme for £1,200.00")).toBeTruthy();
    expect(within(panel).getByText("It's 12 days late.")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Send reminder: Chase Acme for £1,200.00" })).toBeTruthy();

    fireEvent.click(within(panel).getByRole("button", { name: "Something else" }));
    expect(within(panel).getByText("Match 4 bank transactions")).toBeTruthy();
    expect(within(panel).getByRole("link", { name: "Do bank" }).getAttribute("href")).toBe("/x/bank");

    fireEvent.click(within(panel).getByRole("button", { name: "Something else" }));
    expect(within(panel).getByText("Chase Acme for £1,200.00")).toBeTruthy();
  });

  it("says when there's nothing to do", () => {
    render(<NextStep list={{ items: [], nextDeadline: null }} />);
    fireEvent.click(screen.getByRole("button", { name: "What should I do next?" }));
    expect(screen.getByRole("region", { name: "What to do next" }).textContent).toContain("You're up to date.");
  });

  it("is on the Today card only when there's something to do", () => {
    render(<TodayCard list={list} />);
    expect(screen.getByRole("button", { name: "What should I do next?" })).toBeTruthy();
    cleanup();
    render(<TodayCard list={{ items: [], nextDeadline: null }} />);
    expect(screen.queryByRole("button", { name: "What should I do next?" })).toBeNull();
  });
});
