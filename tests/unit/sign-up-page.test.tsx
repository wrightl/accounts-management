// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import SignUpPage from "@/app/sign-up/[[...sign-up]]/page";

const signUp = vi.hoisted(() => vi.fn());

vi.mock("@clerk/nextjs", () => ({
  SignUp: (props: { forceRedirectUrl?: string }) => {
    signUp(props);
    return <div>Clerk sign-up</div>;
  },
}));
vi.mock("@/actions/signup-plan", () => ({ saveSignupPlanChoice: vi.fn() }));
const rememberDemoIntent = vi.hoisted(() => vi.fn());
vi.mock("@/actions/demo-intent", () => ({ rememberDemoIntent }));
vi.mock("@/components/brand/auth-frame", () => ({
  AuthFrame: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/signup/plan-picker", () => ({
  SignupPlanPicker: ({ onConfirmed }: { onConfirmed: () => void }) => (
    <button onClick={onConfirmed}>Pick a plan</button>
  ),
}));
const demoCookie = vi.hoisted(() => ({ value: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "alfa_demo_intent" && demoCookie.value ? { name, value: demoCookie.value } : undefined,
  }),
}));
vi.mock("@/lib/billing/catalog", () => ({
  getStripeCatalog: vi.fn().mockResolvedValue(null),
}));

describe("SignUpPage", () => {
  it("sends invitees to the dashboard, not onboarding", async () => {
    render(
      await SignUpPage({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({ __clerk_ticket: "ticket" }),
      }),
    );
    expect(screen.getByText("Clerk sign-up")).toBeTruthy();
    expect(signUp).toHaveBeenCalledWith(
      expect.objectContaining({ forceRedirectUrl: "/dashboard" }),
    );
  });

  it("sends demo sign-ups back to the demo picker and remembers they came for it", async () => {
    signUp.mockClear();
    render(await SignUpPage({ params: Promise.resolve({}), searchParams: Promise.resolve({ demo: "" }) }));
    expect(screen.getByText("Clerk sign-up")).toBeTruthy();
    expect(signUp).toHaveBeenCalledWith(expect.objectContaining({ forceRedirectUrl: "/demo" }));
    // Clerk's later steps lose `?demo`, so onboarding relies on this cookie.
    expect(rememberDemoIntent).toHaveBeenCalled();
  });

  it("keeps Clerk's later steps, which lose ?demo, on the demo sign-up instead of the plan picker", async () => {
    signUp.mockClear();
    demoCookie.value = "1";
    try {
      render(
        await SignUpPage({
          params: Promise.resolve({ "sign-up": ["verify-email-address"] }),
          searchParams: Promise.resolve({}),
        }),
      );
      expect(screen.queryByText("Pick a plan")).toBeNull();
      expect(signUp).toHaveBeenCalledWith(expect.objectContaining({ forceRedirectUrl: "/demo" }));
    } finally {
      demoCookie.value = undefined;
    }
  });

  it("shows the plan picker on a plain /sign-up visit after an abandoned demo sign-up", async () => {
    signUp.mockClear();
    demoCookie.value = "1";
    try {
      render(await SignUpPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
      expect(signUp).not.toHaveBeenCalledWith(expect.objectContaining({ forceRedirectUrl: "/demo" }));
      expect(screen.getByText("Pick a plan")).toBeTruthy();
    } finally {
      demoCookie.value = undefined;
    }
  });

  it("lets a pricing link's ?plan win over a demo cookie left from an abandoned demo sign-up", async () => {
    signUp.mockClear();
    demoCookie.value = "1";
    try {
      render(await SignUpPage({ params: Promise.resolve({}), searchParams: Promise.resolve({ plan: "pro" }) }));
      expect(signUp).not.toHaveBeenCalledWith(expect.objectContaining({ forceRedirectUrl: "/demo" }));
      // The plan flow, not the demo sign-up.
      expect(screen.getByText("Pick a plan")).toBeTruthy();
    } finally {
      demoCookie.value = undefined;
    }
  });

  it("leaves self-serve sign-ups on the provider's onboarding default", async () => {
    signUp.mockClear();
    render(await SignUpPage({ params: Promise.resolve({}), searchParams: Promise.resolve({}) }));
    screen.getByText("Pick a plan").click();
    await screen.findAllByText("Clerk sign-up");
    expect(signUp.mock.calls.at(-1)?.[0].forceRedirectUrl).toBeUndefined();
  });
});
