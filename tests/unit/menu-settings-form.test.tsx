// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MenuSettingsForm } from "@/components/menu/menu-settings-form";
import { bundlesFor } from "@/lib/menu/features";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/ui/toast-store", () => ({ toast: vi.fn() }));
vi.mock("@/actions/menu", () => ({
  updateMenuFeatures: vi.fn(async () => ({ ok: true, id: "u1" })),
}));

afterEach(cleanup);

describe("Your menu form", () => {
  it("shows which pages stay in the menu when Essentials only unticks the rest", () => {
    render(
      <MenuSettingsForm
        bundles={bundlesFor("limited_company")}
        options={[
          { feature: "quotes", label: "Quotes" },
          { feature: "reports", label: "Reports" },
        ]}
        initialEnabled={["quotes", "reports"]}
        entityType="limited_company"
        alwaysShown={["Overview", "Transactions", "Invoices"]}
      />,
    );
    expect(screen.getByText("Always in your menu")).toBeTruthy();
    expect(screen.getByText("Overview, Transactions, Invoices")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Essentials only" }));
    const ticked = screen
      .getAllByRole("checkbox")
      .filter((box) => (box as HTMLInputElement).checked);
    expect(ticked).toHaveLength(0);
    expect(screen.getByText("Overview, Transactions, Invoices")).toBeTruthy();
  });
});
