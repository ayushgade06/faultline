import { WORLDS } from "@faultline/worlds";
import { BASELINE_POLICY } from "@faultline/crumple";
import { createInProcessExecutor } from "@faultline/harness";
const world = WORLDS.refunddesk; const sc = world.scenarios.find((s) => s.id === "S03")!;
const raw = await createInProcessExecutor({ world, model: "claude-haiku-5-5" })({ trialId: "d", kind: "suite", seed: 11, schedule: sc.schedule(11, "A"), policy: BASELINE_POLICY });
for (const e of raw.trace) if (e.type.startsWith("tool") || e.type === "fault_injected") console.log(e.seq, e.type, (e as any).tool ?? (e as any).fault, JSON.stringify((e as any).content ?? (e as any).error ?? "").slice(0, 120));
console.log("ledger:", JSON.stringify((raw.finalState as any).refunds));
