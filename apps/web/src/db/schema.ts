// Faultline database schema (plan §17.1) with these deviations:
// - no blob storage: traces live in `trials.trace` and `counterexamples.trace` (jsonb)
// - trials / counterexamples use the engine's own string ids as primary keys
// - campaigns carry the full engine Scorecard plus featured/label/error/phase/events_count
// - campaigns.project_id is nullable (hosted demo campaigns have no project)
// - hosted_runs tracks hosted-demo usage for caps
import {
  pgTable, uuid, text, integer, boolean, timestamp, jsonb, numeric, real, index, uniqueIndex,
} from "drizzle-orm/pg-core";
import type { Schedule, Scorecard, InvariantResult, TraceEvent, Outcome, TrialKind } from "@faultline/engine";
import type { CrumplePolicy } from "@faultline/crumple";
import type { HardeningIteration, HardeningSummary, TwinConformance } from "../lib/contracts";

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  githubId: text("github_id").notNull().unique(),
  login: text("login").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const projects = pgTable("projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  public: boolean("public").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(), // sha-256 hex, never the token
  label: text("label").notNull(),
  lastUsedAt: ts("last_used_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type CampaignStatus = "queued" | "running" | "completed" | "failed";
export type CampaignSource = "cli" | "ci" | "hosted";

export const campaigns = pgTable("campaigns", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  source: text("source").$type<CampaignSource>().notNull(),
  world: text("world"),
  model: text("model").notNull(),
  gitSha: text("git_sha"),
  branch: text("branch"),
  prNumber: integer("pr_number"),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").$type<CampaignStatus>().notNull().default("queued"),
  /** current stage while running: suite | fuzz | shrink | harden */
  phase: text("phase"),
  score: integer("score"),
  stars: integer("stars"),
  valid: boolean("valid"),
  categoryScores: jsonb("category_scores").$type<Record<string, number>>(),
  scorecard: jsonb("scorecard").$type<Scorecard>(),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }),
  /** judge + engineer model spend; null when unknown (cost_usd is then agent only) */
  judgeCostUsd: numeric("judge_cost_usd", { precision: 12, scale: 6, mode: "number" }),
  cacheHitRate: real("cache_hit_rate"),
  trialsTotal: integer("trials_total"),
  eventsCount: integer("events_count"),
  featured: boolean("featured").notNull().default(false),
  label: text("label"),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
}, (t) => [
  index("campaigns_project_created_idx").on(t.projectId, t.createdAt.desc()),
  index("campaigns_project_branch_idx").on(t.projectId, t.branch),
]);

export const trials = pgTable("trials", {
  id: text("id").primaryKey(), // engine trialId
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  /** order of execution within the campaign (x axis of the fuzz chart) */
  ordinal: integer("ordinal").notNull().default(0),
  kind: text("kind").$type<TrialKind>().notNull(),
  scenarioId: text("scenario_id"),
  schedule: jsonb("schedule").$type<Schedule>().notNull().default([]),
  scheduleHash: text("schedule_hash"),
  seed: integer("seed").notNull(),
  outcome: text("outcome").$type<Outcome>().notNull(),
  invariantResults: jsonb("invariant_results").$type<InvariantResult[]>().notNull().default([]),
  trace: jsonb("trace").$type<TraceEvent[]>(),
  initialState: jsonb("initial_state"),
  finalState: jsonb("final_state"),
  finalText: text("final_text"),
  /** cumulative fuzz coverage (distinct features) after this trial, when the fuzzer reports it */
  coverage: integer("coverage"),
  steps: integer("steps"),
  replayedSteps: integer("replayed_steps"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }),
  durationMs: integer("duration_ms"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("trials_campaign_kind_idx").on(t.campaignId, t.kind)]);

export const counterexamples = pgTable("counterexamples", {
  id: text("id").primaryKey(), // engine Counterexample.id (fingerprint-derived)
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  fingerprint: text("fingerprint").notNull(),
  world: text("world"),
  invariantId: text("invariant_id").notNull(),
  seed: integer("seed").notNull(),
  minimalSchedule: jsonb("minimal_schedule").$type<Schedule>().notNull(),
  originalSchedule: jsonb("original_schedule").$type<Schedule>(),
  originalSize: integer("original_size").notNull(),
  reproRate: real("repro_rate").notNull(),
  reproRuns: integer("repro_runs"),
  shrinkEvaluations: integer("shrink_evaluations"),
  status: text("status").$type<"open" | "fixed" | "regressed">().notNull().default("open"),
  story: text("story"),
  trialId: text("trial_id"),
  trace: jsonb("trace").$type<TraceEvent[]>(),
  firstSeenSha: text("first_seen_sha"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("counterexamples_project_fingerprint_uq").on(t.projectId, t.fingerprint),
  index("counterexamples_campaign_idx").on(t.campaignId),
]);

export const hardenings = pgTable("hardenings", {
  id: uuid("id").primaryKey().defaultRandom(),
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  status: text("status").$type<"running" | "completed" | "failed">().notNull().default("running"),
  iterations: jsonb("iterations").$type<HardeningIteration[]>().notNull().default([]),
  basePolicy: jsonb("base_policy").$type<CrumplePolicy>(),
  candidatePolicy: jsonb("candidate_policy").$type<CrumplePolicy>(),
  before: jsonb("before").$type<HardeningSummary>(),
  after: jsonb("after").$type<HardeningSummary>(),
  verdict: text("verdict").$type<"accepted" | "rejected">(),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("hardenings_campaign_idx").on(t.campaignId)]);

export const twins = pgTable("twins", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  serverName: text("server_name").notNull(),
  version: integer("version").notNull().default(1),
  code: text("code"),
  conformance: jsonb("conformance").$type<TwinConformance>(),
  mode: text("mode").$type<"synthesized" | "replay_stub" | "reference">().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const leaderboardEntries = pgTable("leaderboard_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  world: text("world").notNull(),
  model: text("model").notNull(),
  policy: text("policy").$type<"baseline" | "hardened">().notNull(),
  score: integer("score").notNull(),
  passK: real("pass_k").notNull(),
  ciLow: real("ci_low").notNull(),
  ciHigh: real("ci_high").notNull(),
  n: integer("n").notNull(),
  campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("leaderboard_world_model_idx").on(t.world, t.model)]);

export const hostedRuns = pgTable("hosted_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  ipHash: text("ip_hash").notNull(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
  costUsd: numeric("cost_usd", { precision: 12, scale: 6, mode: "number" }),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("hosted_runs_ip_created_idx").on(t.ipHash, t.createdAt)]);

export type CampaignRow = typeof campaigns.$inferSelect;
export type TrialRow = typeof trials.$inferSelect;
export type CounterexampleRow = typeof counterexamples.$inferSelect;
export type HardeningRow = typeof hardenings.$inferSelect;
export type TwinRow = typeof twins.$inferSelect;
export type LeaderboardRow = typeof leaderboardEntries.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
