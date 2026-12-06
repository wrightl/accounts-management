import { calendarForToken } from "@/lib/calendar/feeds";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A person's tax and filing deadlines as an iCalendar file, for Google,
 * Outlook or Apple Calendar to subscribe to. The link itself is the key: no
 * sign-in, since calendar apps can't sign in.
 */
export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const ics = await calendarForToken(token.replace(/\.ics$/, ""));
  if (!ics) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(ics, {
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="alfa-deadlines.ics"',
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
