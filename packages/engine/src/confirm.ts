// Statistical confirmation: re-run the same schedule + seed k times and keep the violation only if it
// reproduces at least `need` times. Separates real counterexamples from sampling flukes (F7/F8).
import type { Trial, TrialInput, TrialKind } from "./types.ts";

export type Execute = (input: TrialInput) => Promise<Trial>;

export interface ConfirmResult {
  confirmed: boolean;
  /** violations / non-errored runs */
  reproRate: number;
  /** runs executed (errored included) */
  runs: number;
  /** runs in which `invariantId` failed (not errored) */
  violations: number;
  trials: Trial[];
}

/** did this trial violate the invariant? Errored trials and errored checks never count. */
export function violates(t: Trial, invariantId: string): boolean {
  return t.outcome !== "errored" && t.invariantResults.some((r) => r.id === invariantId && !r.passed && !r.errored);
}

export async function confirm(
  execute: Execute,
  input: TrialInput,
  invariantId: string,
  k = 3,
  need = 2,
  /** earlyExit: stop as soon as the outcome is decided (used by the shrinker to save runs) */
  opts: { earlyExit?: boolean; kind?: TrialKind } = {},
): Promise<ConfirmResult> {
  const trials: Trial[] = [];
  let violations = 0;
  // Run i uses replay stream `sample: i`: run 1 replays the original (sample-0) trial's model prefix; the others
  // are independent draws. Sequential so earlyExit can stop as soon as the outcome is decided.
  for (let i = 0; i < k; i++) {
    const t = await execute({ ...input, trialId: `${input.trialId}.r${i + 1}`, kind: opts.kind ?? "confirm", sample: i });
    trials.push(t);
    if (violates(t, invariantId)) violations++;
    if (opts.earlyExit && (violations >= need || violations + (k - i - 1) < need)) break;
  }
  const nonErrored = trials.filter((t) => t.outcome !== "errored").length;
  return {
    confirmed: violations >= need,
    reproRate: nonErrored > 0 ? violations / nonErrored : 0,
    runs: trials.length,
    violations,
    trials,
  };
}
