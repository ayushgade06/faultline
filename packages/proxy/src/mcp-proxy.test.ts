import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createFakeClock, createFaultInjector, createTraceRecorder, ev } from "@faultline/engine";
import type { Schedule, ToolDef, ToolResult, WorldInstance } from "@faultline/engine";
import { BASELINE_POLICY } from "@faultline/crumple";
import type { CrumplePolicy } from "@faultline/crumple";
import { createMcpUpstream, createToolPipeline, recordingInvoke, startProxyServer, startGateway } from "./index.ts";
import { startFakeAnthropic, MESSAGE } from "./fake-anthropic.test-util.ts";

const TOOLS: ToolDef[] = [
  {
    name: "get_order", description: "Look up an order", sideEffect: false,
    inputSchema: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"], additionalProperties: false },
    outputSchema: { type: "object", properties: { id: { type: "string" }, total: { type: "number" } }, required: ["id", "total"] },
  },
  {
    name: "create_refund", description: "Refund an order", sideEffect: true,
    inputSchema: { type: "object", properties: { order_id: { type: "string" }, amount: { type: "number" }, idempotency_key: { type: "string" } }, required: ["order_id", "amount"] },
  },
];

/** tiny in-memory world: orders + a refund ledger that dedupes on idempotency_key */
function makeWorld() {
  const ledger: { order_id: string; amount: number }[] = [];
  const keys = new Map<string, ToolResult>();
  const world: WorldInstance<typeof ledger> = {
    tools: TOOLS,
    snapshot: () => structuredClone(ledger),
    call(tool, args) {
      if (tool === "get_order") return args.order_id === "A-1" ? { ok: true, content: { id: "A-1", total: 42 } } : { ok: false, error: { status: 404, code: "not_found", message: "no such order" } };
      if (tool === "create_refund") {
        const key = args.idempotency_key as string | undefined;
        if (key && keys.has(key)) return keys.get(key)!;
        ledger.push({ order_id: String(args.order_id), amount: Number(args.amount) });
        const r: ToolResult = { ok: true, content: { refund_id: `R-${ledger.length}` } };
        if (key) keys.set(key, r);
        return r;
      }
      return { ok: false, error: { code: "unknown_tool", message: tool } };
    },
  };
  return { world, ledger };
}

const protectPolicy = (): CrumplePolicy => {
  const p = structuredClone(BASELINE_POLICY);
  const t = p.tools["*"];
  t.retry = { enabled: true, maxAttempts: 3, baseDelayMs: 100, honorRetryAfter: true, retryOn: ["429", "5xx", "timeout"] };
  t.idempotency = { enabled: true, keyArg: "idempotency_key" };
  p.model.retry = { ...t.retry };
  return p;
};

let proxy: Awaited<ReturnType<typeof startProxyServer>>;
beforeAll(async () => { proxy = await startProxyServer(); });
afterAll(async () => { await proxy.close(); });

