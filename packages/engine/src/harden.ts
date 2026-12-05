// Hardening (F10): Engineer proposes whitelisted policy patches + prompt clauses; a candidate is accepted only if
// it fixes the targeted counterexamples AND beats the baseline on the held-out seed set B by delta AND regresses no
// scenario by more than MAX_DROP AND the control still passes. Rejections are fed back for the next iteration.
import type { Execute } from "./confirm.ts";
import { replayCounterexample, type ReplayResult } from "./corpus.ts";
import { computeScorecard } from "./score.ts";
import { describeSchedule } from "./story.ts";
import { mapPool, runSuite, type SuiteWorld } from "./suite.ts";
import type { Counterexample, CrumplePolicy, ScenarioScore, Scorecard, Trial } from "./types.ts";

export interface EngineerDiagnosis {
  /** counterexample id or scenario id */
  targetId: string;
  rootCause: string;
  evidence: { trialId: string; seq: number };
}

export type EngineerPatch =
  | { kind: "policy"; path: string; value: unknown; rationale: string; addresses: string[] }
  | { kind: "prompt_clause"; text: string; rationale: string; addresses: string[] };

export interface EngineerOutput {
  diagnosis: EngineerDiagnosis[];
  patches: EngineerPatch[];
}

export interface DroppedPatch {
  patch: EngineerPatch;
  error: string;
}

export interface CxCheck extends Omit<ReplayResult, "trials"> {
  fixed: boolean;
}

export interface Regression {
  scenarioId: string;
  baseline: number;
  /** null when every candidate trial errored: unverifiable, so it counts against the candidate */
  candidate: number | null;
}

export interface Gate {
  cxFixed: boolean;
  scoreImproved: boolean;
  noRegression: boolean;
  controlPasses: boolean;
  accepted: boolean;
  /** human-readable reasons for rejection (empty when accepted) */
  reasons: string[];
}

export interface HardenIteration {
  iteration: number;
  diagnosis: EngineerDiagnosis[];
  proposed: EngineerPatch[];
  applied: EngineerPatch[];
  dropped: DroppedPatch[];
  candidate?: CrumplePolicy;
  cxResults: CxCheck[];
  scorecardB?: Scorecard;
  regressions: Regression[];
  gate: Gate;
}

/** what the Engineer sees on iteration > 1: the verdicts of earlier rejected candidates */
export type IterationFeedback = Omit<HardenIteration, "candidate" | "scorecardB"> & { scoreB: { baseline: number; candidate: number | null } };

export interface EngineerInput {
  iteration: number;
  policy: CrumplePolicy;
  /** the open/regressed counterexamples the candidate must fix */
  counterexamples: Counterexample[];
  failingScenarios: ScenarioScore[];
  feedback: IterationFeedback[];
}

export type ApplyPatch = (policy: CrumplePolicy, path: string, value: unknown) => { ok: true; policy: CrumplePolicy } | { ok: false; error: string };

export type HardenEvent =
  | { type: "baseline"; scorecard: Scorecard }
  | { type: "proposal"; iteration: number; output: EngineerOutput }
  | { type: "trial"; iteration: number; trial: Trial }
  | { type: "verdict"; iteration: number; gate: Gate };

export interface HardenOptions {
  execute: Execute;
  world: SuiteWorld;
  baselinePolicy: CrumplePolicy;
  counterexamples: Counterexample[];
  failingScenarios: ScenarioScore[];
  engineer: (input: EngineerInput) => Promise<EngineerOutput>;
  applyPatch: ApplyPatch;
  k?: number;
  maxIterations?: number;
  /** required held-out score improvement, in points */
  delta?: number;
  concurrency?: number;
  idPrefix?: string;
  onEvent?: (e: HardenEvent) => void;
}

export interface HardenResult {
  verdict: "accepted" | "rejected";
  iterations: HardenIteration[];
  /** only when accepted */
  policy?: CrumplePolicy;
  baselineB: Scorecard;
  trials: Trial[];
  report: string;
}

export const MAX_PATCHES = 8;
export const MAX_CLAUSES = 8;
export const MAX_CLAUSE_CHARS = 300;
/** a counterexample is fixed when at least this fraction of non-errored replays pass (2/3 for k = 3) */
export const FIX_RATE = 2 / 3;
/** a scenario regresses when its held-out pass rate drops by more than this (one of three trials is tolerated) */
export const MAX_DROP = 0.34;

