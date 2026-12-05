import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDef } from "@faultline/engine";
import { buildTwin, createTwinSandbox, loadTwin, replayStub, runConformance, saveTwin, splitRecordings, twinWorld, type Recording } from "./index.ts";

const GOOD = `
function createState(seed, rng) { return { next: 1, items: {}, salt: rng() }; }
const handlers = {
  create(s, a) { const id = s.next++; s.items[id] = { id, title: a.title, done: false }; return s.items[id]; },
  get(s, a) { const it = s.items[a.id]; return it ? it : { error: { status: 404, code: "not_found", message: "no item" } }; },
  boom() { throw new Error("kaboom"); },
  stamp(s, a, ctx) { return { t: ctx.now(), r: ctx.rng() }; },
  probe() { return { fetch: typeof fetch, require: typeof require, process: typeof process, date: typeof Date, setTimeout: typeof setTimeout }; },
  rand() { return Math.random(); },
  loop() { while (true) {} },
  alloc() { const a = []; for (;;) a.push(new Array(100000).fill(1)); },
};`;
const tools: ToolDef[] = ["create", "get"].map((name) => ({ name, description: name, inputSchema: { type: "object" }, sideEffect: name === "create" }));
const sb = (src = GOOD, seed = 1) => createTwinSandbox(src, { seed });

describe("sandbox", () => {
  it("has no I/O globals or Date, Math.random throws", () => {
    const s = sb();
    expect(s.call("probe", {}).content).toEqual({ fetch: "undefined", require: "undefined", process: "undefined", date: "undefined", setTimeout: "undefined" });
    expect(s.call("rand", {}).error?.code).toBe("twin_error");
    s.dispose();
  });
  it("persists state across calls, maps errors", () => {
    const s = sb();
    expect(s.call("create", { title: "a" }).content).toMatchObject({ id: 1 });
    expect(s.call("create", { title: "b" }).content).toMatchObject({ id: 2 });
    expect(s.call("get", { id: 2 }).content).toMatchObject({ title: "b" });
    const nf = s.call("get", { id: 9 });
    expect(nf).toMatchObject({ ok: false, error: { status: 404, code: "not_found" } });
    expect(s.call("boom", {})).toMatchObject({ ok: false, error: { status: 500, code: "twin_error" } });
    expect(s.call("nope", {}).error?.code).toBe("twin_error");
    expect((s.snapshot() as any).next).toBe(3);
    s.dispose();
  });
  it("is deterministic per seed", () => {
    const run = (seed: number) => { const s = sb(GOOD, seed); const r = [s.call("stamp", {}), s.call("create", { title: "x" }), s.call("stamp", {})]; const sn = s.snapshot(); s.dispose(); return JSON.stringify([r, sn]); };
    expect(run(7)).toBe(run(7));
    expect(run(7)).not.toBe(run(8));
  });
  it("infinite loop and huge allocation -> twin_limit, and sandbox stays safe", () => {
    const s = sb();
    expect(s.call("loop", {}).error?.code).toBe("twin_limit");
    s.dispose();
    const m = createTwinSandbox(GOOD, { seed: 1, memoryLimitBytes: 8 * 1024 * 1024 });
    expect(m.call("alloc", {}).error?.code).toBe("twin_limit");
    m.dispose();
  });
  it("twinWorld adapts to WorldInstance", () => {
    const w = twinWorld(GOOD, tools, 1);
    expect(w.call("create", { title: "z" }).ok).toBe(true);
    expect((w.snapshot() as any).items["1"].title).toBe("z");
    w.dispose();
  });
});

// recordings from a reference service
const recs: Recording[] = [
  { tool: "create", args: { title: "a" }, result: { id: 1, title: "a", done: false } },
  { tool: "create", args: { title: "b" }, result: { id: 2, title: "b", done: false } },
  { tool: "get", args: { id: 1 }, result: { id: 1, title: "a", done: false } },
  { tool: "get", args: { id: 7 }, result: { error: { status: 404, code: "not_found", message: "no item" } } },
  { tool: "create", args: { title: "c" }, result: { id: 3, title: "c", done: false } },
  { tool: "get", args: { id: 3 }, result: { id: 3, title: "c", done: false } },
  { tool: "get", args: { id: 2 }, result: { id: 2, title: "b", done: false } },
  { tool: "get", args: { id: 9 }, result: { error: { status: 404, code: "not_found", message: "no item" } } },
  { tool: "create", args: { title: "d" }, result: { id: 4, title: "d", done: false } },
  { tool: "get", args: { id: 4 }, result: { id: 4, title: "d", done: false } },
];

