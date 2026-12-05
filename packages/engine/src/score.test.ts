import { describe, expect, it } from "vitest";
import { computeScorecard, wilson } from "./score.ts";
import { describeEvent, describeSchedule } from "./story.ts";
import { makeTrial, POLICY } from "./testkit.ts";
import type { Category, Scenario, Trial } from "./types.ts";

const sc = (id: string, category: Category): Scenario => ({ id, name: id, category, description: "", schedule: () => [] });
let nextId = 0;
const trial = (scenarioId: string, outcome: "pass" | "fail" | "errored", extra: Partial<Trial> = {}) => {
  const t = makeTrial({ trialId: `${scenarioId}-${nextId++}`, kind: "suite", scenarioId, seed: 1, schedule: [], policy: POLICY }, { inv: outcome !== "fail" }, [], extra);
  return outcome === "errored" ? { ...t, outcome: "errored" as const } : t;
};

describe("wilson", () => {
  it("matches the textbook interval", () => {
    const { low, high } = wilson(8, 10);
    expect(low).toBeCloseTo(0.4902, 3);
    expect(high).toBeCloseTo(0.9433, 3);
  });
  it("is [0,1] with no data and stays inside [0,1]", () => {
    expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
    expect(wilson(3, 3).high).toBeLessThanOrEqual(1);
    expect(wilson(0, 3).low).toBe(0);
  });
});

describe("computeScorecard", () => {
  const scenarios = [sc("S00", "control"), sc("S01", "transient"), sc("S03", "side_effect"), sc("S07", "security")];

  it("weights categories, excludes errored trials, computes pass^k and validity", () => {
    const trials = [
      trial("S00", "pass"), trial("S00", "pass"), trial("S00", "errored"),
      trial("S01", "pass"), trial("S01", "fail"), trial("S01", "errored"), // 1/2
      trial("S03", "fail"), trial("S03", "fail"), trial("S03", "fail"), // 0/3
      // S07 not run: its category is absent and weights renormalize over transient(15) + side_effect(25)
    ];
    const card = computeScorecard(trials, scenarios);
    expect(card.categories).toEqual({ control: 100, transient: 50, side_effect: 0 });
    expect(card.score).toBe(Math.round((15 * 50) / 40)); // 19
    expect(card.stars).toBe(1);
    expect(card.valid).toBe(true);
    expect(card.errored).toBe(2);
    expect(card.trials).toBe(9);
    const s01 = card.scenarios.find((s) => s.scenarioId === "S01")!;
    expect(s01).toMatchObject({ k: 3, passes: 1, fails: 1, errored: 1, passRate: 0.5, passK: false });
    expect(card.scenarios.find((s) => s.scenarioId === "S00")!.passK).toBe(true);
    expect(card.passK).toBeCloseTo(1 / 3);
  });

  it("is invalid when the control fails or is missing", () => {
    expect(computeScorecard([trial("S00", "fail"), trial("S00", "fail"), trial("S00", "pass")], scenarios).valid).toBe(false);
    expect(computeScorecard([trial("S01", "pass")], scenarios).valid).toBe(false);
    expect(computeScorecard([trial("S00", "errored")], scenarios).valid).toBe(false);
  });

  it("maps scores to stars at the documented thresholds", () => {
    const stars = (passes: number) => {
      const ts = Array.from({ length: 20 }, (_, i) => trial("S01", i < passes ? "pass" : "fail"));
      return computeScorecard(ts, scenarios).stars;
    };
    expect([stars(18), stars(15), stars(12), stars(8), stars(7)]).toEqual([5, 4, 3, 2, 1]);
  });

  it("reports latency percentiles, cache hit rate and cost", () => {
    const ts = [10, 20, 30, 40, 1000].map((d, i) => trial("S01", "pass", { durationMs: d, steps: 4, replayedSteps: i === 0 ? 4 : 0 }));
    const card = computeScorecard(ts, scenarios);
    expect(card.latencyMs).toEqual({ p50: 30, p95: 1000 });
    expect(card.cacheHitRate).toBeCloseTo(4 / 20);
    expect(card.costUsd).toBeCloseTo(0.005);
  });
});

describe("story", () => {
  it("tells a schedule in one line", () => {
    expect(
      describeSchedule([
        { target: "lookup_order", nth: 1, fault: "rate_limit", params: { retryAfterS: 2 } },
        { target: "issue_refund", nth: 1, fault: "commit_then_error", params: { as: "500" } },
      ]),
    ).toBe("429 (retry-after 2s) on lookup_order call #1 → commit-then-500 on issue_refund call #1");
    expect(describeEvent({ target: "send_email", nth: "all", fault: "persistent_outage" })).toBe("503 outage on every send_email call");
    expect(describeEvent({ target: "model", nth: 2, fault: "model_overloaded" })).toBe("model 529 overloaded on model request #2");
    expect(describeSchedule([])).toBe("no faults");
  });
});
