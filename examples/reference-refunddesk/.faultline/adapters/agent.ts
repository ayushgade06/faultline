// Faultline agent contract in 10 lines (TypeScript). Run it with agent.command: "node agent.ts".
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const task = JSON.parse(process.env.FAULTLINE_TASK ?? readFileSync(0, "utf8")); // { id, prompt }
const anthropic = new Anthropic({ baseURL: process.env.ANTHROPIC_BASE_URL, maxRetries: 0 }); // Faultline's model proxy
const mcp = new Client({ name: "my-agent", version: "1.0.0" });
await mcp.connect(new StreamableHTTPClientTransport(new URL(process.env.FAULTLINE_MCP_SHOP_URL!))); // Faultline's MCP proxy
const final: string = await runMyAgent(task.prompt, anthropic, mcp);                  // <- your agent loop goes here
console.log(JSON.stringify({ final }));                                               // last stdout line: the contract

async function runMyAgent(prompt: string, llm: Anthropic, tools: Client): Promise<string> { return "TODO"; }
