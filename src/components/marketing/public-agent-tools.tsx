"use client";

import { useEffect } from "react";
import { MARKDOWN_ROUTE } from "@/lib/marketing/markdown-negotiation";

/**
 * WebMCP: offers AI agents running in the visitor's browser a few read-only
 * tools over Alfa's public facts, so they can answer questions without
 * scraping the page. Each tool returns the Markdown version of a public page.
 * Nothing here can sign in, write or reach anyone's books.
 *
 * https://webmachinelearning.github.io/webmcp/
 */

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

type WebMcpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean };
  execute: (input: Record<string, unknown>) => Promise<ToolResult>;
};

type ModelContext = {
  registerTool: (tool: WebMcpTool) => { unregister?: () => void } | void;
  unregisterTool?: (name: string) => void;
};

async function markdown(path: string): Promise<ToolResult> {
  const response = await fetch(`${MARKDOWN_ROUTE}${path}`, {
    headers: { Accept: "text/markdown" },
  });
  if (!response.ok) {
    return { content: [{ type: "text", text: `Could not load ${path || "/"} (${response.status}).` }], isError: true };
  }
  return { content: [{ type: "text", text: await response.text() }] };
}

const NO_INPUT = { type: "object", properties: {}, additionalProperties: false };

export function PublicAgentTools({
  competitors,
}: {
  competitors: readonly { slug: string; name: string }[];
}) {
  useEffect(() => {
    const modelContext = (navigator as Navigator & { modelContext?: ModelContext }).modelContext;
    if (!modelContext?.registerTool) return;

    const tools: WebMcpTool[] = [
      {
        name: "get_alfa_overview",
        description:
          "What Alfa (UK accounting software by Dot and Dash Consulting Ltd) does, who it is for, its features, prices, limits and FAQs, as Markdown.",
        inputSchema: NO_INPUT,
        annotations: { readOnlyHint: true },
        execute: () => markdown(""),
      },
      {
        name: "get_alfa_pricing",
        description: "Alfa's current plans and prices (ex VAT, per organisation) and what each plan includes, as Markdown.",
        inputSchema: NO_INPUT,
        annotations: { readOnlyHint: true },
        execute: () => markdown("/pricing"),
      },
      {
        name: "compare_alfa",
        description:
          "How Alfa compares with another UK accounting option, with when to choose each, as Markdown.",
        inputSchema: {
          type: "object",
          properties: {
            competitor: {
              type: "string",
              enum: competitors.map((c) => c.slug),
              description: `The product to compare with: ${competitors.map((c) => `${c.slug} (${c.name})`).join(", ")}.`,
            },
          },
          required: ["competitor"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: async (input) => {
          const slug = String(input.competitor ?? "");
          if (!competitors.some((c) => c.slug === slug)) {
            return {
              content: [{ type: "text", text: `Unknown competitor. Use one of: ${competitors.map((c) => c.slug).join(", ")}.` }],
              isError: true,
            };
          }
          return markdown(`/compare/${slug}`);
        },
      },
      {
        name: "get_alfa_contact_details",
        description:
          "How to contact the company behind Alfa: support email, postal address and Companies House number, as Markdown.",
        inputSchema: NO_INPUT,
        annotations: { readOnlyHint: true },
        execute: () => markdown("/contact"),
      },
    ];

    const cleanups: (() => void)[] = [];
    for (const tool of tools) {
      try {
        const registration = modelContext.registerTool(tool);
        cleanups.push(() => {
          if (registration && typeof registration.unregister === "function") registration.unregister();
          else modelContext.unregisterTool?.(tool.name);
        });
      } catch {
        // Already registered (another public page component) or the browser refused it.
      }
    }
    return () => {
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch {
          // The agent may already have dropped the tool.
        }
      }
    };
  }, [competitors]);

  return null;
}
