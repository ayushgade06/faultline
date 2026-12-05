import { describe, expect, it } from "vitest";
import { BASELINE_POLICY } from "@faultline/crumple";
import type { Counterexample, EngineerOutput, IterationFeedback, ScenarioScore, TraceEvent } from "@faultline/engine";
import { adaptEngineer } from "./engineer-adapter.ts";

const cx = { id: "cx-1", invariantId: "one-refund-per-order", story: "commit-then-500 on issue_refund call #1", trialId: "t1" } as Counterexample;
const sc = { scenarioId: "S03", name: "Refund committed, then 500", passRate: 0.33 } as ScenarioScore;
const trace: TraceEvent[] = [
  { seq: 1, t: 0, type: "tool_call", tool: "issue_refund", nth: 1, args: { order_id: "ORD-1" } },
  { seq: 2, t: 1, type: "tool_result", tool: "issue_refund", nth: 1, ok: false, error: { code: "internal", message: "boom", status: 500 } },
];
const out: EngineerOutput = { diagnosis: [], patches: [{ kind: "prompt_clause", text: "x", rationale: "r", addresses: ["cx-1"] }] };

describe("adaptEngineer", () => {
  it("maps engine input to the ai input shape and returns the ai output untouched", async () => {
    let seen: any;
    const eng = adaptEngineer(async (i) => { seen = i; return out; }, (id) => (id === "t1" ? trace : undefined));
    const res = await eng({ iteration: 1, policy: BASELINE_POLICY, counterexamples: [cx], failingScenarios: [sc], feedback: [] });
    expect(res).toBe(out);
    expect(seen.policy).toBe(BASELINE_POLICY);
    expect(seen.counterexamples[0]).toMatchObject({ id: "cx-1", invariantId: "one-refund-per-order", trialId: "t1" });
    expect(seen.counterexamples[0].traceExcerpt).toContain("[1] issue_refund");
    expect(seen.failingScenarios).toEqual([{ id: "S03", name: "Refund committed, then 500", passRate: 0.33 }]);
    expect(seen.previousVerdict).toBeUndefined();
  });
  it("marks missing traces and summarizes the last rejected iteration", async () => {
    let seen: any;
    const fb = {
      iteration: 1, diagnosis: [], proposed: [], dropped: [], regressions: [{ scenarioId: "S01", baseline: 1, candidate: 0.33 }], cxResults: [],
      applied: [{ kind: "policy", path: "tools.*.retry.enabled", value: true, rationale: "r", addresses: [] }],
      gate: { cxFixed: false, scoreImproved: true, noRegression: false, controlPasses: true, accepted: false, reasons: ["counterexample cx-1 not fixed (0/3 pass)"] },
      scoreB: { baseline: 60, candidate: 70 },
    } as unknown as IterationFeedback;
    await adaptEngineer(async (i) => { seen = i; return out; }, () => undefined)({ iteration: 2, policy: BASELINE_POLICY, counterexamples: [cx], failingScenarios: [], feedback: [fb] });
    expect(seen.counterexamples[0].traceExcerpt).toBe("(trace unavailable)");
    expect(seen.previousVerdict).toContain("REJECTED");
    expect(seen.previousVerdict).toContain("tools.*.retry.enabled=true");
    expect(seen.previousVerdict).toContain("not fixed");
    expect(seen.previousVerdict).toContain("S01 100% -> 33%");
  });
});
