// Typed read functions used by pages and GET routes. All return plain JSON-serializable DTOs
// (dates as ISO strings) so the same shape travels through RSC props and /api responses.
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { getDb } from "./index";
import { wilson } from "@faultline/engine";
import { currentUser } from "@/auth";
import {
  campaigns, trials, counterexamples, hardenings, leaderboardEntries, projects, twins,
  type CampaignRow, type CounterexampleRow, type HardeningRow, type TrialRow,
} from "./schema";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);

// Visibility: hosted/anonymous campaigns (no project) and public projects are readable by everyone; a private
// project's data only by its owner. Every read below goes through these two helpers.
const viewerId = async () => (await currentUser())?.id ?? null;
async function canView(projectId: string | null): Promise<boolean> {
  if (!projectId) return true;
  const [p] = await getDb().select({ public: projects.public, ownerId: projects.ownerId }).from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!p) return false;
  return p.public || (p.ownerId !== null && p.ownerId === (await viewerId()));
}
const visibleCampaigns = (viewer: string | null) =>
  sql`(${campaigns.projectId} is null or exists (select 1 from "projects" p where p."id" = ${campaigns.projectId} and (p."public" or p."owner_id" = ${viewer})))`;

type Iso<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };
function iso<T extends object>(row: T): Iso<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v;
  return out as Iso<T>;
}

export type CampaignDTO = Iso<CampaignRow>;
export type CounterexampleDTO = Iso<CounterexampleRow>;
export type HardeningDTO = Iso<HardeningRow>;

// trial columns without the heavy jsonb (trace / world states)
const trialSummaryCols = {
  id: trials.id, ordinal: trials.ordinal, kind: trials.kind, scenarioId: trials.scenarioId,
  seed: trials.seed, outcome: trials.outcome, schedule: trials.schedule, invariantResults: trials.invariantResults,
  coverage: trials.coverage, steps: trials.steps, replayedSteps: trials.replayedSteps,
  costUsd: trials.costUsd, durationMs: trials.durationMs,
};
export type TrialSummary = Pick<TrialRow, keyof typeof trialSummaryCols>;

const cxSummaryCols = {
  id: counterexamples.id, fingerprint: counterexamples.fingerprint, invariantId: counterexamples.invariantId,
  seed: counterexamples.seed, minimalSchedule: counterexamples.minimalSchedule, originalSize: counterexamples.originalSize,
  reproRate: counterexamples.reproRate, reproRuns: counterexamples.reproRuns, status: counterexamples.status,
  story: counterexamples.story, world: counterexamples.world,
};
export type CounterexampleSummary = {
  id: string; fingerprint: string; invariantId: string; seed: number;
  minimalSchedule: CounterexampleRow["minimalSchedule"]; originalSize: number; reproRate: number;
  reproRuns: number | null; status: CounterexampleRow["status"]; story: string | null; world: string | null;
};

export interface CampaignDetail {
  campaign: CampaignDTO;
  trials: TrialSummary[];
  counterexamples: CounterexampleSummary[];
  hardening: { id: string; status: string; verdict: string | null } | null;
}

export async function getCampaign(id: string): Promise<CampaignDetail | null> {
  if (!isUuid(id)) return null;
  const db = getDb();
  const [c] = await db.select().from(campaigns).where(eq(campaigns.id, id)).limit(1);
  if (!c || !(await canView(c.projectId))) return null;
  const [ts, cxs, hs] = await Promise.all([
    db.select(trialSummaryCols).from(trials).where(eq(trials.campaignId, id)).orderBy(asc(trials.ordinal)),
    db.select(cxSummaryCols).from(counterexamples).where(eq(counterexamples.campaignId, id))
      .orderBy(desc(counterexamples.reproRate), asc(counterexamples.originalSize)),
    db.select({ id: hardenings.id, status: hardenings.status, verdict: hardenings.verdict })
      .from(hardenings).where(eq(hardenings.campaignId, id)).orderBy(desc(hardenings.createdAt)).limit(1),
  ]);
  return { campaign: iso(c), trials: ts as TrialSummary[], counterexamples: cxs, hardening: hs[0] ?? null };
}

export interface CampaignListItem {
  id: string; world: string | null; model: string; source: string; status: string; score: number | null;
  stars: number | null; valid: boolean | null; label: string | null; branch: string | null; createdAt: string;
  counterexamples: number;
}

