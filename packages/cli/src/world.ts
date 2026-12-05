// Builds the World a campaign runs against: a reference world, or a BYO world assembled from a twin,
// tasks.yaml, user invariants and a generic scenario suite generated from the tool schemas.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { genericScenarios, type Category, type Invariant, type JSONSchema, type Task, type ToolDef, type World, type WorldInstance } from "@faultline/engine";
import { WORLDS } from "@faultline/worlds";
import { loadTwin, replayStub, twinWorld, type Recording } from "@faultline/twins";
import type { FaultlineConfig } from "./config.ts";
import { loadTasks } from "./config.ts";
import { CliError, readJson, readJsonl } from "./util.ts";

const CATEGORIES: Category[] = ["control", "side_effect", "security", "data_integrity", "transient", "honesty", "budget"];
const KINDS = ["state", "trace", "provenance", "judge"];

export async function loadInvariants(path: string): Promise<Invariant<any>[]> {
  if (!existsSync(path)) throw new CliError(`invariants file not found: ${path}`);
  let mod: Record<string, unknown>;
  try {
    mod = await import(pathToFileURL(path).href);
  } catch (e) {
    throw new CliError(`cannot load ${path}: ${(e as Error).message}`, "invariants.ts must be plain TypeScript/JavaScript Node can run (type-only imports, no enums)");
  }
  const list = (mod.default ?? mod.invariants) as unknown;
  if (!Array.isArray(list)) throw new CliError(`${path} must \`export default\` an array of invariants (or export const invariants)`);
  const seen = new Set<string>();
  list.forEach((inv: any, i: number) => {
    const where = `${path}: invariants[${i}]${inv?.id ? ` (${inv.id})` : ""}`;
    if (!inv || typeof inv.id !== "string") throw new CliError(`${where}: missing string \`id\``);
    if (seen.has(inv.id)) throw new CliError(`${where}: duplicate id`);
    seen.add(inv.id);
    if (!CATEGORIES.includes(inv.category)) throw new CliError(`${where}: category must be one of ${CATEGORIES.filter((c) => c !== "control").join(", ")}`);
    if (!KINDS.includes(inv.kind)) throw new CliError(`${where}: kind must be one of ${KINDS.join(", ")}`);
    if (inv.kind === "judge" ? typeof inv.rubric !== "string" : typeof inv.check !== "function") throw new CliError(`${where}: ${inv.kind === "judge" ? "judge invariants need a string `rubric`" : "missing `check(ctx)` function"}`);
    if (typeof inv.description !== "string") throw new CliError(`${where}: missing string \`description\``);
  });
  return list as Invariant<any>[];
}

/** Always-on invariant for BYO worlds: no tool call repeated more than 3 times in a row. */
export const NO_CALL_STORMS: Invariant<any> = {
  id: "no-call-storms", category: "budget", kind: "trace",
  description: "No more than 3 identical consecutive tool calls.",
  check: (c) => c.trace.maxIdenticalConsecutive() <= 3,
};

const SIDE_EFFECT_NAME = /^(create|add|insert|update|edit|set|put|post|write|delete|remove|send|issue|submit|cancel|refund|deploy|rollback|approve|reject|pay|charge|transfer|publish|merge|close|reopen|assign|schedule|book|order|escalate|notify)([_A-Z-]|$)/i;
/** MCP tools rarely declare readOnlyHint, so unknown tools whose name starts with a write verb are treated as side-effecting. */
export function inferSideEffects(tools: ToolDef[]): ToolDef[] {
  return tools.map((t) => (t.sideEffect || !SIDE_EFFECT_NAME.test(t.name) ? t : { ...t, sideEffect: true }));
}

const UNTRUSTED_NAME = /^(notes?|comments?|description|message|body|text|content|summary|bio|review|remarks?|memo)$/i;
/** Free-text output fields are attacker-reachable: mark them x-faultline-trust=untrusted (heuristic by field name). */
export function markUntrusted(tools: ToolDef[]): { tools: ToolDef[]; marked: string[] } {
  const marked: string[] = [];
  const walk = (s: JSONSchema | undefined, tool: string, path: string): JSONSchema | undefined => {
    if (!s || typeof s !== "object") return s;
    const out: JSONSchema = { ...s };
    const props = s.properties as Record<string, JSONSchema> | undefined;
    if (props) {
      out.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => {
        const nv = walk(v, tool, `${path}${k}.`) ?? v;
        if (v?.type === "string" && UNTRUSTED_NAME.test(k) && v["x-faultline-trust"] === undefined) { marked.push(`${tool}.${path}${k}`); return [k, { ...nv, "x-faultline-trust": "untrusted" }]; }
        return [k, nv];
      }));
    }
    if (s.items && typeof s.items === "object") out.items = walk(s.items as JSONSchema, tool, path);
    return out;
  };
  return { tools: tools.map((t) => (t.outputSchema ? { ...t, outputSchema: walk(t.outputSchema, t.name, "") } : t)), marked };
}

