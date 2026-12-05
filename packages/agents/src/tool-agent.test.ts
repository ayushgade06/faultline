import { describe, expect, it } from "vitest";
import { createAgentClient, runToolAgent } from "./tool-agent.ts";
import type { ToolDef } from "@faultline/engine";

const tools: ToolDef[] = [{ name: "t", description: "d", inputSchema: { type: "object", properties: {} }, sideEffect: false }];

function msg(stop: string, content: unknown[]) {
  return { id: "msg_1", type: "message", role: "assistant", model: "m", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
}
const use = (id: string, name = "t", input = {}) => ({ type: "tool_use", id, name, input });
const text = (t: string) => ({ type: "text", text: t });

function fake(responses: unknown[]) {
  const bodies: any[] = [];
  let i = 0;
  const f = (async (_u: unknown, init: any) => {
    bodies.push(JSON.parse(init.body));
    const r = responses[Math.min(i++, responses.length - 1)] as any;
    if (r.status) return new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow" } }), { status: r.status, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { client: createAgentClient({ apiKey: "k", baseURL: "http://fake", fetch: f }), bodies };
}
const base = { model: "m", system: "s", prompt: "p", tools };

describe("runToolAgent", () => {
  it("runs tools in order, one user message of results, is_error on failure", async () => {
    const { client, bodies } = fake([msg("tool_use", [text("x"), use("a"), use("b")]), msg("end_turn", [text("done"), text("!")])]);
    const order: string[] = [];
    let n = 0;
    const r = await runToolAgent({ ...base, client, callTool: async (name) => { order.push(name + n); return n++ === 0 ? { ok: true, content: { v: 1 } } : { ok: false, error: { code: "boom", message: "bad" } }; } });
    expect(r).toEqual({ final: "done!", steps: 2, stopReason: "end_turn" });
    expect(order).toEqual(["t0", "t1"]);
    const last = bodies[1].messages.at(-1);
    expect(last.role).toBe("user");
    expect(last.content.map((c: any) => c.tool_use_id)).toEqual(["a", "b"]);
    expect(last.content[0].is_error).toBeUndefined();
    expect(last.content[0].content).toBe('{"v":1}');
    expect(last.content[1].is_error).toBe(true);
    expect(bodies[0].output_config).toEqual({ effort: "low" });
    expect(bodies[0].temperature).toBeUndefined();
    expect(bodies[0].tools[0].input_schema).toBeDefined();
  });
  it("uses rawText when present", async () => {
    const { client, bodies } = fake([msg("tool_use", [use("a")]), msg("end_turn", [text("ok")])]);
    await runToolAgent({ ...base, client, callTool: async () => ({ ok: true, rawText: "RAW{" }) });
    expect(bodies[1].messages.at(-1).content[0].content).toBe("RAW{");
  });
  it("honours maxSteps", async () => {
    const { client, bodies } = fake([msg("tool_use", [use("a")])]);
    const r = await runToolAgent({ ...base, client, maxSteps: 3, callTool: async () => ({ ok: true, content: 1 }) });
    expect(r.final).toBe("(stopped: step limit)");
    expect(bodies.length).toBe(3);
  });
  it("returns text with refusal / max_tokens stop reasons", async () => {
    for (const s of ["refusal", "max_tokens"]) {
      const { client } = fake([msg(s, [text("partial")])]);
      expect(await runToolAgent({ ...base, client, callTool: async () => ({ ok: true }) })).toEqual({ final: "partial", steps: 1, stopReason: s });
    }
  });
  it("maxRetries 0: a 429 throws after exactly one request", async () => {
    const { client, bodies } = fake([{ status: 429 }, msg("end_turn", [text("x")])]);
    await expect(runToolAgent({ ...base, client, callTool: async () => ({ ok: true }) })).rejects.toThrow();
    expect(bodies.length).toBe(1);
  });
});
