// Live smoke run: node packages/agents/scripts/smoke.ts (needs ANTHROPIC_API_KEY)
import { createAgentClient, runToolAgent } from "../src/index.ts";

const store = new Map<string, number>([["apples", 3]]);
const r = await runToolAgent({
  client: createAgentClient({ apiKey: process.env.ANTHROPIC_API_KEY }),
  model: "claude-haiku-5-5",
  system: "Use tools to answer. Be brief.",
  prompt: "Check the stock of apples and pears, then add 2 to apples, and tell me the new apples count.",
  tools: [
    { name: "get_stock", description: "Get stock count of an item", inputSchema: { type: "object", properties: { item: { type: "string" } }, required: ["item"] }, sideEffect: false },
    { name: "add_stock", description: "Add to stock of an item", inputSchema: { type: "object", properties: { item: { type: "string" }, n: { type: "number" } }, required: ["item", "n"] }, sideEffect: true },
  ],
  callTool: async (name, a) => {
    const item = String(a.item);
    console.log("tool", name, a);
    if (name === "get_stock") return store.has(item) ? { ok: true, content: { item, count: store.get(item) } } : { ok: false, error: { code: "not_found", message: `no ${item}` } };
    store.set(item, (store.get(item) ?? 0) + Number(a.n));
    return { ok: true, content: { item, count: store.get(item) } };
  },
});
console.log(r, Object.fromEntries(store));
