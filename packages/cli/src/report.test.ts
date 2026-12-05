import { describe, expect, it } from "vitest";
import type { Counterexample, Scorecard } from "@faultline/engine";
import { renderMarkdown, renderReport, shrinkLine } from "./report.ts";
import type { RunSummary } from "./store.ts";
import { makeStyle, stripAnsi } from "./util.ts";

const cx: Counterexample = {
  id: "cx-1a2b3c", fingerprint: "f", world: "refunddesk", invariantId: "one-refund-per-order", seed: 11,
  minimalSchedule: [{ target: "issue_refund", nth: 1, fault: "commit_then_error", params: { as: "500" } }],
  originalSchedule: Array.from({ length: 5 }, (_, i) => ({ target: "lookup_order", nth: i + 1, fault: "latency" as const })), originalSize: 5,
  reproRate: 1, reproRuns: 3, shrinkEvaluations: 14, status: "open", trialId: "t", story: "commit-then-500 on issue_refund call #1", firstSeen: "2026-01-01T00:00:00Z",
};
const sc = (id: string, name: string, category: string, passes: number, fails: number) => ({ scenarioId: id, name, category, k: passes + fails, passes, fails, errored: 0, passRate: passes / (passes + fails), passK: fails === 0, ciLow: 0, ciHigh: 1 });
const scorecard: Scorecard = {
  score: 62, stars: 3, valid: true, categories: { side_effect: 0, transient: 100 },
  scenarios: [sc("S00", "Control", "control", 1, 0), sc("S03", "Refund committed, then 500", "side_effect", 0, 1)] as Scorecard["scenarios"],
  passK: 0.5, trials: 2, errored: 0, costUsd: 0.02, latencyMs: { p50: 1200, p95: 3400 }, cacheHitRate: 0,
};
const summary: RunSummary = {
  version: 1, campaignId: "c1", world: "refunddesk", worldKind: "reference", model: "claude-haiku-5-5", executor: "in_process", seed: 1, k: 1, fuzzBudget: 12,
  startedAt: "", finishedAt: "", durationMs: 61000, policy: { source: "baseline", baseline: true }, scorecard,
  grid: { S00: [{ outcome: "pass", failed: [] }], S03: [{ outcome: "fail", failed: ["one-refund-per-order"] }] },
  counterexamples: [cx], corpus: [], flakes: [], trials: 40, costUsd: 0.3, judgeCostUsd: 0.05, cache: { replayedSteps: 3, steps: 30, hitRate: 0.1 }, notes: [],
  gate: { passed: false, reasons: ["score 62 < minScore 80"], minScore: 80, failOnNewCounterexample: true },
};

describe("report", () => {
  it("prints the one-line story with repro rate and shrink statistics", () => {
    expect(shrinkLine(cx)).toBe("shrunk 5 → 1 faults in 14 evaluations");
    const text = renderReport(summary, makeStyle(false));
    expect(text).toContain("62/100");
    expect(text).toContain("★★★☆☆");
    expect(text).toContain("commit-then-500 on issue_refund call #1");
    expect(text).toContain("reproduced 3/3 (100%)");
    expect(text).toContain("shrunk 5 → 1 faults in 14 evaluations");
    expect(text).toMatch(/cost \$0\.30 agent \+ \$0\.05 judge/);
    expect(text).toContain("cache hit 10% (3/30 steps)");
    expect(text).toContain(".faultline/runs/c1");
  });
  it("suite grid carries text, not only colour; NO_COLOR output has no escape codes", () => {
    const text = renderReport(summary, makeStyle(false));
    expect(text).toMatch(/S03\s+Refund committed, then 500\s+✗\s+FAIL\s+0\/1/);
    expect(text).toMatch(/S00\s+Control\s+✓\s+PASS\s+1\/1/);
    expect(text).not.toMatch(/\x1b\[/);
    expect(stripAnsi(renderReport(summary, makeStyle(true)))).toBe(text);
  });
  it("markdown report for the PR summary", () => {
    const md = renderMarkdown(summary);
    expect(md).toContain("## Faultline: 62/100");
    expect(md).toContain("gate FAILED");
    expect(md).toContain("`faultline replay cx-1a2b3c`");
  });
});
