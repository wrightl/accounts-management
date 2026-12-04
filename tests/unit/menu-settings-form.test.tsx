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
        initialView="full"
        initialLanguage="standard"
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

describe("Simple view on the Menu and view page", () => {
  function renderForm(initialEnabled: ("quotes" | "reports")[]) {
    render(
      <MenuSettingsForm
        bundles={bundlesFor("limited_company")}
        options={[
          { feature: "quotes", label: "Quotes" },
          { feature: "reports", label: "Reports" },
        ]}
        initialEnabled={initialEnabled}
        entityType="limited_company"
        alwaysShown={["Overview"]}
        initialView="full"
        initialLanguage="standard"
      />,
    );
  }
  // A group with one page on offer is a single box named after the group.
  const pageBox = (name: "Quotes" | "Reports") =>
    screen.getByRole("checkbox", {
      name: name === "Quotes" ? /^Quotes and orders/ : /^Reports and year end/,
    }) as HTMLInputElement;

  it("cuts the menu to the essentials, and people can tick pages back", () => {
    renderForm(["quotes", "reports"]);
    fireEvent.click(screen.getByRole("radio", { name: /Simple/ }));
    expect(pageBox("Quotes").checked).toBe(false);
    expect(pageBox("Reports").checked).toBe(false);
    expect(screen.getByText(/now just the essentials/)).toBeTruthy();

    fireEvent.click(pageBox("Reports"));
    expect(pageBox("Reports").checked).toBe(true);
  });

  it("puts the menu back when Full is chosen again", () => {
    renderForm(["reports"]);
    fireEvent.click(screen.getByRole("radio", { name: /Simple/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Full/ }));
    expect(pageBox("Reports").checked).toBe(true);
    expect(pageBox("Quotes").checked).toBe(false);
  });
});

describe("default choices", () => {
  it("selects Full and Accounting terms when nothing has been saved", () => {
    render(
      <MenuSettingsForm
        bundles={bundlesFor("limited_company")}
        options={[]}
        initialEnabled={null}
        entityType="limited_company"
        alwaysShown={["Overview"]}
        initialView={undefined}
        initialLanguage={null}
      />,
    );
    const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;
    expect(radio(/^Full/).checked).toBe(true);
    expect(radio(/^Simple/).checked).toBe(false);
    expect(radio(/^Accounting terms/).checked).toBe(true);
    expect(radio(/^Everyday words/).checked).toBe(false);
  });
});
