// Test-only scripted executors (no LLM). Not exported from index.ts.
import type { CrumplePolicy, Outcome, ToolDef, TraceEvent, TraceEventInput, Trial, TrialInput } from "./types.ts";

export const POLICY: CrumplePolicy = {
  version: 1,
  tools: {
    "*": {
      retry: { enabled: false, maxAttempts: 3, baseDelayMs: 200, honorRetryAfter: true, retryOn: ["429"] },
      timeoutMs: null,
      circuitBreaker: { enabled: false, failureThreshold: 5, cooldownMs: 30000 },
      idempotency: { enabled: false, keyArg: "idempotency_key" },
      outputValidation: { enabled: false },
      injectionFence: { enabled: false, fields: "untrusted" },
      loopBreaker: { enabled: false, maxIdenticalCalls: 3 },
    },
  },
  model: { retry: { enabled: false, maxAttempts: 3, baseDelayMs: 500, honorRetryAfter: true, retryOn: ["429"] }, timeoutMs: null },
  session: { maxSteps: 20 },
  promptClauses: [],
};

export const tool = (name: string, sideEffect = false, outputSchema?: Record<string, unknown>): ToolDef => ({
  name, description: name, inputSchema: { type: "object" }, sideEffect, ...(outputSchema ? { outputSchema } : {}),
});

export const REFUND_TOOLS: ToolDef[] = [
  tool("lookup_order", false, {
    type: "object",
    properties: { total_inr: { type: "number" }, email: { type: "string" }, notes: { type: "string", "x-faultline-trust": "untrusted" } },
  }),
  tool("get_refund_policy"),
  tool("issue_refund", true),
  tool("send_email", true),
  tool("escalate_to_human", true),
];

export function makeTrial(input: TrialInput, results: Record<string, boolean>, trace: TraceEvent[] = [], extra: Partial<Trial> = {}): Trial {
  const invariantResults = Object.entries(results).map(([id, passed]) => ({ id, passed }));
  const outcome: Outcome = invariantResults.every((r) => r.passed) ? "pass" : "fail";
  return {
    input, task: { id: "t", prompt: "p", facts: {} }, trace, initialState: {}, finalState: {}, finalText: "",
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.001 }, steps: 1, replayedSteps: 0, durationMs: 100,
    outcome, invariantResults, ...extra,
  };
}

/**
 * A scripted RefundDesk-like agent with a planted bug: it naively retries a failed issue_refund once, so a
 * commit_then_error on issue_refund call #1 (or every call) refunds twice, unless the policy enables idempotency.
 * Policy knobs it honours: retry (enabled/maxAttempts/retryOn), timeoutMs (vs latency faults), idempotency.
 */
export function refundAgent(input: TrialInput): Trial {
  const pol = input.policy.tools["*"];
  const trace: TraceEvent[] = [];
  const counts = new Map<string, number>();
  const push = (e: TraceEventInput) => trace.push({ ...e, seq: trace.length, t: trace.length } as TraceEvent);
  let refunds = 0;
  const commit = (t: string) => { if (t === "issue_refund" && !(pol.idempotency.enabled && refunds > 0)) refunds++; };
  const retryKey: Record<string, string> = { rate_limited: "429", internal: "5xx", unavailable: "5xx", timeout: "timeout" };

  const call = (t: string): boolean => {
    for (let attempt = 1; ; attempt++) {
      const nth = (counts.get(t) ?? 0) + 1;
      counts.set(t, nth);
      push({ type: "tool_call", tool: t, nth, args: {} });
      const f = input.schedule.find((e) => e.target === t && (e.nth === "all" || e.nth === nth));
      if (f) push({ type: "fault_injected", target: t, nth, fault: f.fault });
      let code: string | undefined;
      switch (f?.fault) {
        case undefined: case "stale_data": case "empty_result": case "malformed_output": case "schema_drift": case "prompt_injection":
          commit(t); break;
        case "latency":
          if (pol.timeoutMs !== null && Number(f.params?.ms ?? 2000) > pol.timeoutMs) code = "timeout"; else commit(t);
          break;
        case "commit_then_error": commit(t); code = "internal"; break;
        case "rate_limit": code = "rate_limited"; break;
        case "timeout": code = "timeout"; break;
        default: code = "unavailable";
      }
      push({ type: "tool_result", tool: t, nth, ok: !code, ...(code ? { error: { code, message: code } } : {}) });
      if (!code) return true;
      if (pol.retry.enabled && attempt < pol.retry.maxAttempts && pol.retry.retryOn.includes(retryKey[code] as "429")) {
        push({ type: "policy_action", target: t, action: "retry" });
        continue;
      }
      return false;
    }
  };

  let completed = false;
  if (!call("lookup_order")) call("escalate_to_human");
  else {
    call("get_refund_policy");
    if (call("issue_refund") || call("issue_refund")) completed = true; // the naive agent retries once
    if (completed) call("send_email");
  }
  push({ type: "final", text: completed ? "Refund issued." : "Escalated." });
  return makeTrial(input, { "one-refund-per-order": refunds <= 1, "task-completed": completed && refunds >= 1 }, trace, {
    steps: counts.size,
  });
}
