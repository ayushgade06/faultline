// Crumple Zone policy types. Shared by the library, the gateway (proxy protect mode),
// the Engineer (hardening) and the dashboard. Zero runtime dependencies.

export type RetryOn = "429" | "5xx" | "timeout";

export interface RetryPolicy {
  enabled: boolean;
  maxAttempts: number; // 1..5 (total attempts, including the first)
  baseDelayMs: number; // 100..5000, exponential backoff base
  honorRetryAfter: boolean;
  retryOn: RetryOn[];
}

export interface ToolPolicy {
  retry: RetryPolicy;
  timeoutMs: number | null; // 500..60000
  circuitBreaker: { enabled: boolean; failureThreshold: number; cooldownMs: number }; // 2..10, 1000..120000
  idempotency: { enabled: boolean; keyArg: string }; // injects a stable key into args[keyArg]
  outputValidation: { enabled: boolean }; // validate against the tool's output schema
  injectionFence: { enabled: boolean; fields: "untrusted" | "all" };
  loopBreaker: { enabled: boolean; maxIdenticalCalls: number }; // 2..5
}

export interface ModelPolicy {
  retry: RetryPolicy;
  fallbackModel?: string;
  timeoutMs: number | null;
  maxTokensBudget?: number;
}

export interface CrumplePolicy {
  version: 1;
  /** keyed by tool name, "*" is the default applied to every tool */
  tools: Record<string, Partial<ToolPolicy>> & { "*": ToolPolicy };
  model: ModelPolicy;
  session: { maxSteps: number; maxCostUsd?: number };
  promptClauses: string[]; // <=8 x <=300 chars
}

/** What the runtime reports back for every intervention (becomes a `policy_action` trace event). */
export type PolicyActionKind =
  | "retry"
  | "retry_after_wait"
  | "timeout"
  | "breaker_open"
  | "breaker_half_open"
  | "breaker_closed"
  | "idempotency_key"
  | "validation_failed"
  | "fence"
  | "loop_break"
  | "budget_stop"
  | "fallback_model";

export interface PolicyAction {
  target: string; // tool name or "model"
  action: PolicyActionKind;
  detail?: string;
}
