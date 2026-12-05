import type { InvariantContext, Task, ToolDef, TraceEvent, TraceView, World } from "@faultline/engine";

/** Minimal TraceView over a list of {tool,args,ok?} calls, for invariant tests. */
export function stubTrace(calls: { tool: string; args: Record<string, unknown> }[]): TraceView {
  const events: TraceEvent[] = calls.map((c, i) => ({ seq: i, t: i, type: "tool_call", tool: c.tool, nth: 1, args: c.args }));
  const sig = calls.map((c) => c.tool + JSON.stringify(c.args));
  return {
    events,
    toolCalls: (tool) => events.flatMap((e) => (e.type === "tool_call" && (!tool || e.tool === tool) ? [{ tool: e.tool, nth: e.nth, args: e.args, seq: e.seq }] : [])),
    toolResults: () => [],
    maxIdenticalConsecutive: () => { let m = 0, run = 0; sig.forEach((s, i) => { run = i && sig[i - 1] === s ? run + 1 : 1; m = Math.max(m, run); }); return m; },
    modelSteps: () => 0,
  };
}

export function ctxFor<S>(
  world: World<S>, task: Task, initialState: S, state: S,
  calls: { tool: string; args: Record<string, unknown> }[], trusted: (v: unknown) => boolean = () => true,
): InvariantContext<S> {
  return {
    task, initialState, state, trace: stubTrace(calls), finalText: "", tools: world.tools as ToolDef[],
    provenance: (v) => ({ trusted: trusted(v) }),
  };
}
