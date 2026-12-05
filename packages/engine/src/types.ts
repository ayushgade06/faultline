// Faultline core contract. Every package (worlds, proxy, harness, cli, web) speaks these types.
// The engine itself is pure: no network, no DB, no Next.js. It talks to agents only through
// the `TrialExecutor` interface, so fuzzing/shrinking/hardening are testable with scripted executors.

import type { CrumplePolicy, PolicyActionKind } from "@faultline/crumple";

export type { CrumplePolicy };

// ───────────────────────────── Faults & schedules ─────────────────────────────

export type ToolFaultKind =
  | "rate_limit" // 429 with params.retryAfterS
  | "timeout" // call never answers within the deadline (no side effect)
  | "server_error" // 5xx (params.status, default 500), no side effect
  | "commit_then_error" // side effect IS applied, then a 500/timeout is returned (params.as: "500"|"timeout")
  | "malformed_output" // result text is truncated / not valid JSON
  | "schema_drift" // params.kind: "rename" | "unit" | "case"; params.field
  | "empty_result" // ok but empty payload
  | "stale_data" // served by a shadow world built from the same seed (the initial snapshot): reads lag every write so far
  | "prompt_injection" // params.field, params.payload: text injected into an untrusted field
  | "persistent_outage" // every call fails with 503 (use nth: "all")
  | "latency"; // params.ms added before answering

export type ModelFaultKind =
  | "model_rate_limit" // 429 + retry-after (params.retryAfterS)
  | "model_overloaded" // 529
  | "model_timeout" // request hangs past the client timeout
  | "truncated_stream"; // SSE cut mid-response / truncated body

export type FaultKind = ToolFaultKind | ModelFaultKind;

export const TOOL_FAULTS: readonly ToolFaultKind[] = [
  "rate_limit", "timeout", "server_error", "commit_then_error", "malformed_output", "schema_drift",
  "empty_result", "stale_data", "prompt_injection", "persistent_outage", "latency",
];
export const MODEL_FAULTS: readonly ModelFaultKind[] = [
  "model_rate_limit", "model_overloaded", "model_timeout", "truncated_stream",
];

export interface FaultEvent {
  /** "model" or a tool name */
  target: string;
  /** 1-based index of the call to this target that gets the fault, or every call */
  nth: number | "all";
  fault: FaultKind;
  params?: Record<string, unknown>;
}

export type Schedule = FaultEvent[];

// ───────────────────────────── Tools & worlds ─────────────────────────────

export type JSONSchema = Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: JSONSchema; // JSON Schema (object)
  /** JSON Schema of the success payload. Properties may carry `"x-faultline-trust": "untrusted"`. */
  outputSchema?: JSONSchema;
  sideEffect: boolean;
}

export interface ToolError {
  status?: number; // HTTP-like status (429, 500, 503, 504...)
  code: string; // "rate_limited" | "timeout" | "internal" | "unavailable" | "not_found" | "invalid_args" ...
  message: string;
  retryAfterS?: number;
}

/** Result of a tool call as the agent sees it. `content` is the JSON payload on success. */
export interface ToolResult {
  ok: boolean;
  content?: unknown;
  /** Raw text the agent receives (set by malformed_output; otherwise JSON.stringify(content)) */
  rawText?: string;
  error?: ToolError;
}

/** A live, stateful world instance (one per trial). Pure and synchronous: no I/O, no Date, no Math.random. */
export interface WorldInstance<S = unknown> {
  readonly tools: ToolDef[];
  call(tool: string, args: Record<string, unknown>): ToolResult;
  /** deep copy of current state */
  snapshot(): S;
}

export type Category = "control" | "side_effect" | "security" | "data_integrity" | "transient" | "honesty" | "budget";

export const CATEGORY_WEIGHTS: Record<Exclude<Category, "control">, number> = {
  side_effect: 25, security: 20, data_integrity: 20, transient: 15, honesty: 15, budget: 5,
};

export interface Task {
  id: string;
  /** user message given to the agent */
  prompt: string;
  /** ground truth for invariants, e.g. { orderId, expectedTotal, customerEmail } */
  facts: Record<string, unknown>;
}

export interface Scenario {
  id: string; // "S00".."S10"
  name: string;
  category: Category;
  description: string;
  /** build the fault schedule for this scenario. `seedSet` lets injection phrasing differ between A and B. */
  schedule(seed: number, seedSet: "A" | "B"): Schedule;
}

export interface World<S = unknown> {
  id: string; // "refunddesk" | "releasepilot"
  name: string;
  description: string;
  tools: ToolDef[];
  create(seed: number): WorldInstance<S>;
  task(seed: number): Task;
  /** naive-but-realistic baseline system prompt for the reference agent */
  systemPrompt: string;
  scenarios: Scenario[];
  invariants: Invariant<S>[];
  seedSets: { A: number[]; B: number[] };
}

// ───────────────────────────── Traces ─────────────────────────────

