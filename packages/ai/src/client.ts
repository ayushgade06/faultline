import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { FaultlineError } from "./errors.ts";

export type RoleClient = Anthropic;
export type Effort = "low" | "medium" | "high";

/** Faultline's own calls (not the agent under test): SDK retries on, key from arg or ANTHROPIC_API_KEY. */
export function createRoleClient(apiKey?: string, opts: { fetch?: typeof fetch; baseURL?: string } = {}): RoleClient {
  return new Anthropic({ apiKey: apiKey ?? process.env.ANTHROPIC_API_KEY, maxRetries: 2, ...opts });
}

export interface StructuredCall<T extends z.ZodType> {
  client: RoleClient;
  model: string;
  effort: Effort;
  system: string;
  user: string;
  schema: T;
  maxTokens: number;
  timeoutMs?: number;
}

export interface StructuredResult<T> {
  data: T;
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * Structured output via beta.messages (output_config.format + server-side refusal fallback).
 * No temperature, no prefill, no forced tool_choice. Validates with zod; one retry with the error appended.
 */
export async function callStructured<T extends z.ZodType>(c: StructuredCall<T>): Promise<StructuredResult<z.infer<T>>> {
  const usage = { inputTokens: 0, outputTokens: 0 };
  const format = zodOutputFormat(c.schema);
  let user = c.user;
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let msg;
    try {
      msg = await c.client.beta.messages.create(
        {
          model: c.model,
          max_tokens: c.maxTokens,
          system: c.system,
          messages: [{ role: "user", content: user }],
          output_config: { effort: c.effort, format },
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        },
        { timeout: c.timeoutMs ?? 180_000 },
      );
    } catch (e) {
      if (e instanceof Anthropic.APIConnectionTimeoutError) throw new FaultlineError("timeout", `${c.model} call timed out`, true);
      const status = e instanceof Anthropic.APIError ? e.status : undefined;
      throw new FaultlineError("api_error", `Anthropic call failed: ${(e as Error).message}`, status === undefined || status === 429 || status >= 500);
    }
    usage.inputTokens += msg.usage.input_tokens;
    usage.outputTokens += msg.usage.output_tokens;
    // stop_reason before content
    if (msg.stop_reason === "refusal") throw new FaultlineError("refusal", "model refused the request", false);
    if (msg.stop_reason === "max_tokens") throw new FaultlineError("max_tokens", `output truncated at max_tokens=${c.maxTokens}`, false);
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    try {
      const parsed = c.schema.safeParse(JSON.parse(text));
      if (parsed.success) return { data: parsed.data, usage };
      lastError = parsed.error.message;
    } catch (e) {
      lastError = `not valid JSON: ${(e as Error).message}`;
    }
    user = `${c.user}\n\nYour previous reply failed validation: ${lastError.slice(0, 1500)}\nReturn corrected JSON that matches the schema.`;
  }
  throw new FaultlineError("invalid_output", `structured output invalid after retry: ${lastError.slice(0, 300)}`, true);
}
