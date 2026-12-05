// Hosted runner: executes the engine in-process on the server and persists every trial/event as it happens, so
// the database is the source of truth for progress (the UI polls /api/campaigns/:id). Called from `after()` in the
// route handlers; both entry points never throw, they record failure on the row instead.
// Durable-execution decision: see PROGRESS.md "Hosted runner".
import { eq } from "drizzle-orm";
import { costUsd, harden, runCampaign, type CampaignEvent, type Counterexample, type HardenEvent, type Scorecard } from "@faultline/engine";
import { BASELINE_POLICY, KNOBS } from "@faultline/crumple";
import { createEngineer, createJudge, createRoleClient } from "@faultline/ai";
import { adaptEngineer, createInProcessExecutor, engineerApplyPatch, withEvaluation } from "@faultline/harness";
import { WORLDS } from "@faultline/worlds";
import { env } from "@/env";
import { getDb } from "@/db";
import { campaigns, counterexamples, hardenings } from "@/db/schema";
import {
  appendTrials, coverageTracker, createHardening, failCampaign, failHardening, finishCampaign, fromEngineTrial, saveHardening,
  setPhase, summarize, toHardeningIterations, updateHardeningProgress, updateHostedRunCost, upsertCounterexamples,
} from "@/db/writes";
import { MAX_RUN_USD, type HostedRequest } from "./caps";

/** Vercel function duration for the routes that call into here (see vercel.json). */
export const MAX_DURATION_S = 300;
/** the campaign is told to wind down this long after it starts, leaving time to write the scorecard */
const DEADLINE_MS = 235_000;
const CONCURRENCY = 4;

/** Anthropic fetch wrapper that sums the dollar cost of Faultline's own (Judge/Engineer) calls. */
function meteredFetch(meter: { usd: number }): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await fetch(input, init);
    try {
      const j = (await res.clone().json()) as { model?: string; usage?: { input_tokens?: number; output_tokens?: number } };
      if (j?.usage && j.model) meter.usd += costUsd(j.model, j.usage.input_tokens ?? 0, j.usage.output_tokens ?? 0);
    } catch { /* not a message response */ }
    return res;
  }) as typeof fetch;
}

function stack(worldId: string, model: string) {
  const world = WORLDS[worldId];
  if (!world) throw new Error(`unknown world ${worldId}`);
  const meter = { usd: 0 };
  const client = createRoleClient(env.ANTHROPIC_API_KEY, { fetch: meteredFetch(meter) });
  const raw = createInProcessExecutor({ world, model, apiKey: env.ANTHROPIC_API_KEY, caches: new Map() });
  const execute = withEvaluation(raw, world, createJudge({ client }));
  const engineer = createEngineer({ client, knobs: KNOBS.filter((k) => !k.path.startsWith("promptClauses")) });
  return { world, meter, execute, engineer };
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function runHostedCampaign(campaignId: string, req: HostedRequest, budgetLeftUsd: number): Promise<void> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), DEADLINE_MS);
  let meterUsd = () => 0;
  try {
    const s = stack(req.world, req.model);
    meterUsd = () => s.meter.usd;
    await setPhase(campaignId, "suite", "running");

    // Persist serially, in event order: a counterexample row is written after the trial that holds its trace.
    let chain: Promise<unknown> = Promise.resolve();
    const queue = (fn: () => Promise<unknown>) => { chain = chain.then(fn).catch((e) => console.error("[hosted] persist failed", msg(e))); };
    const cov = coverageTracker();
    let ordinal = 0;
    const onEvent = (e: CampaignEvent) => {
      if (e.type === "phase") queue(() => setPhase(campaignId, e.phase));
      else if (e.type === "trial") {
        const at = ordinal++;
        queue(() => appendTrials(campaignId, [fromEngineTrial(e.trial)], { startOrdinal: at, coverage: cov }));
      } else if (e.type === "counterexample") {
        queue(() => upsertCounterexamples(campaignId, null, [e.counterexample]));
      } else if (e.type === "scorecard") {
        queue(() => getDb().update(campaigns).set({ score: e.scorecard.score, stars: e.scorecard.stars, valid: e.scorecard.valid, scorecard: e.scorecard, categoryScores: e.scorecard.categories }).where(eq(campaigns.id, campaignId)));
      }
    };

    const result = await runCampaign({
      execute: s.execute, world: { ...s.world, tools: s.world.tools }, policy: BASELINE_POLICY, k: req.k, fuzzBudget: req.fuzzBudget,
      seed: 1, concurrency: CONCURRENCY, campaignId, onEvent, signal: ac.signal, maxCostUsd: Math.min(MAX_RUN_USD, budgetLeftUsd),
    });
    await chain;
    const total = result.costUsd + s.meter.usd;
    await finishCampaign(campaignId, { scorecard: result.scorecard, costUsd: result.costUsd, judgeCostUsd: s.meter.usd, trialsTotal: result.trials.length }, result.fuzzStats as unknown as Record<string, unknown> | undefined);
    await updateHostedRunCost(campaignId, total);
  } catch (e) {
    await failCampaign(campaignId, msg(e), meterUsd()).catch(() => {});
    await updateHostedRunCost(campaignId, meterUsd()).catch(() => {});
  } finally {
    clearTimeout(timer);
  }
}

