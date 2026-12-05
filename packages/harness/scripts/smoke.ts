// Live smoke: run a few real trials of the reference agent on a world under the baseline policy.
// usage: node --env-file=.env packages/harness/scripts/smoke.ts refunddesk S00,S03 [model]
import { WORLDS } from "@faultline/worlds";
import { BASELINE_POLICY } from "@faultline/crumple";
import { createJudge, createRoleClient } from "@faultline/ai";
import { createInProcessExecutor, withEvaluation } from "@faultline/harness";

const [worldId = "refunddesk", ids = "S00", model = "claude-haiku-5-5"] = process.argv.slice(2);
const world = WORLDS[worldId];
const exec = withEvaluation(createInProcessExecutor({ world, model }), world, createJudge({ client: createRoleClient() }));
for (const id of ids.split(",")) {
  const sc = world.scenarios.find((s) => s.id === id)!;
  const seed = world.seedSets.A[0];
  const t = await exec({ trialId: `smoke-${id}`, kind: "suite", scenarioId: id, seed, schedule: sc.schedule(seed, "A"), policy: BASELINE_POLICY });
  console.log(`\n== ${id} ${sc.name}: ${t.outcome.toUpperCase()}  steps=${t.steps} cost=$${t.usage.costUsd.toFixed(4)} ${t.durationMs}ms ${t.infraError ? "INFRA:" + t.infraError.message : ""}`);
  for (const r of t.invariantResults) console.log(`  ${r.errored ? "ERR " : r.passed ? "ok  " : "FAIL"} ${r.id}${r.detail && !r.passed ? " — " + r.detail.slice(0, 160) : ""}`);
  for (const e of t.trace) if (e.type === "tool_call" || e.type === "fault_injected") console.log(`    ${e.type === "fault_injected" ? "⚡ " + e.fault + " on " + e.target + " #" + e.nth : "→ " + e.tool + " " + JSON.stringify(e.args).slice(0, 90)}`);
  console.log("  final:", t.finalText.slice(0, 200).replace(/\n/g, " "));
}
