import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({ set: vi.fn(), delete: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => jar }));

import { saveSignupPlanChoice } from "@/actions/signup-plan";
import { DEMO_INTENT_COOKIE } from "@/lib/demo/intent";
import { SIGNUP_PLAN_COOKIE } from "@/lib/signup-plan";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  jar.set.mockClear();
  jar.delete.mockClear();
});

describe("saveSignupPlanChoice", () => {
  it("forgets an abandoned demo sign-up, so onboarding doesn't send them to the demo picker", async () => {
    const result = await saveSignupPlanChoice(form({ plan: "essentials", interval: "month" }));

    expect(result).toEqual({ ok: true, id: "essentials" });
    expect(jar.set).toHaveBeenCalledWith(SIGNUP_PLAN_COOKIE, expect.any(String), expect.any(Object));
    expect(jar.delete).toHaveBeenCalledWith(DEMO_INTENT_COOKIE);
  });

  it("keeps the demo cookie when no valid plan was chosen", async () => {
    const result = await saveSignupPlanChoice(form({ plan: "pro" }));

    expect(result.ok).toBe(false);
    expect(jar.delete).not.toHaveBeenCalled();
  });
});
