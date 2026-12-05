import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDef, ToolResult } from "@faultline/engine";

export interface McpEndpoint {
  tools: ToolDef[];
  call: (tool: string, args: Record<string, unknown>) => Promise<ToolResult>;
}
export interface TrialCtx {
  modelFetch: typeof fetch;
  mcp: Record<string, McpEndpoint>;
}
/** routes without a /t/:trialId prefix resolve to this context (gateway form) */
export const GATEWAY_ID = "gateway";

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/** MCP CallToolResult text: raw text the agent should see, or the error JSON */
export function toCallToolResult(r: ToolResult) {
  const text = r.ok ? r.rawText ?? JSON.stringify(r.content ?? null) : JSON.stringify(r.error ?? { code: "error", message: "tool failed" });
  return { content: [{ type: "text" as const, text }], isError: !r.ok };
}

async function handleMcp(ep: McpEndpoint, name: string, req: IncomingMessage, res: ServerResponse) {
  // stateless: a fresh Server + transport per request
  const server = new Server({ name: `faultline-${name}`, version: "0.1.0" }, { capabilities: { tools: {} } });
  // ponytail: outputSchema is not advertised (the SDK client would then demand structuredContent); inputSchema is passed through unchanged.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: ep.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as { type: "object" } })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (r) =>
    toCallToolResult(await ep.call(r.params.name, (r.params.arguments ?? {}) as Record<string, unknown>)),
  );
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

const STRIP_RES = new Set(["content-length", "content-encoding", "transfer-encoding", "connection", "keep-alive"]);

async function handleModel(ctx: TrialCtx, rest: string, req: IncomingMessage, res: ServerResponse) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || ["host", "connection", "content-length", "transfer-encoding"].includes(k)) continue;
    headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  }
  const method = req.method ?? "GET";
  let upstream: Response;
  try {
    upstream = await ctx.modelFetch(new Request("http://faultline.invalid" + rest, { method, headers, body: method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks) }));
  } catch (e) {
    return json(res, 502, { type: "error", error: { type: "api_error", message: `Faultline proxy: ${(e as Error).message}` } });
  }
  const out: Record<string, string> = {};
  upstream.headers.forEach((v, k) => { if (!STRIP_RES.has(k)) out[k] = v; });
  res.writeHead(upstream.status, out);
  if (!upstream.body) return res.end();
  const reader = upstream.body.getReader();
  res.on("close", () => void reader.cancel().catch(() => {}));
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) await new Promise((r) => res.once("drain", r));
    }
  } catch { /* upstream aborted mid-stream: end what the client already received */ }
  res.end();
}

export async function startProxyServer(opts: { port?: number; host?: string } = {}) {
  const host = opts.host ?? "127.0.0.1";
  const trials = new Map<string, TrialCtx>();
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const m = /^\/t\/([^/]+)(\/.*)$/.exec(u.pathname);
    const id = m ? decodeURIComponent(m[1]!) : GATEWAY_ID;
    const path = m ? m[2]! : u.pathname;
    const ctx = trials.get(id);
    if (!ctx) return json(res, 404, { error: { type: "not_found", message: m ? `unknown trial ${id}` : "no gateway context registered" } });
    const mcp = /^\/mcp\/([^/]+)\/?$/.exec(path);
    const run = mcp
      ? ctx.mcp[mcp[1]!]
        ? handleMcp(ctx.mcp[mcp[1]!]!, mcp[1]!, req, res)
        : json(res, 404, { error: { type: "not_found", message: `unknown mcp server ${mcp[1]}` } })
      : path.startsWith("/v1/")
        ? handleModel(ctx, path + u.search, req, res)
        : json(res, 404, { error: { type: "not_found", message: `no route ${path}` } });
    Promise.resolve(run).catch((e) => {
      if (!res.headersSent) json(res, 500, { error: { type: "internal", message: String(e?.message ?? e) } });
      else res.end();
    });
  });
  await new Promise<void>((r) => server.listen(opts.port ?? 0, host, r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://${host}:${port}`,
    registerTrial(trialId: string, ctx: TrialCtx) { trials.set(trialId, ctx); },
    unregisterTrial(trialId: string) { trials.delete(trialId); },
    close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
}
export type ProxyServer = Awaited<ReturnType<typeof startProxyServer>>;