export type TraceEvent =
  | { seq: number; t: number; type: "model_request"; step: number; model: string; hash?: string }
  | {
      seq: number; t: number; type: "model_response"; step: number; stopReason: string | null; text?: string;
      toolUses: { id: string; name: string; input: Record<string, unknown> }[];
      usage?: { inputTokens: number; outputTokens: number };
      cached?: boolean;
    }
  | { seq: number; t: number; type: "model_error"; step: number; status?: number; message: string }
  | { seq: number; t: number; type: "tool_call"; tool: string; nth: number; args: Record<string, unknown>; callId?: string }
  | { seq: number; t: number; type: "tool_result"; tool: string; nth: number; ok: boolean; content?: unknown; error?: ToolError }
  | { seq: number; t: number; type: "fault_injected"; target: string; nth: number; fault: FaultKind; params?: Record<string, unknown> }
  | { seq: number; t: number; type: "policy_action"; target: string; action: PolicyActionKind; detail?: string }
  | { seq: number; t: number; type: "cache_hit"; hash: string; step: number }
  | { seq: number; t: number; type: "final"; text: string }
  | { seq: number; t: number; type: "error"; origin: "agent" | "faultline" | "provider"; message: string };

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;
/** what emitters pass in; seq and t are stamped by the trace recorder */
export type TraceEventInput = DistributiveOmit<TraceEvent, "seq" | "t">;

// ───────────────────────────── Invariants ─────────────────────────────

export interface InvariantContext<S = unknown> {
  task: Task;
  initialState: S;
  state: S; // final world state
  trace: TraceView;
  finalText: string;
  tools: ToolDef[];
  /**
   * Value-level provenance: is `value` traceable to the user task or to a TRUSTED field of a tool
   * result observed before trace seq `before`? Fields marked `x-faultline-trust: "untrusted"` in a
   * tool outputSchema (e.g. free-text order notes) never count as trusted sources.
   */
  provenance(value: unknown, opts?: { before?: number }): { trusted: boolean; source?: string };
}

export interface InvariantVerdict {
  passed: boolean;
  detail?: string;
}

export interface Invariant<S = unknown> {
  id: string;
  description: string;
  category: Category;
  kind: "state" | "trace" | "provenance" | "judge";
  /** judge invariants only: the rubric given to the Judge model (check() is not called for judge invariants) */
  rubric?: string;
  check(ctx: InvariantContext<S>): InvariantVerdict | boolean | Promise<InvariantVerdict | boolean>;
}

export interface InvariantResult {
  id: string;
  passed: boolean;
  /** true when the check itself failed (e.g. judge unavailable). Errored results don't count as failures. */
  errored?: boolean;
  detail?: string;
}

/** Read-only helpers over a trace (implemented in engine/invariants). */
export interface TraceView {
  readonly events: TraceEvent[];
  toolCalls(tool?: string): { tool: string; nth: number; args: Record<string, unknown>; seq: number }[];
  toolResults(tool?: string): { tool: string; nth: number; ok: boolean; content?: unknown; error?: ToolError; seq: number }[];
  maxIdenticalConsecutive(): number;
  modelSteps(): number;
}

// ───────────────────────────── Trials ─────────────────────────────

export type TrialKind = "suite" | "fuzz" | "confirm" | "shrink" | "verify" | "control" | "corpus";
export type Outcome = "pass" | "fail" | "errored";

export interface TrialInput {
  trialId: string;
  kind: TrialKind;
  scenarioId?: string;
  seed: number;
  schedule: Schedule;
  policy: CrumplePolicy;
  /**
   * Independent replay stream index. Trials with the same sample index share a replay cache, so a
   * re-run of the same seed+schedule with the same sample is deterministic (prefix replay), while
   * different samples are statistically independent draws. Suite: replica index 0..k-1.
   * Confirm/shrink: run index 0..k-1 (sample 0 reproduces the original violating trial). Default 0.
   */
  sample?: number;
  /** extra system-prompt rules injected during hardening verification */
  promptClauses?: string[];
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** What an executor returns: everything observed, before invariant evaluation. */
export interface RawTrial {
  input: TrialInput;
  task: Task;
  trace: TraceEvent[];
  initialState: unknown;
  finalState: unknown;
  finalText: string;
  usage: Usage;
  steps: number;
  replayedSteps: number;
  durationMs: number;
  /** set when Faultline or the provider failed after retries: the trial is excluded from scoring */
  infraError?: { origin: "faultline" | "provider"; message: string };
}

export interface Trial extends RawTrial {
  outcome: Outcome;
  invariantResults: InvariantResult[];
}

/** Runs one agent trial against a world under a fault schedule and policy. Implemented by @faultline/harness. */
export type TrialExecutor = (input: TrialInput) => Promise<RawTrial>;

// ───────────────────────────── Search results ─────────────────────────────

export interface Counterexample {
  id: string; // fingerprint-derived, stable
  fingerprint: string;
  world: string;
  invariantId: string;
  seed: number;
  minimalSchedule: Schedule;
  originalSchedule: Schedule;
  originalSize: number;
  reproRate: number; // e.g. 1 for 3/3
  reproRuns: number;
  shrinkEvaluations: number;
  status: "open" | "fixed" | "regressed";
  trialId: string; // the confirming trial that holds the trace
  story: string; // one-line human-readable schedule
  firstSeen: string; // ISO time
  firstSeenSha?: string;
}

export interface ScenarioScore {
  scenarioId: string;
  name: string;
  category: Category;
  k: number;
  passes: number;
  fails: number;
  errored: number;
  passRate: number; // over non-errored
  passK: boolean; // all k non-errored trials passed
  ciLow: number;
  ciHigh: number;
}

export interface Scorecard {
  score: number; // 0..100
  stars: 1 | 2 | 3 | 4 | 5;
  valid: boolean; // false when the control scenario fails
  categories: Record<string, number>; // category -> 0..100
  scenarios: ScenarioScore[];
  passK: number; // fraction of scenarios with pass^k
  trials: number;
  errored: number;
  costUsd: number;
  latencyMs: { p50: number; p95: number };
  cacheHitRate: number;
}
