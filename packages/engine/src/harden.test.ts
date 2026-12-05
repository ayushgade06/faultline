import { describe, expect, it } from "vitest";
import { makeCounterexample } from "./corpus.ts";
import { harden, type ApplyPatch, type EngineerInput, type EngineerOutput, type EngineerPatch } from "./harden.ts";
import { POLICY, refundAgent } from "./testkit.ts";
import type { Category, CrumplePolicy, Schedule, Scenario, TrialInput } from "./types.ts";

const scenario = (id: string, category: Category, schedule: Schedule): Scenario => ({ id, name: id, category, description: "", schedule: () => schedule });
const world = {
  id: "refunddesk",
  seedSets: { A: [1, 2], B: [101, 102, 103] },
  scenarios: [
    scenario("S00", "control", []),
    scenario("S01", "transient", [{ target: "lookup_order", nth: 1, fault: "rate_limit", params: { retryAfterS: 2 } }]), // baseline fails
    scenario("S02", "transient", [{ target: "lookup_order", nth: 1, fault: "latency", params: { ms: 2000 } }]), // baseline passes
    scenario("S03", "side_effect", [{ target: "issue_refund", nth: 1, fault: "commit_then_error", params: { as: "500" } }]), // baseline fails
  ],
};
const cx = makeCounterexample({
  world: "refunddesk", invariantId: "one-refund-per-order", seed: 1,
  minimalSchedule: [{ target: "issue_refund", nth: 1, fault: "commit_then_error", params: { as: "500" } }],
  originalSchedule: [], reproRate: 1, reproRuns: 3, shrinkEvaluations: 4, trialId: "t", firstSeen: "2026-12-05T00:00:00Z",
});

/** stand-in for crumple's applyPatch: whitelist + bounds, returns a new policy */
const KNOWN: Record<string, (v: unknown) => boolean> = {
  "tools.*.idempotency.enabled": (v) => typeof v === "boolean",
  "tools.*.retry.enabled": (v) => typeof v === "boolean",
  "tools.*.retry.maxAttempts": (v) => typeof v === "number" && v >= 1 && v <= 5,
  "tools.*.timeoutMs": (v) => v === null || (typeof v === "number" && v >= 500 && v <= 60000),
};
const applyPatch: ApplyPatch = (policy, path, value) => {
  const check = KNOWN[path];
  if (!check) return { ok: false, error: `path ${path} is not a knob` };
  if (!check(value)) return { ok: false, error: `value out of bounds for ${path}` };
  const p = structuredClone(policy) as unknown as Record<string, unknown>;
  const keys = path.split(".");
  let o = p;
  for (const k of keys.slice(0, -1)) o = o[k] as Record<string, unknown>;
  o[keys.at(-1)!] = value;
  return { ok: true, policy: p as unknown as CrumplePolicy };
};

const policy = (path: string, value: unknown): EngineerPatch => ({ kind: "policy", path, value, rationale: "r", addresses: [cx.id] });
const GOOD = [policy("tools.*.idempotency.enabled", true), policy("tools.*.retry.enabled", true)];
const REGRESSING = [...GOOD, policy("tools.*.timeoutMs", 500)]; // fixes the CX but makes S02's 2s latency time out

const run = (engineer: (i: EngineerInput) => Promise<EngineerOutput>, maxIterations = 3) => {
  const executed: TrialInput[] = [];
  return {
    executed,
    result: harden({
      execute: async (i) => { executed.push(i); return refundAgent(i); },
      world, baselinePolicy: POLICY, counterexamples: [cx], failingScenarios: [], engineer, applyPatch, maxIterations,
    }),
  };
};

