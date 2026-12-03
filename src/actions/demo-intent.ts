"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DEMO_INTENT_COOKIE, DEMO_INTENT_COOKIE_MAX_AGE } from "@/lib/demo/intent";

/**
 * Remember that this person came to explore a demo, so onboarding sends them
 * to the demo picker once Clerk has signed them up or in. Called signed out,
 * from the sign-up page.
 */
export async function rememberDemoIntent(): Promise<void> {
  (await cookies()).set(DEMO_INTENT_COOKIE, "1", {
    path: "/",
    maxAge: DEMO_INTENT_COOKIE_MAX_AGE,
    sameSite: "lax",
    httpOnly: true,
  });
}

/** From the demo picker: set up their own business instead, without being sent back. */
export async function chooseOwnBusiness(): Promise<void> {
  (await cookies()).delete(DEMO_INTENT_COOKIE);
  redirect("/onboarding");
}
