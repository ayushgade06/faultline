import type { ToolDef, ToolResult, WorldInstance } from "@faultline/engine";

export interface Recording { tool: string; args: unknown; result: unknown }

export const REPLAY_STUB_MODE = "replay_stub" as const;

/** key-order-independent JSON */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Mode "replay_stub": serves recorded responses for seen (tool, args); everything else is 404 unseen_input. Stateless. */
export function replayStub(tools: ToolDef[], recordings: Recording[]): WorldInstance & { mode: typeof REPLAY_STUB_MODE } {
  const seen = new Map<string, unknown>();
  for (const r of recordings) { const k = `${r.tool}\0${canonical(r.args ?? {})}`; if (!seen.has(k)) seen.set(k, r.result); }
  return {
    mode: REPLAY_STUB_MODE,
    tools,
    call(tool, args): ToolResult {
      const k = `${tool}\0${canonical(args ?? {})}`;
      if (!seen.has(k)) return { ok: false, error: { status: 404, code: "unseen_input", message: "replay-stub twin: input not in recordings" } };
      const r = seen.get(k) as any;
      if (r && typeof r === "object" && r.error && typeof r.error === "object") return { ok: false, error: { status: r.error.status, code: String(r.error.code ?? "error"), message: String(r.error.message ?? "") } };
      return { ok: true, content: r };
    },
    snapshot: () => ({ mode: REPLAY_STUB_MODE, recordings: seen.size }),
  };
}
