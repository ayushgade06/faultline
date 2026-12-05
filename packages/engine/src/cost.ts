/** USD per million tokens */
export const MODEL_PRICES: Record<string, { in: number; out: number }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-opus-5-5": { in: 4, out: 20 },
};

export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const p = MODEL_PRICES[model]; // ponytail: unknown model costs 0 (no prefix/date-suffix matching); add aliases when needed
  return p ? (inputTokens * p.in + outputTokens * p.out) / 1e6 : 0;
}
