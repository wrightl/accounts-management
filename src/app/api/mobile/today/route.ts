import { NextResponse, type NextRequest } from "next/server";
import { requireMobileAuth } from "@/lib/mobile-auth";
import { mobileError, mobileServerError } from "@/lib/mobile/respond";
import { can } from "@/lib/roles";
import { getTodayList, snoozeTodayItem } from "@/lib/today/queries";
import { TODAY_KEY_PATTERN } from "@/lib/today/rank";
import { ensureLocalUser } from "@/lib/users";

/** The Today list, as on the web Overview. The first item answers "What should I do next?". */
export async function GET() {
  try {
    const authz = await requireMobileAuth("accounts:read");
    if (!authz.ok) return authz.response;
    const { user } = authz;
    const localUserId = await ensureLocalUser(user);
    const list = await getTodayList(user.companyId, localUserId, (p) => can(user.role, p));
    return NextResponse.json({
      success: true,
      data: {
        items: list.items.map((item) => ({
          key: item.key,
          kind: item.kind,
          title: item.title,
          detail: item.detail ?? null,
          // One sentence on why it matters now, for "What should I do next?".
          why: item.why,
          actionLabel: item.actionLabel,
          // The web page where it's done, for screens the app doesn't have yet.
          href: item.href,
          dueInDays: item.dueInDays,
        })),
        nextDeadline: list.nextDeadline,
      },
    });
  } catch (error) {
    return mobileServerError("Today list error", error);
  }
}

/** "Not now": hide one item for this person until tomorrow. Body: `{ "key": "bank" }`. */
export async function POST(request: NextRequest) {
  try {
    const authz = await requireMobileAuth("accounts:read");
    if (!authz.ok) return authz.response;
    const { user } = authz;
    const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
    const key = body?.key;
    if (typeof key !== "string" || !TODAY_KEY_PATTERN.test(key)) {
      return mobileError("We don't know that item.", 400);
    }
    const localUserId = await ensureLocalUser(user);
    await snoozeTodayItem(user.companyId, localUserId, key);
    return NextResponse.json({ success: true });
  } catch (error) {
    return mobileServerError("Today snooze error", error);
  }
}
