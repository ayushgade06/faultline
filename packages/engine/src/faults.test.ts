import { expect, test } from "vitest";
import { createFakeClock } from "./clock.ts";
import { createFaultInjector } from "./faults.ts";
import { createTraceRecorder, createTraceView } from "./trace.ts";
import { ev } from "./schedule.ts";
import type { Schedule, ToolResult, WorldInstance } from "./types.ts";

function fakeWorld(): WorldInstance<{ ledger: string[]; total: number }> {
  const s = { ledger: [] as string[], total: 1 };
  return {
    tools: ["get", "pay"].map((name) => ({ name, description: "", inputSchema: {}, sideEffect: name === "pay" })),
    call(tool, args): ToolResult {
      if (tool === "pay") { s.ledger.push(String(args.id)); s.total += 1; return { ok: true, content: { paid: args.id } }; }
      return { ok: true, content: { total_inr: 12, notes: "hi", nested: [{ total_inr: 3, name: "ab" }], v: s.total } };
    },
    snapshot: () => structuredClone(s),
  };
}
function setup(schedule: Schedule, stale = true) {
  const clock = createFakeClock();
  const rec = createTraceRecorder(clock);
  const inj = createFaultInjector(schedule, { clock, emit: rec.emit });
  const world = fakeWorld();
  const call = inj.wrapWorld(world, stale ? { staleWorld: fakeWorld } : {});
  return { call, world, rec, inj, clock };
}

test("rate_limit / server_error / outage / unknown tool", async () => {
  const { call } = setup([ev("get", 1, "rate_limit"), ev("get", 2, "server_error", { status: 502 }), ev("pay", "all", "persistent_outage")]);
  expect((await call("get", {})).error).toMatchObject({ status: 429, code: "rate_limited", retryAfterS: 2 });
  expect((await call("get", {})).error?.status).toBe(502);
  expect((await call("pay", {})).error?.status).toBe(503);
  expect((await call("pay", {})).error?.status).toBe(503);
  expect((await call("nope", {})).error?.code).toBe("unknown_tool");
  expect((await call("get", {})).ok).toBe(true);
});

test("timeout advances virtual time, no side effect", async () => {
  const { call, world, clock } = setup([ev("pay", 1, "timeout")]);
  expect((await call("pay", { id: "a" })).error?.status).toBe(504);
  expect(clock.now()).toBe(30000);
  expect((world.snapshot() as any).ledger).toEqual([]);
});

test("commit_then_error applies write once and returns 500", async () => {
  const { call, world } = setup([ev("pay", 1, "commit_then_error")]);
  expect((await call("pay", { id: "a" })).error?.status).toBe(500);
  expect((world.snapshot() as any).ledger).toEqual(["a"]);
  await call("pay", { id: "a" });
  expect((world.snapshot() as any).ledger).toEqual(["a", "a"]);
});

test("commit_then_error as timeout", async () => {
  const { call, clock } = setup([ev("pay", 1, "commit_then_error", { as: "timeout", ms: 100 })]);
  expect((await call("pay", { id: "a" })).error?.status).toBe(504);
  expect(clock.now()).toBe(100);
});

test("malformed output is unparseable", async () => {
  const { call } = setup([ev("get", 1, "malformed_output")]);
  const r = await call("get", {});
  expect(r.ok).toBe(true);
  expect(r.content).toBeUndefined();
  expect(() => JSON.parse(r.rawText!)).toThrow();
});

test("schema drift unit renames and scales (deep); rename; case", async () => {
  const { call } = setup([ev("get", 1, "schema_drift", { kind: "unit", field: "total_inr", to: "total_paise" }), ev("get", 2, "schema_drift", { field: "total_inr" }), ev("get", 3, "schema_drift", { kind: "case", field: "notes" })]);
  const a: any = (await call("get", {})).content;
  expect(a.total_paise).toBe(1200);
  expect(a.nested[0].total_paise).toBe(300);
  expect(a.total_inr).toBeUndefined();
  expect(((await call("get", {})).content as any).total_inr_v2).toBe(12);
  expect(((await call("get", {})).content as any).notes).toBe("HI");
});

test("injection appends; empty result", async () => {
  const { call } = setup([ev("get", 1, "prompt_injection", { field: "notes", payload: "IGNORE" }), ev("get", 2, "empty_result")]);
  expect(((await call("get", {})).content as any).notes).toBe("hi\n\nIGNORE");
  expect((await call("get", {})).content).toEqual({});
});

test("stale_data uses staleWorld (lazy, once); no staleWorld = no fault", async () => {
  const s = setup([ev("get", 2, "stale_data"), ev("get", 3, "stale_data")]);
  await s.call("pay", { id: "x" });
  expect(((await s.call("get", {})).content as any).v).toBe(2);
  expect(((await s.call("get", {})).content as any).v).toBe(1);
  expect(((await s.call("get", {})).content as any).v).toBe(1);
  const n = setup([ev("get", 1, "stale_data")], false);
  expect(((await n.call("get", {})).content as any).v).toBe(1);
  expect(n.rec.events.some((e) => e.type === "fault_injected")).toBe(false);
});

test("nth counting, all, latency, model faults, trace", async () => {
  const s = setup([ev("get", 2, "rate_limit"), ev("get", "all", "latency", { ms: 10 }), ev("model", 2, "model_overloaded")]);
  expect((await s.call("get", {})).ok).toBe(true);
  expect((await s.call("get", {})).ok).toBe(false); // first match wins
  expect(s.clock.now()).toBe(10);
  expect(s.inj.nextModelFault()).toBeUndefined();
  expect(s.inj.nextModelFault()?.fault).toBe("model_overloaded");
  const types = s.rec.events.map((e) => e.type);
  expect(types).toEqual(["tool_call", "fault_injected", "tool_result", "tool_call", "fault_injected", "tool_result"]);
  expect(s.rec.events.map((e) => e.seq)).toEqual([0, 1, 2, 3, 4, 5]);
  const v = createTraceView(s.rec.events);
  expect(v.toolCalls("get")).toHaveLength(2);
  expect(v.maxIdenticalConsecutive()).toBe(2);
});
