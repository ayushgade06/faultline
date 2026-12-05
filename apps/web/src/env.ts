import { z } from "zod";

// Server-side env, validated once. Everything optional so the app can render honest
// "not configured" states instead of crashing; callers check what they need.
const schema = z.object({
  DATABASE_URL: z.string().url().optional(),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  FEATURED_CAMPAIGN_ID: z.string().uuid().optional(),
  GITHUB_URL: z.string().url().default("https://github.com/"),
  PUBLIC_BASE_URL: z.string().url().optional(),
});

export const env = schema.parse({
  DATABASE_URL: process.env.DATABASE_URL || undefined,
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || undefined,
  FEATURED_CAMPAIGN_ID: process.env.FEATURED_CAMPAIGN_ID || undefined,
  GITHUB_URL: process.env.GITHUB_URL || undefined,
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL || undefined,
});