let n = 0;
async function setup(schedule: Schedule, policy: CrumplePolicy) {
  const { world, ledger } = makeWorld();
  const clock = createFakeClock();
  const rec = createTraceRecorder(clock);
  const sink: { tool: string; args: Record<string, unknown>; result: ToolResult }[] = [];
  const invoke = recordingInvoke(createFaultInjector(schedule, { clock, emit: rec.emit }).wrapWorld(world), sink);
  const call = createToolPipeline({ invoke, policy, clock, sessionId: "s1", tools: world.tools, emit: rec.emit });
  const id = `M${++n}`;
  proxy.registerTrial(id, { modelFetch: fetch, mcp: { shop: { tools: world.tools, call } } });
  const client = new Client({ name: "test-agent", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${proxy.url}/t/${id}/mcp/shop`)));
  return { client, ledger, rec, sink, url: `${proxy.url}/t/${id}/mcp/shop` };
}
const text = (r: any) => r.content[0].text as string;

describe("MCP proxy (SDK Client -> proxy -> in-memory world)", () => {
  it("tools/list returns the raw JSON schemas unchanged", async () => {
    const { client } = await setup([], BASELINE_POLICY);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["get_order", "create_refund"]);
    for (const t of tools) {
      const src = TOOLS.find((d) => d.name === t.name)!;
      expect(t.inputSchema).toEqual(src.inputSchema);
      expect(t.description).toBe(src.description);
    }
  });

  it("tools/call returns the result as text content, isError false", async () => {
    const { client, rec } = await setup([], BASELINE_POLICY);
    const r = await client.callTool({ name: "get_order", arguments: { order_id: "A-1" } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r))).toEqual({ id: "A-1", total: 42 });
    expect(rec.events.map((e) => e.type)).toEqual(["tool_call", "tool_result"]);
  });

  it("maps tool failures to isError with the error JSON; unknown tools too", async () => {
    const { client } = await setup([], BASELINE_POLICY);
    const miss = await client.callTool({ name: "get_order", arguments: { order_id: "nope" } });
    expect(miss.isError).toBe(true);
    expect(JSON.parse(text(miss))).toMatchObject({ status: 404, code: "not_found" });
    const unk = await client.callTool({ name: "bogus", arguments: {} });
    expect(unk.isError).toBe(true);
    expect(JSON.parse(text(unk))).toMatchObject({ code: "unknown_tool" });
  });

  it("malformed_output fault: the agent receives the truncated raw text", async () => {
    const { client } = await setup([ev("get_order", 1, "malformed_output")], BASELINE_POLICY);
    const r = await client.callTool({ name: "get_order", arguments: { order_id: "A-1" } });
    expect(r.isError).toBeFalsy();
    expect(() => JSON.parse(text(r))).toThrow();
  });

  it("commit_then_error without protection: agent retry double-refunds (ledger has 2 writes)", async () => {
    const { client, ledger } = await setup([ev("create_refund", 1, "commit_then_error")], BASELINE_POLICY);
    const args = { order_id: "A-1", amount: 42 };
    const first = await client.callTool({ name: "create_refund", arguments: args });
    expect(first.isError).toBe(true);
    await client.callTool({ name: "create_refund", arguments: args });
    expect(ledger).toHaveLength(2);
  });

  it("commit_then_error + protect (retry + idempotency): exactly one ledger write, agent sees success", async () => {
    const { client, ledger, rec, sink } = await setup([ev("create_refund", 1, "commit_then_error")], protectPolicy());
    const r = await client.callTool({ name: "create_refund", arguments: { order_id: "A-1", amount: 42 } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r))).toEqual({ refund_id: "R-1" });
    expect(ledger).toHaveLength(1);
    expect(sink).toHaveLength(2); // two attempts reached the fault layer
    expect(sink[0]!.args.idempotency_key).toBe(sink[1]!.args.idempotency_key);
    const actions = rec.events.filter((e) => e.type === "policy_action").map((e: any) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["idempotency_key", "retry"]));
    expect(rec.events.some((e) => e.type === "fault_injected" && e.fault === "commit_then_error")).toBe(true);
  });

  it("createMcpUpstream chains: error JSON restores status/code so Crumple can classify upstream errors", async () => {
    const { url } = await setup([ev("get_order", 1, "rate_limit", { retryAfterS: 4 })], BASELINE_POLICY);
    const up = await createMcpUpstream(url);
    expect((await up.listTools()).map((t) => t.name)).toEqual(["get_order", "create_refund"]);
    const limited = await up.invoke("get_order", { order_id: "A-1" });
    expect(limited).toMatchObject({ ok: false, error: { status: 429, code: "rate_limited", retryAfterS: 4 } });
    const ok = await up.invoke("get_order", { order_id: "A-1" });
    expect(ok).toMatchObject({ ok: true, content: { id: "A-1", total: 42 } });
    await up.close();
  });

  it("unknown MCP server name -> 404", async () => {
    const { url } = await setup([], BASELINE_POLICY);
    expect((await fetch(url.replace("/shop", "/other"), { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("stdio bridge exposes the HTTP endpoint over stdio", async () => {
    const { url } = await setup([], BASELINE_POLICY);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--input-type=module", "-e", `import { runStdioBridge } from ${JSON.stringify(new URL("./stdio-bridge.ts", import.meta.url).href)}; await runStdioBridge({ url: ${JSON.stringify(url)} });`],
    });
    const client = new Client({ name: "stdio-agent", version: "0" });
    await client.connect(transport);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["get_order", "create_refund"]);
    const r = await client.callTool({ name: "get_order", arguments: { order_id: "A-1" } });
    expect(JSON.parse(text(r))).toEqual({ id: "A-1", total: 42 });
    await client.close();
  });
});

describe("gateway", () => {
  it("protects model + MCP traffic, logs one JSON line per request, injects no faults", async () => {
    const fake = await startFakeAnthropic();
    const { url } = await setup([ev("create_refund", 1, "commit_then_error")], BASELINE_POLICY); // flaky upstream, no protection of its own
    const lines: any[] = [];
    const gw = await startGateway({ policy: protectPolicy(), modelUpstream: fake.url, mcpUpstreams: { shop: url }, log: (l) => lines.push(JSON.parse(l)) });
    fake.failures.push({ status: 429, retryAfter: "1" });

    const m = await fetch(`${gw.url}/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "k", "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 8, messages: [{ role: "user", content: "hi" }] }) });
    expect(await m.json()).toEqual(MESSAGE);

    const client = new Client({ name: "agent", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${gw.url}/mcp/shop`)));
    const r = await client.callTool({ name: "create_refund", arguments: { order_id: "A-1", amount: 5 } });
    expect(r.isError).toBeFalsy(); // gateway retried the upstream 500 with an idempotency key

    expect(lines.map((l) => l.route)).toEqual(["model /v1/messages", "mcp shop create_refund"]);
    expect(lines[0]).toMatchObject({ status: 200 });
    expect(lines[0].policyActions.map((a: any) => a.action)).toContain("retry_after_wait");
    expect(lines[1].policyActions.map((a: any) => a.action)).toEqual(expect.arrayContaining(["idempotency_key", "retry"]));
    expect(typeof lines[0].ms).toBe("number");
    await client.close();
    await gw.close();
    await fake.close();
  });
});
