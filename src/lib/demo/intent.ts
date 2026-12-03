/**
 * Marks someone who came to sign up to explore a demo business. Clerk's
 * later sign-up steps (email code, Google callback) and signing in instead
 * all lose the `?demo` in the address, so the choice is kept here and
 * onboarding sends them back to the demo picker.
 */
export const DEMO_INTENT_COOKIE = "alfa_demo_intent";

/** Long enough to finish signing up, including checking email for a code. */
export const DEMO_INTENT_COOKIE_MAX_AGE = 60 * 60 * 24; // 24h
