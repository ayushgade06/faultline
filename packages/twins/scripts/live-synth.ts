// Live verification: record ~30 calls against an in-script stateful todo service, synthesize a twin with the real
// Opus synthesizer, print per-tool conformance. Run: node --env-file=/d/zyrelyx/.env packages/twins/scripts/live-synth.ts
// (In-repo reproducible stand-in for the plan's P1 public-MCP-server showcase.)
import { createRoleClient, createTwinSynthesizer } from "@faultline/ai";
import type { ToolDef } from "@faultline/engine";
import { buildTwin, saveTwin, type Recording } from "../src/index.ts";

// ---- reference service (the "real" thing the twin must imitate) ----
type Todo = { id: number; title: string; done: boolean; priority: number };
function makeService() {
  const todos = new Map<number, Todo>();
  let next = 1;
  const nf = (id: unknown) => ({ error: { status: 404, code: "not_found", message: `todo ${id} not found` } });
  const h: Record<string, (a: any) => unknown> = {
    create_todo: (a) => {
      if (!a.title || typeof a.title !== "string") return { error: { status: 400, code: "invalid_args", message: "title required" } };
      const t = { id: next++, title: a.title, done: false, priority: a.priority ?? 3 };
      todos.set(t.id, t); return t;
    },
    list_todos: (a) => { const l = [...todos.values()].filter((t) => a.done === undefined || t.done === a.done); return { todos: l, count: l.length }; },
    complete_todo: (a) => { const t = todos.get(a.id); if (!t) return nf(a.id); t.done = true; return t; },
    delete_todo: (a) => { if (!todos.delete(a.id)) return nf(a.id); return { deleted: true, id: a.id }; },
  };
  return (tool: string, args: any) => h[tool](args);
}
const tools: ToolDef[] = [
  { name: "create_todo", description: "Create a todo. Ids auto-increment from 1. priority defaults to 3.", inputSchema: { type: "object", properties: { title: { type: "string" }, priority: { type: "integer" } }, required: ["title"] }, sideEffect: true },
  { name: "list_todos", description: "List todos, optionally filtered by done.", inputSchema: { type: "object", properties: { done: { type: "boolean" } } }, sideEffect: false },
  { name: "complete_todo", description: "Mark a todo done.", inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] }, sideEffect: true },
  { name: "delete_todo", description: "Delete a todo.", inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] }, sideEffect: true },
];

// ---- scripted exploration: 30 calls ----
const svc = makeService();
const script: [string, any][] = [
  ["list_todos", {}], ["create_todo", { title: "buy milk" }], ["create_todo", { title: "write report", priority: 1 }],
  ["list_todos", {}], ["create_todo", {}], ["complete_todo", { id: 1 }], ["list_todos", { done: true }], ["list_todos", { done: false }],
  ["create_todo", { title: "call mom", priority: 2 }], ["complete_todo", { id: 99 }], ["delete_todo", { id: 2 }], ["list_todos", {}],
  ["create_todo", { title: "pay rent", priority: 1 }], ["create_todo", { title: "walk dog" }], ["complete_todo", { id: 3 }],
  ["list_todos", { done: true }], ["delete_todo", { id: 77 }], ["list_todos", {}], ["create_todo", { title: "book flight", priority: 2 }],
  ["delete_todo", { id: 1 }], ["list_todos", {}], ["complete_todo", { id: 5 }], ["list_todos", { done: false }], ["create_todo", { title: "water plants" }],
  ["delete_todo", { id: 4 }], ["list_todos", {}], ["complete_todo", { id: 2 }], ["create_todo", { title: "backup laptop", priority: 1 }],
  ["list_todos", { done: true }], ["list_todos", {}],
];
const recordings: Recording[] = script.map(([tool, args]) => ({ tool, args, result: structuredClone(svc(tool, args)) }));
console.log(`recorded ${recordings.length} calls`);

const synthesize = createTwinSynthesizer({ client: createRoleClient() });
const r = await buildTwin({ serverName: "todo-service", tools, recordings, synthesize, seed: 1 });
console.log("mode:", r.mode);
console.log("iterations:", r.iterations.map((i, n) => `#${n + 1} score=${i.score.toFixed(2)} mismatches=${i.mismatches.length}`).join(" | "));
console.log("overall:", r.conformance.score.toFixed(3), `(${r.conformance.matched}/${r.conformance.total})`, r.conformance.passed ? "PASS" : "FAIL");
for (const t of r.conformance.perTool) console.log(`  ${t.tool}: ${t.matched}/${t.total} = ${t.score.toFixed(2)}`);
for (const m of r.conformance.mismatches.slice(0, 3)) console.log("  mismatch:", JSON.stringify(m));
console.log("notes:", r.notes);
saveTwin(new URL("../.live-twin/", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"), r);
