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
  // Session-scoped model state (step budget, token budget). A long-lived gateway must not share one
  // step counter across every conversation, so state is keyed by the optional `x-faultline-session`
  // header; without it each request is its own session (budgets then only bound a single call).
  // ponytail: Map with FIFO eviction at 1000 sessions; move to Redis for multi-instance gateways.
  const sessions = new Map<string, ReturnType<typeof createModelInterceptor>>();
  const retired = { requests: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0 };
  const retire = (m: ReturnType<typeof createModelInterceptor>) => { const st = m.getStats(); for (const k of Object.keys(retired) as (keyof typeof retired)[]) retired[k] += st[k]; };
  const stats = () => {
    const t = { ...retired };
    for (const m of sessions.values()) { const st = m.getStats(); for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] += st[k]; }
    return t;
  };
  const newInterceptor = () => createModelInterceptor({
    upstream: fetch, upstreamBaseUrl: opts.modelUpstream ?? "https://api.anthropic.com", protect: opts.policy,
    cache, record: opts.record, clock, emit,
  });
  const model: typeof fetch = (input, init) => {
    const sid = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("x-faultline-session");
    if (!sid) { const m = newInterceptor(); return m(input, init).finally(() => retire(m)); }
    let m = sessions.get(sid);
    if (!m) {
      if (sessions.size >= 1000) { const k = sessions.keys().next().value!; retire(sessions.get(k)!); sessions.delete(k); }
      sessions.set(sid, (m = newInterceptor()));
    }
    return m(input, init);
  };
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
    // ponytail: tool-side state (circuit breaker, idempotency keys, loop breaker) is process-wide per upstream. That is
    // intended for the breaker and idempotency (they protect the shared upstream); the loop breaker therefore counts
    // identical calls across conversations — disable it in gateway policies if agents legitimately repeat calls.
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
    stats,
    async close() { await server.close(); await Promise.all(upstreams.map(([, u]) => u.close())); },
  };
}
