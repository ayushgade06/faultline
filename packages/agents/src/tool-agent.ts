import Anthropic from "@anthropic-ai/sdk";
import type { ToolDef, ToolResult } from "@faultline/engine";

export function toolDefToAnthropic(t: ToolDef): Anthropic.Tool {
  return { name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Tool.InputSchema };
}

/** maxRetries: 0 on purpose: the Crumple Zone owns retries. */
export function createAgentClient(opts: { apiKey?: string; baseURL?: string; fetch?: typeof fetch } = {}): Anthropic {
  return new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseURL, fetch: opts.fetch, maxRetries: 0, timeout: 120_000 });
}

export interface ToolAgentOptions {
  client: Anthropic;
  model: string;
  system: string;
  prompt: string;
  tools: ToolDef[];
  callTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  maxSteps?: number;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
}

export async function runToolAgent(opts: ToolAgentOptions): Promise<{ final: string; steps: number; stopReason: string | null }> {
  const maxSteps = opts.maxSteps ?? 20;
  const tools = opts.tools.map(toolDefToAnthropic);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: opts.prompt }];
  for (let step = 1; step <= maxSteps; step++) {
    const res = await opts.client.messages.create({
      model: opts.model,
      max_tokens: opts.maxTokens ?? 4096,
      system: opts.system,
      tools,
      messages,
      output_config: { effort: opts.effort ?? "low" },
    });
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    if (res.stop_reason !== "tool_use") return { final: text, steps: step, stopReason: res.stop_reason };
    messages.push({ role: "assistant", content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const b of res.content) {
      if (b.type !== "tool_use") continue;
      const r = await opts.callTool(b.name, (b.input ?? {}) as Record<string, unknown>);
      const content = r.rawText ?? JSON.stringify(r.ok ? r.content : (r.error ?? r.content) ?? null);
      results.push({ type: "tool_result", tool_use_id: b.id, content, ...(r.ok ? {} : { is_error: true }) });
    }
    messages.push({ role: "user", content: results });
  }
  return { final: "(stopped: step limit)", steps: maxSteps, stopReason: "step_limit" };
}
