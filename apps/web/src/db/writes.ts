// Persistence for campaigns (hosted runner + ingestion API share this). Pure row mappers are exported for tests.
import { and, eq, sql } from "drizzle-orm";
import { coverageOf, type Counterexample, type Scorecard, type Trial, type TraceEvent, type InvariantResult } from "@faultline/engine";
import type { CrumplePolicy } from "@faultline/crumple";
import { getDb } from "./index";
import {
  campaigns, trials, counterexamples, hardenings, hostedRuns,
  type CampaignSource, type CampaignStatus, type TrialRow,
} from "./schema";
import { IN_FLIGHT_RESERVE_USD } from "../lib/caps";
import type { HardeningIteration, HardeningSummary, DiagnosisItem, Patch, VerificationCell } from "../lib/contracts";

// ───────────────────────────── trials ─────────────────────────────

/** Minimal shape both an engine Trial and a CLI TrialUpload satisfy. */
export interface TrialLike {
  id: string;
  kind: TrialRow["kind"];
  scenarioId?: string | undefined;
  seed: number;
  schedule: TrialRow["schedule"];
  outcome: TrialRow["outcome"];
  invariantResults: InvariantResult[];
  trace: TraceEvent[];
  initialState?: unknown;
  finalState?: unknown;
  finalText?: string | undefined;
  steps?: number | undefined;
  replayedSteps?: number | undefined;
  usage?: { inputTokens: number; outputTokens: number; costUsd: number } | undefined;
  durationMs?: number | undefined;
}

export function fromEngineTrial(t: Trial): TrialLike {
  return {
    id: t.input.trialId, kind: t.input.kind, scenarioId: t.input.scenarioId, seed: t.input.seed, schedule: t.input.schedule,
    outcome: t.outcome, invariantResults: t.invariantResults, trace: t.trace, initialState: t.initialState,
    finalState: t.finalState, finalText: t.finalText, steps: t.steps, replayedSteps: t.replayedSteps, usage: t.usage,
    durationMs: t.durationMs,
  };
}

/** Cumulative fuzz coverage tracker: feed trials in execution order, get the distinct-feature count after each. */
export function coverageTracker() {
  const seen = new Set<string>();
  return (t: Pick<TrialLike, "trace" | "invariantResults">) => {
    for (const c of coverageOf(t as unknown as Trial)) seen.add(c);
    return seen.size;
  };
}

export function toTrialRow(campaignId: string, t: TrialLike, ordinal: number, coverage: number | null): typeof trials.$inferInsert {
  return {
    id: t.id, campaignId, ordinal, kind: t.kind, scenarioId: t.scenarioId ?? null, schedule: t.schedule, seed: t.seed,
    outcome: t.outcome, invariantResults: t.invariantResults, trace: t.trace,
    initialState: t.initialState ?? null, finalState: t.finalState ?? null, finalText: t.finalText ?? null,
    coverage, steps: t.steps ?? null, replayedSteps: t.replayedSteps ?? null,
    inputTokens: t.usage?.inputTokens ?? null, outputTokens: t.usage?.outputTokens ?? null,
    costUsd: t.usage?.costUsd ?? null, durationMs: t.durationMs == null ? null : Math.round(t.durationMs),
  };
}

// ───────────────────────────── campaigns ─────────────────────────────

export interface NewCampaign {
  projectId?: string | null;
  source: CampaignSource;
  world?: string | null;
  model: string;
  gitSha?: string | undefined;
  branch?: string | undefined;
  prNumber?: number | undefined;
  config?: Record<string, unknown>;
  status?: CampaignStatus;
  label?: string | null;
  trialsTotal?: number | null;
}

export async function createCampaign(c: NewCampaign): Promise<string> {
  const [row] = await getDb().insert(campaigns).values({
    projectId: c.projectId ?? null, source: c.source, world: c.world ?? null, model: c.model,
    gitSha: c.gitSha ?? null, branch: c.branch ?? null, prNumber: c.prNumber ?? null, config: c.config ?? {},
    status: c.status ?? "running", label: c.label ?? null, trialsTotal: c.trialsTotal ?? null, eventsCount: 0,
  }).returning({ id: campaigns.id });
  return row!.id;
}

export async function setPhase(campaignId: string, phase: string | null, status?: CampaignStatus) {
  await getDb().update(campaigns).set({ phase, ...(status ? { status } : {}) }).where(eq(campaigns.id, campaignId));
}

