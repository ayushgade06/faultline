// Ingestion API contract (plan 17.2): the CLI client and the web backend both import these schemas.
// Pure (zod only). Bodies: POST /api/v1/campaigns, /:id/trials, /:id/counterexamples, /:id/finish, /:id/hardening.
import { z } from "zod";

export const MAX_TRIALS_PER_BATCH = 200;
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

const FaultEventSchema = z.object({
  target: z.string(),
  nth: z.union([z.number().int().positive(), z.literal("all")]),
  fault: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const ScheduleSchema = z.array(FaultEventSchema);
const TraceEventSchema = z.looseObject({ seq: z.number(), t: z.number(), type: z.string() });

export const CreateCampaignSchema = z.object({
  world: z.string().optional(),
  model: z.string(),
  gitSha: z.string().optional(),
  branch: z.string().optional(),
  prNumber: z.number().int().optional(),
  config: z.record(z.string(), z.unknown()),
  source: z.enum(["cli", "ci"]),
});
export type CreateCampaign = z.infer<typeof CreateCampaignSchema>;
export const CreateCampaignResponseSchema = z.object({ campaignId: z.string(), uploadUrls: z.record(z.string(), z.string()).optional() });

export const TrialUploadSchema = z.object({
  trialId: z.string(),
  phase: z.enum(["corpus", "suite", "fuzz", "shrink", "verify"]).optional(),
  kind: z.string(),
  scenarioId: z.string().optional(),
  seed: z.number(),
  sample: z.number().optional(),
  schedule: ScheduleSchema,
  outcome: z.enum(["pass", "fail", "errored"]),
  invariantResults: z.array(z.object({ id: z.string(), passed: z.boolean(), errored: z.boolean().optional(), detail: z.string().optional() })),
  steps: z.number(),
  replayedSteps: z.number(),
  durationMs: z.number(),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.number() }),
  finalText: z.string(),
  task: z.object({ id: z.string(), prompt: z.string(), facts: z.record(z.string(), z.unknown()) }).optional(),
  infraError: z.object({ origin: z.string(), message: z.string() }).optional(),
  /** full trace inline (the dashboard stores it as a blob) */
  trace: z.array(TraceEventSchema),
});
export type TrialUpload = z.infer<typeof TrialUploadSchema>;
export const TrialBatchSchema = z.object({ trials: z.array(TrialUploadSchema).max(MAX_TRIALS_PER_BATCH) });
export type TrialBatch = z.infer<typeof TrialBatchSchema>;
export const TrialBatchResponseSchema = z.object({ accepted: z.number() });

export const CounterexampleSchema = z.object({
  id: z.string(),
  fingerprint: z.string(),
  world: z.string(),
  invariantId: z.string(),
  seed: z.number(),
  minimalSchedule: ScheduleSchema,
  originalSchedule: ScheduleSchema,
  originalSize: z.number(),
  reproRate: z.number(),
  reproRuns: z.number(),
  shrinkEvaluations: z.number(),
  status: z.enum(["open", "fixed", "regressed"]),
  trialId: z.string(),
  story: z.string(),
  firstSeen: z.string(),
  firstSeenSha: z.string().optional(),
});
export const CounterexampleBatchSchema = z.object({ items: z.array(CounterexampleSchema) });
export type CounterexampleBatch = z.infer<typeof CounterexampleBatchSchema>;
export const CounterexampleBatchResponseSchema = z.object({ upserted: z.number(), statuses: z.record(z.string(), z.string()) });

export const ScorecardSchema = z.object({
  score: z.number(),
  stars: z.number().int().min(1).max(5),
  valid: z.boolean(),
  categories: z.record(z.string(), z.number()),
  scenarios: z.array(z.object({
    scenarioId: z.string(), name: z.string(), category: z.string(), k: z.number(), passes: z.number(), fails: z.number(),
    errored: z.number(), passRate: z.number(), passK: z.boolean(), ciLow: z.number(), ciHigh: z.number(),
  })),
  passK: z.number(),
  trials: z.number(),
  errored: z.number(),
  costUsd: z.number(),
  latencyMs: z.object({ p50: z.number(), p95: z.number() }),
  cacheHitRate: z.number(),
});
export const FinishSchema = z.object({
  scorecard: ScorecardSchema,
  fuzzStats: z.record(z.string(), z.unknown()).optional(),
  costUsd: z.number(),
  /** Judge + Engineer spend (Faultline's own LLM calls), separate from the agent under test */
  judgeCostUsd: z.number().optional(),
});
export type Finish = z.infer<typeof FinishSchema>;
export const FinishResponseSchema = z.object({ dashboardUrl: z.string(), baseComparison: z.record(z.string(), z.unknown()).optional() });

export const HardeningSchema = z.object({
  verdict: z.enum(["accepted", "rejected"]),
  iterations: z.array(z.record(z.string(), z.unknown())),
  policy: z.record(z.string(), z.unknown()).optional(),
  baselineB: ScorecardSchema,
  report: z.string(),
});
export type Hardening = z.infer<typeof HardeningSchema>;
export const HardeningResponseSchema = z.object({ hardeningId: z.string().optional() });

/** Error body shared by every endpoint. */
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum(["unauthorized", "invalid_request", "not_found", "rate_limited", "budget_exhausted", "payload_too_large", "internal"]),
    message: z.string(),
  }),
});
