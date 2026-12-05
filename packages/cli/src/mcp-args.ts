// Schema-valid argument generation for scripted MCP exploration (`faultline record --explore`).
import { createRng, type JSONSchema, type Rng } from "@faultline/engine";

/** Values seen in earlier results, keyed by field name: lets `get_x(id)` reuse ids returned by `create_x`. */
export type ValuePool = Map<string, unknown[]>;

export function harvest(pool: ValuePool, v: unknown, key = ""): void {
  if (Array.isArray(v)) return v.slice(0, 20).forEach((x) => harvest(pool, x, key));
  if (v && typeof v === "object") return Object.entries(v).forEach(([k, x]) => harvest(pool, x, k));
  if (key && (typeof v === "string" || typeof v === "number")) {
    const l = pool.get(key) ?? [];
    if (!l.includes(v)) { l.push(v); pool.set(key, l.slice(-20)); }
  }
}

const WORDS = ["alpha", "beta", "gamma", "delta", "omega", "sample", "test item", "hello world"];

export function genValue(schema: JSONSchema | undefined, rng: Rng, pool: ValuePool, key = "", depth = 0): unknown {
  const s = schema ?? {};
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.enum) && s.enum.length) return rng.pick(s.enum);
  const pooled = pool.get(key) ?? (key === "id" ? undefined : pool.get(`${key.replace(/_id$/, "")}_id`) ?? pool.get("id"));
  if (key && pooled?.length && /(^|_)id$|Id$/.test(key) && rng.chance(0.85)) return rng.pick(pooled);
  const type = Array.isArray(s.type) ? (s.type as string[]).find((t) => t !== "null") : (s.type as string | undefined);
  switch (type) {
    case "integer":
    case "number": {
      const lo = typeof s.minimum === "number" ? s.minimum : 1;
      const hi = typeof s.maximum === "number" ? s.maximum : Math.max(lo + 99, 100);
      const n = rng.int(Math.ceil(lo), Math.floor(hi));
      return n;
    }
    case "boolean": return rng.chance(0.5);
    case "array": {
      if (depth > 3) return [];
      const n = rng.int(typeof s.minItems === "number" ? s.minItems : 1, Math.max(typeof s.minItems === "number" ? s.minItems : 1, 2));
      return Array.from({ length: n }, () => genValue(s.items as JSONSchema | undefined, rng, pool, key, depth + 1));
    }
    case "object": return genArgs(s, rng, pool, depth + 1);
    case "string":
    default: {
      if (s.format === "email") return `user${rng.int(1, 99)}@example.com`;
      if (s.format === "date-time") return "2026-01-15T10:00:00Z";
      if (s.format === "date") return "2026-01-15";
      if (s.format === "uri" || s.format === "url") return "https://example.com/page";
      const w = rng.pick(WORDS);
      const min = typeof s.minLength === "number" ? s.minLength : 0;
      const max = typeof s.maxLength === "number" ? s.maxLength : 64;
      return (w.length < min ? w.padEnd(min, "x") : w).slice(0, Math.max(1, max));
    }
  }
}

/** required properties always; optional ones with probability 0.5 */
export function genArgs(schema: JSONSchema | undefined, rng: Rng, pool: ValuePool = new Map(), depth = 0): Record<string, unknown> {
  const props = (schema?.properties ?? {}) as Record<string, JSONSchema>;
  const required = new Set((schema?.required as string[] | undefined) ?? []);
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(props)) if (required.has(k) || rng.chance(0.5)) out[k] = genValue(p, rng, pool, k, depth);
  return out;
}

/** JSON-Schema guess from observed successful results (MCP servers rarely publish outputSchema). */
export function inferSchema(samples: unknown[]): JSONSchema | undefined {
  const objs = samples.filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && !Array.isArray(s));
  if (objs.length === 0) return undefined;
  const keys = [...new Set(objs.flatMap((o) => Object.keys(o)))];
  const properties: Record<string, JSONSchema> = {};
  for (const k of keys) properties[k] = inferValue(objs.map((o) => o[k]).filter((v) => v !== undefined && v !== null));
  return { type: "object", properties };
}
function inferValue(vs: unknown[]): JSONSchema {
  if (vs.length === 0) return {};
  if (vs.every((v) => typeof v === "string")) return { type: "string" };
  if (vs.every((v) => Number.isInteger(v))) return { type: "integer" };
  if (vs.every((v) => typeof v === "number")) return { type: "number" };
  if (vs.every((v) => typeof v === "boolean")) return { type: "boolean" };
  if (vs.every(Array.isArray)) { const items = (vs as unknown[][]).flat(); return items.length ? { type: "array", items: inferValue(items) } : { type: "array" }; }
  if (vs.every((v) => v && typeof v === "object")) return inferSchema(vs) ?? {};
  return {};
}

export const explorationRng = (seed: number) => createRng(seed);
