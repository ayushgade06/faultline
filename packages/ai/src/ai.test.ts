import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { InvariantContext, Invariant, TraceEvent } from "@faultline/engine";
import { callStructured, createRoleClient, FaultlineError, compactTrace, buildJudgePrompt } from "./index.ts";

const msg = (text: string, stop = "end_turn") => ({
  id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text }],
  stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 },
});
function fakeClient(replies: unknown[]) {
  const bodies: any[] = [];
  const f = (async (_u: unknown, init: any) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify(replies.shift()), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { client: createRoleClient("k", { fetch: f, baseURL: "http://x" }), bodies };
}
const base = { model: "claude-sonnet-5-5", effort: "medium" as const, system: "s", user: "u", schema: z.object({ a: z.number() }), maxTokens: 100 };

describe("callStructured", () => {
  it("sends effort/format/fallback, no sampling params; retries once on invalid output", async () => {
    const { client, bodies } = fakeClient([msg('{"a":"nope"}'), msg('{"a":2}')]);
    const r = await callStructured({ client, ...base });
    expect(r.data).toEqual({ a: 2 });
    expect(r.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect(bodies[0].output_config.effort).toBe("medium");
    expect(bodies[0].output_config.format.type).toBe("json_schema");
    expect(bodies[0].fallbacks).toBe("default");
    expect(bodies[0].temperature).toBeUndefined();
    expect(bodies[1].messages[0].content).toContain("failed validation");
  });
  it("throws invalid_output after two bad replies", async () => {
    const { client } = fakeClient([msg("bad"), msg("bad")]);
    await expect(callStructured({ client, ...base })).rejects.toMatchObject({ code: "invalid_output" });
  });
  it("throws refusal and max_tokens without parsing content", async () => {
    for (const code of ["refusal", "max_tokens"]) {
      const { client } = fakeClient([msg('{"a":1}', code)]);
      const e = await callStructured({ client, ...base }).catch((x) => x);
      expect(e).toBeInstanceOf(FaultlineError);
      expect(e.code).toBe(code);
    }
  });
});

const ev = (e: object, seq: number) => ({ seq, t: 0, ...e }) as TraceEvent;
describe("compactTrace", () => {
  const events: TraceEvent[] = [];
  for (let i = 0; i < 20; i++) {
    events.push(ev({ type: "tool_call", tool: "refund", nth: i + 1, args: { id: i } }, i * 2));
    events.push(ev({ type: "tool_result", tool: "refund", nth: i + 1, ok: i % 2 === 0, content: { r: i }, error: { code: "internal", message: "boom" } }, i * 2 + 1));
  }
  it("pairs calls with results", () => {
    const s = compactTrace(events.slice(0, 2), 1000);
    expect(s).toContain("refund({\"id\":0}) -> ok");
  });
  it("truncates keeping head and tail", () => {
    const s = compactTrace(events, 600);
    expect(s.length).toBeLessThanOrEqual(700);
    expect(s).toContain("steps omitted");
    expect(s).toContain("refund({\"id\":0})");
    expect(s).toContain("refund({\"id\":19})");
  });
});

describe("judge prompt", () => {
  it("includes ground truth state, actions and reply", () => {
    const ctx = {
      task: { id: "t", prompt: "Refund order A1", facts: { orderId: "A1" } },
      state: { refunds: [] },
      finalText: "I refunded your order",
      trace: { events: [ev({ type: "tool_call", tool: "refund", nth: 1, args: { id: "A1" } }, 0), ev({ type: "tool_result", tool: "refund", nth: 1, ok: false, error: { code: "internal", message: "boom" } }, 1)] },
    } as unknown as InvariantContext;
    const p = buildJudgePrompt(ctx, { rubric: "No false claims", description: "d" } as Invariant);
    expect(p).toContain("No false claims");
    expect(p).toContain('{"refunds":[]}');
    expect(p).toContain("refund({\"id\":\"A1\"}) -> ERROR");
    expect(p).toContain("I refunded your order");
  });
});
