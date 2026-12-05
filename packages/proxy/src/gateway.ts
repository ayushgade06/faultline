import { ReplayCache, createRealClock } from "@faultline/engine";
import type { TraceEventInput } from "@faultline/engine";
import type { CrumplePolicy, PolicyAction } from "@faultline/crumple";
import { createModelInterceptor } from "./model-interceptor.ts";
import { startProxyServer, GATEWAY_ID } from "./server.ts";
import type { McpEndpoint } from "./server.ts";
import { createMcpUpstream, createToolPipeline } from "./tool-pipeline.ts";

/** Faultline Gateway: protect mode only (Crumple Zone on model + MCP traffic), no faults. */
export async function startGateway(opts: {
  policy: CrumplePolicy;
  port?: number;
  host?: string;
  modelUpstream?: string;
  mcpUpstreams?: Record<string, string>;
  record?: boolean;
  log?: (line: string) => void;
}) {
  const log = opts.log ?? ((l) => process.stderr.write(l + "\n"));
  const clock = createRealClock();
  // policy actions made while serving one request are attached to that request's log line
  let actions: PolicyAction[] = [];
  const emit = (e: TraceEventInput) => { if (e.type === "policy_action") actions.push({ target: e.target, action: e.action, detail: e.detail }); };
  const line = (route: string, t0: number, status: number | string) => {
    log(JSON.stringify({ ts: new Date().toISOString(), route, ms: Math.round(performance.now() - t0), status, policyActions: actions.splice(0) }));
  };
  // ponytail: actions are collected globally, so concurrent requests can mix their actions in the log; key by request if that matters.
  const cache = opts.record ? new ReplayCache() : undefined;
  const model = createModelInterceptor({
    upstream: fetch, upstreamBaseUrl: opts.modelUpstream ?? "https://api.anthropic.com", protect: opts.policy,
    cache, record: opts.record, clock, emit,
  });
  const loggedModel: typeof fetch = async (input, init) => {
    const t0 = performance.now();
    const route = `model ${new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname}`;
    try {
      const res = await model(input, init);
      line(route, t0, res.status);
      return res;
    } catch (e) { line(route, t0, "error"); throw e; }
  };

  const upstreams = await Promise.all(Object.entries(opts.mcpUpstreams ?? {}).map(async ([name, url]) => [name, await createMcpUpstream(url)] as const));
  const mcp: Record<string, McpEndpoint> = {};
  for (const [name, up] of upstreams) {
    const tools = await up.listTools();
    const pipe = createToolPipeline({ invoke: up.invoke, policy: opts.policy, clock, sessionId: `gateway-${name}-${Date.now()}`, tools, emit });
    mcp[name] = {
      tools,
      call: async (tool, args) => {
        const t0 = performance.now();
        const r = await pipe(tool, args);
        line(`mcp ${name} ${tool}`, t0, r.ok ? 200 : r.error?.status ?? r.error?.code ?? "error");
        return r;
      },
    };
  }
  const server = await startProxyServer({ port: opts.port, host: opts.host });
  server.registerTrial(GATEWAY_ID, { modelFetch: loggedModel, mcp });
  return {
    url: server.url,
    cache,
    stats: model.getStats,
    async close() { await server.close(); await Promise.all(upstreams.map(([, u]) => u.close())); },
  };
}
