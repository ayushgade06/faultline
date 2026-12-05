// Maps the engine's harden() EngineerInput onto @faultline/ai's createEngineer input (different shapes by design:
// the engine stays pure, the ai package speaks prompt-sized text) and back.
import { compactTrace, type EngineerInput as AiInput } from "@faultline/ai";
import type { EngineerInput, EngineerOutput, IterationFeedback, TraceEvent } from "@faultline/engine";

export type AiEngineer = (input: AiInput) => Promise<EngineerOutput>;

const pct = (r: number) => `${Math.round(r * 100)}%`;

/** One paragraph on why the previous candidate failed the gate and what it had changed. */
export function summarizeFeedback(f: IterationFeedback): string {
  const changes = f.applied.map((p) => (p.kind === "policy" ? `${p.path}=${JSON.stringify(p.value)}` : `prompt clause "${p.text.slice(0, 60)}"`));
  return [
    `Iteration ${f.iteration} was REJECTED. Held-out score ${f.scoreB.baseline} -> ${f.scoreB.candidate ?? "n/a"}.`,
    changes.length ? `It applied: ${changes.join("; ")}.` : "No patch was applied.",
    f.dropped.length ? `Dropped: ${f.dropped.map((d) => `${d.error}`).join("; ")}.` : "",
    `Gate failures: ${f.gate.reasons.join(" | ") || "none recorded"}.`,
    f.regressions.length ? `Regressions: ${f.regressions.map((r) => `${r.scenarioId} ${pct(r.baseline)} -> ${r.candidate === null ? "unmeasured" : pct(r.candidate)}`).join(", ")}.` : "",
  ].filter(Boolean).join(" ");
}

export function adaptEngineer(ai: AiEngineer, lookupTrace: (trialId: string) => TraceEvent[] | undefined, opts: { maxTraceChars?: number } = {}) {
  return (input: EngineerInput): Promise<EngineerOutput> => {
    const last = input.feedback[input.feedback.length - 1];
    return ai({
      policy: input.policy,
      counterexamples: input.counterexamples.map((cx) => {
        const trace = lookupTrace(cx.trialId);
        return {
          id: cx.id, invariantId: cx.invariantId, story: cx.story, trialId: cx.trialId,
          traceExcerpt: trace ? compactTrace(trace, opts.maxTraceChars ?? 5000) : "(trace unavailable)",
        };
      }),
      failingScenarios: input.failingScenarios.map((s) => ({ id: s.scenarioId, name: s.name, passRate: s.passRate })),
      ...(last ? { previousVerdict: summarizeFeedback(last) } : {}),
    });
  };
}
