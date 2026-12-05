// Per-trial wiring shared by every executor. One trial = fresh world instance + fault injector +
// Crumple Zone tool pipeline + model interceptor, all emitting into one trace recorder.
// The in-process executor hands `modelFetch`/`callTool` to the reference agent directly; the
// child-process executor serves the very same objects over HTTP (model proxy + MCP proxy).

import {
  createFaultInjector, createRealClock, createTraceRecorder, costUsd, ReplayCache,
  type Clock, type RawTrial, type Task, type ToolDef, type TrialInput, type World, type WorldInstance,
} from "@faultline/engine";
import { createModelInterceptor, createToolPipeline } from "@faultline/proxy";

export interface ExecutorDeps {
  world: World<any>;
  /** model under test, used for cost accounting (the agent decides what it actually sends) */
  model: string;
  /** one replay cache per TrialInput.sample (created on demand) */
  caches?: Map<number, ReplayCache>;
  /** replay identical model requests from the cache (prefix replay). Default true. */
  replay?: boolean;
  normalizers?: (string | RegExp)[];
  /** virtual-time scale: 0.02 means a 30 s injected timeout takes 0.6 s of wall time */
  clockScale?: number;
  upstreamFetch?: typeof fetch;
  upstreamBaseUrl?: string;
  /** build the world instance for a trial; defaults to world.create(seed) (twins override this) */
  createInstance?: (seed: number) => WorldInstance;
}

export interface PreparedTrial {
  task: Task;
  tools: ToolDef[];
  clock: Clock;
  modelFetch: typeof fetch;
  callTool: ReturnType<typeof createToolPipeline>;
  emit: ReturnType<typeof createTraceRecorder>["emit"];
  finish(final: string, error?: unknown): RawTrial;
}

export function cacheFor(deps: ExecutorDeps, sample = 0): ReplayCache {
  deps.caches ??= new Map();
  let c = deps.caches.get(sample);
  if (!c) deps.caches.set(sample, (c = new ReplayCache()));
  return c;
}

export function prepareTrial(input: TrialInput, deps: ExecutorDeps): PreparedTrial {
  const started = Date.now();
  const { world } = deps;
  const clock = createRealClock(deps.clockScale ?? 0.02);
  const realClock = createRealClock(1);
  const rec = createTraceRecorder(clock);
  const emit = rec.emit;
  const make = deps.createInstance ?? ((seed: number) => world.create(seed));
  const instance = make(input.seed);
  const initialState = instance.snapshot();
  const task = world.task(input.seed);
  const injector = createFaultInjector(input.schedule, { clock, emit });
  const wire = injector.wrapWorld(instance, { staleWorld: () => make(input.seed) });
  const callTool = createToolPipeline({
    invoke: wire, policy: input.policy, clock, sessionId: input.trialId, tools: world.tools, emit,
  });

  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const modelFetch = createModelInterceptor({
    upstream: deps.upstreamFetch ?? fetch,
    upstreamBaseUrl: deps.upstreamBaseUrl ?? "https://api.anthropic.com",
    cache: cacheFor(deps, input.sample ?? 0),
    replay: deps.replay ?? true,
    record: true,
    normalizers: deps.normalizers,
    faults: injector,
    protect: input.policy,
    promptClauses: [...input.policy.promptClauses, ...(input.promptClauses ?? [])],
    clock,
    // model-side policy times REAL API calls in real time (see ModelInterceptorOpts.protectClock)
    protectClock: realClock,
    emit,
    onUsage: (model, i, o) => {
      usage.inputTokens += i;
      usage.outputTokens += o;
      usage.costUsd += costUsd(model || deps.model, i, o);
    },
  });

  return {
    task, tools: world.tools, clock, modelFetch, callTool, emit,
    finish(final, error) {
      let infraError: RawTrial["infraError"];
      if (error !== undefined) {
        const message = error instanceof Error ? error.message : String(error);
        // An agent crash caused by an INJECTED model fault is the agent's failure (it didn't handle it).
        // A crash caused by a real provider error that Faultline did not inject is infrastructure:
        // the trial is excluded from scoring instead of being blamed on the agent.
        // Model errors Faultline itself caused: injected model faults + Crumple Zone budget refusals.
        const injected = rec.events.filter((e) => (e.type === "fault_injected" && e.target === "model")
          || (e.type === "policy_action" && e.target === "model" && e.action === "budget_stop")).length;
        const modelErrors = rec.events.filter((e) => e.type === "model_error").length;
        if (modelErrors > injected) infraError = { origin: "provider", message };
        emit({ type: "error", origin: infraError ? "provider" : "agent", message });
      }
      emit({ type: "final", text: final });
      const events = rec.events;
      return {
        input, task, trace: events, initialState, finalState: instance.snapshot(), finalText: final, usage,
        steps: events.filter((e) => e.type === "model_request").length,
        replayedSteps: events.filter((e) => e.type === "cache_hit").length,
        durationMs: Date.now() - started,
        ...(infraError ? { infraError } : {}),
      };
    },
  };
}
