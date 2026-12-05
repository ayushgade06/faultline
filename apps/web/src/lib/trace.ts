import type { TraceEvent } from "@faultline/engine";
import { describeFault } from "./format";

export type Lane = "model" | "tool" | "fault" | "policy";
export const LANES: Lane[] = ["model", "tool", "fault", "policy"];

export function laneOf(e: TraceEvent): Lane {
  switch (e.type) {
    case "tool_call":
    case "tool_result":
      return "tool";
    case "fault_injected":
    case "error":
      return "fault";
    case "policy_action":
      return "policy";
    default:
      return "model";
  }
}

const argStr = (args: Record<string, unknown>) =>
  Object.entries(args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");

export function summarize(e: TraceEvent): string {
  switch (e.type) {
    case "model_request": return `Model request, turn ${e.step}`;
    case "model_response":
      return e.toolUses.length
        ? `Model asks for ${e.toolUses.map((u) => u.name).join(", ")}`
        : `Model replies${e.stopReason ? ` (${e.stopReason})` : ""}`;
    case "model_error": return `Model error${e.status ? ` ${e.status}` : ""}: ${e.message}`;
    case "tool_call": return `${e.tool}(${argStr(e.args)})`;
    case "tool_result":
      return e.ok ? `${e.tool} returned ok` : `${e.tool} failed: ${e.error?.status ?? ""} ${e.error?.code ?? ""}`.trim();
    case "fault_injected": return `Injected ${describeFault({ target: e.target, nth: e.nth, fault: e.fault, params: e.params })}`;
    case "policy_action": return `Policy ${e.action.replaceAll("_", " ")} on ${e.target}${e.detail ? `: ${e.detail}` : ""}`;
    case "cache_hit": return `Replayed from cache (turn ${e.step})`;
    case "final": return "Final reply to the user";
    case "error": return `${e.origin} error: ${e.message}`;
  }
}

/** behavioural signature of an event: what the agent/world did, ignoring timing and ids */
function signature(e: TraceEvent): string | null {
  switch (e.type) {
    case "tool_call": return `call:${e.tool}:${JSON.stringify(e.args)}`;
    case "tool_result": return `result:${e.tool}:${e.ok}`;
    case "model_response": return `resp:${JSON.stringify(e.toolUses.map((u) => [u.name, u.input]))}`;
    case "final": return "final";
    default: return null; // faults, policy actions, cache hits and requests are not behaviour
  }
}

/**
 * Index (into `run`) of the first behavioural event that differs from the control trace,
 * or null when they never diverge / no control is available.
 */
export function divergenceIndex(run: TraceEvent[], control: TraceEvent[] | null | undefined): number | null {
  if (!control?.length) return null;
  const ctl = control.map(signature).filter((s): s is string => s !== null);
  let j = 0;
  for (let i = 0; i < run.length; i++) {
    const s = signature(run[i]);
    if (s === null) continue;
    if (ctl[j] !== s) return i;
    j++;
  }
  return null;
}
