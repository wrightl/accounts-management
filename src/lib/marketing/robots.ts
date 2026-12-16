/**
 * The rules behind /robots.txt (src/app/robots.txt/route.ts). Next's
 * MetadataRoute.Robots can't carry a Content-Signal line, so the route writes
 * the file itself from these.
 */
import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/marketing/facts";

/** Public marketing pages: the only places any crawler may go. */
export const PUBLIC_PATHS = [
  "/",
  "/pricing",
  "/about",
  "/contact",
  "/compare",
  "/compare/*",
  "/use-cases",
  "/use-cases/*",
  "/guides",
  "/guides/*",
  "/privacy",
  "/terms",
  "/llms.txt",
  "/llms-full.txt",
];

/**
 * Everything behind sign-in, plus the token links clients use to view
 * invoices and quotes (/i, /q), which must never be crawled or used for
 * training. A crawler follows only the most specific group that names it, so
 * every group carries this whole list.
 */
export const PRIVATE_PATHS = [
  "/dashboard",
  "/platform",
  "/api",
  "/sign-in",
  "/sign-up",
  "/forgot-password",
  "/onboarding",
  "/subscribe",
  "/orders",
  "/quotes",
  "/invoices",
  "/expenses",
  "/clients",
  "/settings",
  "/profile",
  "/transactions",
  "/spending",
  "/reimbursements",
  "/shareholders",
  "/dividends",
  "/users",
  "/audit",
  "/bank",
  "/reports",
  "/year-end",
  "/help",
  "/inbound-email",
  "/recurring-invoices",
  "/credit-notes",
  "/q/",
  "/i/",
];

/**
 * AI search, assistant and training crawlers, named so the welcome is
 * explicit. Search and user-triggered agents (OAI-SearchBot, ChatGPT-User,
 * Claude-SearchBot, Claude-User, Perplexity-User and the like) are what put
 * Alfa into answers; the training crawlers help models know Alfa exists.
 */
export const AI_AGENTS = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-SearchBot",
  "Claude-User",
  "anthropic-ai",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot",
  "Applebot-Extended",
  "Amazonbot",
  "meta-externalagent",
  "MistralAI-User",
  "DuckAssistBot",
  "cohere-ai",
];

/**
 * How crawlers may use what they fetch (https://contentsignals.org): show it in
 * search, use it to answer people, and learn from it, so models know Alfa
 * exists. Written into every User-agent group, because a crawler reads only
 * the group that names it most specifically.
 */
export const CONTENT_SIGNAL = "search=yes, ai-input=yes, ai-train=yes";

export function robots(): MetadataRoute.Robots {
  // Preview (alfa.preview…) and other non-production deployments stay out of search.
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production") {
    return { rules: [{ userAgent: "*", disallow: "/" }] };
  }

  return {
    rules: [
      { userAgent: "*", allow: PUBLIC_PATHS, disallow: PRIVATE_PATHS },
      { userAgent: AI_AGENTS, allow: PUBLIC_PATHS, disallow: PRIVATE_PATHS },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}

/** robots.txt as text, with the Content-Signal line in each group that lets crawlers in. */
export function renderRobotsTxt(): string {
  const { rules, sitemap } = robots();
  const groups = [rules].flat().map((group) => {
    const agents = [group.userAgent ?? "*"].flat();
    const allow = [group.allow ?? []].flat();
    const disallow = [group.disallow ?? []].flat();
    const lines = [
      ...agents.map((a) => `User-agent: ${a}`),
      ...(allow.length ? [`Content-Signal: ${CONTENT_SIGNAL}`] : []),
      ...allow.map((p) => `Allow: ${p}`),
      ...disallow.map((p) => `Disallow: ${p}`),
    ];
    return lines.join("\n");
  });
  const sitemaps = [sitemap ?? []].flat().map((s) => `Sitemap: ${s}`);
  return `${[...groups, ...(sitemaps.length ? [sitemaps.join("\n")] : [])].join("\n\n")}\n`;
}
