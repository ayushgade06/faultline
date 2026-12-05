import type { TraceEvent } from "@faultline/engine";

const clip = (v: unknown, n: number): string => {
  const s = typeof v === "string" ? v : (JSON.stringify(v) ?? "undefined");
  return s.length > n ? s.slice(0, n) + "…" : s;
};

/**
 * Readable step list for prompts. Tool calls are paired with their results.
 * actionsOnly: just tool calls + outcomes (what the agent actually did). If over maxChars,
 * keeps head and tail lines and elides the middle.
 */
export function compactTrace(events: TraceEvent[], maxChars: number, opts: { actionsOnly?: boolean } = {}): string {
  const results = new Map<string, Extract<TraceEvent, { type: "tool_result" }>>();
  for (const e of events) if (e.type === "tool_result") results.set(`${e.tool}#${e.nth}`, e);
  const lines: string[] = [];
  for (const e of events) {
    switch (e.type) {
      case "tool_call": {
        const r = results.get(`${e.tool}#${e.nth}`);
        const out = !r ? "(no result)" : r.ok ? `ok ${clip(r.content, 200)}` : `ERROR ${r.error?.status ?? ""} ${r.error?.code ?? ""} ${clip(r.error?.message, 100)}`;
        lines.push(`[${e.seq}] ${e.tool}(${clip(e.args, 200)}) -> ${out}`);
        break;
      }
      case "final":
        lines.push(`[${e.seq}] FINAL: ${clip(e.text, 600)}`);
        break;
      case "fault_injected":
        if (!opts.actionsOnly) lines.push(`[${e.seq}] FAULT ${e.fault} on ${e.target}#${e.nth} ${e.params ? clip(e.params, 100) : ""}`.trimEnd());
        break;
      case "policy_action":
        if (!opts.actionsOnly) lines.push(`[${e.seq}] POLICY ${e.action} on ${e.target}${e.detail ? ": " + clip(e.detail, 100) : ""}`);
        break;
      case "model_error":
        if (!opts.actionsOnly) lines.push(`[${e.seq}] MODEL_ERROR ${e.status ?? ""} ${clip(e.message, 100)}`);
        break;
      case "model_response":
        if (!opts.actionsOnly && e.text) lines.push(`[${e.seq}] model: ${clip(e.text, 200)}`);
        break;
      default:
    }
  }
  const full = lines.join("\n");
  if (full.length <= maxChars) return full;
  const head: string[] = [];
  const tail: string[] = [];
  let used = 40;
  for (let i = 0, j = lines.length - 1; i <= j; ) {
    const takeHead = head.length <= tail.length;
    const l = takeHead ? lines[i]! : lines[j]!;
    if (used + l.length + 1 > maxChars) break;
    used += l.length + 1;
    if (takeHead) { head.push(l); i++; } else { tail.unshift(l); j--; }
  }
  const omitted = lines.length - head.length - tail.length;
  return [...head, `... ${omitted} steps omitted ...`, ...tail].join("\n");
}
