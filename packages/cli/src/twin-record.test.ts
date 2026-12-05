import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startProxyServer } from "@faultline/proxy";
import { WORLDS } from "@faultline/worlds";
import type { ToolDef } from "@faultline/engine";
import { parseConfig } from "./config.ts";
import { run } from "./index.ts";
import { buildWorld } from "./world.ts";
import { bufferCtx, tmpProject } from "./fixtures/harness.ts";
import { startFakeModel } from "./fixtures/fake-model.ts";
import { writeFileSync } from "node:fs";

// A real MCP server over HTTP (RefundDesk's tools served by the proxy package) stands in for "your live MCP server".
let proxy: Awaited<ReturnType<typeof startProxyServer>>;
let mcpUrl: string;
beforeAll(async () => {
  proxy = await startProxyServer({ port: 0 });
  const w = WORLDS.refunddesk!;
  const inst = w.create(11);
  proxy.registerTrial("live", { modelFetch: fetch, mcp: { shop: { tools: w.tools, call: async (t, a) => inst.call(t, a) } } });
  mcpUrl = `${proxy.url}/t/live/mcp/shop`;
});
afterAll(() => proxy.close());

describe("record -> twin build -> BYO world", () => {
  const dir = tmpProject();
  const exec = (args: string[]) => { const ctx = bufferCtx(dir); return run(["node", "faultline", "-C", dir, ...args], ctx).then((code) => ({ code, out: ctx.stdout.join("\n"), err: ctx.stderr.join("\n") })); };

  it("record --explore writes recordings and the tool list (write verbs inferred as side effects)", async () => {
    const r = await exec(["record", "--mcp", `shop=${mcpUrl}`, "--explore", "6"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/recorded \d+ tool calls/);
    const recs = readFileSync(join(dir, ".faultline/recordings/shop.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(recs.length).toBe(6 * WORLDS.refunddesk!.tools.length);
    expect(new Set(recs.map((x) => x.tool)).size).toBe(WORLDS.refunddesk!.tools.length);
    const tools = JSON.parse(readFileSync(join(dir, ".faultline/recordings/shop.tools.json"), "utf8")) as ToolDef[];
    expect(tools.find((t) => t.name === "issue_refund")!.sideEffect).toBe(true);
    expect(tools.find((t) => t.name === "lookup_order")!.sideEffect).toBe(false);
  });

  it("twin build falls back to a clearly labelled replay-stub when synthesis fails conformance", async () => {
    // random exploration cannot guess valid order ids, so lookup_order never succeeded and no schema was inferred for it;
    // a server that publishes outputSchema (or a hand-edited tools.json) fixes that:
    writeFileSync(join(dir, ".faultline/recordings/shop.tools.json"), JSON.stringify(WORLDS.refunddesk!.tools));
    const { twinBuildCommand } = await import("./twin-cmd.ts");
    const ctx = bufferCtx(dir);
    const code = await twinBuildCommand("shop", { synthesize: async () => ({ source: "function createState(){return {}} const handlers = { lookup_order(){ return {wrong:true}; } };", sideEffects: {}, notes: "scripted bad twin" }) }, ctx);
    expect(code).toBe(0);
    const out = ctx.stdout.join("\n");
    expect(out).toContain("REPLAY-STUB FALLBACK");
    expect(out).toMatch(/held-out conformance/);
    for (const f of ["twin.json", "tools.json", "recordings.jsonl"]) expect(existsSync(join(dir, "twins/shop", f))).toBe(true);
    const t = await exec(["twin", "test", "shop"]);
    expect(t.out).toContain("REPLAY-STUB");
  });

  it("buildWorld assembles a BYO world from the twin, tasks, user invariants and the generic suite", async () => {
    writeFileSync(join(dir, "tasks.yaml"), "- prompt: refund ORD-1042\n- prompt: where is ORD-1043\n");
    writeFileSync(join(dir, "invariants.ts"), `export default [{ id: "few-calls", category: "budget", kind: "trace", description: "d", check: (c) => c.trace.toolCalls().length < 10 }];\n`);
    const cfg = parseConfig("mcp:\n  - name: shop\n    mode: twin\n    twin: ./twins/shop\ninvariants: ./invariants.ts\nagent:\n  command: echo\n");
    const b = await buildWorld(cfg, dir);
    expect(b.kind).toBe("byo");
    expect(b.twinMode).toBe("replay_stub");
    expect(b.notes.join(" ")).toMatch(/REPLAY-STUB/);
    expect(b.world.invariants.map((i) => i.id)).toEqual(["no-call-storms", "few-calls"]);
    expect(b.world.scenarios[0]!.id).toBe("S00");
    expect(b.world.scenarios.length).toBeGreaterThan(6);
    expect(b.world.scenarios.some((s) => s.category === "security")).toBe(true); // `notes` was marked untrusted by the heuristic
    expect(b.world.task(11).prompt).toBe("where is ORD-1043"); // 11 % 2
    expect(b.world.create(1).tools.length).toBe(WORLDS.refunddesk!.tools.length);
  });

  it("mode: live is refused by `test` with an actionable message", async () => {
    const d2 = tmpProject({ "faultline.config.yaml": `mcp:\n  - name: shop\n    mode: live\n    upstream: { url: ${mcpUrl} }\nagent:\n  command: echo\n` });
    const ctx = bufferCtx(d2);
    expect(await run(["node", "faultline", "-C", d2, "test"], ctx)).toBe(2);
    expect(ctx.stderr.join("\n")).toMatch(/needs a deterministic twin/);
  });
});

describe("invariants loading", () => {
  it("rejects malformed user invariants with the offending index", async () => {
    const d = tmpProject({ "i.ts": `export default [{ id: "x", category: "nope", kind: "state", description: "d", check() {} }];\n` });
    const { loadInvariants } = await import("./world.ts");
    await expect(loadInvariants(join(d, "i.ts"))).rejects.toThrow(/invariants\[0\] \(x\): category/);
  });
});

describe("gateway", () => {
  it("starts in protect mode, prints env vars, forwards model traffic to the upstream, stops on abort", async () => {
    const model = await startFakeModel();
    const dir = tmpProject();
    const { BASELINE_POLICY } = await import("@faultline/crumple");
    writeFileSync(join(dir, "crumple.policy.json"), JSON.stringify(BASELINE_POLICY));
    const { gatewayCommand } = await import("./gateway-cmd.ts");
    const ctx = bufferCtx(dir);
    const ac = new AbortController();
    const done = gatewayCommand({ policy: "crumple.policy.json", port: 0, mcp: [`shop=${mcpUrl}`], modelUpstream: model.url }, ctx, ac.signal);
    await new Promise((r) => setTimeout(r, 800));
    const base = /listening on (http:\/\/[\d.]+:\d+)/.exec(ctx.stdout.join("\n"))![1]!;
    expect(ctx.stdout.join("\n")).toContain(`ANTHROPIC_BASE_URL=${base}`);
    expect(ctx.stdout.join("\n")).toContain(`FAULTLINE_MCP_SHOP_URL=${base}/mcp/shop`);
    const res = await fetch(`${base}/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi ORD-1" }] }) });
    expect(res.status).toBe(200);
    ac.abort();
    expect(await done).toBe(0);
    await model.close();
  }, 30_000);
});
