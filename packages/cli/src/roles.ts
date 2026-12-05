// Faultline's own LLM roles (Judge/Engineer/Synthesizer) with cost metering: every response's usage is priced.
import { createEngineer, createJudge, createRoleClient, createTwinSynthesizer } from "@faultline/ai";
import { KNOBS } from "@faultline/crumple";
import { costUsd } from "@faultline/engine";

export interface Meter { usd: number; calls: number }

export function meteredFetch(meter: Meter, base: typeof fetch = fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await base(input, init);
    try {
      const j = (await res.clone().json()) as { model?: string; usage?: { input_tokens?: number; output_tokens?: number } };
      if (j?.usage && j.model) { meter.usd += costUsd(j.model, j.usage.input_tokens ?? 0, j.usage.output_tokens ?? 0); meter.calls++; }
    } catch { /* not a JSON message response */ }
    return res;
  }) as typeof fetch;
}

export function createMeteredRoles(opts: { apiKey?: string; fetch?: typeof fetch } = {}) {
  const meter: Meter = { usd: 0, calls: 0 };
  const client = createRoleClient(opts.apiKey, { fetch: meteredFetch(meter, opts.fetch) });
  return {
    meter,
    judge: createJudge({ client }),
    // promptClauses are proposed as prompt_clause patches, never as a policy knob
    engineer: createEngineer({ client, knobs: KNOBS.filter((k) => !k.path.startsWith("promptClauses")) }),
    synthesizer: createTwinSynthesizer({ client }),
  };
}
