// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OnboardingForm } from "@/components/onboarding/onboarding-form";
import { completeOnboarding } from "@/actions/onboarding";
import {
  ONBOARDING_STEP_FIELDS,
  onboardingRawFromFormData,
  onboardingStepOf,
  onboardingStepsFor,
  parseOnboardingInput,
} from "@/lib/onboarding/schema";

vi.mock("@/actions/onboarding", () => ({
  completeOnboarding: vi.fn(async () => ({ ok: true, id: "c1" })),
}));
vi.mock("@/actions/companies-house", () => ({ lookupCompaniesHouse: vi.fn() }));

beforeAll(() => {
  window.scrollTo = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function formDataOf(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe("the wizard's steps", () => {
  it("give every field a step", () => {
    const assigned = Object.values(ONBOARDING_STEP_FIELDS).flat();
    for (const entityType of ["sole_trader", "limited_company"]) {
      const raw = onboardingRawFromFormData(formDataOf({ entityType }));
      for (const field of Object.keys(raw)) expect(assigned).toContain(field);
    }
  });

  it("put every required answer on the first step", () => {
    for (const entityType of ["sole_trader", "limited_company"]) {
      const parsed = parseOnboardingInput(onboardingRawFromFormData(formDataOf({ entityType })));
      expect(parsed.ok).toBe(false);
      if (parsed.ok) continue;
      const fields = Object.keys(parsed.fieldErrors ?? {});
      expect(fields.length).toBeGreaterThan(0);
      for (const field of fields) expect(onboardingStepOf(field)).toBe("essentials");
    }
  });

  it("ask tax questions only of a sole trader", () => {
    expect(onboardingStepsFor("sole_trader")).toEqual(["essentials", "tax", "about", "work"]);
    expect(onboardingStepsFor("limited_company")).toEqual(["essentials", "about", "work"]);
  });
});

function start() {
  render(
    <OnboardingForm
      defaultEmail="owner@example.com"
      defaultName="Sam Owner"
      catalog={null}
      initialPlanChoice={{ plan: "trial" }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Sole trader/ }));
}

function heading() {
  return screen.getByRole("heading", { level: 1 }).textContent;
}

function fillEssentials() {
  fireEvent.change(screen.getByLabelText(/Trading name/), { target: { value: "Sam's Plumbing" } });
  fireEvent.change(screen.getByLabelText(/Your full legal name/), { target: { value: "Sam Owner" } });
  fireEvent.click(screen.getByRole("radio", { name: "No" }));
}

describe("the onboarding wizard", () => {
  it("won't move on until the essentials are answered", () => {
    start();
    expect(heading()).toBe("The essentials");
    expect(screen.queryByRole("button", { name: "Skip this step" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(heading()).toBe("The essentials");
    expect(screen.getByText("Say whether the business is VAT registered")).toBeTruthy();
    expect(completeOnboarding).not.toHaveBeenCalled();
  });

  it("goes step by step, and Back keeps what was typed", () => {
    start();
    fillEssentials();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(heading()).toBe("Tax details");
    expect(screen.getByText("Step 2 of 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(heading()).toBe("The essentials");
    expect(screen.getByLabelText<HTMLInputElement>(/Trading name/).value).toBe("Sam's Plumbing");
  });

  it("leaves a skipped step's answers out, so the defaults apply", async () => {
    start();
    fillEssentials();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    fireEvent.change(screen.getByLabelText(/UTR/), { target: { value: "not checked" } });
    fireEvent.click(screen.getByRole("button", { name: "Skip this step" }));
    expect(heading()).toBe("About your business");
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(heading()).toBe("How you work");
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(completeOnboarding).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(completeOnboarding).mock.calls[0]![0];
    expect(sent.get("name")).toBe("Sam's Plumbing");
    expect(sent.get("vatRegistered")).toBe("no");
    expect(sent.has("utr")).toBe(false);
    expect(sent.has("mtdIncome")).toBe(false);
    expect(sent.get("email")).toBe("owner@example.com");
    expect(sent.get("easier")).toBe("no");
  });

  it("can finish early from an optional step", async () => {
    start();
    fillEssentials();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    fireEvent.click(screen.getByRole("button", { name: "Finish and create account" }));
    await waitFor(() => expect(completeOnboarding).toHaveBeenCalledTimes(1));
  });

  it("opens the step with the problem when the server finds one", async () => {
    vi.mocked(completeOnboarding).mockResolvedValueOnce({
      ok: false,
      error: "Check the highlighted answers.",
      fieldErrors: { utr: "Enter a 10-digit UTR" },
    });
    start();
    fillEssentials();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    fireEvent.click(screen.getByRole("button", { name: "Finish and create account" }));
    await waitFor(() => expect(heading()).toBe("Tax details"));
    expect(screen.getByText("Enter a 10-digit UTR")).toBeTruthy();
  });
});
