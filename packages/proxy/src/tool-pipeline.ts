import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Clock, ToolDef, ToolResult, TraceEventInput } from "@faultline/engine";
import { withCrumpleZone } from "@faultline/crumple";
import type { CrumplePolicy } from "@faultline/crumple";

export type ToolInvoke = (tool: string, args: Record<string, unknown>) => Promise<ToolResult>;

/** fault layer (inside `invoke`) -> Crumple Zone. Same pipeline in-process and behind the MCP server. */
export function createToolPipeline(opts: {
  invoke: ToolInvoke;
  policy: CrumplePolicy;
  clock: Clock;
  sessionId: string;
  tools: ToolDef[];
  emit: (e: TraceEventInput) => void;
}): ToolInvoke {
  const toolSchemas = Object.fromEntries(opts.tools.map((t) => [t.name, { outputSchema: t.outputSchema, inputSchema: t.inputSchema }]));
  const zone = withCrumpleZone(opts.invoke, opts.policy, {
    clock: opts.clock,
    sessionId: opts.sessionId,
    toolSchemas,
    onAction: (a) => opts.emit({ type: "policy_action", target: a.target, action: a.action, detail: a.detail }),
  });
  return (tool, args) => zone.call(tool, args);
}

/** Upstream MCP server over Streamable HTTP; maps CallToolResult to ToolResult (as the reference agent does). */
export async function createMcpUpstream(url: string): Promise<{
  listTools(): Promise<ToolDef[]>;
  invoke: ToolInvoke;
  close(): Promise<void>;
}> {
  const client = new Client({ name: "faultline-proxy", version: "0.1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return {
    // ponytail: first page only; follow nextCursor if an upstream has >1 page of tools.
    async listTools() {
      const { tools } = await client.listTools();
      return tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        inputSchema: t.inputSchema as Record<string, unknown>,
        ...(t.outputSchema ? { outputSchema: t.outputSchema as Record<string, unknown> } : {}),
        sideEffect: t.annotations?.readOnlyHint === false, // unknown for live servers; only an explicit hint says "writes"
      }));
    },
    async invoke(tool, args) {
      try {
        const res = await client.callTool({ name: tool, arguments: args });
        const text = ((res.content ?? []) as { type: string; text?: string }[]).flatMap((b) => (b.type === "text" ? [b.text ?? ""] : [])).join("\n");
        let content: unknown = text;
        try { content = JSON.parse(text); } catch { /* keep text */ }
        if (!res.isError) return { ok: true, content, rawText: text };
        // our MCP server serialises ToolResult.error as JSON text; restore it so Crumple can classify retries
        const e = content as { code?: unknown; status?: number; message?: string; retryAfterS?: number } | null;
        const error = e && typeof e === "object" && typeof e.code === "string"
          ? { code: e.code, message: String(e.message ?? e.code), ...(e.status ? { status: e.status } : {}), ...(e.retryAfterS ? { retryAfterS: e.retryAfterS } : {}) }
          : { code: "tool_error", message: text };
        return { ok: false, rawText: text, error };
      } catch (e) {
        return { ok: false, error: { status: 502, code: "upstream_unreachable", message: String((e as Error).message ?? e) } };
      }
    },
    close: () => client.close(),
  };
}

export function recordingInvoke(invoke: ToolInvoke, sink: { tool: string; args: Record<string, unknown>; result: ToolResult }[]): ToolInvoke {
  return async (tool, args) => {
    const result = await invoke(tool, args);
    sink.push({ tool, args, result });
    return result;
  };
}
