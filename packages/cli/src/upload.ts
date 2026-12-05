// Ingestion client (plan 17.2). Request/response schemas live in @faultline/engine (ingest.ts) and are shared
// with the web backend. Uploading never loses local results: callers get {ok:false,error} instead of an exception.
import {
  CounterexampleBatchResponseSchema, CounterexampleBatchSchema, CreateCampaignResponseSchema, CreateCampaignSchema,
  FinishResponseSchema, FinishSchema, HardeningResponseSchema, HardeningSchema, MAX_REQUEST_BYTES, MAX_TRIALS_PER_BATCH,
  TrialBatchResponseSchema, TrialBatchSchema, type CreateCampaign, type Finish, type Hardening, type TrialUpload,
} from "@faultline/engine";
import type { Counterexample } from "@faultline/engine";
import type { z } from "zod";
import type { RunSummary, TrialRecord } from "./store.ts";

export const DEFAULT_URL = "https://faultline-sable.vercel.app"; // placeholder until the hosted backend is deployed; override with FAULTLINE_URL

export class UploadError extends Error {
  status?: number;
  retryable: boolean;
  constructor(message: string, status?: number, retryable = false) {
    super(message);
    this.name = "UploadError";
    this.status = status;
    this.retryable = retryable;
  }
}

export interface ClientOptions {
  baseUrl?: string;
  token: string;
  fetch?: typeof fetch;
  retries?: number;
  retryDelayMs?: number;
  /** per-request ceiling; the server limit is 4 MB so stay below it */
  maxBytes?: number;
}

export function clientFromEnv(env = process.env, extra: Partial<ClientOptions> = {}): ClientOptions | undefined {
  if (!env.FAULTLINE_TOKEN) return undefined;
  return { baseUrl: env.FAULTLINE_URL || DEFAULT_URL, token: env.FAULTLINE_TOKEN, ...extra };
}

export function toTrialUpload(t: TrialRecord): TrialUpload {
  return {
    trialId: t.input.trialId,
    phase: (["corpus", "suite", "fuzz", "shrink", "verify"] as const).find((p) => p === t.phase),
    kind: t.input.kind,
    scenarioId: t.input.scenarioId,
    seed: t.input.seed,
    sample: t.input.sample,
    schedule: t.input.schedule as TrialUpload["schedule"],
    outcome: t.outcome,
    invariantResults: t.invariantResults,
    steps: t.steps,
    replayedSteps: t.replayedSteps,
    durationMs: t.durationMs,
    usage: t.usage,
    finalText: t.finalText,
    task: t.task,
    infraError: t.infraError,
    trace: t.trace as unknown as TrialUpload["trace"],
  };
}

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

/** Keep the head and tail of an oversized trace, with an explicit marker for what was dropped. */
export function truncateTrace(t: TrialUpload, budget: number): TrialUpload {
  let keep = t.trace.length;
  let out = t;
  while (keep > 20 && bytes({ trials: [out] }) > budget) {
    keep = Math.floor(keep / 2);
    const head = t.trace.slice(0, Math.ceil(keep / 2));
    const tail = t.trace.slice(t.trace.length - Math.floor(keep / 2));
    const marker = { seq: head.length ? (head[head.length - 1]!.seq as number) : 0, t: 0, type: "error", origin: "faultline", message: `${t.trace.length - keep} trace events omitted to fit the 4 MB upload limit` };
    out = { ...t, trace: [...head, marker, ...tail] };
  }
  return out;
}

