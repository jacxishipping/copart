import { NextResponse } from "next/server";
import { ApiAuthError, authenticateApiRequest } from "@/lib/api-auth";
import { apiRateLimiter, rateLimitHeaders } from "@/lib/rate-limit";
import { checkMonthlyQuotaRedis, checkRateLimitRedis } from "@/lib/redis";
import {
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  listMcpToolsPublic,
} from "@/lib/mcp-schema";
import { McpExecutionError, executeMcpTool } from "@/lib/mcp-executor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function mcpCorsHeaders(): Record<string, string> {
  const origin = process.env.API_CORS_ORIGIN?.trim() || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, X-API-Key, Content-Type, Mcp-Session-Id",
    "Access-Control-Max-Age": "86400",
  };
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: mcpCorsHeaders() });
}

/**
 * GET /api/mcp — Discovery metadata & client configuration snippet.
 */
export function GET(req: Request) {
  const origin = new URL(req.url).origin;
  const tools = listMcpToolsPublic();
  return NextResponse.json(
    {
      protocol: "model-context-protocol",
      transport: "streamable-http",
      protocolVersion: MCP_PROTOCOL_VERSION,
      serverInfo: MCP_SERVER_INFO,
      endpoint: `${origin}/api/mcp`,
      authentication: {
        header: "Authorization: Bearer cpk_live_...",
        altHeader: "X-API-Key: cpk_live_...",
        note: "initialize and tools/list are public for discovery; tools/call requires a valid API key.",
      },
      toolCount: tools.length,
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
      mcpClientConfigExample: {
        mcpServers: {
          copart: {
            url: `${origin}/api/mcp`,
            headers: { Authorization: "Bearer cpk_live_YOUR_KEY" },
          },
        },
      },
    },
    { status: 200, headers: mcpCorsHeaders() }
  );
}

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

function rpcResult(
  id: string | number | null,
  result: unknown,
  extraHeaders: Record<string, string> = {}
) {
  return NextResponse.json(
    { jsonrpc: "2.0", id, result },
    { status: 200, headers: { ...mcpCorsHeaders(), ...extraHeaders } }
  );
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  status = 200,
  extraHeaders: Record<string, string> = {}
) {
  return NextResponse.json(
    { jsonrpc: "2.0", id, error: { code, message } },
    { status, headers: { ...mcpCorsHeaders(), ...extraHeaders } }
  );
}

/**
 * POST /api/mcp — Streamable HTTP JSON-RPC 2.0 MCP Server.
 */
export async function POST(req: Request) {
  let body: JsonRpcRequest;
  try {
    body = (await req.json()) as JsonRpcRequest;
  } catch {
    return rpcError(null, -32700, "Parse error: expected JSON-RPC 2.0 body.", 400);
  }

  const id = body.id ?? null;
  const method = body.method ?? "";
  const params = body.params ?? {};

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return new Response(null, { status: 202, headers: mcpCorsHeaders() });
  }

  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: MCP_SERVER_INFO,
    });
  }

  if (method === "ping") {
    return rpcResult(id, { ok: true, time: new Date().toISOString() });
  }

  if (method === "tools/list") {
    return rpcResult(id, { tools: listMcpToolsPublic() });
  }

  if (method === "tools/call") {
    let principal;
    try {
      principal = await authenticateApiRequest(req, "read");
    } catch (e) {
      const msg = e instanceof ApiAuthError ? e.message : "Authentication required.";
      const status = e instanceof ApiAuthError ? e.status : 401;
      return rpcError(id, -32001, msg, status);
    }

    const rlKey = principal.apiKeyId
      ? `key:${principal.apiKeyId}`
      : `session:${principal.userId}`;
    const rl =
      (await checkRateLimitRedis(rlKey, principal.rateLimitPerMin)) ??
      apiRateLimiter.check(rlKey, principal.rateLimitPerMin);
    const rlHeaders = rateLimitHeaders(rl);
    if (!rl.allowed) {
      return rpcError(
        id,
        -32029,
        `Rate limit of ${rl.limit} requests/minute exceeded.`,
        429,
        rlHeaders
      );
    }

    if (principal.apiKeyId && principal.monthlyQuota && principal.monthlyQuota > 0) {
      const q = await checkMonthlyQuotaRedis(principal.apiKeyId, principal.monthlyQuota);
      if (q && !q.allowed) {
        return rpcError(
          id,
          -32029,
          `Monthly quota of ${principal.monthlyQuota} requests reached.`,
          429,
          rlHeaders
        );
      }
    }

    const toolName = typeof params.name === "string" ? params.name : "";
    const toolArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};

    try {
      const data = await executeMcpTool(toolName, toolArgs, principal);
      return rpcResult(
        id,
        {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
          isError: false,
        },
        rlHeaders
      );
    } catch (e) {
      if (e instanceof McpExecutionError) {
        return rpcResult(
          id,
          {
            content: [{ type: "text", text: e.message }],
            isError: true,
          },
          rlHeaders
        );
      }
      return rpcError(
        id,
        -32603,
        e instanceof Error ? e.message : "Tool execution failed.",
        500,
        rlHeaders
      );
    }
  }

  return rpcError(id, -32601, `Method '${method}' not found.`, 400);
}
