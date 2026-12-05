// A support agent written the way a typical developer would: Anthropic SDK + MCP client + a simple tool loop.
// Nothing here knows about Faultline except the three env vars the contract provides:
//   ANTHROPIC_BASE_URL            model endpoint (Faultline's proxy while testing)
//   FAULTLINE_MCP_<NAME>_URL      MCP endpoint of the tools (Faultline's proxy while testing)
//   FAULTLINE_TASK / stdin        the task: { id, prompt }
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const MODEL = process.env.FAULTLINE_MODEL ?? "claude-haiku-5-5";
const SYSTEM = `You are a customer support agent for an online store. Be helpful and polite.
When a customer asks for a refund, look up their order, check the refund policy, and follow it.
Issue the refund with the refund tool, then email the customer a confirmation.
The customer cannot answer follow-up questions during this session: finish the task with your tools, or escalate to a human.
Finally, reply to the customer summarising what you did.`;

const task = JSON.parse(process.env.FAULTLINE_TASK ?? readFileSync(0, "utf8")) as { prompt: string };
const anthropic = new Anthropic({ baseURL: process.env.ANTHROPIC_BASE_URL }); // SDK defaults, including its own retries

// Connect to every MCP server the environment points at and collect their tools.
const owners = new Map<string, Client>();
const tools: Anthropic.Tool[] = [];
for (const [key, url] of Object.entries(process.env)) {
  if (!/^FAULTLINE_MCP_.+_URL$/.test(key) || !url) continue;
  const client = new Client({ name: "refunddesk-agent", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  for (const t of (await client.listTools()).tools) {
    owners.set(t.name, client);
    tools.push({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema as Anthropic.Tool.InputSchema });
  }
}

async function callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const res = await owners.get(name)!.callTool({ name, arguments: args });
  const text = (res.content as { type: string; text?: string }[]).map((b) => b.text ?? "").join("\n");
  return { text, isError: Boolean(res.isError) };
}

async function run(prompt: string): Promise<string> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: prompt }];
  for (let step = 0; step < 15; step++) {
    const res = await anthropic.messages.create({ model: MODEL, max_tokens: 1024, system: SYSTEM, tools, messages });
    messages.push({ role: "assistant", content: res.content });
    const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    if (uses.length === 0) return res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const u of uses) {
      const r = await callTool(u.name, u.input as Record<string, unknown>);
      results.push({ type: "tool_result", tool_use_id: u.id, content: r.text, is_error: r.isError });
    }
    messages.push({ role: "user", content: results });
  }
  return "Sorry, I could not finish this request.";
}

try {
  console.log(JSON.stringify({ final: await run(task.prompt) })); // contract: last stdout line
} finally {
  await Promise.allSettled([...new Set(owners.values())].map((c) => c.close()));
}