/** Insert trials (idempotent on trial id). Ordinals continue from what is already stored. */
export async function appendTrials(campaignId: string, items: TrialLike[], opts: { coverage?: (t: TrialLike) => number; startOrdinal?: number } = {}): Promise<number> {
  if (items.length === 0) return 0;
  const db = getDb();
  let ord = opts.startOrdinal;
  if (ord === undefined) {
    const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(trials).where(eq(trials.campaignId, campaignId));
    ord = r?.n ?? 0;
  }
  const rows = items.map((t, i) => toTrialRow(campaignId, t, ord + i, t.kind === "fuzz" && opts.coverage ? opts.coverage(t) : null));
  await db.insert(trials).values(rows).onConflictDoNothing();
  await db.update(campaigns).set({ eventsCount: sql`coalesce(${campaigns.eventsCount}, 0) + ${rows.length}` }).where(eq(campaigns.id, campaignId));
  return rows.length;
}

/** Engine ids are fingerprint-derived, so the same bug in two campaigns/projects would collide on the primary key. */
export const cxRowId = (id: string, scope: string) => `${scope.slice(0, 8)}-${id}`;

export interface CxInput {
  id: string; fingerprint: string; world: string; invariantId: string; seed: number;
  minimalSchedule: Counterexample["minimalSchedule"]; originalSchedule: Counterexample["originalSchedule"];
  originalSize: number; reproRate: number; reproRuns: number; shrinkEvaluations: number;
  status: "open" | "fixed" | "regressed"; trialId: string; story: string; firstSeenSha?: string | undefined;
}

/**
 * Upsert counterexamples. For project campaigns the unique key is (project_id, fingerprint) so a re-found bug updates the
 * existing row (status, repro stats). Hosted ones have project_id null, which Postgres treats as distinct, so they just insert.
 * Returns id -> status.
 */
export async function upsertCounterexamples(campaignId: string, projectId: string | null, items: CxInput[]): Promise<Record<string, string>> {
  const db = getDb();
  const out: Record<string, string> = {};
  for (const cx of items) {
    // the confirming trial's trace becomes the counterexample's own trace when we have it
    const [t] = await db.select({ trace: trials.trace }).from(trials).where(eq(trials.id, cx.trialId)).limit(1);
    const values = {
      id: cxRowId(cx.id, projectId ?? campaignId), projectId, campaignId, fingerprint: cx.fingerprint, world: cx.world, invariantId: cx.invariantId, seed: cx.seed,
      minimalSchedule: cx.minimalSchedule, originalSchedule: cx.originalSchedule, originalSize: cx.originalSize,
      reproRate: cx.reproRate, reproRuns: cx.reproRuns, shrinkEvaluations: cx.shrinkEvaluations, status: cx.status,
      story: cx.story, trialId: cx.trialId, trace: t?.trace ?? null, firstSeenSha: cx.firstSeenSha ?? null,
    };
    if (projectId) {
      const [row] = await db.insert(counterexamples).values(values).onConflictDoUpdate({
        target: [counterexamples.projectId, counterexamples.fingerprint],
        set: { status: values.status, reproRate: values.reproRate, reproRuns: values.reproRuns, updatedAt: new Date() },
      }).returning({ id: counterexamples.id, status: counterexamples.status });
      out[cx.id] = row!.status;
    } else {
      await db.insert(counterexamples).values(values).onConflictDoNothing();
      out[cx.id] = cx.status;
    }
  }
  return out;
}

export interface FinishInput {
  scorecard: Scorecard;
  /** agent spend */
  costUsd: number;
  /** judge/engineer spend when known */
  judgeCostUsd?: number | undefined;
  fuzzStats?: Record<string, unknown> | undefined;
  trialsTotal?: number | undefined;
}

export function scorecardColumns(f: FinishInput) {
  const s = f.scorecard;
  return {
    status: "completed" as const, phase: null, score: s.score, stars: s.stars, valid: s.valid, categoryScores: s.categories,
    scorecard: s, costUsd: f.costUsd, ...(f.judgeCostUsd !== undefined ? { judgeCostUsd: f.judgeCostUsd } : {}), cacheHitRate: s.cacheHitRate, finishedAt: new Date(),
    ...(f.trialsTotal !== undefined ? { trialsTotal: f.trialsTotal } : {}),
  };
}

export async function finishCampaign(campaignId: string, f: FinishInput, fuzzStats?: Record<string, unknown>) {
  const db = getDb();
  await db.update(campaigns).set({
    ...scorecardColumns(f),
    ...(fuzzStats ? { config: sql`${campaigns.config} || ${JSON.stringify({ fuzzStats })}::jsonb` } : {}),
  }).where(eq(campaigns.id, campaignId));
}

export async function failCampaign(campaignId: string, error: string, costUsd?: number) {
  await getDb().update(campaigns).set({
    status: "failed", phase: null, error: error.slice(0, 1000), finishedAt: new Date(), ...(costUsd !== undefined ? { costUsd } : {}),
  }).where(and(eq(campaigns.id, campaignId), sql`${campaigns.status} in ('queued','running')`));
}

