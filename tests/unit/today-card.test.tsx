// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { TodayItem } from "@/lib/today/rank";

const snoozeTodayItemAction = vi.hoisted(() => vi.fn());
vi.mock("@/actions/today", () => ({ snoozeTodayItemAction }));

const { TodayCard } = await import("@/components/today/today-card");

afterEach(() => {
  cleanup();
  snoozeTodayItemAction.mockReset();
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
});
