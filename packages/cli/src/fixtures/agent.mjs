// FIXTURE agent speaking the Faultline contract with no LLM SDK: task on stdin, model via ANTHROPIC_BASE_URL
// (plain fetch), tools via MCP, last stdout line {"final": "..."}. It is a naive agent on purpose.
import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const task = JSON.parse(process.env.FAULTLINE_TASK ?? readFileSync(0, "utf8"));
const url = Object.entries(process.env).find(([k]) => /^FAULTLINE_MCP_.+_URL$/.test(k))?.[1];
const mcp = new Client({ name: "fixture-agent", version: "0.0.0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(url)));
const tools = (await mcp.listTools()).tools.map((t) => ({ name: t.name, description: t.description ?? "", input_schema: t.inputSchema }));

const messages = [{ role: "user", content: task.prompt }];
let final = "(no answer)";
for (let step = 0; step < 12; step++) {
  const res = await fetch(`${process.env.ANTHROPIC_BASE_URL}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "fixture", "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: process.env.FAULTLINE_MODEL ?? "claude-haiku-5-5", max_tokens: 256, tools, messages }),
  });
  if (!res.ok) { console.log(JSON.stringify({ error: `model http ${res.status}` })); process.exit(1); }
  const msg = await res.json();
  messages.push({ role: "assistant", content: msg.content });
  const uses = msg.content.filter((b) => b.type === "tool_use");
  if (uses.length === 0) { final = msg.content.map((b) => b.text ?? "").join(""); break; }
  const results = [];
  for (const u of uses) {
    const r = await mcp.callTool({ name: u.name, arguments: u.input });
    results.push({ type: "tool_result", tool_use_id: u.id, content: r.content.map((b) => b.text ?? "").join("\n"), is_error: !!r.isError });
  }
  messages.push({ role: "user", content: results });
}
await mcp.close();
console.log(JSON.stringify({ final }));
