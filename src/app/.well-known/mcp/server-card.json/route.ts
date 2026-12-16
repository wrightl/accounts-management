import { NextResponse, type NextRequest } from "next/server";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { MCP_PATH, publicOrigin } from "@/lib/assistant/mcp/oauth";
import { MCP_SERVER_INFO } from "@/lib/assistant/mcp/server-info";
import { MAKER_LEGAL } from "@/lib/product";
import { SUPPORT_EMAIL } from "@/lib/marketing/facts";

export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

/**
 * MCP Server Card: tells an assistant what Alfa's MCP server is and how to
 * connect before it does. Tools depend on the person who signs in and their
 * role, so they are listed as dynamic; the assistant reads them with
 * tools/list once connected.
 */
export function GET(request: NextRequest) {
  const origin = publicOrigin(request.headers, request.nextUrl.origin);
  const endpoint = `${origin}${MCP_PATH}`;
  return NextResponse.json(
    {
      $schema: "https://static.modelcontextprotocol.io/schemas/mcp-server-card/v1.json",
      // Top-level name, version and endpoint for readers of the flat card
      // shape (and the MCP registry's server.json); serverInfo and transport
      // below say the same for readers of the Server Card draft.
      name: MCP_SERVER_INFO.name,
      title: MCP_SERVER_INFO.title,
      version: MCP_SERVER_INFO.version,
      endpoint,
      url: endpoint,
      remotes: [{ type: "streamable-http", url: endpoint }],
      protocolVersion: LATEST_PROTOCOL_VERSION,
      serverInfo: { ...MCP_SERVER_INFO },
      description:
        "Ask about one UK company's books in Alfa: invoices, money owed, expenses, bank payments, cash forecast, VAT, deadlines and what is safe to pay yourself. Read-only by default; where an admin allows it, can make drafts for a person to check. Never sends, pays or approves anything.",
      iconUrl: `${origin}/icon.png`,
      documentationUrl: `${origin}/llms-full.txt`,
      provider: { name: MAKER_LEGAL, url: origin, email: SUPPORT_EMAIL },
      transport: { type: "streamable-http", endpoint },
      capabilities: {
        tools: { listChanged: false },
        prompts: { listChanged: false },
      },
      authentication: {
        required: true,
        schemes: ["oauth2"],
        protectedResourceMetadata: `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`,
      },
      tools: "dynamic",
      prompts: "dynamic",
      resources: [],
    },
    {
      headers: {
        ...CORS,
        "Cache-Control": "public, max-age=3600",
      },
    },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
