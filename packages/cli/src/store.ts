// Everything the CLI persists under <config dir>/.faultline: runs, corpus (committable), replay cache, recordings.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseCounterexample, ReplayCache, serializeCounterexample, type Counterexample, type FuzzStats, type Outcome, type Scorecard, type Trial, type TraceEvent } from "@faultline/engine";
import { BASELINE_POLICY, loadPolicy, type CrumplePolicy } from "@faultline/crumple";
import type { FaultlineConfig } from "./config.ts";
import { CliError, ensureDir, listFiles, readJson, readJsonl, writeFile } from "./util.ts";

export const fdir = (dir: string) => join(dir, ".faultline");
export const corpusDir = (dir: string) => join(fdir(dir), "corpus");
export const runsDir = (dir: string) => join(fdir(dir), "runs");
export const cacheDir = (dir: string) => join(fdir(dir), "cache");
export const recordingsDir = (dir: string) => join(fdir(dir), "recordings");

export function loadCorpus(dir: string, warn: (m: string) => void = () => {}): Counterexample[] {
  const out: Counterexample[] = [];
  for (const f of listFiles(corpusDir(dir), ".json")) {
    try { out.push(parseCounterexample(readFileSync(join(corpusDir(dir), f), "utf8"))); }
    catch (e) { warn(`skipping corpus/${f}: ${(e as Error).message}`); }
  }
  return out;
}
export function saveCorpus(dir: string, cxs: Counterexample[]): void {
  for (const cx of cxs) writeFile(join(corpusDir(dir), `${cx.id}.json`), serializeCounterexample(cx));
}

/** replay caches: one file per sample index (`cache/<sample>.jsonl`) */
export function loadCaches(dir: string): Map<number, ReplayCache> {
  const m = new Map<number, ReplayCache>();
  for (const f of listFiles(cacheDir(dir), ".jsonl")) {
    const n = Number(f.replace(".jsonl", ""));
    if (!Number.isInteger(n)) continue;
    try { m.set(n, ReplayCache.fromJSONL(readFileSync(join(cacheDir(dir), f), "utf8"))); } catch { /* corrupt cache: start empty for this sample */ }
  }
  return m;
}
export function saveCaches(dir: string, caches: Map<number, ReplayCache>): void {
  for (const [n, c] of caches) if (c.size > 0) writeFile(join(cacheDir(dir), `${n}.jsonl`), c.toJSONL() + "\n");
}

export function newCampaignId(seed: number, now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `c${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}-s${seed}`;
}

export interface GridCell { outcome: Outcome; failed: string[] }
export interface RunSummary {
  version: 1;
  campaignId: string;
  world: string;
  worldKind: "reference" | "byo";
  model: string;
  executor: "child_process" | "in_process";
  seed: number;
  k: number;
  fuzzBudget: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  policy: { source: string; baseline: boolean };
  scorecard: Scorecard;
  /** scenarioId -> one cell per suite trial, in replica order */
  grid: Record<string, GridCell[]>;
  fuzz?: FuzzStats;
  counterexamples: Counterexample[];
  corpus: { id: string; invariantId: string; status: Counterexample["status"]; passes: number; fails: number; errored: number }[];
  flakes: { trialId: string; invariantId: string; reproRate: number }[];
  trials: number;
  /** agent trials only (the model under test) */
  costUsd: number;
  /** Judge calls, not part of costUsd */
  judgeCostUsd: number;
  cache: { replayedSteps: number; steps: number; hitRate: number };
  notes: string[];
  gate: { passed: boolean; reasons: string[]; minScore: number; failOnNewCounterexample: boolean };
  remote?: { campaignId: string; dashboardUrl?: string };
}

export interface TrialRecord extends Omit<Trial, "input"> { input: Trial["input"]; phase: string }

export function writeRun(dir: string, summary: RunSummary, trials: TrialRecord[], corpus: Counterexample[]): string {
  const rd = ensureDir(join(runsDir(dir), summary.campaignId));
  writeFileSync(join(rd, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(join(rd, "trials.jsonl"), trials.map((t) => JSON.stringify(t)).join("\n") + "\n");
  writeFileSync(join(rd, "counterexamples.json"), JSON.stringify(corpus, null, 2) + "\n");
  return rd;
}

export function resolveRun(dir: string, ref = "latest"): { id: string; path: string } {
  const root = runsDir(dir);
  const ids = existsSync(root) ? readdirSync(root).filter((n) => existsSync(join(root, n, "summary.json"))).sort() : [];
  if (ids.length === 0) throw new CliError("no runs found", "run `faultline test` first");
  const id = ref === "latest" ? ids[ids.length - 1]! : ids.find((i) => i === ref) ?? ids.find((i) => i.startsWith(ref));
  if (!id) throw new CliError(`run "${ref}" not found`, `available: ${ids.slice(-5).join(", ")}`);
  return { id, path: resolve(root, id) };
}
export const readSummary = (runPath: string) => readJson<RunSummary>(join(runPath, "summary.json"));
export const writeSummary = (runPath: string, s: RunSummary) => writeFileSync(join(runPath, "summary.json"), JSON.stringify(s, null, 2) + "\n");
export const readTrials = (runPath: string) => readJsonl<TrialRecord>(join(runPath, "trials.jsonl"));
export function traceLookup(runPath: string): (trialId: string) => TraceEvent[] | undefined {
  const m = new Map(readTrials(runPath).map((t) => [t.input.trialId, t.trace]));
  return (id) => m.get(id);
}

export function resolvePolicy(dir: string, config: FaultlineConfig, flag?: string, cwd = process.cwd()): { policy: CrumplePolicy; source: string; baseline: boolean; path: string } {
  const path = resolve(flag ? cwd : dir, flag ?? config.policy);
  if (existsSync(path)) {
    try { return { policy: loadPolicy(path), source: path, baseline: false, path }; } catch (e) { throw new CliError((e as Error).message); }
  }
  if (flag) throw new CliError(`policy file not found: ${path}`);
  return { policy: BASELINE_POLICY, source: "baseline (no crumple.policy.json yet)", baseline: true, path };
}
