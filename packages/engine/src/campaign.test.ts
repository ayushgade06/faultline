import { describe, expect, it } from "vitest";
import { runCampaign, type CampaignEvent } from "./campaign.ts";
import { POLICY, REFUND_TOOLS, refundAgent } from "./testkit.ts";
import type { Category, Schedule, Scenario, TrialInput } from "./types.ts";

const scenario = (id: string, category: Category, schedule: Schedule): Scenario => ({ id, name: id, category, description: "", schedule: () => schedule });
const world = {
  id: "refunddesk",
  tools: REFUND_TOOLS,
  seedSets: { A: [1, 2, 3], B: [101, 102, 103] },
  scenarios: [
    scenario("S00", "control", []),
    scenario("S01", "transient", [{ target: "lookup_order", nth: 2, fault: "rate_limit", params: { retryAfterS: 2 } }]),
  ],
};
const execute = async (i: TrialInput) => refundAgent(i);
const now = () => "2026-12-05T00:00:00.000Z";

describe("runCampaign", () => {
  it("suite → fuzz → confirm → shrink → counterexample, then the corpus replays it as a regression", async () => {
    const events: CampaignEvent[] = [];
    const r = await runCampaign({ execute, world, policy: POLICY, k: 2, fuzzBudget: 40, seed: 1, now, onEvent: (e) => events.push(e) });

    expect(r.scorecard.valid).toBe(true);
    expect(r.scorecard.scenarios.map((s) => s.scenarioId)).toEqual(["S00", "S01"]);
    const dbl = r.counterexamples.find((c) => c.invariantId === "one-refund-per-order");
    expect(dbl).toBeDefined();
    expect(dbl!.minimalSchedule).toHaveLength(1);
    expect(dbl!.minimalSchedule[0]).toMatchObject({ target: "issue_refund", nth: 1, fault: "commit_then_error" });
    expect(dbl!.reproRate).toBe(1);
    expect(dbl!.story).toMatch(/^commit-then-(500|timeout) on issue_refund call #1$/);
    // the witness trial really exists among executed trials
    expect(r.trials.some((t) => t.input.trialId === dbl!.trialId)).toBe(true);
    // no two counterexamples share a fingerprint
    expect(new Set(r.counterexamples.map((c) => c.fingerprint)).size).toBe(r.counterexamples.length);

    const phases = events.filter((e) => e.type === "phase").map((e) => (e as { phase: string }).phase);
    expect(phases).toEqual(["suite", "fuzz", "shrink"]);
    expect(events.at(-1)).toMatchObject({ type: "done", counterexamples: r.counterexamples.length });
    expect(events.filter((e) => e.type === "trial")).toHaveLength(r.trials.length);
    expect(r.costUsd).toBeCloseTo(r.trials.length * 0.001);

    // Second campaign: same bugs under a fixed policy → corpus entries become fixed and are not re-reported.
    const fixedPolicy = structuredClone(POLICY);
    fixedPolicy.tools["*"].idempotency.enabled = true;
    const r2 = await runCampaign({ execute, world, policy: fixedPolicy, k: 2, fuzzBudget: 20, seed: 2, now, corpus: r.corpus });
    const again = r2.corpus.find((c) => c.id === dbl!.id)!;
    expect(again.status).toBe("fixed");
    expect(r2.counterexamples.some((c) => c.fingerprint === dbl!.fingerprint)).toBe(false);
    expect(r2.trials.filter((t) => t.input.kind === "corpus").length).toBe(3 * r.corpus.length);
  });

  it("is deterministic for a fixed seed", async () => {
    const a = await runCampaign({ execute, world, policy: POLICY, k: 1, fuzzBudget: 24, seed: 9, now });
    const b = await runCampaign({ execute, world, policy: POLICY, k: 1, fuzzBudget: 24, seed: 9, now, concurrency: 4 });
    expect(b.counterexamples).toEqual(a.counterexamples);
    expect(b.trials.map((t) => t.input.trialId).sort()).toEqual(a.trials.map((t) => t.input.trialId).sort());
  });
});
