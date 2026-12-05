import { z } from "zod";
import type { ToolDef } from "@faultline/engine";
import { callStructured, type RoleClient } from "./client.ts";

export const TwinSchema = z.object({
  source: z.string(),
  sideEffects: z.record(z.string(), z.array(z.string())),
  notes: z.string(),
});
export type TwinSynthesis = z.infer<typeof TwinSchema>;

export interface TwinInput {
  serverName: string;
  tools: ToolDef[];
  recordings: { tool: string; args: unknown; result: unknown }[];
  feedback?: string;
}

const SYSTEM = `You write a deterministic in-memory "twin" (simulator) of an MCP server from its tool schemas and recorded request/response pairs.
Output "source": a plain JavaScript (NOT TypeScript) script body, no imports/exports/require, that defines two top-level bindings:
  function createState(seed, rng) { return {...} }   // plain JSON-serializable state; rng() returns a float in [0,1)
  const handlers = { toolName(state, args, ctx) { ...; return result; } }   // ctx = { rng, now } ; ctx.now() returns epoch ms
Rules: NO I/O, no fetch, no require/import, no Date, no Math.random, no setTimeout; use ctx.rng()/ctx.now() only. Deterministic: same seed + same call sequence => same results. Mutate state in place; return exactly the JSON shape seen in recordings (same field names/types). Unknown ids should return an error-shaped result like the recordings show. Generate ids deterministically (counters).
"sideEffects": map from each side-effecting tool name to the state paths (e.g. "state.orders") it mutates, so later reads are consistent. "notes": short remarks on assumptions/uncertainties.`;

export function createTwinSynthesizer(o: { client: RoleClient; model?: string }) {
  const model = o.model ?? "claude-opus-5-5";
  return async (input: TwinInput): Promise<TwinSynthesis> => {
    const user = `Server: ${input.serverName}\n\n## Tools\n${JSON.stringify(input.tools)}\n\n## Recordings (in order)\n${input.recordings.map((r) => JSON.stringify(r)).join("\n")}${input.feedback ? `\n\n## Feedback on the previous attempt (fix these)\n${input.feedback}` : ""}`;
    return (await callStructured({ client: o.client, model, effort: "high", system: SYSTEM, user, schema: TwinSchema, maxTokens: 16000, timeoutMs: 300_000 })).data;
  };
}
