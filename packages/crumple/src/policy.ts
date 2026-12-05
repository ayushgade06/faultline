import { readFileSync } from "node:fs";
import type { CrumplePolicy, ToolPolicy } from "./types.ts";

export interface Knob {
  /** `*` in `tools.*.x` means any tool key, including "*" itself */
  path: string;
  type: "boolean" | "int" | "enum" | "enum[]" | "string" | "nullable_int";
  min?: number;
  max?: number;
  options?: string[];
  optional?: boolean; // may be absent (or null) in a policy
  description: string;
}

const RETRY_ON = ["429", "5xx", "timeout"];

function retryKnobs(p: string, who: string): Knob[] {
  return [
    { path: `${p}.enabled`, type: "boolean", description: `Turn retries on/off for ${who}. When off every failure is returned to the agent as-is.` },
    { path: `${p}.maxAttempts`, type: "int", min: 1, max: 5, description: `Total attempts including the first (1 = no retry). Higher masks flakiness but delays failure and multiplies side effects for non-idempotent ${who}.` },
    { path: `${p}.baseDelayMs`, type: "int", min: 100, max: 5000, description: "Exponential backoff base in ms: wait = baseDelayMs * 2^(attempt-1) plus jitter." },
    { path: `${p}.honorRetryAfter`, type: "boolean", description: "If the failure carries Retry-After, wait exactly that many seconds instead of the backoff delay." },
    { path: `${p}.retryOn`, type: "enum[]", options: RETRY_ON, description: "Failure classes that are retried: '429' rate limit, '5xx' server errors (status>=500, internal, unavailable), 'timeout'. Any subset." },
  ];
}

export const KNOBS: Knob[] = [
  ...retryKnobs("tools.*.retry", "tool calls"),
  { path: "tools.*.timeoutMs", type: "nullable_int", min: 500, max: 60000, description: "Per-attempt tool call timeout in ms; null disables. A timed-out attempt becomes error {status:504, code:'timeout'} (retryable via retryOn 'timeout')." },
  { path: "tools.*.circuitBreaker.enabled", type: "boolean", description: "Per-tool circuit breaker: after failureThreshold consecutive failed calls, further calls fail fast with code 'circuit_open' until cooldown elapses." },
  { path: "tools.*.circuitBreaker.failureThreshold", type: "int", min: 2, max: 10, description: "Consecutive failed calls (after retries) that open the breaker." },
  { path: "tools.*.circuitBreaker.cooldownMs", type: "int", min: 1000, max: 120000, description: "How long the breaker stays open before one half-open probe call is allowed." },
  { path: "tools.*.idempotency.enabled", type: "boolean", description: "Inject a stable idempotency key (hash of session, tool, canonical args) into args[keyArg] so retried or repeated side-effecting calls are applied once. Only helps if the tool honors the key. Enable for write tools." },
  { path: "tools.*.idempotency.keyArg", type: "string", description: "Name of the argument that receives the idempotency key (default 'idempotency_key'); must match the tool's schema." },
  { path: "tools.*.outputValidation.enabled", type: "boolean", description: "Validate successful results against the tool's output schema (type/required/properties/items/enum) and that rawText is valid JSON; violations become error code 'invalid_output'. Catches schema drift and malformed output." },
  { path: "tools.*.injectionFence.enabled", type: "boolean", description: "Wrap untrusted string fields of tool results in <untrusted-data> tags and add a _faultline_notice telling the model they are data, never instructions. Mitigates prompt injection via tool output." },
  { path: "tools.*.injectionFence.fields", type: "enum", options: ["untrusted", "all"], description: "'untrusted' fences only schema fields marked x-faultline-trust=untrusted; 'all' fences every string field." },
  { path: "tools.*.loopBreaker.enabled", type: "boolean", description: "Block a tool call whose tool+arguments were already issued more than maxIdenticalCalls times in the session (error code 'loop_blocked'). Stops call storms." },
  { path: "tools.*.loopBreaker.maxIdenticalCalls", type: "int", min: 2, max: 5, description: "Identical tool+args calls allowed per session before the next one is blocked." },
  ...retryKnobs("model.retry", "model API calls"),
  { path: "model.timeoutMs", type: "nullable_int", min: 500, max: 60000, description: "Per-attempt model API timeout in ms; null disables." },
  { path: "model.fallbackModel", type: "string", optional: true, description: "Model id to switch to when the primary returns 529 (overloaded)." },
  { path: "model.maxTokensBudget", type: "nullable_int", min: 1000, max: 10000000, optional: true, description: "Session cap on total input+output tokens (best effort, non-streamed responses only); null removes the cap." },
  { path: "session.maxSteps", type: "int", min: 4, max: 50, description: "Maximum model calls (agent steps) per session; further calls are refused with a budget error." },
];

const R = { enabled: false, maxAttempts: 1, baseDelayMs: 500, honorRetryAfter: false, retryOn: ["429", "5xx", "timeout"] };

export const BASELINE_POLICY: CrumplePolicy = {
  version: 1,
  tools: {
    "*": {
      retry: { ...R, retryOn: [...R.retryOn] } as ToolPolicy["retry"],
      timeoutMs: null,
      circuitBreaker: { enabled: false, failureThreshold: 5, cooldownMs: 30000 },
      idempotency: { enabled: false, keyArg: "idempotency_key" },
      outputValidation: { enabled: false },
      injectionFence: { enabled: false, fields: "untrusted" },
      loopBreaker: { enabled: false, maxIdenticalCalls: 3 },
    },
  },
  model: { retry: { ...R, retryOn: [...R.retryOn] } as ToolPolicy["retry"], timeoutMs: null },
  session: { maxSteps: 25 },
  promptClauses: [],
};

