import type { ToolDef } from "@faultline/engine";
import { createTwinSandbox } from "./sandbox.ts";
import type { Recording } from "./replay-stub.ts";
import { canonical } from "./replay-stub.ts";

/**
 * Order-preserving split. Stateful tools: a held-out `get` only makes sense if the creates before it were seen,
 * so train is the PREFIX (state builder) and held-out the suffix; a random split would test reads against a twin
 * that never saw the writes.
 */
export function splitRecordings<T>(recs: T[], trainFraction = 0.7): { train: T[]; heldOut: T[] } {
  const n = Math.round(recs.length * trainFraction);
  return { train: recs.slice(0, n), heldOut: recs.slice(n) };
}

/** "*.id" matches key `id` at any depth; "a.b.id" matches that exact path (array indices are skipped in paths). */
function ignored(path: string[], pats: string[]): boolean {
  const p = path.join(".");
  return pats.some((g) => (g.startsWith("*.") ? p === g.slice(2) || p.endsWith("." + g.slice(2)) : p === g));
}
function normalize(v: unknown, pats: string[], path: string[] = []): unknown {
  if (Array.isArray(v)) return v.map((x) => normalize(x, pats, path));
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v)) if (!ignored([...path, k], pats)) o[k] = normalize((v as any)[k], pats, [...path, k]);
    return o;
  }
  return v;
}

export interface ToolConformance { tool: string; total: number; matched: number; score: number }
export interface Mismatch { index: number; tool: string; args: unknown; expected: unknown; actual: unknown }
export interface ConformanceReport { perTool: ToolConformance[]; total: number; matched: number; score: number; passed: boolean; mismatches: Mismatch[] }

function observed(r: { ok: boolean; content?: unknown; error?: unknown }): unknown {
  return r.ok ? r.content : { error: r.error };
}

export function runConformance(
  source: string,
  tools: ToolDef[],
  heldOut: Recording[],
  opts: { seed: number; ignorePaths?: string[]; replayPrefix?: Recording[]; threshold?: number; maxMismatches?: number },
): ConformanceReport {
  void tools;
  const pats = opts.ignorePaths ?? [];
  const sb = createTwinSandbox(source, { seed: opts.seed });
  try {
    for (const r of opts.replayPrefix ?? []) sb.call(r.tool, (r.args ?? {}) as Record<string, unknown>);
    const per = new Map<string, ToolConformance>();
    const mismatches: Mismatch[] = [];
    heldOut.forEach((r, index) => {
      const res = sb.call(r.tool, (r.args ?? {}) as Record<string, unknown>);
      // recorded results use the same convention as the twin: {error:{status,code,message}} for failures
      const exp = normalize(r.result, pats), act = normalize(observed(res), pats);
      const t = per.get(r.tool) ?? { tool: r.tool, total: 0, matched: 0, score: 0 };
      t.total++;
      if (canonical(exp) === canonical(act)) t.matched++;
      else if (mismatches.length < (opts.maxMismatches ?? 10)) mismatches.push({ index, tool: r.tool, args: r.args, expected: r.result, actual: observed(res) });
      per.set(r.tool, t);
    });
    const perTool = [...per.values()].map((t) => ({ ...t, score: t.matched / t.total }));
    const total = heldOut.length, matched = perTool.reduce((a, t) => a + t.matched, 0);
    const score = total ? matched / total : 0;
    return { perTool, total, matched, score, passed: score >= (opts.threshold ?? 0.9), mismatches };
  } finally {
    sb.dispose();
  }
}
