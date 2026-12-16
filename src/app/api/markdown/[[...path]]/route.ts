import type { NextRequest } from "next/server";
import { pageMarkdown } from "@/lib/marketing/markdown";
import { marketingPriceLabels } from "@/lib/marketing/prices";

// Prices come from Stripe, which is cached for an hour.
export const revalidate = 3600;

/**
 * Markdown versions of the public pages. Reached through src/proxy.ts when a
 * request to the page itself asks for `Accept: text/markdown`.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> },
) {
  const { path } = await params;
  const markdown = pageMarkdown(`/${(path ?? []).join("/")}`, await marketingPriceLabels());
  if (markdown === null) {
    return new Response("Not found\n", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(markdown, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      Vary: "Accept",
    },
  });
}
