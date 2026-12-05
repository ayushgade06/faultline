import { describe, expect, it, vi } from "vitest";
import type { Scorecard } from "@faultline/engine";
import type { HardeningIteration } from "../lib/contracts.ts";

vi.mock("./index", () => ({ getDb: () => { throw new Error("no db in unit tests"); } }));
const { coverageTracker, cxRowId, fromEngineTrial, hardeningColumns, toHardeningIterations, toTrialRow } = await import("./writes.ts");

const sc = (score: number, passes: number): Scorecard => ({
  score, stars: 3, valid: true, categories: {}, passK: 0, trials: 4, errored: 0, costUsd: 0, latencyMs: { p50: 0, p95: 0 }, cacheHitRate: 0,
  scenarios: [
    { scenarioId: "S00", name: "control", category: "control", k: 2, passes: 2, fails: 0, errored: 0, passRate: 1, passK: true, ciLow: 0, ciHigh: 1 },
    { scenarioId: "S03", name: "timeout", category: "tool_faults", k: 2, passes, fails: 2 - passes, errored: 0, passRate: passes / 2, passK: passes === 2, ciLow: 0, ciHigh: 1 },
  ],
} as unknown as Scorecard);

const trial = {
  input: { trialId: "c1-suite-1", kind: "suite", scenarioId: "S03", seed: 7, schedule: [{ target: "refund", nth: 1, fault: "timeout" }], policy: {} },
  task: { id: "t", prompt: "p", facts: {} },
  trace: [
    { seq: 0, t: 0, type: "tool_call", tool: "lookup", nth: 1, args: {} },
    { seq: 1, t: 1, type: "tool_call", tool: "refund", nth: 1, args: {} },
  ],
  initialState: { a: 1 }, finalState: { a: 2 }, finalText: "done", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
  steps: 3, replayedSteps: 1, durationMs: 1234.6, outcome: "fail", invariantResults: [{ id: "no_double_refund", passed: false }],
};

describe("trial -> row mapping", () => {
  it("maps an engine Trial to a trials row with ordinal, coverage, states and usage", () => {
    const row = toTrialRow("camp", fromEngineTrial(trial as never), 4, 9);
    expect(row).toMatchObject({
      id: "c1-suite-1", campaignId: "camp", ordinal: 4, kind: "suite", scenarioId: "S03", seed: 7, outcome: "fail", coverage: 9,
      initialState: { a: 1 }, finalState: { a: 2 }, finalText: "done", steps: 3, replayedSteps: 1, inputTokens: 10, outputTokens: 5, costUsd: 0.001, durationMs: 1235,
    });
    expect(row.schedule).toEqual(trial.input.schedule);
    expect(row.invariantResults).toEqual(trial.invariantResults);
    expect(row.trace).toHaveLength(2);
  });
  it("nulls what is unknown (CLI uploads carry no world states)", () => {
    const row = toTrialRow("camp", { id: "x", kind: "fuzz", seed: 1, schedule: [], outcome: "pass", invariantResults: [], trace: [] }, 0, null);
    expect(row).toMatchObject({ scenarioId: null, initialState: null, finalState: null, coverage: null, costUsd: null, durationMs: null });
  });
  it("cumulative coverage never decreases and grows only on new behaviour", () => {
    const cov = coverageTracker();
    const a = cov(trial as never);
    expect(cov(trial as never)).toBe(a);
    expect(cov({ ...trial, trace: [...trial.trace, { seq: 2, t: 2, type: "tool_call", tool: "email", nth: 1, args: {} }] } as never)).toBeGreaterThan(a);
  });
  it("counterexample row ids are scoped so the same bug in two campaigns does not collide", () => {
    expect(cxRowId("cx-abc", "11111111-2222")).toBe("11111111-cx-abc");
    expect(cxRowId("cx-abc", "22222222-3333")).not.toBe(cxRowId("cx-abc", "11111111-2222"));
  });
});

describe("hardening contract shape (lib/contracts.ts)", () => {
  const iteration = {
    iteration: 1,
    diagnosis: [{ targetId: "S03", rootCause: "retries refund", evidence: { trialId: "t1", seq: 4 } }, { targetId: "cx-9", rootCause: "no idempotency key", evidence: { trialId: "t2", seq: 1 } }],
    proposed: [], applied: [
      { kind: "policy", path: "tools.refund.retries", value: 0, rationale: "stop retrying", addresses: ["cx-9"] },
      { kind: "prompt_clause", text: "Never refund twice.", rationale: "r", addresses: ["S03"] },
    ],
    dropped: [{ patch: { kind: "policy", path: "bogus", value: 1, rationale: "x", addresses: [] }, error: "unknown knob" }],
    cxResults: [{ id: "cx-9", passes: 3, fails: 0, errored: 0, fixed: true }],
    scorecardB: sc(90, 2), regressions: [],
    gate: { cxFixed: true, scoreImproved: true, noRegression: true, controlPasses: true, accepted: true, reasons: [] },
    candidate: { promptClauses: ["Never refund twice."] },
  };
  const base = { tools: { refund: { retries: 2 } } };

  it("iterations match HardeningIteration", () => {
    const [it] = toHardeningIterations([iteration], sc(60, 1), base as never) as [HardeningIteration];
    expect(it.n).toBe(1);
    expect(it.diagnosis[0]).toEqual({ scenarioId: "S03", rootCause: "retries refund", evidence: { trialId: "t1", seq: 4 } });
    expect(it.diagnosis[1]).toMatchObject({ counterexampleId: "cx-9" });
    expect(it.patches[0]).toMatchObject({ kind: "policy", path: "tools.refund.retries", previous: 2 });
    expect(it.patches[1]).toMatchObject({ kind: "prompt_clause", text: "Never refund twice." });
    expect(it.dropped?.[0]).toMatchObject({ reason: "unknown knob" });
    expect(it.verification?.corpus).toEqual([{ id: "cx-9", passes: 3, runs: 3 }]);
    expect(it.verification?.heldOut[0]).toMatchObject({ id: "S03", passes: 2, runs: 2, baselinePasses: 1, baselineRuns: 2 });
    expect(it.verification?.control.map((c) => c.id)).toEqual(["S00"]);
    expect(it.verdict).toBe("accepted");
  });
  it("completed hardening columns carry before/after summaries and the accepted policy", () => {
    const cols = hardeningColumns({ verdict: "accepted", iterations: [iteration], baselineB: sc(60, 1), policy: iteration.candidate as never, targetedCount: 1 });
    expect(cols.status).toBe("completed");
    expect(cols.verdict).toBe("accepted");
    expect(cols.before).toMatchObject({ scoreB: 60 });
    expect(cols.after).toMatchObject({ scoreB: 90, counterexamplesFixed: 1, counterexamplesTotal: 1, regressions: 0, controlPassed: true });
    expect(cols.candidatePolicy).toEqual(iteration.candidate);
  });
  it("tolerates the CLI upload variant (no scorecardB / candidate, only scoreB)", () => {
    const cli = { iteration: 1, diagnosis: [], proposed: [], applied: [], dropped: [], cxResults: [], regressions: [], gate: { accepted: false, reasons: ["score too low"] }, scoreB: 61 };
    const cols = hardeningColumns({ verdict: "rejected", iterations: [cli], baselineB: sc(60, 1), afterScoreB: 61 });
    expect(cols.iterations[0]).toMatchObject({ n: 1, verdict: "rejected", reasons: ["score too low"] });
    expect(cols.after).toEqual({ scoreB: 61 });
    expect(cols.candidatePolicy).toBeNull();
  });
});