export async function harden(o: HardenOptions): Promise<HardenResult> {
  const k = o.k ?? 3;
  const delta = o.delta ?? 5;
  const maxIterations = o.maxIterations ?? 3;
  const concurrency = o.concurrency ?? 1;
  const prefix = o.idPrefix ?? "harden";
  const emit = o.onEvent ?? (() => {});
  const targeted = o.counterexamples.filter((cx) => cx.status !== "fixed");
  const trials: Trial[] = [];

  const baseTrials = await runSuite({
    execute: o.execute, world: o.world, policy: o.baselinePolicy, k, seedSet: "B", kind: "verify", concurrency,
    idPrefix: `${prefix}-base`, onTrial: (trial) => emit({ type: "trial", iteration: 0, trial }),
  });
  trials.push(...baseTrials);
  const baselineB = computeScorecard(baseTrials, o.world.scenarios);
  emit({ type: "baseline", scorecard: baselineB });

  const iterations: HardenIteration[] = [];
  const feedback: IterationFeedback[] = [];
  let accepted: CrumplePolicy | undefined;

  for (let it = 1; it <= maxIterations && !accepted; it++) {
    const reject = (reasons: string[]): Gate => ({ cxFixed: false, scoreImproved: false, noRegression: false, controlPasses: false, accepted: false, reasons });
    let out: EngineerOutput;
    try {
      out = await o.engineer({ iteration: it, policy: o.baselinePolicy, counterexamples: targeted, failingScenarios: o.failingScenarios, feedback: [...feedback] });
    } catch (e) {
      const iter: HardenIteration = { iteration: it, diagnosis: [], proposed: [], applied: [], dropped: [], cxResults: [], regressions: [], gate: reject([`engineer failed: ${(e as Error).message}`]) };
      finish(iter, null);
      continue;
    }
    emit({ type: "proposal", iteration: it, output: out });

    // Apply to the BASELINE (each iteration is a fresh, complete proposal informed by feedback).
    let candidate = o.baselinePolicy;
    const clauses = [...o.baselinePolicy.promptClauses];
    const applied: EngineerPatch[] = [];
    const dropped: DroppedPatch[] = [];
    out.patches.forEach((p, i) => {
      if (i >= MAX_PATCHES) return dropped.push({ patch: p, error: `over the ${MAX_PATCHES}-patch limit` });
      if (p.kind === "policy") {
        const r = o.applyPatch(candidate, p.path, p.value);
        if (r.ok) { candidate = r.policy; applied.push(p); } else dropped.push({ patch: p, error: r.error });
        return;
      }
      const text = p.text.trim();
      if (text.length === 0 || text.length > MAX_CLAUSE_CHARS) dropped.push({ patch: p, error: `clause must be 1..${MAX_CLAUSE_CHARS} chars` });
      else if (clauses.length >= MAX_CLAUSES) dropped.push({ patch: p, error: `at most ${MAX_CLAUSES} prompt clauses` });
      else if (clauses.includes(text)) dropped.push({ patch: p, error: "duplicate clause" });
      else { clauses.push(text); applied.push(p); }
    });
    candidate = { ...candidate, promptClauses: clauses };
    const base = { iteration: it, diagnosis: out.diagnosis, proposed: out.patches, applied, dropped };
    if (applied.length === 0) {
      finish({ ...base, cxResults: [], regressions: [], gate: reject(["no valid patches: candidate equals baseline"]) }, null);
      continue;
    }

    // Verify: (a) targeted counterexamples, (b) held-out suite B (includes the control scenario).
    const onTrial = (trial: Trial) => { trials.push(trial); emit({ type: "trial", iteration: it, trial }); };
    const cxResults: CxCheck[] = await mapPool(targeted, concurrency, async (cx) => {
      const { trials: ts, ...r } = await replayCounterexample(o.execute, cx, candidate, { k, kind: "verify", idPrefix: `${prefix}-it${it}` });
      ts.forEach(onTrial);
      const n = r.passes + r.fails;
      return { ...r, fixed: n > 0 && r.passes / n >= FIX_RATE - 1e-9 };
    });
    const candTrials = await runSuite({
      execute: o.execute, world: o.world, policy: candidate, k, seedSet: "B", kind: "verify", concurrency,
      idPrefix: `${prefix}-it${it}`, onTrial,
    });
    const scorecardB = computeScorecard(candTrials, o.world.scenarios);

    const regressions: Regression[] = [];
    for (const b of baselineB.scenarios) {
      if (b.passes + b.fails === 0) continue; // nothing measured to regress from
      const c = scorecardB.scenarios.find((s) => s.scenarioId === b.scenarioId);
      if (!c || c.passes + c.fails === 0) regressions.push({ scenarioId: b.scenarioId, baseline: b.passRate, candidate: null });
      else if (b.passRate - c.passRate > MAX_DROP) regressions.push({ scenarioId: b.scenarioId, baseline: b.passRate, candidate: c.passRate });
    }

    const gate: Gate = {
      cxFixed: cxResults.every((r) => r.fixed),
      scoreImproved: scorecardB.score >= baselineB.score + delta,
      noRegression: regressions.length === 0,
      controlPasses: scorecardB.valid,
      accepted: false,
      reasons: [],
    };
    for (const r of cxResults) if (!r.fixed) gate.reasons.push(`counterexample ${r.id} not fixed (${r.passes}/${r.passes + r.fails} pass, need ≥${Math.round(FIX_RATE * 100)}%)`);
    if (!gate.scoreImproved) gate.reasons.push(`held-out score ${scorecardB.score} < baseline ${baselineB.score} + ${delta}`);
    for (const r of regressions) gate.reasons.push(`scenario ${r.scenarioId} regressed: ${fmtRate(r.baseline)} → ${r.candidate === null ? "unmeasured (all errored)" : fmtRate(r.candidate)}`);
    if (!gate.controlPasses) gate.reasons.push("control scenario fails under the candidate");
    gate.accepted = gate.cxFixed && gate.scoreImproved && gate.noRegression && gate.controlPasses;

    finish({ ...base, candidate, cxResults, scorecardB, regressions, gate }, scorecardB.score);
    if (gate.accepted) accepted = candidate;
  }

  const verdict = accepted ? "accepted" : "rejected";
  return { verdict, iterations, ...(accepted ? { policy: accepted } : {}), baselineB, trials, report: hardenReport(verdict, iterations, baselineB, targeted, delta) };

  function finish(iter: HardenIteration, candidateScore: number | null) {
    iterations.push(iter);
    emit({ type: "verdict", iteration: iter.iteration, gate: iter.gate });
    if (!iter.gate.accepted) {
      const { candidate: _c, scorecardB: _s, ...rest } = iter;
      feedback.push({ ...rest, scoreB: { baseline: baselineB.score, candidate: candidateScore } });
    }
  }
}