export async function listCampaigns(opts: { limit?: number; projectId?: string } = {}): Promise<CampaignListItem[]> {
  const db = getDb();
  const viewer = await viewerId();
  const rows = await db.select({
    id: campaigns.id, world: campaigns.world, model: campaigns.model, source: campaigns.source,
    status: campaigns.status, score: campaigns.score, stars: campaigns.stars, valid: campaigns.valid,
    label: campaigns.label, branch: campaigns.branch, createdAt: campaigns.createdAt,
    counterexamples: sql<number>`(select count(*)::int from "counterexamples" where "counterexamples"."campaign_id" = "campaigns"."id")`,
  }).from(campaigns)
    .where(and(visibleCampaigns(viewer), opts.projectId ? eq(campaigns.projectId, opts.projectId) : undefined))
    .orderBy(desc(campaigns.createdAt)).limit(opts.limit ?? 50);
  return rows.map(iso);
}

export interface CounterexampleDetail {
  counterexample: CounterexampleDTO;
  campaign: Pick<CampaignDTO, "id" | "world" | "model" | "createdAt" | "label">;
  /** the confirming trial (world states + invariant verdicts), if persisted */
  trial: {
    id: string; invariantResults: TrialSummary["invariantResults"]; initialState: unknown; finalState: unknown;
    finalText: string | null; outcome: string; steps: number | null; replayedSteps: number | null;
  } | null;
  /** a passing control trial with the same seed in the same campaign, for the divergence marker */
  control: { id: string; trace: CounterexampleRow["trace"] } | null;
}

export async function getCounterexample(id: string): Promise<CounterexampleDetail | null> {
  const db = getDb();
  const [cx] = await db.select().from(counterexamples).where(eq(counterexamples.id, id)).limit(1);
  if (!cx || !(await canView(cx.projectId))) return null;
  const [[c], tr, ctl] = await Promise.all([
    db.select({ id: campaigns.id, world: campaigns.world, model: campaigns.model, createdAt: campaigns.createdAt, label: campaigns.label })
      .from(campaigns).where(eq(campaigns.id, cx.campaignId)).limit(1),
    cx.trialId
      ? db.select({
          id: trials.id, invariantResults: trials.invariantResults, initialState: trials.initialState,
          finalState: trials.finalState, finalText: trials.finalText, outcome: trials.outcome, steps: trials.steps,
          replayedSteps: trials.replayedSteps, trace: trials.trace,
        }).from(trials).where(eq(trials.id, cx.trialId)).limit(1)
      : Promise.resolve([]),
    db.select({ id: trials.id, trace: trials.trace }).from(trials)
      .where(and(eq(trials.campaignId, cx.campaignId), eq(trials.seed, cx.seed), eq(trials.outcome, "pass"),
        sql`(${trials.kind} = 'control' or ${trials.scenarioId} = 'S00')`))
      .orderBy(asc(trials.ordinal)).limit(1),
  ]);
  const t = tr[0];
  // the counterexample's own trace wins; fall back to the confirming trial's trace
  const counterexample = iso({ ...cx, trace: cx.trace ?? t?.trace ?? null });
  return {
    counterexample,
    campaign: iso(c),
    trial: t ? { ...t, trace: undefined } as CounterexampleDetail["trial"] : null,
    control: ctl[0]?.trace ? ctl[0] : null,
  };
}

export async function getTrialTrace(id: string) {
  const db = getDb();
  const [t] = await db.select({ id: trials.id, trace: trials.trace }).from(trials).where(eq(trials.id, id)).limit(1);
  return t ?? null;
}

export async function getHardening(campaignId: string): Promise<HardeningDTO | null> {
  if (!isUuid(campaignId)) return null;
  const db = getDb();
  const [own] = await db.select({ projectId: campaigns.projectId }).from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  if (!own || !(await canView(own.projectId))) return null;
  const [h] = await db.select().from(hardenings).where(eq(hardenings.campaignId, campaignId))
    .orderBy(desc(hardenings.createdAt)).limit(1);
  return h ? iso(h) : null;
}

export async function getLeaderboard(world?: string) {
  const db = getDb();
  const rows = await db.select().from(leaderboardEntries)
    .where(world ? eq(leaderboardEntries.world, world) : undefined)
    .orderBy(asc(leaderboardEntries.world), desc(leaderboardEntries.score));
  return rows.map(iso);
}
export type LeaderboardDTO = Awaited<ReturnType<typeof getLeaderboard>>[number];

/** FEATURED_CAMPAIGN_ID if set, else the newest completed campaign flagged featured. */
export async function getFeaturedCampaign(featuredId?: string) {
  const db = getDb();
  const viewer = await viewerId();
  const where = and(visibleCampaigns(viewer), featuredId && isUuid(featuredId)
    ? eq(campaigns.id, featuredId)
    : and(eq(campaigns.featured, true), eq(campaigns.status, "completed")));
  const [c] = await db.select().from(campaigns).where(where).orderBy(desc(campaigns.createdAt)).limit(1);
  if (!c) return null;
  const cxs = await db.select(cxSummaryCols).from(counterexamples).where(eq(counterexamples.campaignId, c.id))
    .orderBy(desc(counterexamples.reproRate), asc(counterexamples.originalSize)).limit(1);
  const [h] = await db.select({ id: hardenings.id, verdict: hardenings.verdict, before: hardenings.before, after: hardenings.after })
    .from(hardenings).where(eq(hardenings.campaignId, c.id)).orderBy(desc(hardenings.createdAt)).limit(1);
  return { campaign: iso(c), counterexample: cxs[0] ?? null, hardening: h ?? null };
}

