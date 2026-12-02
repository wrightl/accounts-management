"use server";

import { mutate, mutateWide } from "@/lib/mutate";
import { hmrcConnectEnabled, HmrcNotConfiguredError } from "@/lib/hmrc/config";
import { HmrcApiError } from "@/lib/hmrc/client";
import { disconnectHmrc, HmrcNotConnectedError, startHmrcConnect } from "@/lib/hmrc/connections";
import { hmrcClientContext } from "@/lib/hmrc/request-context";
import { syncVatFromHmrc } from "@/lib/hmrc/vat-account";

/**
 * Begin connecting the company to HMRC. Returns the HMRC address to send the
 * admin to; the browser goes there and HMRC sends them back to
 * /api/hmrc/callback.
 */
export async function connectHmrc(): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  return mutateWide("tax:connect", async ({ companyId, localUserId }) => {
    if (!hmrcConnectEnabled()) return { ok: false, error: new HmrcNotConfiguredError().message };
    const url = await startHmrcConnect({ companyId, userId: localUserId });
    return { ok: true, url };
  });
}

/** Forget the company's HMRC tokens. */
export async function disconnectHmrcAction() {
  return mutate(
    "tax:connect",
    async ({ companyId, localUserId }) => {
      const done = await disconnectHmrc({ companyId, userId: localUserId });
      return done ? { ok: true } : { ok: false, error: "This company isn't connected to HMRC." };
    },
    { paths: ["/settings/hmrc"] },
  );
}

/** Fetch the company's VAT periods, and what it owes and has paid, from HMRC now, rather than waiting for the daily check. */
export async function syncVatObligationsAction() {
  return mutate(
    "tax:connect",
    async ({ companyId, localUserId }) => {
      try {
        const result = await syncVatFromHmrc({
          companyId,
          fraud: await hmrcClientContext(localUserId),
          actorUserId: localUserId,
        });
        if (!result.ok) {
          return {
            ok: false,
            error:
              result.reason === "not_vat_registered"
                ? "This company isn't marked VAT registered in Settings."
                : "Add the company's VAT number in Settings first.",
          };
        }
        return { ok: true };
      } catch (e) {
        if (e instanceof HmrcNotConnectedError) return { ok: false, error: e.message };
        if (e instanceof HmrcApiError) return { ok: false, error: `HMRC said: ${e.message}` };
        throw e;
      }
    },
    { paths: ["/settings/hmrc", "/deadlines", "/vat-returns", "/safe-to-pay", "/forecast"] },
  );
}