/** Split into batches of <= 200 trials whose JSON body stays under maxBytes. */
export function chunkTrials(trials: TrialUpload[], maxBytes = MAX_REQUEST_BYTES - 512 * 1024): TrialUpload[][] {
  const batches: TrialUpload[][] = [];
  let cur: TrialUpload[] = [];
  let size = 16;
  for (let t of trials) {
    let b = bytes(t) + 1;
    if (b > maxBytes - 16) { t = truncateTrace(t, maxBytes - 16); b = bytes(t) + 1; }
    if (cur.length > 0 && (cur.length >= MAX_TRIALS_PER_BATCH || size + b > maxBytes)) { batches.push(cur); cur = []; size = 16; }
    cur.push(t);
    size += b;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

export class IngestClient {
  private base: string;
  private f: typeof fetch;
  private o: ClientOptions;
  constructor(o: ClientOptions) {
    this.o = o;
    this.base = (o.baseUrl ?? DEFAULT_URL).replace(/\/$/, "");
    this.f = o.fetch ?? fetch;
  }

  private async post<T extends z.ZodType>(path: string, body: unknown, schema: T): Promise<z.infer<T>> {
    const payload = JSON.stringify(body);
    const attempts = (this.o.retries ?? 2) + 1;
    let last: UploadError | undefined;
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, (this.o.retryDelayMs ?? 500) * 2 ** (i - 1)));
      try {
        const res = await this.f(`${this.base}${path}`, { method: "POST", headers: { authorization: `Bearer ${this.o.token}`, "content-type": "application/json" }, body: payload });
        const text = await res.text();
        if (res.ok) {
          const parsed = schema.safeParse(text ? JSON.parse(text) : {});
          if (!parsed.success) throw new UploadError(`unexpected response from ${path}: ${parsed.error.issues[0]?.message ?? "invalid"}`, res.status);
          return parsed.data;
        }
        let msg = text.slice(0, 200);
        try { msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg; } catch { /* not JSON */ }
        last = new UploadError(`${path} -> HTTP ${res.status}: ${msg}`, res.status, res.status >= 500 || res.status === 429);
      } catch (e) {
        last = e instanceof UploadError ? e : new UploadError(`${path}: ${(e as Error).message}`, undefined, true);
      }
      if (!last.retryable) break;
    }
    throw last!;
  }

  createCampaign(body: CreateCampaign) {
    return this.post("/api/v1/campaigns", CreateCampaignSchema.parse(body), CreateCampaignResponseSchema);
  }
  async sendTrials(campaignId: string, trials: TrialUpload[]): Promise<number> {
    let accepted = 0;
    for (const batch of chunkTrials(trials, (this.o.maxBytes ?? MAX_REQUEST_BYTES - 512 * 1024))) {
      accepted += (await this.post(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/trials`, TrialBatchSchema.parse({ trials: batch }), TrialBatchResponseSchema)).accepted;
    }
    return accepted;
  }
  sendCounterexamples(campaignId: string, items: Counterexample[]) {
    return this.post(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/counterexamples`, CounterexampleBatchSchema.parse({ items }), CounterexampleBatchResponseSchema);
  }
  finish(campaignId: string, body: Finish) {
    return this.post(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/finish`, FinishSchema.parse(body), FinishResponseSchema);
  }
  hardening(campaignId: string, body: Hardening) {
    return this.post(`/api/v1/campaigns/${encodeURIComponent(campaignId)}/hardening`, HardeningSchema.parse(body), HardeningResponseSchema);
  }
}

export interface GitInfo { gitSha?: string; branch?: string; prNumber?: number }
export function gitInfo(env = process.env, git: (args: string) => string | undefined = () => undefined): GitInfo {
  const pr = /^refs\/pull\/(\d+)\//.exec(env.GITHUB_REF ?? "")?.[1];
  return {
    gitSha: env.GITHUB_SHA || git("rev-parse HEAD"),
    branch: env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || git("rev-parse --abbrev-ref HEAD"),
    ...(pr ? { prNumber: Number(pr) } : {}),
  };
}

export interface UploadResult { ok: boolean; campaignId?: string; dashboardUrl?: string; error?: string }

/** Upload a finished run. Never throws. */
export async function uploadRun(client: IngestClient, a: { summary: RunSummary; trials: TrialRecord[]; config: Record<string, unknown>; source: "cli" | "ci"; git?: GitInfo }): Promise<UploadResult> {
  const { summary: s } = a;
  let campaignId: string | undefined;
  try {
    ({ campaignId } = await client.createCampaign({ world: s.world, model: s.model, config: a.config, source: a.source, ...(a.git?.gitSha ? { gitSha: a.git.gitSha } : {}), ...(a.git?.branch ? { branch: a.git.branch } : {}), ...(a.git?.prNumber ? { prNumber: a.git.prNumber } : {}) }));
    await client.sendTrials(campaignId, a.trials.map(toTrialUpload));
    await client.sendCounterexamples(campaignId, [...s.counterexamples]);
    const fin = await client.finish(campaignId, { scorecard: s.scorecard, ...(s.fuzz ? { fuzzStats: s.fuzz as unknown as Record<string, unknown> } : {}), costUsd: s.costUsd, ...(typeof s.judgeCostUsd === "number" ? { judgeCostUsd: s.judgeCostUsd } : {}) });
    return { ok: true, campaignId, dashboardUrl: fin.dashboardUrl };
  } catch (e) {
    return { ok: false, campaignId, error: (e as Error).message };
  }
}