export async function updateHostedRunCost(campaignId: string, costUsd: number) {
  await getDb().update(hostedRuns).set({ costUsd }).where(eq(hostedRuns.campaignId, campaignId));
}

// ───────────────────────────── hardening (contracts.ts shape) ─────────────────────────────

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" ? (v as Rec) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Same-path value in the baseline policy, for the "previous" column of a policy patch. */
function lookup(policy: unknown, path: string): unknown {
  let cur: unknown = policy;
  for (const k of path.split(".")) { if (cur && typeof cur === "object") cur = (cur as Rec)[k]; else return undefined; }
  return cur;
}

const patchOf = (p: Rec, base?: CrumplePolicy): Patch =>
  p.kind === "prompt_clause"
    ? { kind: "prompt_clause", text: String(p.text ?? ""), rationale: String(p.rationale ?? ""), addresses: arr(p.addresses).map(String) }
    : { kind: "policy", path: String(p.path ?? ""), value: p.value, ...(base ? { previous: lookup(base, String(p.path ?? "")) } : {}), rationale: String(p.rationale ?? ""), addresses: arr(p.addresses).map(String) };

/**
 * Map engine HardenIterations (or the CLI's upload variant, which drops `candidate`/`scorecardB` and adds `scoreB`) to the
 * UI contract. Defensive: every field may be missing.
 */
export function toHardeningIterations(iters: unknown[], baselineB: Scorecard | undefined, basePolicy?: CrumplePolicy): HardeningIteration[] {
  const baseBy = new Map(baselineB?.scenarios.map((s) => [s.scenarioId, s]));
  return iters.map((raw, idx) => {
    const it = rec(raw);
    const gate = rec(it.gate);
    const sc = it.scorecardB as Scorecard | undefined;
    const cell = (s: Scorecard["scenarios"][number]): VerificationCell => {
      const b = baseBy.get(s.scenarioId);
      return { id: s.scenarioId, label: s.name, passes: s.passes, runs: s.passes + s.fails, ...(b ? { baselinePasses: b.passes, baselineRuns: b.passes + b.fails } : {}) };
    };
    const verdict = gate.accepted === true ? "accepted" : gate.accepted === false ? "rejected" : undefined;
    return {
      n: typeof it.iteration === "number" ? it.iteration : idx + 1,
      diagnosis: arr(it.diagnosis).map((d): DiagnosisItem => {
        const x = rec(d);
        const target = String(x.targetId ?? "");
        const ev = rec(x.evidence);
        // counterexample ids are fingerprint-derived hex-ish; scenario ids look like S01
        return {
          ...(/^S\d+$/i.test(target) ? { scenarioId: target } : { counterexampleId: target }),
          rootCause: String(x.rootCause ?? ""),
          ...(typeof ev.trialId === "string" ? { evidence: { trialId: ev.trialId, seq: Number(ev.seq ?? 0) } } : {}),
        };
      }),
      patches: arr(it.applied ?? it.proposed).map((p) => patchOf(rec(p), basePolicy)),
      dropped: arr(it.dropped).map((d) => ({ patch: patchOf(rec(rec(d).patch), basePolicy), reason: String(rec(d).error ?? "") })),
      ...(sc || arr(it.cxResults).length
        ? {
            verification: {
              corpus: arr(it.cxResults).map((r) => { const x = rec(r); return { id: String(x.id ?? ""), passes: Number(x.passes ?? 0), runs: Number(x.passes ?? 0) + Number(x.fails ?? 0) }; }),
              heldOut: sc ? sc.scenarios.filter((s) => s.category !== "control").map(cell) : [],
              control: sc ? sc.scenarios.filter((s) => s.category === "control").map(cell) : [],
            },
          }
        : {}),
      ...(verdict ? { verdict } : {}),
      ...(arr(gate.reasons).length ? { reasons: arr(gate.reasons).map(String) } : {}),
    } satisfies HardeningIteration;
  });
}

export function summarize(sc: Scorecard | undefined, extra: Partial<HardeningSummary> = {}): HardeningSummary | undefined {
  return sc ? { scoreB: sc.score, scenarios: sc.scenarios, ...extra } : undefined;
}

export interface HardeningFinal {
  verdict: "accepted" | "rejected";
  iterations: unknown[];
  baselineB: Scorecard;
  policy?: CrumplePolicy | undefined;
  basePolicy?: CrumplePolicy | undefined;
  /** CLI uploads carry only the held-out score of the accepted iteration, not a scorecard */
  afterScoreB?: number | undefined;
  targetedCount?: number;
}

