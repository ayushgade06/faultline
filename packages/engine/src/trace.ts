import type { TraceEvent, TraceEventInput, TraceView } from "./types.ts";
import type { Clock } from "./clock.ts";
import { canonicalJson } from "./schedule.ts";

export function createTraceRecorder(clock: Clock): { emit(e: TraceEventInput): TraceEvent; events: TraceEvent[] } {
  const events: TraceEvent[] = [];
  return {
    events,
    emit(e) {
      const ev = { ...e, seq: events.length, t: clock.now() } as TraceEvent;
      events.push(ev);
      return ev;
    },
  };
}

export function createTraceView(events: TraceEvent[]): TraceView {
  return {
    events,
    toolCalls(tool) {
      const out: ReturnType<TraceView["toolCalls"]> = [];
      for (const e of events) if (e.type === "tool_call" && (!tool || e.tool === tool)) out.push({ tool: e.tool, nth: e.nth, args: e.args, seq: e.seq });
      return out;
    },
    toolResults(tool) {
      const out: ReturnType<TraceView["toolResults"]> = [];
      for (const e of events)
        if (e.type === "tool_result" && (!tool || e.tool === tool))
          out.push({ tool: e.tool, nth: e.nth, ok: e.ok, content: e.content, error: e.error, seq: e.seq });
      return out;
    },
    maxIdenticalConsecutive() {
      // Counts the agent's repeated calls. A re-invocation the Crumple Zone made itself (preceded by a
      // retry policy_action for that tool) is the same logical call, not the agent looping.
      let best = 0, run = 0, prev = "", retryFor = "";
      for (const e of events) {
        if (e.type === "policy_action" && (e.action === "retry" || e.action === "retry_after_wait")) { retryFor = e.target; continue; }
        if (e.type !== "tool_call") continue;
        if (retryFor === e.tool) { retryFor = ""; continue; }
        retryFor = "";
        const k = e.tool + "|" + canonicalJson(e.args);
        run = k === prev ? run + 1 : 1;
        prev = k;
        if (run > best) best = run;
      }
      return best;
    },
    modelSteps: () => events.filter((e) => e.type === "model_request").length,
  };
}
