// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InboundAddressButton } from "@/components/expenses/inbound-address";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/actions/inbound-alias", () => ({
  updateMyInboundAlias: vi.fn(),
}));

// jsdom has no modal dialogs.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};

afterEach(cleanup);

function renderButton(legacyAddress: string | null = null) {
  render(
    <InboundAddressButton alias="lee" domain="in.example.com" legacyAddress={legacyAddress} />,
  );
  return screen.getByRole("button", { name: "Email receipts" });
}

describe("the email receipts button", () => {
  it("keeps the address hidden until the dialog is opened", () => {
    const button = renderButton();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(button);

    const dialog = screen.getByRole("dialog", { name: "Email your receipts" });
    expect(dialog.textContent).toContain("lee@in.example.com");
  });

  it("shows the old address that still works", () => {
    fireEvent.click(renderButton("lee.dotdash@old.example.com"));
    expect(screen.getByRole("dialog").textContent).toContain("lee.dotdash@old.example.com");
  });

  it("opens on the address, not a half-finished rename, after closing mid-edit", () => {
    fireEvent.click(renderButton());
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.change(screen.getByLabelText("Your address for emailing receipts"), {
      target: { value: "half-typed" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Email receipts" }));

    expect(screen.queryByLabelText("Your address for emailing receipts")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByLabelText("Your address for emailing receipts")).toHaveProperty("value", "lee");
  });
});
