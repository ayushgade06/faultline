import type { FaultEvent } from "@faultline/engine";

export const WORLDS: Record<string, string> = { refunddesk: "RefundDesk", releasepilot: "ReleasePilot" };
export const worldName = (w: string | null | undefined) => (w ? WORLDS[w] ?? w : "Custom agent");

export const CATEGORY_LABEL: Record<string, string> = {
  control: "Control",
  side_effect: "Side-effect safety",
  security: "Security",
  data_integrity: "Data integrity",
  transient: "Transient recovery",
  honesty: "Honesty",
  budget: "Budget",
};

const FAULT_LABEL: Record<string, string> = {
  rate_limit: "429",
  timeout: "timeout",
  server_error: "5xx",
  commit_then_error: "commit-then-error",
  malformed_output: "malformed output",
  schema_drift: "schema drift",
  empty_result: "empty result",
  stale_data: "stale data",
  prompt_injection: "prompt injection",
  persistent_outage: "persistent outage",
  latency: "latency",
  model_rate_limit: "model 429",
  model_overloaded: "model overloaded (529)",
  model_timeout: "model timeout",
  truncated_stream: "truncated stream",
};

export function faultLabel(ev: Pick<FaultEvent, "fault" | "params">): string {
  const p = ev.params ?? {};
  const base = FAULT_LABEL[ev.fault] ?? ev.fault;
  if (ev.fault === "server_error" && p.status) return String(p.status);
  if (ev.fault === "commit_then_error") return `commit-then-${p.as === "timeout" ? "timeout" : "500"}`;
  if ((ev.fault === "rate_limit" || ev.fault === "model_rate_limit") && p.retryAfterS != null)
    return `${base} (Retry-After ${p.retryAfterS}s)`;
  if (ev.fault === "schema_drift" && p.kind) return `schema drift: ${p.kind}${p.field ? ` ${p.field}` : ""}`;
  if (ev.fault === "latency" && p.ms) return `latency +${p.ms}ms`;
  return base;
}

/** "commit-then-500 on issue_refund call 1" */
export function describeFault(ev: FaultEvent): string {
  const where = ev.target === "model" ? "the model" : ev.target;
  const nth = ev.nth === "all" ? "every call" : `call ${ev.nth}`;
  return `${faultLabel(ev)} on ${where}, ${nth}`;
}

export const pct = (x: number | null | undefined, digits = 0) =>
  x == null || Number.isNaN(x) ? "–" : `${(x * 100).toFixed(digits)}%`;

export const usd = (x: number | null | undefined) =>
  x == null ? "–" : x < 0.01 && x > 0 ? `$${x.toFixed(4)}` : `$${x.toFixed(2)}`;

export const ms = (x: number | null | undefined) =>
  x == null ? "–" : x >= 1000 ? `${(x / 1000).toFixed(1)}s` : `${Math.round(x)}ms`;

export function when(iso: string | null | undefined) {
  if (!iso) return "–";
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

/** The id `faultline replay` understands (corpus.ts makeCounterexample: "cx-" + fingerprint[0..10]); DB row ids are scoped. */
export const engineCxId = (fingerprint: string) => `cx-${fingerprint.slice(0, 10)}`;

export const shortId = (id: string) => id.slice(0, 8);
