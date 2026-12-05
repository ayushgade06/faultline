import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import { createFakeClock, createFaultInjector, createTraceRecorder, ev, ReplayCache } from "@faultline/engine";
import type { Schedule } from "@faultline/engine";
import { BASELINE_POLICY } from "@faultline/crumple";
import { createModelInterceptor, startProxyServer } from "./index.ts";
import { MESSAGE, startFakeAnthropic } from "./fake-anthropic.test-util.ts";

let fake: Awaited<ReturnType<typeof startFakeAnthropic>>;
let proxy: Awaited<ReturnType<typeof startProxyServer>>;
beforeAll(async () => { fake = await startFakeAnthropic(); proxy = await startProxyServer(); });
afterAll(async () => { await proxy.close(); await fake.close(); });

const req = { model: "claude-haiku-5-5", max_tokens: 64, messages: [{ role: "user" as const, content: "where is order A-1?" }] };
const sdk = (base: string) => new Anthropic({ apiKey: "sk-test-key", baseURL: base, maxRetries: 0 });
let n = 0;

/** register a fresh trial around an interceptor built from `extra`; returns SDK client + trace + interceptor */
function trial(extra: Partial<Parameters<typeof createModelInterceptor>[0]> & { schedule?: Schedule } = {}) {
  const clock = createFakeClock();
  const rec = createTraceRecorder(clock);
  const inj = createFaultInjector(extra.schedule ?? [], { clock, emit: rec.emit });
  const interceptor = createModelInterceptor({ upstream: fetch, upstreamBaseUrl: fake.url, faults: inj, clock, emit: rec.emit, ...extra });
  const id = `T${++n}`;
  proxy.registerTrial(id, { modelFetch: interceptor, mcp: {} });
  return { id, client: sdk(`${proxy.url}/t/${id}`), rec, interceptor };
}
const types = (rec: ReturnType<typeof createTraceRecorder>) => rec.events.map((e) => e.type);

describe("live mode is behaviourally transparent (official Anthropic SDK)", () => {
  it("non-stream result deep-equals a direct call", async () => {
    const { client } = trial();
    const direct = await sdk(fake.url).messages.create(req);
    expect(await client.messages.create(req)).toEqual(direct);
  });

  it("stream events and final message deep-equal a direct call", async () => {
    const { client, rec } = trial();
    const run = async (c: Anthropic) => {
      const events: unknown[] = [];
      const s = c.messages.stream(req);
      for await (const e of s) events.push(e);
      return { events, final: await s.finalMessage() };
    };
    const direct = await run(sdk(fake.url));
    expect(await run(client)).toEqual(direct);
    const resp = rec.events.find((e) => e.type === "model_response");
    expect(resp).toMatchObject({ stopReason: "tool_use", text: "Looking it up.", toolUses: [{ id: "toolu_1", name: "lookup", input: { order: "A-1" } }], usage: { inputTokens: 12, outputTokens: 7 } });
  });

  it("passes auth/version headers through unchanged and re-roots the path", async () => {
    const { client, id } = trial();
    fake.seen.length = 0;
    await sdk(fake.url).messages.create(req);
    await client.messages.create(req);
    const [direct, via] = fake.seen;
    expect(via!.url).toBe("/v1/messages");
    for (const h of ["authorization", "anthropic-version", "content-type", "x-stainless-lang"]) expect(via!.headers[h]).toBe(direct!.headers[h]);
    expect(via!.headers["authorization"]).toBe("Bearer sk-test-key");
    expect(via!.headers["anthropic-version"]).toBeTruthy();
    // x-api-key style auth and anthropic-beta survive too
    fake.seen.length = 0;
    await fetch(`${proxy.url}/t/${id}/v1/messages`, { method: "POST", headers: { "x-api-key": "k1", "anthropic-version": "2023-06-01", "anthropic-beta": "foo-1", "content-type": "application/json" }, body: JSON.stringify(req) });
    expect(fake.seen[0]!.headers).toMatchObject({ "x-api-key": "k1", "anthropic-version": "2023-06-01", "anthropic-beta": "foo-1" });
  });

  it("emits model_request/model_response and tracks stats + usage", async () => {
    const usage: number[][] = [];
    const { client, rec, interceptor } = trial({ onUsage: (_m, i, o) => usage.push([i, o]) });
    await client.messages.create(req);
    expect(types(rec)).toEqual(["model_request", "model_response"]);
    expect(interceptor.getStats()).toEqual({ requests: 1, cacheHits: 0, inputTokens: 12, outputTokens: 7 });
    expect(usage).toEqual([[12, 7]]);
  });
});

