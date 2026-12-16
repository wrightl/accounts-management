import { describe, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { webMcpScript } from "@/lib/marketing/webmcp-script";

const COMPETITORS = [
  { slug: "xero", name: "Xero" },
  { slug: "freeagent", name: "FreeAgent" },
];

type Tool = { name: string; execute: (input?: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> };

function run(modelContext: unknown) {
  const listeners: Record<string, (() => void)[]> = {};
  const on = (event: string, fn: () => void) => (listeners[event] ??= []).push(fn);
  const fetch = vi.fn(async (url: string) => new Response(`# from ${url}`, { status: 200 }));
  const window: Record<string, unknown> = { addEventListener: on };
  const navigator: Record<string, unknown> = { modelContext };
  runInNewContext(webMcpScript(COMPETITORS), {
    window,
    navigator,
    document: { addEventListener: on },
    fetch,
    String,
    Promise,
  });
  const fire = (event: string) => listeners[event]?.forEach((fn) => fn());
  return { window, navigator, fetch, fire };
}

describe("WebMCP script", () => {
  it("registers every tool while the page is parsed, before load", () => {
    const tools: Tool[] = [];
    run({ registerTool: (t: Tool) => tools.push(t) });
    expect(tools.map((t) => t.name)).toEqual([
      "get_alfa_overview",
      "get_alfa_pricing",
      "compare_alfa",
      "get_alfa_contact_details",
    ]);
  });

  it("answers from the Markdown version of the page", async () => {
    const tools: Tool[] = [];
    const { fetch } = run({ registerTool: (t: Tool) => tools.push(t) });
    const compare = tools.find((t) => t.name === "compare_alfa")!;
    const result = await compare.execute({ competitor: "xero" });
    expect(fetch).toHaveBeenCalledWith("/api/markdown/compare/xero", { headers: { Accept: "text/markdown" } });
    expect(result.content[0].text).toBe("# from /api/markdown/compare/xero");
  });

  it("refuses a competitor it doesn't know without fetching", async () => {
    const tools: Tool[] = [];
    const { fetch } = run({ registerTool: (t: Tool) => tools.push(t) });
    const result = await tools.find((t) => t.name === "compare_alfa")!.execute({ competitor: "../../dashboard" });
    expect(result.isError).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses provideContext where registerTool is missing", () => {
    const provideContext = vi.fn();
    run({ provideContext });
    expect(provideContext).toHaveBeenCalledTimes(1);
    expect(provideContext.mock.calls[0][0].tools).toHaveLength(4);
  });

  it("registers once modelContext appears later, and only once", () => {
    const tools: Tool[] = [];
    const page = run(undefined);
    page.navigator.modelContext = { registerTool: (t: Tool) => tools.push(t) };
    page.fire("DOMContentLoaded");
    page.fire("load");
    expect(tools).toHaveLength(4);
  });

  it("can't be broken out of its script element by the data it carries", () => {
    const script = webMcpScript([{ slug: "x", name: "</script><script>alert(1)</script>" }]);
    expect(script).not.toContain("</script>");
  });
});
