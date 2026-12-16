/**
 * WebMCP: offers AI agents running in the visitor's browser a few read-only
 * tools over Alfa's public facts, so they can answer questions without
 * scraping the page. Each tool returns the Markdown version of a public page
 * (src/lib/marketing/markdown.ts). Nothing here can sign in, write or reach
 * anyone's books. https://webmachinelearning.github.io/webmcp/
 *
 * It is an inline script, not a React effect, so the tools are registered
 * while the HTML is parsed: agents and checkers look for them when the page
 * loads, and React only hydrates seconds later. The public footer renders it,
 * so it is on every public page.
 */
import { MARKDOWN_ROUTE } from "@/lib/marketing/markdown-negotiation";

export type WebMcpCompetitor = { slug: string; name: string };

/** JSON safe to put inside a <script> element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(new RegExp(String.fromCharCode(0x2028), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(0x2029), "g"), "\\u2029");
}

export function webMcpScript(competitors: readonly WebMcpCompetitor[]): string {
  const slugs = competitors.map((c) => c.slug);
  const compareHelp = `The product to compare with: ${competitors
    .map((c) => `${c.slug} (${c.name})`)
    .join(", ")}.`;

  return `(function () {
  var ROUTE = ${scriptJson(MARKDOWN_ROUTE)};
  var SLUGS = ${scriptJson(slugs)};
  var NO_INPUT = { type: "object", properties: {}, additionalProperties: false };
  function text(t, isError) {
    var r = { content: [{ type: "text", text: t }] };
    if (isError) r.isError = true;
    return r;
  }
  function markdown(path) {
    return fetch(ROUTE + path, { headers: { Accept: "text/markdown" } }).then(function (res) {
      return res.text().then(function (body) {
        return res.ok ? text(body) : text("Could not load " + (path || "/") + " (" + res.status + ").", true);
      });
    });
  }
  var tools = [
    {
      name: "get_alfa_overview",
      description: "What Alfa (UK accounting software by Dot and Dash Consulting Ltd) does, who it is for, its features, prices, limits and FAQs, as Markdown.",
      inputSchema: NO_INPUT,
      annotations: { readOnlyHint: true },
      execute: function () { return markdown(""); }
    },
    {
      name: "get_alfa_pricing",
      description: "Alfa's current plans and prices (ex VAT, per organisation) and what each plan includes, as Markdown.",
      inputSchema: NO_INPUT,
      annotations: { readOnlyHint: true },
      execute: function () { return markdown("/pricing"); }
    },
    {
      name: "compare_alfa",
      description: "How Alfa compares with another UK accounting option, with when to choose each, as Markdown.",
      inputSchema: {
        type: "object",
        properties: {
          competitor: { type: "string", enum: SLUGS, description: ${scriptJson(compareHelp)} }
        },
        required: ["competitor"],
        additionalProperties: false
      },
      annotations: { readOnlyHint: true },
      execute: function (input) {
        var slug = String((input && input.competitor) || "");
        if (SLUGS.indexOf(slug) === -1) {
          return Promise.resolve(text("Unknown competitor. Use one of: " + SLUGS.join(", ") + ".", true));
        }
        return markdown("/compare/" + slug);
      }
    },
    {
      name: "get_alfa_contact_details",
      description: "How to contact the company behind Alfa: support email, postal address and Companies House number, as Markdown.",
      inputSchema: NO_INPUT,
      annotations: { readOnlyHint: true },
      execute: function () { return markdown("/contact"); }
    }
  ];
  function register() {
    if (window.__alfaWebMcp) return true;
    var mc = navigator.modelContext;
    if (!mc) return false;
    if (typeof mc.registerTool === "function") {
      for (var i = 0; i < tools.length; i++) {
        try { mc.registerTool(tools[i]); } catch (e) { /* already registered */ }
      }
    } else if (typeof mc.provideContext === "function") {
      try { mc.provideContext({ tools: tools }); } catch (e) { return false; }
    } else {
      return false;
    }
    window.__alfaWebMcp = true;
    return true;
  }
  if (!register()) {
    document.addEventListener("DOMContentLoaded", register);
    window.addEventListener("load", register);
  }
})();`;
}