/** Run hardening for a finished hosted campaign against its persisted counterexamples. */
export async function runHostedHardening(campaignId: string, hardeningId: string): Promise<void> {
  try {
    const db = getDb();
    const [c] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
    if (!c?.world || !c.scorecard) throw new Error("campaign has no scorecard to harden against");
    const cxRows = await db.select().from(counterexamples).where(eq(counterexamples.campaignId, campaignId));
    const targeted: Counterexample[] = cxRows.map((r) => ({
      id: r.id, fingerprint: r.fingerprint, world: r.world ?? c.world!, invariantId: r.invariantId, seed: r.seed,
      minimalSchedule: r.minimalSchedule, originalSchedule: r.originalSchedule ?? r.minimalSchedule, originalSize: r.originalSize,
      reproRate: r.reproRate, reproRuns: r.reproRuns ?? 0, shrinkEvaluations: r.shrinkEvaluations ?? 0, status: r.status,
      trialId: r.trialId ?? "", story: r.story ?? "", firstSeen: r.createdAt.toISOString(),
    }));
    const traces = new Map(cxRows.map((r) => [r.trialId ?? "", r.trace ?? undefined]));
    const failing = c.scorecard.scenarios.filter((x) => x.category !== "control" && x.passRate < 1 && x.passes + x.fails > 0);
    const s = stack(c.world, c.model);

    // Live status: stub iterations as the engine reports proposals and verdicts.
    const live: Record<string, unknown>[] = [];
    let baseline: Scorecard | undefined;
    let chain: Promise<unknown> = Promise.resolve();
    const push = () => { const it = toHardeningIterations(live, baseline, BASELINE_POLICY); chain = chain.then(() => updateHardeningProgress(hardeningId, it, summarize(baseline))).catch(() => {}); };
    const onEvent = (e: HardenEvent) => {
      if (e.type === "baseline") { baseline = e.scorecard; push(); }
      else if (e.type === "proposal") { live.push({ iteration: e.iteration, diagnosis: e.output.diagnosis, proposed: e.output.patches }); push(); }
      else if (e.type === "verdict") { const it = live.find((x) => x.iteration === e.iteration); if (it) it.gate = e.gate; push(); }
    };

    const result = await harden({
      execute: s.execute, world: s.world, baselinePolicy: BASELINE_POLICY, counterexamples: targeted, failingScenarios: failing,
      engineer: adaptEngineer(s.engineer, (id) => traces.get(id)), applyPatch: engineerApplyPatch,
      k: 2, maxIterations: 2, concurrency: CONCURRENCY + 2, idPrefix: `${campaignId.slice(0, 8)}-h`, onEvent,
    });
    await chain;
    await saveHardening(hardeningId, {
      verdict: result.verdict, iterations: result.iterations, baselineB: result.baselineB, policy: result.policy,
      basePolicy: BASELINE_POLICY, targetedCount: targeted.length,
    });
    const trialCost = result.trials.reduce((a, t) => a + t.usage.costUsd, 0);
    await updateHostedRunCost(campaignId, (c.costUsd ?? 0) + trialCost + s.meter.usd);
  } catch (e) {
    await failHardening(hardeningId, msg(e)).catch(() => {});
  }
}

export { createHardening };
