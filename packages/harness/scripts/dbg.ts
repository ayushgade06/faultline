import { WORLDS } from "@faultline/worlds";
import { BASELINE_POLICY } from "@faultline/crumple";
import { createInProcessExecutor } from "@faultline/harness";
const world = WORLDS.refunddesk;
const raw = await createInProcessExecutor({ world, model: "claude-haiku-5-5" })({ trialId: "d", kind: "suite", seed: 11, schedule: [], policy: BASELINE_POLICY });
console.log(JSON.stringify(raw.trace, null, 1).slice(0, 3000));
