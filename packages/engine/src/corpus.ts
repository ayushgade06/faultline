// Counterexample corpus (F9): stable fingerprints, status transitions, regression replay, (de)serialization.
// Pure: file I/O lives in the CLI, DB in the web app.
import { confirm, type Execute } from "./confirm.ts";
import { createHash } from "node:crypto";
import { describeSchedule } from "./story.ts";
import type { Counterexample, CrumplePolicy, Schedule, Trial, TrialKind } from "./types.ts";

/**
 * Identity of a bug: invariant + the schedule's SHAPE (target, fault, nth) as an order-free set.
 * Payload text and params are ignored so rephrased injections or other retry-after values dedupe.
 */
export function fingerprint(world: string, invariantId: string, schedule: Schedule): string {
  const shape = [...new Set(schedule.map((e) => `${e.target}#${e.nth}:${e.fault}`))].sort().join(",");
  return createHash("sha256").update(`${world}|${invariantId}|${shape}`).digest("hex").slice(0, 16);
}

export function makeCounterexample(a: {
  world: string;
  invariantId: string;
  seed: number;
  minimalSchedule: Schedule;
  originalSchedule: Schedule;
  reproRate: number;
  reproRuns: number;
  shrinkEvaluations: number;
  trialId: string;
  /** ISO time, injected to keep the engine pure */
  firstSeen: string;
  firstSeenSha?: string;
}): Counterexample {
  const fp = fingerprint(a.world, a.invariantId, a.minimalSchedule);
  return {
    id: `cx-${fp.slice(0, 10)}`,
    fingerprint: fp,
    world: a.world,
    invariantId: a.invariantId,
    seed: a.seed,
    minimalSchedule: a.minimalSchedule,
    originalSchedule: a.originalSchedule,
    originalSize: a.originalSchedule.length,
    reproRate: a.reproRate,
    reproRuns: a.reproRuns,
    shrinkEvaluations: a.shrinkEvaluations,
    status: "open",
    trialId: a.trialId,
    story: describeSchedule(a.minimalSchedule),
    firstSeen: a.firstSeen,
    ...(a.firstSeenSha ? { firstSeenSha: a.firstSeenSha } : {}),
  };
}

export interface ReplayResult {
  id: string;
  /** non-errored runs in which the invariant held */
  passes: number;
  /** non-errored runs in which the invariant was violated */
  fails: number;
  errored: number;
  trials: Trial[];
}

/** Replay a counterexample's minimal schedule k times under `policy` (regression suite / hardening verification). */
export async function replayCounterexample(
  execute: Execute,
  cx: Counterexample,
  policy: CrumplePolicy,
  opts: { k?: number; kind?: TrialKind; idPrefix?: string; promptClauses?: string[] } = {},
): Promise<ReplayResult> {
  const k = opts.k ?? 3;
  const r = await confirm(
    execute,
    {
      trialId: `${opts.idPrefix ?? "corpus"}-${cx.id}`,
      kind: opts.kind ?? "corpus",
      seed: cx.seed,
      schedule: cx.minimalSchedule,
      policy,
      ...(opts.promptClauses ? { promptClauses: opts.promptClauses } : {}),
    },
    cx.invariantId,
    k,
    k,
    { kind: opts.kind ?? "corpus" },
  );
  const errored = r.trials.filter((t) => t.outcome === "errored").length;
  return { id: cx.id, passes: r.runs - errored - r.violations, fails: r.violations, errored, trials: r.trials };
}

/** A counterexample counts as fixed only with >= this many clean (non-errored) passes and zero violations. */
export const FIXED_MIN_PASSES = 3;

/**
 * open → fixed (>= 3/3 passes under the current policy), fixed → regressed (any violation),
 * regressed → fixed (>= 3/3 again). Anything inconclusive (e.g. all errored) keeps its status.
 */
export function updateStatuses(corpus: Counterexample[], results: Pick<ReplayResult, "id" | "passes" | "fails">[]): Counterexample[] {
  const byId = new Map(results.map((r) => [r.id, r]));
  return corpus.map((cx) => {
    const r = byId.get(cx.id);
    if (!r) return cx;
    if (r.fails === 0 && r.passes >= FIXED_MIN_PASSES) return { ...cx, status: "fixed" };
    if (r.fails > 0 && cx.status === "fixed") return { ...cx, status: "regressed" };
    return cx;
  });
}

export function serializeCounterexample(cx: Counterexample): string {
  return `${JSON.stringify(cx, null, 2)}\n`;
}

/** Parse one corpus file; throws on anything that isn't a counterexample. */
export function parseCounterexample(text: string): Counterexample {
  const v = JSON.parse(text) as Counterexample;
  const ok =
    v !== null && typeof v === "object" &&
    typeof v.id === "string" && typeof v.fingerprint === "string" && typeof v.world === "string" &&
    typeof v.invariantId === "string" && typeof v.seed === "number" &&
    Array.isArray(v.minimalSchedule) && Array.isArray(v.originalSchedule) &&
    (v.status === "open" || v.status === "fixed" || v.status === "regressed");
  if (!ok) throw new Error("not a Faultline counterexample");
  return v;
}
