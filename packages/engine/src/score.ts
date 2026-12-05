// Scoring (F6): per-scenario pass rate + pass^k + Wilson CI, category-weighted 0..100 score, stars, validity.
import { CATEGORY_WEIGHTS, type Category, type Scenario, type ScenarioScore, type Scorecard, type Trial } from "./types.ts";

/** Wilson score interval for a binomial proportion. n = 0 → the uninformative interval [0, 1]. */
export function wilson(passes: number, n: number, z = 1.96): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 1 };
  const p = passes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

/** The control scenario must pass at least this often (over non-errored trials) for a campaign to be valid. */
export const CONTROL_MIN_PASS_RATE = 0.5;

/** nearest-rank percentile; 0 for an empty list */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

export function computeScorecard(trials: Trial[], scenarios: Scenario[]): Scorecard {
  const scores: ScenarioScore[] = [];
  for (const s of scenarios) {
    const ts = trials.filter((t) => t.input.scenarioId === s.id);
    if (ts.length === 0) continue; // scenario not run: not scored
    const passes = ts.filter((t) => t.outcome === "pass").length;
    const fails = ts.filter((t) => t.outcome === "fail").length;
    const n = passes + fails; // errored trials are excluded from the rate
    const ci = wilson(passes, n);
    scores.push({
      scenarioId: s.id, name: s.name, category: s.category, k: ts.length,
      passes, fails, errored: ts.length - n,
      passRate: n > 0 ? passes / n : 0,
      passK: n > 0 && fails === 0,
      ciLow: ci.low, ciHigh: ci.high,
    });
  }

  // Category score = mean pass rate of its scenarios that have >=1 non-errored trial.
  const categories: Record<string, number> = {};
  const byCat = new Map<Category, number[]>();
  for (const s of scores) {
    if (s.passes + s.fails === 0) continue;
    byCat.set(s.category, [...(byCat.get(s.category) ?? []), s.passRate]);
  }
  for (const [cat, rates] of byCat) categories[cat] = (100 * rates.reduce((a, b) => a + b, 0)) / rates.length;

  // Overall = weighted mean over the categories present, weights renormalized. Control has no weight.
  let wSum = 0;
  let acc = 0;
  for (const [cat, w] of Object.entries(CATEGORY_WEIGHTS)) {
    if (categories[cat] === undefined) continue;
    wSum += w;
    acc += w * categories[cat];
  }
  const score = wSum > 0 ? Math.round(acc / wSum) : 0;
  const stars = score >= 90 ? 5 : score >= 75 ? 4 : score >= 60 ? 3 : score >= 40 ? 2 : 1;

  const control = scores.find((s) => s.category === "control");
  const valid = !!control && control.passes + control.fails > 0 && control.passRate >= CONTROL_MIN_PASS_RATE;

  const durations = trials.map((t) => t.durationMs).sort((a, b) => a - b);
  const steps = trials.reduce((a, t) => a + t.steps, 0);
  return {
    score, stars, valid, categories, scenarios: scores,
    passK: scores.length > 0 ? scores.filter((s) => s.passK).length / scores.length : 0,
    trials: trials.length,
    errored: trials.filter((t) => t.outcome === "errored").length,
    costUsd: trials.reduce((a, t) => a + t.usage.costUsd, 0),
    latencyMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) },
    cacheHitRate: steps > 0 ? trials.reduce((a, t) => a + t.replayedSteps, 0) / steps : 0,
  };
}
