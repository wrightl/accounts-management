/**
 * Which requests src/proxy.ts sends to the Markdown versions of public pages.
 * Kept free of the marketing data so the proxy bundle stays small; the
 * Markdown itself is built in src/lib/marketing/markdown.ts.
 */

/** Where the proxy rewrites Markdown requests to. */
export const MARKDOWN_ROUTE = "/api/markdown";

const MARKDOWN_PATHS = /^\/(?:|pricing|about|contact|compare|use-cases|compare\/[a-z0-9-]+|use-cases\/[a-z0-9-]+)\/?$/;

/** Public pages with a Markdown version. */
export function hasMarkdownVersion(path: string): boolean {
  return MARKDOWN_PATHS.test(path);
}

/**
 * Whether the Accept header asks for Markdown at least as much as HTML.
 * Browsers never list text/markdown, so they always get HTML.
 */
export function prefersMarkdown(accept: string | null): boolean {
  if (!accept) return false;
  let markdown = 0;
  let html = 0;
  for (const part of accept.split(",")) {
    const [type, ...params] = part.trim().toLowerCase().split(";");
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const q = qParam ? Number.parseFloat(qParam.slice(2)) : 1;
    const weight = Number.isFinite(q) ? q : 0;
    if (type.trim() === "text/markdown") markdown = Math.max(markdown, weight);
    if (type.trim() === "text/html") html = Math.max(html, weight);
  }
  return markdown > 0 && markdown >= html;
}
