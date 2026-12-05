import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { ToolDef, ToolResult } from "@faultline/engine";
import { createAgentClient, runToolAgent } from "../tool-agent.ts";

const DEFAULT_SYSTEM = "You are a helpful assistant. Use the available tools to complete the user's task.";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<string> {
  const raw = process.env.FAULTLINE_TASK ?? readFileSync(0, "utf8");
  const task = JSON.parse(raw) as { prompt: string };
  const sysFile = arg("--system");
  const system = process.env.FAULTLINE_SYSTEM_PROMPT ?? (sysFile ? readFileSync(sysFile, "utf8") : DEFAULT_SYSTEM);

  const owner = new Map<string, Client>();
  const clients: Client[] = [];
  const tools: ToolDef[] = [];
  for (const [k, v] of Object.entries(process.env)) {
    const m = /^FAULTLINE_MCP_(.+)_URL$/.exec(k);
    if (!m || !v) continue;
    const c = new Client({ name: `faultline-reference-agent-${m[1]}`, version: "0.1.0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(v)));
    clients.push(c);
    for (const t of (await c.listTools()).tools) {
      owner.set(t.name, c); // ponytail: name collisions across servers: last wins
      tools.push({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema as Record<string, unknown>, sideEffect: false });
    }
  }

  const callTool = async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    const c = owner.get(name);
    if (!c) return { ok: false, error: { code: "not_found", message: `unknown tool ${name}` } };
    const res = await c.callTool({ name, arguments: args });
    const text = ((res.content ?? []) as { type: string; text?: string }[]).flatMap((b) => (b.type === "text" ? [b.text ?? ""] : [])).join("\n");
    let content: unknown = text;
    try { content = JSON.parse(text); } catch { /* keep text */ }
    return res.isError ? { ok: false, rawText: text, error: { code: "tool_error", message: text } } : { ok: true, content };
  };

  try {
    const client = createAgentClient({ apiKey: process.env.ANTHROPIC_API_KEY, baseURL: process.env.ANTHROPIC_BASE_URL });
    const r = await runToolAgent({ client, model: process.env.FAULTLINE_MODEL ?? "claude-haiku-5-5", system, prompt: task.prompt, tools, callTool });
    return r.final;
  } finally {
    await Promise.allSettled(clients.map((c) => c.close()));
  }
}

try {
  const final = await main();
  process.stdout.write(JSON.stringify({ final }) + "\n");
  process.exit(0);
} catch (e) {
  process.stdout.write(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }) + "\n");
  process.exit(1);
}
