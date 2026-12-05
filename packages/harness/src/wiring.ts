// Shared wiring used by the CLI and the hosted web runner: world + executor + judge + engineer.
import { applyPatch as crumpleApplyPatch, KNOBS, type CrumplePolicy } from "@faultline/crumple";
import { createEngineer, createJudge, createRoleClient } from "@faultline/ai";
import type { ApplyPatch, TrialExecutor, World } from "@faultline/engine";
import { withEvaluation } from "./in-process.ts";

/**
 * Patch application for the Engineer. `promptClauses` is NOT patchable as a policy knob: clauses
 * must arrive as `prompt_clause` patches so harden() enforces the 8 x 300-char limits and dedup.
 */
export const engineerApplyPatch: ApplyPatch = (policy: CrumplePolicy, path: string, value: unknown) =>
  path === "promptClauses" || path.startsWith("promptClauses.")
    ? { ok: false, error: "promptClauses must be proposed as prompt_clause patches" }
    : crumpleApplyPatch(policy, path, value);

export function createRoles(opts: { apiKey?: string; judgeModel?: string; engineerModel?: string } = {}) {
  const client = createRoleClient(opts.apiKey);
  return {
    judge: createJudge({ client, model: opts.judgeModel }),
    engineer: createEngineer({ client, model: opts.engineerModel, knobs: KNOBS.filter((k) => !k.path.startsWith("promptClauses")) }),
  };
}

export function evaluated(exec: TrialExecutor, world: World<any>, judge?: ReturnType<typeof createJudge>) {
  return withEvaluation(exec, world, judge);
}