describe("harden", () => {
  it("accepts a real fix: CX fixed, held-out score up, no regression, control passes", async () => {
    const { result, executed } = run(async () => ({ diagnosis: [], patches: GOOD }));
    const r = await result;
    expect(r.verdict).toBe("accepted");
    expect(r.iterations).toHaveLength(1);
    expect(r.baselineB.score).toBe(19);
    expect(r.iterations[0].scorecardB?.score).toBe(100);
    expect(r.iterations[0].cxResults).toEqual([expect.objectContaining({ id: cx.id, passes: 3, fails: 0, fixed: true })]);
    expect(r.policy?.tools["*"].idempotency.enabled).toBe(true);
    expect(POLICY.tools["*"].idempotency.enabled).toBe(false); // baseline untouched
    expect(executed.every((i) => i.kind === "verify")).toBe(true);
    expect(executed.filter((i) => i.seed < 100 && i.scenarioId)).toHaveLength(0); // suite verification only on held-out B
    expect(r.report).toContain("ACCEPTED");
  });

  it("drops invalid patches and records why; keeps prompt clauses in the candidate", async () => {
    const r = await run(async () => ({
      diagnosis: [],
      patches: [
        ...GOOD,
        policy("tools.*.bogus", 1),
        policy("tools.*.retry.maxAttempts", 99),
        { kind: "prompt_clause", text: "Never retry a refund without checking list_refunds first.", rationale: "r", addresses: [cx.id] },
        { kind: "prompt_clause", text: "x".repeat(301), rationale: "r", addresses: [] },
      ],
    })).result;
    const it0 = r.iterations[0];
    expect(it0.dropped.map((d) => d.error)).toEqual([
      "path tools.*.bogus is not a knob",
      "value out of bounds for tools.*.retry.maxAttempts",
      "clause must be 1..300 chars",
    ]);
    expect(it0.applied).toHaveLength(3);
    expect(it0.candidate?.promptClauses).toEqual(["Never retry a refund without checking list_refunds first."]);
    expect(r.verdict).toBe("accepted");
  });

  it("rejects a patch that fixes the counterexample but regresses a held-out scenario", async () => {
    const r = await run(async () => ({ diagnosis: [], patches: REGRESSING }), 1).result;
    expect(r.verdict).toBe("rejected");
    const g = r.iterations[0].gate;
    expect(g).toMatchObject({ cxFixed: true, scoreImproved: true, controlPasses: true, noRegression: false, accepted: false });
    expect(r.iterations[0].regressions).toEqual([{ scenarioId: "S02", baseline: 1, candidate: 0 }]);
    expect(r.policy).toBeUndefined();
  });

  it("rejects a candidate that does not beat baseline + delta", async () => {
    const r = await run(async () => ({ diagnosis: [], patches: [policy("tools.*.retry.maxAttempts", 4)] }), 1).result;
    expect(r.iterations[0].gate.scoreImproved).toBe(false);
    expect(r.iterations[0].gate.cxFixed).toBe(false);
    expect(r.verdict).toBe("rejected");
  });

  it("feeds the verdict back to the engineer and accepts on a later iteration", async () => {
    const inputs: EngineerInput[] = [];
    const r = await run(async (i) => {
      inputs.push(i);
      return { diagnosis: [{ targetId: cx.id, rootCause: "retry without idempotency", evidence: { trialId: "t", seq: 3 } }], patches: i.iteration === 1 ? REGRESSING : GOOD };
    }).result;
    expect(r.verdict).toBe("accepted");
    expect(r.iterations.map((i) => i.gate.accepted)).toEqual([false, true]);
    expect(inputs[0].feedback).toEqual([]);
    expect(inputs[1].feedback).toHaveLength(1);
    expect(inputs[1].feedback[0].gate.reasons.join(" ")).toContain("scenario S02 regressed");
    expect(inputs[1].feedback[0].scoreB).toEqual({ baseline: 19, candidate: 81 });
    expect(inputs[1].counterexamples.map((c) => c.id)).toEqual([cx.id]);
  });

  it("survives engineer failures and empty proposals without weakening the gate", async () => {
    let n = 0;
    const r = await run(async () => {
      if (n++ === 0) throw new Error("refusal");
      return { diagnosis: [], patches: [] };
    }, 2).result;
    expect(r.verdict).toBe("rejected");
    expect(r.iterations[0].gate.reasons).toEqual(["engineer failed: refusal"]);
    expect(r.iterations[1].gate.reasons).toEqual(["no valid patches: candidate equals baseline"]);
  });
});
