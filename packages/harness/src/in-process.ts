import { evaluate, type RawTrial, type Trial, type TrialExecutor, type TrialInput, type Invariant, type InvariantContext, type InvariantVerdict } from "@faultline/engine";
import { createAgentClient, runToolAgent } from "@faultline/agents";
import { prepareTrial, type ExecutorDeps } from "./trial.ts";

export interface InProcessDeps extends ExecutorDeps {
  apiKey?: string;
  maxSteps?: number;
}

/** Runs the reference agent in this process. The agent's Anthropic client gets the interceptor as `fetch`. */
export function createInProcessExecutor(deps: InProcessDeps): TrialExecutor {
  return async (input: TrialInput): Promise<RawTrial> => {
    const t = prepareTrial(input, deps);
    const client = createAgentClient({ apiKey: deps.apiKey, baseURL: "http://faultline.local", fetch: t.modelFetch });
    try {
      const r = await runToolAgent({
        client, model: deps.model, system: deps.world.systemPrompt, prompt: t.task.prompt,
        tools: t.tools, callTool: t.callTool, maxSteps: deps.maxSteps ?? 25,
      });
      return t.finish(r.final);
    } catch (err) {
      return t.finish("", err);
    }
  };
}

export type Judge = (ctx: InvariantContext, inv: Invariant) => Promise<InvariantVerdict>;

/** Executor + invariant evaluation = what the engine's search/hardening loops consume. */
export function withEvaluation(exec: TrialExecutor, world: { invariants: Invariant<any>[]; tools: ExecutorDeps["world"]["tools"] }, judge?: Judge) {
  return async (input: TrialInput): Promise<Trial> =>
    evaluate(await exec(input), world.invariants as Invariant[], { tools: world.tools, judge });
}
