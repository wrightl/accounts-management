import { renderRobotsTxt } from "@/lib/marketing/robots";

/**
 * Built once per deployment, like the robots.ts it replaces: VERCEL_ENV is set
 * at build time, so preview deployments still get Disallow: /.
 */
export function GET() {
  return new Response(renderRobotsTxt(), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