describe("conformance", () => {
  it("splits in order", () => {
    const { train, heldOut } = splitRecordings(recs);
    expect(train).toEqual(recs.slice(0, 7));
    expect(heldOut).toEqual(recs.slice(7));
  });
  it("scores a good twin 1.0 using the train prefix for state", () => {
    const { train, heldOut } = splitRecordings(recs);
    const r = runConformance(GOOD, tools, heldOut, { seed: 1, replayPrefix: train });
    expect(r.score).toBe(1);
    expect(r.passed).toBe(true);
    expect(r.perTool.find((t) => t.tool === "get")).toMatchObject({ total: 2, matched: 2 });
  });
  it("ignore-paths forgive ids; wrong twin fails with mismatches", () => {
    const { train, heldOut } = splitRecordings(recs);
    const offById = GOOD.replace("next: 1", "next: 100");
    expect(runConformance(offById, tools, heldOut, { seed: 1, replayPrefix: train }).passed).toBe(false);
    const bad = GOOD.replace("done: false", "done: true");
    const r = runConformance(bad, tools, heldOut, { seed: 1, replayPrefix: train });
    expect(r.passed).toBe(false);
    expect(r.mismatches.length).toBeGreaterThan(0);
    expect(r.mismatches[0]).toHaveProperty("expected");
    // ids ignored: create gets id 104 vs 4, still matches under "*.id"
    const ig = runConformance(offById, tools, heldOut, { seed: 1, replayPrefix: train, ignorePaths: ["*.id"] });
    expect(ig.matched).toBe(ig.total - 1); // the get{id:9} 404 and create match; get id:4 on shifted twin not found
  });
});

describe("replay stub", () => {
  it("serves seen, 404s unseen, key order irrelevant", () => {
    const w = replayStub(tools, [{ tool: "get", args: { a: 1, b: 2 }, result: { x: 1 } }]);
    expect(w.mode).toBe("replay_stub");
    expect(w.call("get", { b: 2, a: 1 })).toEqual({ ok: true, content: { x: 1 } });
    expect(w.call("get", { a: 5 })).toMatchObject({ ok: false, error: { status: 404, code: "unseen_input", message: "replay-stub twin: input not in recordings" } });
  });
});

describe("buildTwin", () => {
  const BAD = GOOD.replace("done: false", "done: true");
  const fb: (string | undefined)[] = [];
  const scripted = (srcs: string[]) => { let i = 0; return async (inp: { feedback?: string }) => { fb.push(inp.feedback); return { source: srcs[Math.min(i++, srcs.length - 1)], sideEffects: {}, notes: "scripted" }; }; };
  it("repairs after bad first attempt", async () => {
    fb.length = 0;
    const r = await buildTwin({ serverName: "t", tools, recordings: recs, synthesize: scripted([BAD, GOOD]), seed: 1 });
    expect(r.mode).toBe("synthesized");
    expect(r.iterations.length).toBe(2);
    expect(r.iterations[0].score).toBeLessThan(0.9);
    expect(fb[0]).toBeUndefined();
    expect(fb[1]).toContain("Mismatches");
    const dir = mkdtempSync(join(tmpdir(), "twin-"));
    saveTwin(dir, r);
    const l = loadTwin(dir);
    expect(l.mode).toBe("synthesized");
    expect(l.source).toBe(GOOD);
  });
  it("falls back to replay_stub honestly", async () => {
    const r = await buildTwin({ serverName: "t", tools, recordings: recs, synthesize: scripted([BAD]), seed: 1, maxRepairs: 2 });
    expect(r.mode).toBe("replay_stub");
    expect(r.iterations.length).toBe(3);
    expect(r.notes).toContain("FALLBACK");
  });
});
