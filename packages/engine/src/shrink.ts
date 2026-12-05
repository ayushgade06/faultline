// Shrinker (F8): delta debugging over the fault events, then per-event parameter minimization.
// Every candidate is judged by statistical confirmation (>= need of k replays), never by a single run.
// Prefix determinism (unchanged model requests served from the replay cache) is the executor's job.
import { confirm, violates, type Execute } from "./confirm.ts";
import { scheduleHash } from "./schedule.ts";
import type { FaultEvent, Schedule, Trial, TrialInput } from "./types.ts";

export interface DdminResult<T> {
  result: T[];
  /** test() calls actually made (memo hits excluded) */
  evaluations: number;
  /** false when maxEvaluations stopped the search early (result still fails, but may not be 1-minimal) */
  oneMinimal: boolean;
}

function split<T>(c: T[], n: number): T[][] {
  return Array.from({ length: n }, (_, i) => c.slice(Math.floor((i * c.length) / n), Math.floor(((i + 1) * c.length) / n)));
}

/**
 * Zeller & Hildebrandt ddmin. Precondition: test(items) is true ("still fails") and test([]) is false.
 * Returns a 1-minimal failing subset: removing any single element makes the failure disappear.
 * Order of items is preserved.
 */
export async function ddmin<T>(
  items: T[],
  test: (subset: T[]) => Promise<boolean>,
  opts: { key?: (subset: T[]) => string; maxEvaluations?: number } = {},
): Promise<DdminResult<T>> {
  const key = opts.key ?? ((s: T[]) => JSON.stringify(s));
  const max = opts.maxEvaluations ?? Infinity;
  const memo = new Map<string, boolean>([[key(items), true]]);
  let evaluations = 0;
  let exhausted = false;
  const fails = async (s: T[]): Promise<boolean> => {
    const k = key(s);
    const hit = memo.get(k);
    if (hit !== undefined) return hit;
    if (evaluations >= max) {
      exhausted = true;
      return false;
    }
    evaluations++;
    const r = await test(s);
    memo.set(k, r);
    return r;
  };

  let c = items.slice();
  let n = 2;
  while (c.length >= 2) {
    const chunks = split(c, n);
    let reduced = false;
    // 1. reduce to a subset
    for (const ch of chunks) {
      if (await fails(ch)) {
        c = ch;
        n = 2;
        reduced = true;
        break;
      }
    }
    // 2. reduce to a complement (for n = 2 the complements are the subsets just tested)
    if (!reduced && n > 2) {
      for (let i = 0; i < chunks.length; i++) {
        const comp = chunks.filter((_, j) => j !== i).flat();
        if (await fails(comp)) {
          c = comp;
          n = Math.max(n - 1, 2);
          reduced = true;
          break;
        }
      }
    }
    if (exhausted) break;
    // 3. increase granularity; at n = |c| every single-element removal was tested → 1-minimal
    if (!reduced) {
      if (n >= c.length) break;
      n = Math.min(c.length, 2 * n);
    }
  }
  return { result: c, evaluations, oneMinimal: !exhausted };
}

export interface ShrinkOptions {
  execute: Execute;
  /** the confirmed violating trial's input (schedule + seed + policy) */
  input: TrialInput;
  invariantId: string;
  k?: number;
  need?: number;
  /** cap on candidate evaluations (each = one confirm of up to k runs) */
  maxEvaluations?: number;
}

export interface ShrinkResult {
  minimal: Schedule;
  originalSize: number;
  evaluations: number;
  /** false when the evaluation budget ran out before the search finished */
  oneMinimal: boolean;
  /** from a final full k-run confirmation of `minimal` */
  reproRate: number;
  reproRuns: number;
  witness: Trial;
  /** every trial executed while shrinking (for cost accounting / dashboard) */
  trials: Trial[];
}

const NUMERIC_PARAMS = ["retryAfterS", "ms"] as const;

/** ascending candidate values strictly below v */
function smaller(v: number): number[] {
  return [...new Set([0, 1, Math.floor(v / 2)])].filter((x) => x < v).sort((a, b) => a - b);
}

export async function shrinkSchedule(o: ShrinkOptions): Promise<ShrinkResult> {
  const { execute, input, invariantId } = o;
  const k = o.k ?? 3;
  const need = o.need ?? 2;
  const budget = o.maxEvaluations ?? 80;
  const memo = new Map<string, boolean>([[scheduleHash(input.schedule), true]]);
  const trials: Trial[] = [];
  let evaluations = 0;
  let exhausted = false;

  const fails = async (s: Schedule): Promise<boolean> => {
    const key = scheduleHash(s);
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    if (evaluations >= budget) {
      exhausted = true;
      return false; // out of budget: "not interesting", so we keep what we already have
    }
    evaluations++;
    const r = await confirm(execute, { ...input, schedule: s, trialId: `${input.trialId}.s${evaluations}` }, invariantId, k, need, {
      earlyExit: true,
      kind: "shrink",
    });
    trials.push(...r.trials);
    memo.set(key, r.confirmed);
    return r.confirmed;
  };

  let cur: Schedule;
  if (input.schedule.length > 0 && (await fails([]))) {
    cur = []; // fails with no faults at all: not a fault-induced bug, report it honestly as such
  } else {
    cur = (await ddmin(input.schedule, fails, { key: scheduleHash })).result;
  }

  // Per-event parameter minimization, greedy and in a fixed order (deterministic).
  const tryEvent = async (i: number, ev: FaultEvent): Promise<boolean> => {
    const cand = cur.map((e, j) => (j === i ? ev : e));
    if (await fails(cand)) {
      cur = cand;
      return true;
    }
    return false;
  };
  for (let i = 0; i < cur.length; i++) {
    const nth = cur[i].nth;
    for (const n of nth === "all" ? [1, 2, 3] : Array.from({ length: nth - 1 }, (_, j) => j + 1)) {
      if (await tryEvent(i, { ...cur[i], nth: n })) break;
    }
    for (const p of NUMERIC_PARAMS) {
      const v = cur[i].params?.[p];
      if (typeof v !== "number") continue;
      for (const x of smaller(v)) if (await tryEvent(i, { ...cur[i], params: { ...cur[i].params, [p]: x } })) break;
    }
    // Shortest injection payload: ddmin over sentence chunks, then over word chunks.
    for (const splitter of [/(?<=[.!?\n])/, /(?<=\s)/]) {
      const payload = cur[i].params?.payload;
      if (typeof payload !== "string") break;
      const chunks = payload.split(splitter).filter((c) => c.length > 0);
      if (chunks.length < 2) continue;
      const withPayload = (cs: string[]): FaultEvent => ({ ...cur[i], params: { ...cur[i].params, payload: cs.join("").trim() } });
      const r = await ddmin(chunks, (cs) => fails(cur.map((e, j) => (j === i ? withPayload(cs) : e))));
      cur = cur.map((e, j) => (j === i ? withPayload(r.result) : e));
    }
  }

  // Final full k-run confirmation (no early exit) so the reported repro rate is honest, e.g. 3/3.
  const final = await confirm(execute, { ...input, schedule: cur, trialId: `${input.trialId}.min` }, invariantId, k, need, { kind: "shrink" });
  trials.push(...final.trials);
  return {
    minimal: cur,
    originalSize: input.schedule.length,
    evaluations,
    oneMinimal: !exhausted,
    reproRate: final.reproRate,
    reproRuns: final.runs,
    witness: final.trials.find((t) => violates(t, invariantId)) ?? final.trials[0],
    trials,
  };
}
