import { createHash } from "node:crypto";
import { z } from "zod";
import { MODEL_FAULTS, TOOL_FAULTS } from "./types.ts";
import type { FaultKind, Schedule } from "./types.ts";

export function canonicalJson(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
}

export function scheduleHash(s: Schedule): string {
  return createHash("sha256").update(canonicalJson(s)).digest("hex").slice(0, 16);
}

export function ev(target: string, nth: number | "all", fault: FaultKind, params?: Record<string, unknown>) {
  return params ? { target, nth, fault, params } : { target, nth, fault };
}

const eventSchema = z.object({
  target: z.string().min(1),
  nth: z.union([z.number().int().min(1), z.literal("all")]),
  fault: z.enum([...TOOL_FAULTS, ...MODEL_FAULTS] as [FaultKind, ...FaultKind[]]),
  params: z.record(z.string(), z.unknown()).optional(),
});

/** throws a ZodError on invalid input */
export function validateSchedule(s: unknown): Schedule {
  return z.array(eventSchema).parse(s) as Schedule;
}
