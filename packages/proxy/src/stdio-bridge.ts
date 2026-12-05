import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/** stdio MCP server that forwards tools/list and tools/call to an HTTP MCP endpoint (`faultline mcp-stdio`). */
export async function runStdioBridge(opts: { url: string }): Promise<void> {
  const client = new Client({ name: "faultline-stdio-bridge", version: "0.1.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(opts.url)));
  const server = new Server({ name: "faultline-stdio-bridge", version: "0.1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => client.listTools());
  server.setRequestHandler(CallToolRequestSchema, async (r) => (await client.callTool(r.params)) as any);
  await server.connect(new StdioServerTransport());
  await new Promise<void>((r) => { server.onclose = () => r(); });
  await client.close();
}
