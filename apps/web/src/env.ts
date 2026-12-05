import { z } from "zod";

// Server-side env, validated once. Everything optional so the app can render honest
// "not configured" states instead of crashing; callers check what they need.
const schema = z.object({
  DATABASE_URL: z.string().url().optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  FEATURED_CAMPAIGN_ID: z.string().uuid().optional(),
  GITHUB_URL: z.string().url().default("https://github.com/"),
  PUBLIC_BASE_URL: z.string().url().optional(),
  HOSTED_DAILY_BUDGET_USD: z.coerce.number().positive().default(5),
  IP_HASH_SALT: z.string().optional(),
  AUTH_SECRET: z.string().optional(),
  AUTH_GITHUB_ID: z.string().optional(),
  AUTH_GITHUB_SECRET: z.string().optional(),
});

export const env = schema.parse({
  DATABASE_URL: process.env.DATABASE_URL || undefined,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || undefined,
  FEATURED_CAMPAIGN_ID: process.env.FEATURED_CAMPAIGN_ID || undefined,
  GITHUB_URL: process.env.GITHUB_URL || undefined,
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL || undefined,
  HOSTED_DAILY_BUDGET_USD: process.env.HOSTED_DAILY_BUDGET_USD || undefined,
  IP_HASH_SALT: process.env.IP_HASH_SALT || undefined,
  AUTH_SECRET: process.env.AUTH_SECRET || undefined,
  AUTH_GITHUB_ID: process.env.AUTH_GITHUB_ID || undefined,
  AUTH_GITHUB_SECRET: process.env.AUTH_GITHUB_SECRET || undefined,
});

/** GitHub sign-in is on only when all three are set; otherwise the app runs anonymously. */
export const authEnabled = Boolean(env.AUTH_SECRET && env.AUTH_GITHUB_ID && env.AUTH_GITHUB_SECRET);