export async function listProjects() {
  const db = getDb();
  const viewer = await viewerId();
  const rows = await db.select({
    id: projects.id, name: projects.name, slug: projects.slug, public: projects.public, createdAt: projects.createdAt,
    campaigns: sql<number>`(select count(*)::int from "campaigns" where "campaigns"."project_id" = "projects"."id")`,
    lastRun: sql<string | null>`(select max("campaigns"."created_at")::text from "campaigns" where "campaigns"."project_id" = "projects"."id")`,
  }).from(projects).where(sql`(${projects.public} or ${projects.ownerId} = ${viewer})`).orderBy(desc(projects.createdAt));
  return rows.map(iso);
}

export async function listTwins() {
  const db = getDb();
  const rows = await db.select({
    id: twins.id, serverName: twins.serverName, version: twins.version, mode: twins.mode,
    conformance: twins.conformance, createdAt: twins.createdAt, project: projects.name,
  }).from(twins).leftJoin(projects, eq(twins.projectId, projects.id)).orderBy(asc(twins.serverName), desc(twins.version));
  return rows.map(iso);
}

export async function dbPing(): Promise<boolean> {
  try {
    await getDb().execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}

/** A project by slug if the viewer may see it (public, or theirs). */
export async function getProjectBySlug(slug: string) {
  const [p] = await getDb().select({ id: projects.id, name: projects.name, slug: projects.slug, public: projects.public, createdAt: projects.createdAt })
    .from(projects).where(eq(projects.slug, slug)).limit(1);
  if (!p || !(await canView(p.id))) return null;
  return iso(p);
}

export interface DerivedLeaderboardRow {
  world: string; model: string; policy: "baseline" | "hardened"; score: number; passK: number; ciLow: number; ciHigh: number;
  n: number; campaigns: number; campaignId: string; createdAt: string;
}

const DEFAULT_POLICY_PATH = "./crumple.policy.json";
/** Hosted runs always use the baseline policy; CLI runs record the policy file path in config, the default path is the baseline. */
const isHardened = (config: Record<string, unknown>) => typeof config.policy === "string" && config.policy !== DEFAULT_POLICY_PATH;

/**
 * Read-only fallback for an empty leaderboard_entries: finished, valid campaigns grouped by (world, model, policy).
 * n = non-control scenario runs pooled over the group; pass^k is the pooled pass rate with a 95% Wilson interval; score is the
 * mean campaign score. Every row links to the group's newest campaign. Nothing is stored.
 */
export async function deriveLeaderboard(world?: string): Promise<DerivedLeaderboardRow[]> {
  const viewer = await viewerId();
  const rows = await getDb().select({
    id: campaigns.id, world: campaigns.world, model: campaigns.model, config: campaigns.config, score: campaigns.score,
    scorecard: campaigns.scorecard, createdAt: campaigns.createdAt,
  }).from(campaigns)
    .where(and(eq(campaigns.status, "completed"), eq(campaigns.valid, true), visibleCampaigns(viewer),
      world ? eq(campaigns.world, world) : sql`${campaigns.world} is not null`))
    .orderBy(desc(campaigns.createdAt));
  const groups = new Map<string, { r: typeof rows; passes: number; runs: number }>();
  for (const r of rows) {
    if (!r.world || r.score == null) continue;
    const key = JSON.stringify([r.world, r.model, isHardened(r.config) ? "hardened" : "baseline"]);
    const g = groups.get(key) ?? { r: [], passes: 0, runs: 0 };
    g.r.push(r);
    for (const s of r.scorecard?.scenarios ?? []) if (s.category !== "control") { g.passes += s.passes; g.runs += s.passes + s.fails; }
    groups.set(key, g);
  }
  return [...groups.entries()].map(([key, g]) => {
    const [w, model, policy] = JSON.parse(key) as [string, string, "baseline" | "hardened"];
    const ci = wilson(g.passes, g.runs);
    return {
      world: w, model, policy, score: Math.round(g.r.reduce((a, x) => a + x.score!, 0) / g.r.length),
      passK: g.runs ? g.passes / g.runs : 0, ciLow: ci.low, ciHigh: ci.high, n: g.runs, campaigns: g.r.length,
      campaignId: g.r[0]!.id, createdAt: g.r[0]!.createdAt.toISOString(),
    };
  }).sort((a, b) => a.world.localeCompare(b.world) || b.score - a.score);
}
