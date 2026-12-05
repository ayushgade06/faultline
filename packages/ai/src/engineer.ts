import { z } from "zod";
import { callStructured, type RoleClient } from "./client.ts";

export interface Knob { path: string; type: string; min?: number; max?: number; options?: unknown[]; description: string }

export const EngineerSchema = z.object({
  diagnosis: z.array(z.object({
    targetId: z.string(),
    rootCause: z.string(),
    evidence: z.object({ trialId: z.string(), seq: z.number() }),
  })),
  patches: z.array(z.union([
    z.object({ kind: z.literal("policy"), path: z.string(), value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]), rationale: z.string(), addresses: z.array(z.string()) }),
    z.object({ kind: z.literal("prompt_clause"), text: z.string().max(300), rationale: z.string(), addresses: z.array(z.string()) }),
  ])).max(8),
});
export type EngineerOutput = z.infer<typeof EngineerSchema>;

export interface EngineerInput {
  policy: unknown;
  counterexamples: { id: string; invariantId: string; story: string; trialId: string; traceExcerpt: string }[];
  failingScenarios?: { id: string; name: string; passRate: number; note?: string }[];
  previousVerdict?: string;
}

const SYSTEM = `You are a resilience engineer hardening an AI agent with a "Crumple Zone" policy (retries, timeouts, circuit breakers, idempotency keys, output validation, injection fences, loop breakers, budgets) and optional prompt clauses.
You receive minimal failing fault schedules (counterexamples) with compact traces; trace lines are tagged [seq].
Rules:
- Policy patches may ONLY use the knob paths listed in the knob catalog, with values of the right type inside the given bounds/options. Never invent paths.
- Prompt clauses are at most 300 characters each; use them only when no knob can fix the problem.
- First diagnose: for each counterexample give targetId (the counterexample id), the root cause, and evidence = a trialId and trace seq that shows it.
- Prefer the smallest set of changes (at most 8 patches) that fixes the counterexamples. Do NOT overfit to the exact schedule: generalize (e.g. enable idempotency for every side-effect tool via the "*" default instead of one tool/call index, honor Retry-After rather than tuning to one delay).
- Each patch's "addresses" lists the counterexample/scenario ids it fixes. If previousVerdict is given, a prior attempt failed the gate; fix what it names.`;

export function createEngineer(o: { client: RoleClient; model?: string; knobs: Knob[] }) {
  const model = o.model ?? "claude-opus-5-5";
  return async (input: EngineerInput): Promise<EngineerOutput> => {
    const user = `## Knob catalog\n${JSON.stringify(o.knobs)}\n\n## Current policy\n${JSON.stringify(input.policy)}\n\n## Counterexamples\n${input.counterexamples.map((c) => `### ${c.id} (violates ${c.invariantId}, trialId ${c.trialId})\nSchedule: ${c.story}\nTrace:\n${c.traceExcerpt}`).join("\n\n")}\n\n## Failing suite scenarios\n${JSON.stringify(input.failingScenarios ?? [])}${input.previousVerdict ? `\n\n## Previous verdict (gate failed)\n${input.previousVerdict}` : ""}`;
    return (await callStructured({ client: o.client, model, effort: "high", system: SYSTEM, user, schema: EngineerSchema, maxTokens: 12000, timeoutMs: 240_000 })).data;
  };
}
