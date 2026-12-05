import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { ToolDef } from "@faultline/engine";
import { runConformance, splitRecordings, type ConformanceReport, type Mismatch } from "./conformance.ts";
import type { Recording } from "./replay-stub.ts";

export type SynthesizeFn = (i: { serverName: string; tools: ToolDef[]; recordings: Recording[]; feedback?: string }) =>
  Promise<{ source: string; sideEffects: Record<string, string[]>; notes: string }>;

export interface TwinBuildResult {
  mode: "synthesized" | "replay_stub";
  source?: string;
  conformance: ConformanceReport;
  iterations: { score: number; mismatches: Mismatch[] }[];
  notes: string;
}

export async function buildTwin(o: {
  serverName: string; tools: ToolDef[]; recordings: Recording[]; synthesize: SynthesizeFn;
  maxRepairs?: number; threshold?: number; seed: number; ignorePaths?: string[]; trainFraction?: number;
}): Promise<TwinBuildResult> {
  const threshold = o.threshold ?? 0.9, maxRepairs = o.maxRepairs ?? 3;
  const { train, heldOut } = splitRecordings(o.recordings, o.trainFraction ?? 0.7);
  const iterations: TwinBuildResult["iterations"] = [];
  let feedback: string | undefined, last: ConformanceReport | undefined, best: { source: string; rep: ConformanceReport } | undefined, notes = "";
  for (let i = 0; i <= maxRepairs; i++) {
    let syn;
    try { syn = await o.synthesize({ serverName: o.serverName, tools: o.tools, recordings: train, feedback }); }
    catch (e) { notes += `synthesis attempt ${i + 1} threw: ${(e as Error).message}\n`; break; }
    notes = syn.notes;
    const rep = runConformance(syn.source, o.tools, heldOut, { seed: o.seed, ignorePaths: o.ignorePaths, replayPrefix: train, threshold });
    iterations.push({ score: rep.score, mismatches: rep.mismatches });
    last = rep;
    if (!best || rep.score > best.rep.score) best = { source: syn.source, rep };
    if (rep.passed) return { mode: "synthesized", source: syn.source, conformance: rep, iterations, notes };
    feedback = `Held-out conformance ${(rep.score * 100).toFixed(0)}% (< ${threshold * 100}%). Per tool: ${rep.perTool.map((t) => `${t.tool} ${t.matched}/${t.total}`).join(", ")}.\nMismatches (expected vs actual, after replaying the earlier calls in order):\n${rep.mismatches.map((m) => JSON.stringify(m)).join("\n")}`;
  }
  const conformance = best?.rep ?? last ?? { perTool: [], total: 0, matched: 0, score: 0, passed: false, mismatches: [] };
  return {
    mode: "replay_stub", conformance, iterations,
    notes: `${notes}\nFALLBACK: synthesized twin stayed below ${threshold * 100}% conformance (best ${(conformance.score * 100).toFixed(0)}%); using replay-stub (serves recorded responses only, 404 unseen_input otherwise).`,
  };
}

export function saveTwin(dir: string, r: TwinBuildResult): void {
  mkdirSync(dir, { recursive: true });
  if (r.source) writeFileSync(join(dir, "twin.js"), r.source);
  const { source: _s, ...meta } = r;
  writeFileSync(join(dir, "twin.json"), JSON.stringify(meta, null, 2));
}

export function loadTwin(dir: string): TwinBuildResult {
  const meta = JSON.parse(readFileSync(join(dir, "twin.json"), "utf8"));
  const f = join(dir, "twin.js");
  return { ...meta, source: existsSync(f) ? readFileSync(f, "utf8") : undefined };
}
