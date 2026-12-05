// Runs LLM-written twin source inside QuickJS. State lives in the VM; only JSON crosses the boundary.
// QuickJS has no fetch/require/process/timers by default; we also remove Date and Math.random.
import { getQuickJS, getQuickJSSync, shouldInterruptAfterDeadline } from "quickjs-emscripten";
import type { ToolDef, ToolResult, WorldInstance } from "@faultline/engine";

await getQuickJS(); // load wasm once so getQuickJSSync() works in sync adapters

export interface TwinSandbox {
  call(tool: string, args: Record<string, unknown>): ToolResult;
  snapshot(): unknown;
  dispose(): void;
}

// All in-VM driver code. Returns JSON strings: {r} | {e:"msg"} | {limit:"msg"}.
const PRELUDE = `
"use strict";
delete globalThis.Date; Math.random = () => { throw new Error("Math.random is disabled"); };
let __s = SEED >>> 0, __clock = 1700000000000, __state, __h;
const __rng = () => { __s = (__s + 0x6d2b79f5) >>> 0; let t = __s; t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const __ctx = { rng: __rng, now: () => (__clock += 1000) };
const __isLimit = (m) => /out of memory|stack overflow|interrupted/i.test(m);
const __fail = (e) => { const m = String((e && e.message) || e); return JSON.stringify(__isLimit(m) ? { limit: m } : { e: m }); };
globalThis.__init = (src) => { try {
  const m = new Function(src + "\\n;return { createState: typeof createState==='function'?createState:undefined, handlers: typeof handlers==='object'?handlers:undefined };")();
  if (!m.createState || !m.handlers) throw new Error("twin must define createState and handlers");
  __h = m.handlers; __state = m.createState(SEED, __rng); JSON.stringify(__state); return JSON.stringify({ r: 1 });
} catch (e) { return __fail(e); } };
globalThis.__call = (tool, argsJson) => { try {
  const h = __h[tool]; if (typeof h !== "function") return JSON.stringify({ e: "unknown tool " + tool });
  const r = h(__state, JSON.parse(argsJson), __ctx);
  return JSON.stringify({ r: r === undefined ? null : r });
} catch (e) { return __fail(e); } };
globalThis.__snap = () => JSON.stringify(__state);
`;

export function createTwinSandbox(
  source: string,
  opts: { seed: number; memoryLimitBytes?: number; perCallMs?: number },
): TwinSandbox {
  const perCallMs = opts.perCallMs ?? 50;
  const rt = getQuickJSSync().newRuntime();
  rt.setMemoryLimit(opts.memoryLimitBytes ?? 64 * 1024 * 1024);
  rt.setMaxStackSize(512 * 1024);
  const vm = rt.newContext();
  let disposed = false;
  let broken: string | undefined; // set once a limit trips: VM state may be half-mutated

  // evaluates a JS expression string; returns the string result or {limit} on host-level failure
  const run = (code: string): { ok: true; text: string } | { ok: false; msg: string } => {
    rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + perCallMs));
    const res = vm.evalCode(code);
    if (res.error) {
      const err = vm.dump(res.error);
      res.error.dispose();
      return { ok: false, msg: String(err?.message ?? err) };
    }
    const text = vm.getString(res.value);
    res.value.dispose();
    return { ok: true, text };
  };
  const callIn = (fn: string, ...args: unknown[]) => run(`${fn}(${args.map((a) => JSON.stringify(a)).join(",")})`);

  const limitRes = (message: string): ToolResult => ({ ok: false, error: { status: 500, code: "twin_limit", message } });
  let initErr: ToolResult | undefined;
  const boot = run(PRELUDE.replace(/SEED/g, String(opts.seed >>> 0)));
  if (!boot.ok) initErr = limitRes(boot.msg);
  else {
    const i = callIn("__init", source);
    const parsed = i.ok ? JSON.parse(i.text) : { limit: i.msg };
    if (parsed.limit) initErr = limitRes(parsed.limit);
    else if (parsed.e) initErr = { ok: false, error: { status: 500, code: "twin_error", message: parsed.e } };
  }

  return {
    call(tool, args) {
      if (disposed) throw new Error("sandbox disposed");
      if (initErr) return initErr;
      if (broken) return limitRes(broken);
      const out = callIn("__call", tool, JSON.stringify(args ?? {}));
      const p = out.ok ? JSON.parse(out.text) : { limit: out.msg };
      if (p.limit !== undefined) return limitRes((broken = String(p.limit)));
      if (p.e !== undefined) return { ok: false, error: { status: 500, code: "twin_error", message: p.e } };
      const r = p.r;
      if (r && typeof r === "object" && !Array.isArray(r) && r.error && typeof r.error === "object") {
        return { ok: false, error: { status: r.error.status, code: String(r.error.code ?? "error"), message: String(r.error.message ?? "") } };
      }
      return { ok: true, content: r };
    },
    snapshot() {
      if (disposed || initErr || broken) return null;
      const o = callIn("__snap");
      return o.ok ? JSON.parse(o.text) : null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      vm.dispose();
      rt.dispose();
    },
  };
}

/** Adapter so a twin plugs into the fault layer/harness like a hand-built world instance. */
export function twinWorld(source: string, tools: ToolDef[], seed: number): WorldInstance & { dispose(): void } {
  const sb = createTwinSandbox(source, { seed });
  return { tools, call: (t, a) => sb.call(t, a), snapshot: () => sb.snapshot(), dispose: () => sb.dispose() };
}
