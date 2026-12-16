import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import {
  MARKDOWN_ROUTE,
  hasMarkdownVersion,
  prefersMarkdown,
} from "@/lib/marketing/markdown-negotiation";

// Next.js 16 renamed the network-boundary file from `middleware.ts` to
// `proxy.ts`. Clerk still needs this helper for the session handshake.
// Auth itself is enforced on each page, layout, route handler, and server
// action — not via createRouteMatcher (deprecated).
//
// It also passes the request's path on as `x-alfa-path`, which layouts and
// server code can't otherwise see, so a support view can write each page it
// opens to the company's audit log (src/lib/support/access.ts). Any
// `x-alfa-path` the browser sent is replaced.
//
// Public pages that have a Markdown version are content-negotiated: a request
// that asks for `Accept: text/markdown` is rewritten to the Markdown route.
// On Vercel this runs before the cache, so the two versions never mix; the
// Markdown answer also says `Vary: Accept` (Next sets its own Vary on pages).
export default clerkMiddleware((_auth, req) => {
  const headers = new Headers(req.headers);
  const path = req.nextUrl.pathname;
  headers.set("x-alfa-path", path);

  if ((req.method === "GET" || req.method === "HEAD") && hasMarkdownVersion(path)) {
    const response = prefersMarkdown(req.headers.get("accept"))
      ? NextResponse.rewrite(
          new URL(`${MARKDOWN_ROUTE}${path === "/" ? "" : path.replace(/\/+$/, "")}`, req.url),
          { request: { headers } },
        )
      : NextResponse.next({ request: { headers } });
    response.headers.append("Vary", "Accept");
    return response;
  }

  return NextResponse.next({ request: { headers } });
});

export const config = {
  matcher: [
    // Skip Next.js internals and static files unless referenced in search params.
    // Skip /api/mcp: assistants send an OAuth bearer token that the route
    // checks itself, never a Clerk session, so running Clerk here only adds
    // a second billed invocation to every assistant call.
    "/((?!_next|api/mcp|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for other API routes.
    "/(api(?!/mcp)|trpc)(.*)",
  ],
};