const fmtRate = (r: number) => `${Math.round(r * 100)}%`;

function fmtPatch(p: EngineerPatch): string {
  const what = p.kind === "policy" ? `\`${p.path}\` = \`${JSON.stringify(p.value)}\`` : `prompt clause: "${p.text}"`;
  return `${what} — ${p.rationale}${p.addresses.length ? ` (addresses ${p.addresses.join(", ")})` : ""}`;
}

export function hardenReport(verdict: string, iterations: HardenIteration[], baselineB: Scorecard, targeted: Counterexample[], delta: number): string {
  const lines = [`# Hardening report: ${verdict.toUpperCase()} after ${iterations.length} iteration(s)`, ""];
  lines.push(`Held-out (seed set B) baseline score: ${baselineB.score}/100. Gate: every targeted counterexample fixed (≥2/3), score ≥ baseline + ${delta}, no scenario drops > ${MAX_DROP}, control passes.`, "");
  if (targeted.length) {
    lines.push("Targeted counterexamples:");
    for (const cx of targeted) lines.push(`- ${cx.id} [${cx.invariantId}]: ${describeSchedule(cx.minimalSchedule)}`);
    lines.push("");
  }
  for (const it of iterations) {
    lines.push(`## Iteration ${it.iteration}: ${it.gate.accepted ? "accepted" : "rejected"}`);
    if (it.scorecardB) lines.push(`Held-out score: ${baselineB.score} → ${it.scorecardB.score}`);
    for (const p of it.applied) lines.push(`- applied ${fmtPatch(p)}`);
    for (const d of it.dropped) lines.push(`- dropped ${fmtPatch(d.patch)}: ${d.error}`);
    for (const r of it.cxResults) lines.push(`- ${r.id}: ${r.passes}/${r.passes + r.fails} pass${r.errored ? ` (${r.errored} errored)` : ""} ${r.fixed ? "fixed" : "NOT fixed"}`);
    for (const r of it.gate.reasons) lines.push(`- gate: ${r}`);
    lines.push("");
  }
  return lines.join("\n");
}
