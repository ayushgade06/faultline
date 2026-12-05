// Hosted-run caps and request rate limiting. Pure (no db) so the policy is unit-testable.
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

export const HOSTED_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"] as const;
export const HOSTED_WORLDS = ["refunddesk", "releasepilot"] as const;
export const ANON_DAILY = 2;
export const USER_DAILY = 10;
/** reserved against the daily budget for a hosted run whose cost is not yet known (in flight) */
export const IN_FLIGHT_RESERVE_USD = 0.5;
/** hard ceiling for one hosted campaign */
export const MAX_RUN_USD = 1.5;

export const HostedRequestSchema = z.object({
  world: z.enum(HOSTED_WORLDS),
  model: z.enum(HOSTED_MODELS).default("claude-haiku-5-5"),
  // sized for the 300 s Vercel function limit (see demo launcher)
  k: z.number().int().min(1).max(2).default(1),
  fuzzBudget: z.number().int().min(0).max(20).default(6),
});
export type HostedRequest = z.infer<typeof HostedRequestSchema>;

export const hashIp = (ip: string, salt: string) => createHash("sha256").update(ip + salt).digest("hex");

export function clientIp(req: Request): string {
  const h = req.headers;
  return h.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() || h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

export interface CapState { loggedIn: boolean; countToday: number; spentUsd: number; budgetUsd: number }
export type CapDenial = { code: "rate_limited" | "budget_exhausted"; message: string };

/** null = allowed. Budget is checked first: when the money is gone nobody runs, logged in or not. */
export function checkCaps(s: CapState): CapDenial | null {
  if (s.spentUsd >= s.budgetUsd) return { code: "budget_exhausted", message: "The hosted demo has used its daily budget. It resets at 00:00 UTC." };
  const limit = s.loggedIn ? USER_DAILY : ANON_DAILY;
  if (s.countToday >= limit) {
    return { code: "rate_limited", message: s.loggedIn ? `You have used your ${limit} hosted campaigns for today.` : `Anonymous visitors get ${limit} hosted campaigns a day. Sign in for ${USER_DAILY}.` };
  }
  return null;
}

// ponytail: per-instance memory buckets. On serverless each instance counts alone, so this is a soft limit; use a DB or Redis counter if abuse shows up.
const buckets = new Map<string, number[]>();
export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) { buckets.set(key, hits); return false; }
  hits.push(now);
  buckets.set(key, hits);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - (v[v.length - 1] ?? 0) > windowMs) buckets.delete(k);
  return true;
}
export const resetRateLimits = () => buckets.clear();

// ───────────────────────────── API tokens ─────────────────────────────
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
export const TOKEN_PREFIX = "flt_";
export const newToken = () => TOKEN_PREFIX + randomBytes(24).toString("base64url");

export function bearer(req: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  return m?.[1] ?? null;
}
