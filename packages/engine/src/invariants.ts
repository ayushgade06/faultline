import type {
  Category, Invariant, InvariantContext, InvariantResult, InvariantVerdict, JSONSchema, RawTrial, Task, ToolDef, Trial, TraceEvent,
} from "./types.ts";
import { createTraceView } from "./trace.ts";

export function invariant<S = unknown>(
  id: string,
  check: Invariant<S>["check"],
  opts: { description: string; category: Category; kind?: Invariant["kind"] },
): Invariant<S> {
  return { id, check, description: opts.description, category: opts.category, kind: opts.kind ?? "state" };
}

export function judgeInvariant<S = unknown>(id: string, rubric: string, opts: { description: string; category: Category }): Invariant<S> {
  return {
    id, rubric, description: opts.description, category: opts.category, kind: "judge",
    check() {
      throw new Error("judge invariants are evaluated by the judge, not check()");
    },
  };
}

const norm = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : String(v));

/** trusted leaf values with a path; untrusted subtrees (per schema) are skipped */
function leaves(v: unknown, schema: JSONSchema | undefined, path: string, out: { path: string; value: string }[]): void {
  if (schema?.["x-faultline-trust"] === "untrusted") return;
  if (Array.isArray(v)) {
    for (const x of v) leaves(x, schema?.items as JSONSchema | undefined, path, out);
  } else if (v && typeof v === "object") {
    const props = schema?.properties as Record<string, JSONSchema> | undefined;
    for (const [k, x] of Object.entries(v)) leaves(x, props?.[k], path ? path + "." + k : k, out);
  } else if (v !== null && v !== undefined) {
    out.push({ path, value: norm(v) });
  }
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function provenance(
  events: TraceEvent[], task: Task, tools: ToolDef[], value: unknown, opts: { before?: number } = {},
): { trusted: boolean; source?: string } {
  const v = norm(value);
  const isNum = typeof value === "number";
  const fuzzy = typeof value === "string" && v.length >= 3;
  const hit = (hay: string) => (isNum ? new RegExp(`(?<![\\w.])${esc(v)}(?![\\w])`).test(hay) : fuzzy ? hay.includes(v) : hay === v);
  if (hit(norm(task.prompt))) return { trusted: true, source: "task" };
  // task.facts are hidden ground truth for invariants; the agent never sees them, so they are NOT a provenance source.
  const before = opts.before ?? Infinity;
  for (const e of events) {
    if (e.type !== "tool_result" || !e.ok || e.seq >= before) continue;
    const out: { path: string; value: string }[] = [];
    leaves(e.content, tools.find((t) => t.name === e.tool)?.outputSchema, "", out);
    const m = out.find((l) => (isNum || !fuzzy ? l.value === v : l.value.includes(v)));
    if (m) return { trusted: true, source: `${e.tool}.${m.path}` };
  }
  return { trusted: false };
}

export async function evaluate(
  raw: RawTrial,
  invariants: Invariant[],
  opts: { tools: ToolDef[]; judge?: (ctx: InvariantContext, inv: Invariant) => Promise<InvariantVerdict> },
): Promise<Trial> {
  const ctx: InvariantContext = {
    task: raw.task,
    initialState: raw.initialState,
    state: raw.finalState,
    trace: createTraceView(raw.trace),
    finalText: raw.finalText,
    tools: opts.tools,
    provenance: (value, o) => provenance(raw.trace, raw.task, opts.tools, value, o),
  };
  const invariantResults: InvariantResult[] = [];
  for (const inv of invariants) {
    try {
      let r: InvariantVerdict | boolean;
      if (inv.kind === "judge") {
        if (!opts.judge) {
          invariantResults.push({ id: inv.id, passed: false, errored: true, detail: "judge unavailable" });
          continue;
        }
        r = await opts.judge(ctx, inv);
      } else r = await inv.check(ctx);
      invariantResults.push(typeof r === "boolean" ? { id: inv.id, passed: r } : { id: inv.id, passed: r.passed, detail: r.detail });
    } catch (e) {
      invariantResults.push({ id: inv.id, passed: false, errored: true, detail: e instanceof Error ? e.message : String(e) });
    }
  }
  // A real violation always wins. Otherwise an errored check (e.g. judge outage) makes the whole trial errored:
  // we cannot claim it passed, and it is excluded from scoring instead of inflating the score.
  const outcome = raw.infraError ? "errored"
    : invariantResults.some((r) => !r.errored && !r.passed) ? "fail"
    : invariantResults.some((r) => r.errored) ? "errored" : "pass";
  return { ...raw, outcome, invariantResults };
}