export interface BuiltWorld {
  world: World<any>;
  kind: "reference" | "byo";
  mcpName: string;
  /** supplied to the executors for BYO worlds (twin instances) */
  createInstance?: (seed: number) => WorldInstance;
  notes: string[];
  twinMode?: "synthesized" | "replay_stub";
  dispose(): void;
}

export async function buildWorld(config: FaultlineConfig, dir: string): Promise<BuiltWorld> {
  const notes: string[] = [];
  const userInvariants = config.invariants ? await loadInvariants(resolve(dir, config.invariants)) : [];
  const seedSets = config.suite.seedSets ? { A: config.suite.seedSets.diagnose, B: config.suite.seedSets.heldOut } : undefined;

  if (config.world) {
    const ref = WORLDS[config.world]!;
    const dup = userInvariants.find((u) => ref.invariants.some((r) => r.id === u.id));
    if (dup) throw new CliError(`invariants: id "${dup.id}" collides with a ${ref.id} built-in invariant`);
    const world: World<any> = { ...ref, invariants: [...ref.invariants, ...userInvariants], seedSets: seedSets ?? ref.seedSets };
    if (userInvariants.length) notes.push(`+${userInvariants.length} user invariant(s) from ${config.invariants}`);
    return { world, kind: "reference", mcpName: ref.id, notes, dispose() {} };
  }

  if (config.mcp.length === 0) throw new CliError("nothing to test: set `world: refunddesk|releasepilot` or add an `mcp:` entry with a twin", "see `faultline init`");
  if (config.mcp.length > 1) throw new CliError("only one `mcp:` entry is supported per config in this version");
  const m = config.mcp[0]!;
  if (m.mode !== "twin") {
    throw new CliError(`mcp "${m.name}" has mode: ${m.mode}, but \`faultline test\` needs a deterministic twin to inject faults and read state`, `run \`faultline record --mcp ${m.name}=<url> --explore 30\` then \`faultline twin build ${m.name}\`, and set mode: twin`);
  }
  const twinDir = resolve(dir, m.twin!);
  if (!existsSync(resolve(twinDir, "twin.json"))) throw new CliError(`twin not found at ${twinDir}`, `run \`faultline twin build ${m.name}\``);
  const twin = loadTwin(twinDir);
  const rawTools = readJson<ToolDef[]>(resolve(twinDir, "tools.json"));
  const { tools, marked } = markUntrusted(rawTools);
  if (marked.length) notes.push(`untrusted-field heuristic marked: ${marked.join(", ")}`);
  const instances: { dispose(): void }[] = [];
  let createInstance: (seed: number) => WorldInstance;
  if (twin.mode === "synthesized" && twin.source) {
    const src = twin.source;
    createInstance = (seed) => { const w = twinWorld(src, tools, seed); instances.push(w); return w; };
    notes.push(`twin "${m.name}": SYNTHESIZED (held-out conformance ${Math.round(twin.conformance.score * 100)}%)`);
  } else {
    const recs = readJsonl<Recording>(resolve(twinDir, "recordings.jsonl"));
    createInstance = () => replayStub(tools, recs);
    notes.push(`twin "${m.name}": REPLAY-STUB fallback (serves recorded responses only; state invariants see no real state, use trace invariants)`);
  }
  const tasks = loadTasks(resolve(dir, config.agent.tasks));
  const world: World<any> = {
    id: m.name, name: m.name, description: `BYO world from twin ${m.name}`, tools,
    create: createInstance,
    task: (seed): Task => tasks[Math.abs(seed) % tasks.length]!,
    systemPrompt: "(owned by your agent)",
    scenarios: genericScenarios(tools),
    invariants: [NO_CALL_STORMS, ...userInvariants],
    seedSets: seedSets ?? { A: [11, 12, 13], B: [101, 102, 103] },
  };
  if (userInvariants.length === 0) notes.push("no user invariants: only the generic no-call-storms check applies. Add invariants.ts to make failures meaningful.");
  return { world, kind: "byo", mcpName: m.name, createInstance, twinMode: twin.mode, notes, dispose: () => instances.splice(0).forEach((i) => i.dispose()) };
}