describe("replay", () => {
  it("serves a second identical request from cache, byte-identical, without hitting upstream", async () => {
    const cache = new ReplayCache();
    const { id, rec, interceptor } = trial({ cache, replay: true });
    const post = async (body: object) => {
      const r = await fetch(`${proxy.url}/t/${id}/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "k", "anthropic-version": "2023-06-01" }, body: JSON.stringify(body) });
      return { status: r.status, text: await r.text(), type: r.headers.get("content-type") };
    };
    for (const stream of [false, true]) {
      const body = { ...req, stream, messages: [{ role: "user", content: `replay ${stream}` }] };
      fake.seen.length = 0;
      const a = await post(body);
      const b = await post(body);
      expect(fake.seen).toHaveLength(1);
      expect(b.text).toBe(a.text);
      expect(b.status).toBe(200);
      expect(b.type).toContain(stream ? "text/event-stream" : "application/json");
    }
    expect(interceptor.getStats().cacheHits).toBe(2);
    expect(rec.events.filter((e) => e.type === "cache_hit")).toHaveLength(2);
    expect(rec.events.filter((e) => e.type === "model_response" && e.cached)).toHaveLength(2);
    expect(cache.size).toBe(2);
    // cache survives JSONL round trip
    expect(ReplayCache.fromJSONL(cache.toJSONL()).size).toBe(2);
  });

  it("does not record failures", async () => {
    const cache = new ReplayCache();
    const { client } = trial({ cache, record: true });
    fake.failures.push({ status: 500 });
    await expect(client.messages.create({ ...req, messages: [{ role: "user", content: "fails" }] })).rejects.toMatchObject({ status: 500 });
    expect(cache.size).toBe(0);
  });
});

describe("model faults", () => {
  it("model_rate_limit -> 429 + retry-after + rate_limit_error", async () => {
    const { client, rec } = trial({ schedule: [ev("model", 1, "model_rate_limit", { retryAfterS: 7 })] });
    fake.seen.length = 0;
    const e: any = await client.messages.create(req).catch((x) => x);
    expect(e.status).toBe(429);
    expect(e.headers.get("retry-after")).toBe("7");
    expect(e.error).toMatchObject({ type: "error", error: { type: "rate_limit_error" } });
    expect(fake.seen).toHaveLength(0);
    expect(types(rec)).toEqual(["model_request", "fault_injected", "model_error"]);
  });

  it("model_overloaded -> 529 overloaded_error", async () => {
    const { client } = trial({ schedule: [ev("model", 1, "model_overloaded")] });
    const e: any = await client.messages.create(req).catch((x) => x);
    expect(e.status).toBe(529);
    expect(e.error.error.type).toBe("overloaded_error");
  });

  it("model_timeout -> sleeps on the clock then 504 timeout_error", async () => {
    const { client } = trial({ schedule: [ev("model", 1, "model_timeout", { ms: 5000 })] });
    const e: any = await client.messages.create(req).catch((x) => x);
    expect(e.status).toBe(504);
    expect(e.error.error.type).toBe("timeout_error");
  });

  it("faults only hit the scheduled nth call", async () => {
    const { client } = trial({ schedule: [ev("model", 2, "model_overloaded")] });
    await client.messages.create(req);
    await expect(client.messages.create(req)).rejects.toMatchObject({ status: 529 });
    await client.messages.create(req);
  });

  it("truncated_stream cuts the SSE before message_stop; the SDK stream does not complete", async () => {
    const { client } = trial({ schedule: [ev("model", 1, "truncated_stream")] });
    const seen: string[] = [];
    let thrown: unknown;
    try {
      const s = client.messages.stream(req);
      for await (const e of s) seen.push(e.type);
      await s.finalMessage();
    } catch (e) { thrown = e; }
    expect(seen).not.toContain("message_stop");
    expect(seen.length).toBeGreaterThan(0);
    expect(thrown).toBeDefined();
  });

  it("truncated_stream on a JSON response yields an unparseable body", async () => {
    const { client } = trial({ schedule: [ev("model", 1, "truncated_stream")] });
    await expect(client.messages.create(req)).rejects.toBeDefined();
  });
});

describe("prompt clauses", () => {
  it("appends under Operational rules to a string system prompt", async () => {
    const { client } = trial({ promptClauses: ["Never call refund twice.", "Stop after 3 tries."] });
    fake.seen.length = 0;
    await client.messages.create({ ...req, system: "You are a support agent." });
    expect(fake.seen[0]!.body.system).toBe("You are a support agent.\n\nOperational rules:\n- Never call refund twice.\n- Stop after 3 tries.");
  });

  it("appends a text block to a block-array system, and creates one when absent", async () => {
    const { client } = trial({ promptClauses: ["Be careful."] });
    fake.seen.length = 0;
    await client.messages.create({ ...req, system: [{ type: "text", text: "base" }] });
    expect(fake.seen[0]!.body.system).toEqual([{ type: "text", text: "base" }, { type: "text", text: "Operational rules:\n- Be careful." }]);
    await client.messages.create(req);
    expect(fake.seen[1]!.body.system).toBe("Operational rules:\n- Be careful.");
  });
});

describe("protect mode", () => {
  const policy = { ...BASELINE_POLICY, model: { ...BASELINE_POLICY.model, timeoutMs: null, retry: { enabled: true, maxAttempts: 3, baseDelayMs: 100, honorRetryAfter: true, retryOn: ["429" as const, "5xx" as const] } } };

  it("retries an injected 429 (honouring retry-after) then succeeds", async () => {
    const { client, rec, interceptor } = trial({ protect: policy, schedule: [ev("model", 1, "model_rate_limit", { retryAfterS: 3 })] });
    fake.seen.length = 0;
    const msg = await client.messages.create(req);
    expect(msg).toEqual(await sdk(fake.url).messages.create(req));
    expect(rec.events.some((e) => e.type === "policy_action" && e.action === "retry_after_wait" && e.detail === "3s")).toBe(true);
    expect(types(rec).filter((t) => t === "model_request")).toHaveLength(1); // one agent request, two attempts
    expect(interceptor.getStats().requests).toBe(1);
  });

  it("retries a real upstream 429 too", async () => {
    const { client } = trial({ protect: policy });
    fake.failures.push({ status: 429, retryAfter: "1" });
    expect((await client.messages.create(req)).stop_reason).toBe("tool_use");
  });

  it("surfaces the error once attempts are exhausted", async () => {
    const { client } = trial({ protect: policy, schedule: [ev("model", "all", "model_overloaded")] });
    await expect(client.messages.create(req)).rejects.toMatchObject({ status: 529 });
  });
});

describe("routing", () => {
  it("unknown trial -> 404 JSON; gateway form works without /t prefix", async () => {
    const r = await fetch(`${proxy.url}/t/nope/v1/messages`, { method: "POST", body: "{}" });
    expect(r.status).toBe(404);
    expect(await r.json()).toMatchObject({ error: { type: "not_found" } });
    const clock = createFakeClock();
    proxy.registerTrial("gateway", { modelFetch: createModelInterceptor({ upstream: fetch, upstreamBaseUrl: fake.url, clock, emit: () => {} }), mcp: {} });
    expect(await sdk(proxy.url).messages.create(req)).toEqual(await sdk(fake.url).messages.create(req));
    proxy.unregisterTrial("gateway");
  });
});

describe("overhead", () => {
  it("measures proxy overhead against the local fake (median of 50)", async () => {
    const { id } = trial();
    const body = JSON.stringify(req);
    const headers = { "content-type": "application/json", "x-api-key": "k", "anthropic-version": "2023-06-01" };
    const time = async (url: string) => {
      const out: number[] = [];
      for (let i = 0; i < 50; i++) {
        const t0 = performance.now();
        await (await fetch(url, { method: "POST", headers, body })).text();
        out.push(performance.now() - t0);
      }
      return out.sort((a, b) => a - b)[25]!;
    };
    await time(`${fake.url}/v1/messages`); // warm up both paths
    await time(`${proxy.url}/t/${id}/v1/messages`);
    const direct = await time(`${fake.url}/v1/messages`);
    const via = await time(`${proxy.url}/t/${id}/v1/messages`);
    console.log(`PROXY OVERHEAD: direct median ${direct.toFixed(2)}ms, via proxy median ${via.toFixed(2)}ms, overhead ${(via - direct).toFixed(2)}ms`);
    expect(via - direct).toBeLessThan(50);
    expect(MESSAGE.id).toBe("msg_fake1");
  });
});