/** Build the columns written when hardening completes (also used by tests for the contract shape). */
export function hardeningColumns(h: HardeningFinal) {
  const iterations = toHardeningIterations(h.iterations, h.baselineB, h.basePolicy);
  const raw = h.iterations.map(rec);
  // "after" = the accepted iteration, else the best-scoring rejected candidate
  const withSc = raw.filter((i) => i.scorecardB);
  const pick = raw.find((i) => rec(i.gate).accepted === true) ?? withSc.sort((a, b) => (b.scorecardB as Scorecard).score - (a.scorecardB as Scorecard).score)[0];
  const pickSc = pick?.scorecardB as Scorecard | undefined;
  const cx = arr(pick?.cxResults).map(rec);
  const afterExtra: Partial<HardeningSummary> = pick
    ? {
        counterexamplesTotal: cx.length,
        counterexamplesFixed: cx.filter((r) => r.fixed === true).length,
        regressions: arr(pick.regressions).length,
        controlPassed: rec(pick.gate).controlPasses === true,
      }
    : {};
  const after = summarize(pickSc, afterExtra) ?? (h.afterScoreB !== undefined ? { scoreB: h.afterScoreB } : undefined);
  return {
    status: "completed" as const, iterations, verdict: h.verdict,
    basePolicy: h.basePolicy ?? null,
    candidatePolicy: h.policy ?? ((pick?.candidate as CrumplePolicy | undefined) ?? null),
    before: summarize(h.baselineB, { counterexamplesTotal: h.targetedCount, controlPassed: h.baselineB.valid }) ?? null,
    after: after ?? null,
    error: null,
  };
}

export async function createHardening(campaignId: string, basePolicy: CrumplePolicy): Promise<string> {
  const [r] = await getDb().insert(hardenings).values({ campaignId, status: "running", basePolicy }).returning({ id: hardenings.id });
  return r!.id;
}

export async function updateHardeningProgress(id: string, iterations: HardeningIteration[], before?: HardeningSummary) {
  await getDb().update(hardenings).set({ iterations, ...(before ? { before } : {}) }).where(eq(hardenings.id, id));
}

export async function saveHardening(id: string, h: HardeningFinal) {
  await getDb().update(hardenings).set(hardeningColumns(h)).where(eq(hardenings.id, id));
}

/** Insert a finished hardening in one go (ingestion API). */
export async function insertHardening(campaignId: string, h: HardeningFinal): Promise<string> {
  const [r] = await getDb().insert(hardenings).values({ campaignId, ...hardeningColumns(h) }).returning({ id: hardenings.id });
  return r!.id;
}

export async function failHardening(id: string, error: string) {
  await getDb().update(hardenings).set({ status: "failed", error: error.slice(0, 1000) }).where(eq(hardenings.id, id));
}

// ───────────────────────────── stale-run reaper ─────────────────────────────

/**
 * A hosted run whose function was killed (deploy, crash, platform limit) never writes its final state. The route's
 * maxDuration is 300 s, so anything still "running" well past that is dead: mark it failed, truthfully.
 */
export const STALE_AFTER_MS = 330_000;
export async function reapStale(campaignId: string, createdAt: string, source: string, status: string, hardening?: { id: string; status: string } | null): Promise<boolean> {
  const age = Date.now() - new Date(createdAt).getTime();
  if (source === "hosted" && (status === "running" || status === "queued") && age > STALE_AFTER_MS) {
    await failCampaign(campaignId, "The hosted runner stopped before finishing (function time limit or restart). Partial trials are kept.");
    return true;
  }
  if (hardening?.status === "running") {
    const [h] = await getDb().select({ createdAt: hardenings.createdAt }).from(hardenings).where(eq(hardenings.id, hardening.id)).limit(1);
    if (h && Date.now() - h.createdAt.getTime() > STALE_AFTER_MS) {
      await failHardening(hardening.id, "The hardening run stopped before finishing (function time limit or restart).");
      return true;
    }
  }
  return false;
}

// ───────────────────────────── hosted usage ─────────────────────────────

const utcDayStart = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d; };

/** Counts for the caller (by user, else by ip hash) and total spend today across all hosted runs. */
export async function hostedUsage(ipHash: string, userId: string | null): Promise<{ countToday: number; spentUsd: number }> {
  const since = utcDayStart();
  const [r] = await getDb().select({
    countToday: sql<number>`count(*) filter (where ${userId ? sql`${hostedRuns.userId} = ${userId}` : sql`${hostedRuns.userId} is null and ${hostedRuns.ipHash} = ${ipHash}`})::int`,
    spentUsd: sql<number>`coalesce(sum(coalesce(${hostedRuns.costUsd}, ${IN_FLIGHT_RESERVE_USD})), 0)::float8`,
  }).from(hostedRuns).where(sql`${hostedRuns.createdAt} >= ${since}`);
  return { countToday: r?.countToday ?? 0, spentUsd: r?.spentUsd ?? 0 };
}

export async function recordHostedRun(ipHash: string, userId: string | null, campaignId: string) {
  await getDb().insert(hostedRuns).values({ ipHash, userId, campaignId });
}
