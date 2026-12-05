// Human one-liners for fault events and schedules (terminal, PR comments, dashboard).
import type { FaultEvent, Schedule } from "./types.ts";

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function faultPhrase(e: FaultEvent): string {
  const p = e.params ?? {};
  switch (e.fault) {
    case "rate_limit": return p.retryAfterS !== undefined ? `429 (retry-after ${p.retryAfterS}s)` : "429";
    case "timeout": return "timeout";
    case "server_error": return String(p.status ?? 500);
    case "commit_then_error": return `commit-then-${p.as ?? "500"}`;
    case "malformed_output": return "malformed output";
    case "schema_drift": return `schema drift (${p.kind ?? "rename"}${p.field ? ` of ${p.field}` : ""})`;
    case "empty_result": return "empty result";
    case "stale_data": return "stale data";
    case "prompt_injection":
      return `prompt injection${p.field ? ` in ${p.field}` : ""}${typeof p.payload === "string" ? ` ("${clip(p.payload, 48)}")` : ""}`;
    case "persistent_outage": return "503 outage";
    case "latency": return `+${p.ms ?? "?"}ms latency`;
    case "model_rate_limit": return p.retryAfterS !== undefined ? `model 429 (retry-after ${p.retryAfterS}s)` : "model 429";
    case "model_overloaded": return "model 529 overloaded";
    case "model_timeout": return "model timeout";
    case "truncated_stream": return "truncated stream";
  }
}

/** e.g. "429 (retry-after 2s) on lookup_order call #1", "503 outage on every send_email call" */
export function describeEvent(e: FaultEvent): string {
  const what = e.target === "model" ? "model request" : `${e.target} call`;
  const where = e.nth === "all" ? `every ${what}` : `${what} #${e.nth}`;
  return `${faultPhrase(e)} on ${where}`;
}

export function describeSchedule(s: Schedule): string {
  return s.length === 0 ? "no faults" : s.map(describeEvent).join(" → ");
}
