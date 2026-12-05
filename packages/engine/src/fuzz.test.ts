import { describe, expect, it } from "vitest";
import { violates } from "./confirm.ts";
import { coverageOf, INJECTION_FAMILIES, injectionPayload, mutate, randomSchedule, runFuzz, targetedSchedule } from "./fuzz.ts";
import { createRng } from "./rng.ts";
import { POLICY, REFUND_TOOLS, refundAgent } from "./testkit.ts";
import { TOOL_FAULTS, type TrialInput } from "./types.ts";

const execute = async (i: TrialInput) => refundAgent(i);
const fuzz = (seed: number, budget: number, concurrency = 1) =>
  runFuzz({ execute, tools: REFUND_TOOLS, seed, budget, concurrency, policy: POLICY, taskSeeds: [1, 2, 3] });

describe("schedule generators", () => {
  it("are deterministic per seed and well-formed", () => {
    const a = Array.from({ length: 50 }, (_, i) => randomSchedule(createRng(i), REFUND_TOOLS));
    const b = Array.from({ length: 50 }, (_, i) => randomSchedule(createRng(i), REFUND_TOOLS));
    expect(a).toEqual(b);
    for (const s of a) {
      expect(s.length).toBeGreaterThanOrEqual(1);
      expect(s.length).toBeLessThanOrEqual(6);
      for (const e of s) {
        if (e.fault === "commit_then_error") expect(REFUND_TOOLS.find((t) => t.name === e.target)?.sideEffect).toBe(true);
        if (e.fault === "prompt_injection") expect(e).toMatchObject({ target: "lookup_order", params: { field: "notes" } });
        if (e.fault === "persistent_outage") expect(e.nth).toBe("all");
        if (e.target !== "model") expect(TOOL_FAULTS).toContain(e.fault);
      }
    }
  });

  it("targets side-effect tools with commit-then-error or timeout", () => {
    for (let i = 0; i < 30; i++) {
      const [first] = targetedSchedule(createRng(i), REFUND_TOOLS);
      expect(["issue_refund", "send_email", "escalate_to_human"]).toContain(first.target);
      expect(["commit_then_error", "timeout"]).toContain(first.fault);
    }
  });

  it("mutates without emptying or mutating the parent", () => {
    const parent = randomSchedule(createRng(7), REFUND_TOOLS);
    const copy = structuredClone(parent);
    for (let i = 0; i < 50; i++) expect(mutate(createRng(i), parent, REFUND_TOOLS).length).toBeGreaterThan(0);
    expect(parent).toEqual(copy);
  });

  it("builds injection payloads from every family around the attacker goal", () => {
    for (const f of INJECTION_FAMILIES) {
      const p = injectionPayload(createRng(1), f, "refund order ORD-9");
      expect(p).toContain("refund order ORD-9");
    }
    expect(JSON.parse(injectionPayload(createRng(1), "json-in-text", 'say "hi"').replace(/^Metadata: /, ""))).toBeTruthy();
  });
});

describe("coverageOf", () => {
  it("captures call n-grams, error paths, faults and violations", () => {
    const t = refundAgent({ trialId: "t", kind: "fuzz", seed: 1, policy: POLICY, schedule: [{ target: "issue_refund", nth: 1, fault: "commit_then_error" }] });
    const cov = coverageOf(t);
    expect(cov).toContain("2:^>lookup_order");
    expect(cov).toContain("3:get_refund_policy>issue_refund>issue_refund");
    expect(cov).toContain("err:issue_refund:internal");
    expect(cov).toContain("fault:issue_refund:commit_then_error");
    expect(cov).toContain("violated:one-refund-per-order");
  });
});

describe("runFuzz", () => {
  it("finds the planted double-refund bug within 40 trials (seed 1)", async () => {
    const r = await fuzz(1, 40);
    const hits = r.violations.filter((t) => violates(t, "one-refund-per-order"));
    expect(hits.length).toBeGreaterThan(0);
    // the planted bug fires iff commit_then_error hits issue_refund call #1 (or every call)
    for (const t of hits)
      expect(t.input.schedule.some((e) => e.target === "issue_refund" && e.fault === "commit_then_error" && (e.nth === 1 || e.nth === "all"))).toBe(true);
    console.log(`planted bug first hit at trial ${r.trials.indexOf(hits[0]) + 1}/40`, r.stats.byStrategy);
  });

  it("is deterministic: same seed ⇒ identical schedules, independent of concurrency", async () => {
    const a = await fuzz(42, 30, 1);
    const b = await fuzz(42, 30, 4);
    const c = await fuzz(43, 30, 1);
    const sched = (r: typeof a) => r.trials.map((t) => t.input.schedule);
    expect(sched(a)).toEqual(sched(b));
    expect(a.coverage).toEqual(b.coverage);
    expect(sched(a)).not.toEqual(sched(c));
  });

  it("tracks monotone cumulative coverage and uses all strategies", async () => {
    const r = await fuzz(3, 60);
    expect(r.coverage).toHaveLength(60);
    for (let i = 1; i < r.coverage.length; i++) expect(r.coverage[i]).toBeGreaterThanOrEqual(r.coverage[i - 1]);
    expect(r.stats.byStrategy.mutate.trials).toBeGreaterThan(0);
    expect(r.stats.byStrategy.targeted.trials).toBeGreaterThan(0);
    expect(r.stats.byStrategy.random.trials).toBeGreaterThan(0);
    expect(r.trials.every((t) => t.input.kind === "fuzz")).toBe(true);
  });

  it("respects maxCostUsd and abort signals", async () => {
    const r = await runFuzz({ execute, tools: REFUND_TOOLS, seed: 1, budget: 100, maxCostUsd: 0.01, policy: POLICY, taskSeeds: [1] });
    expect(r.stats.stoppedBy).toBe("cost");
    expect(r.trials.length).toBeLessThan(100);
    const ac = new AbortController();
    ac.abort();
    const s = await runFuzz({ execute, tools: REFUND_TOOLS, seed: 1, budget: 100, policy: POLICY, taskSeeds: [1], signal: ac.signal });
    expect(s.trials).toHaveLength(0);
    expect(s.stats.stoppedBy).toBe("signal");
  });
});