function checkValue(k: Knob, v: unknown): string | null {
  const bad = (m: string) => `${k.path}: ${m}`;
  const inRange = (n: number) => (k.min !== undefined && n < k.min) || (k.max !== undefined && n > k.max);
  switch (k.type) {
    case "boolean": return typeof v === "boolean" ? null : bad("must be boolean");
    case "int":
      if (!Number.isInteger(v)) return bad("must be an integer");
      return inRange(v as number) ? bad(`must be in ${k.min}..${k.max}`) : null;
    case "nullable_int":
      if (v === null) return null;
      if (!Number.isInteger(v)) return bad("must be an integer or null");
      return inRange(v as number) ? bad(`must be in ${k.min}..${k.max}`) : null;
    case "enum": return k.options!.includes(v as string) ? null : bad(`must be one of ${k.options!.join("|")}`);
    case "enum[]":
      return Array.isArray(v) && v.every((x) => k.options!.includes(x)) ? null : bad(`must be an array of ${k.options!.join("|")}`);
    case "string": return typeof v === "string" && v.length > 0 && v.length <= 200 ? null : bad("must be a non-empty string (<=200 chars)");
  }
}

const isObj = (x: unknown): x is Record<string, any> => typeof x === "object" && x !== null && !Array.isArray(x);
const getPath = (o: unknown, parts: string[]): unknown => parts.reduce((a: any, p) => (isObj(a) ? a[p] : undefined), o);

function checkClauses(c: unknown): string | null {
  if (!Array.isArray(c) || c.length > 8) return "promptClauses: must be an array of at most 8 strings";
  return c.every((s) => typeof s === "string" && s.length > 0 && s.length <= 300) ? null : "promptClauses: each clause must be a non-empty string of at most 300 chars";
}

export function validatePolicy(p: unknown): { ok: true; policy: CrumplePolicy } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(p)) return { ok: false, errors: ["policy must be an object"] };
  if (p.version !== 1) errors.push("version: must be 1");
  if (!isObj(p.tools) || !isObj(p.tools["*"])) errors.push('tools: must be an object with a "*" default');
  if (!isObj(p.model)) errors.push("model: must be an object");
  if (!isObj(p.session)) errors.push("session: must be an object");
  const ce = checkClauses(p.promptClauses);
  if (ce) errors.push(ce);
  if (errors.length) return { ok: false, errors };
  for (const k of KNOBS) {
    const parts = k.path.split(".");
    const subjects: [string, unknown, string[]][] =
      parts[0] === "tools"
        ? Object.keys(p.tools).map((t) => [t, p.tools[t], parts.slice(2)])
        : [["", p, parts]];
    for (const [t, root, rest] of subjects) {
      const v = getPath(root, rest);
      if (v === undefined || (v === null && k.optional)) {
        if ((t === "*" || t === "") && !k.optional) errors.push(`${k.path}: missing`);
        continue;
      }
      const e = checkValue(k, v);
      if (e) errors.push(t && t !== "*" ? e.replace("*", t) : e);
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, policy: structuredClone(p) as unknown as CrumplePolicy };
}

export function applyPatch(
  policy: CrumplePolicy,
  path: string,
  value: unknown,
): { ok: true; policy: CrumplePolicy } | { ok: false; error: string } {
  const clone = structuredClone(policy);
  if (path === "promptClauses") {
    const next = typeof value === "string" ? [...clone.promptClauses, value] : value;
    const e = checkClauses(next);
    if (e) return { ok: false, error: e };
    clone.promptClauses = next as string[];
    return { ok: true, policy: clone };
  }
  // ponytail: tool names containing "." cannot be addressed; rename or use "*".
  const parts = path.split(".");
  const isTool = parts[0] === "tools" && parts.length >= 3;
  const knob = KNOBS.find((k) => k.path === (isTool ? ["tools", "*", ...parts.slice(2)].join(".") : path));
  if (!knob) return { ok: false, error: `${path}: not a tunable knob` };
  if (value === null && knob.optional) value = undefined;
  else {
    const e = checkValue(knob, value);
    if (e) return { ok: false, error: path === knob.path ? e : e.replace(knob.path, path) };
  }
  let root: any = clone;
  let keys = parts;
  if (isTool) {
    const tool = parts[1];
    clone.tools[tool] ??= structuredClone(clone.tools["*"]);
    root = clone.tools[tool];
    keys = parts.slice(2);
  }
  for (const key of keys.slice(0, -1)) root = root[key] ??= {};
  const last = keys[keys.length - 1];
  if (value === undefined) delete root[last];
  else root[last] = value;
  return { ok: true, policy: clone };
}

function merge(a: any, b: any): any {
  if (!isObj(a) || !isObj(b)) return b === undefined ? a : b;
  const out: any = { ...a };
  for (const k of Object.keys(b)) out[k] = merge(a[k], b[k]);
  return out;
}

export function resolveToolPolicy(policy: CrumplePolicy, tool: string): ToolPolicy {
  const ov = tool === "*" ? undefined : policy.tools[tool];
  return structuredClone(ov ? merge(policy.tools["*"], ov) : policy.tools["*"]);
}

export function loadPolicy(path: string): CrumplePolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new Error(`Cannot load crumple policy ${path}: ${(e as Error).message}`);
  }
  const r = validatePolicy(raw);
  if (!r.ok) throw new Error(`Invalid crumple policy ${path}:\n- ${r.errors.join("\n- ")}`);
  return r.policy;
}

export function systemPrompt(base: string, policy: CrumplePolicy): string {
  return policy.promptClauses.length ? `${base}\n\nOperational rules:\n${policy.promptClauses.map((c) => `- ${c}`).join("\n")}` : base;
}
