// `faultline test`: corpus regression -> suite -> fuzz -> confirm -> shrink, then persist, report, gate, upload.
import { appendFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { runCampaign, type CampaignEvent } from "@faultline/engine";
import { loadConfig } from "./config.ts";
import { git, type Ctx } from "./context.ts";
import { Progress } from "./progress.ts";
import { renderMarkdown, renderReport } from "./report.ts";
import { createStack } from "./stack.ts";
import { loadCorpus, newCampaignId, resolvePolicy, saveCorpus, writeRun, writeSummary, type GridCell, type RunSummary, type TrialRecord } from "./store.ts";
import { clientFromEnv, gitInfo, IngestClient, uploadRun } from "./upload.ts";
import { makeStyle, plural } from "./util.ts";

export interface TestOptions {
  config?: string;
  k?: number;
  fuzzBudget?: number;
  maxCost?: number;
  concurrency?: number;
  seed?: number;
  ci?: boolean;
  upload?: boolean;
  policy?: string;
  model?: string;
  inProcess?: boolean;
  /** test seams */
  roleFetch?: typeof fetch;
  judge?: import("@faultline/harness").Judge;
  uploadFetch?: typeof fetch;
}

export const EXIT = { pass: 0, gate: 1, error: 2 } as const;

export async function testCommand(o: TestOptions, ctx: Ctx): Promise<number> {
  const { config, dir } = loadConfig(ctx.cwd, o.config);
  const k = o.k ?? config.suite.k;
  const fuzzBudget = o.fuzzBudget ?? config.fuzz.budget;
  const concurrency = o.concurrency ?? config.fuzz.concurrency;
  const maxCostUsd = o.maxCost ?? config.fuzz.maxCostUsd;
  const seed = o.seed ?? 1;
  const pol = resolvePolicy(dir, config, o.policy, ctx.cwd);
  const stack = await createStack({ config, dir, model: o.model, inProcess: o.inProcess, roleFetch: o.roleFetch, judge: o.judge });
  const { world } = stack.built;
  const style = makeStyle();
  const startedAt = new Date();
  const campaignId = newCampaignId(seed, startedAt);
  const warn = (m: string) => ctx.err(style.yellow(`warning: ${m}`));
  stack.warnings.forEach(warn);
  const corpus = loadCorpus(dir, warn).filter((c) => c.world === world.id);

  ctx.err(style.gray(`${world.id}: ${plural(world.scenarios.length, "scenario")} x k=${k}, fuzz ${fuzzBudget}, concurrency ${concurrency}, policy ${pol.baseline ? "baseline" : relative(ctx.cwd, pol.path)}${corpus.length ? `, ${plural(corpus.length, "corpus counterexample")}` : ""}`));
  for (const n of stack.built.notes) ctx.err(style.gray(`note: ${n}`));

  // Trials are recorded with the phase they ran in (needed by the dashboard and the suite grid).
  const records: TrialRecord[] = [];
  const progress = new Progress({ corpus: corpus.length * 3, suite: world.scenarios.length * k, fuzz: fuzzBudget });
  const onEvent = (e: CampaignEvent) => {
    if (e.type === "trial") records.push({ ...e.trial, phase: e.phase });
    progress.onEvent(e);
  };

  const sha = gitInfo(ctx.env, (a) => git(ctx.cwd, a)).gitSha;
  let result;
  try {
    result = await runCampaign({
      execute: stack.execute, world, policy: pol.policy, k, fuzzBudget, seed, concurrency, corpus, campaignId, maxCostUsd,
      onEvent, ...(sha ? { sha } : {}),
    });
  } finally {
    progress.end();
    await stack.close(); // also persists the replay cache
  }

  const finishedAt = new Date();
  const suiteTrials = records.filter((t) => t.phase === "suite");
  const grid: Record<string, GridCell[]> = {};
  for (const t of suiteTrials) {
    (grid[t.input.scenarioId!] ??= []).push({ outcome: t.outcome, failed: t.invariantResults.filter((r) => !r.passed && !r.errored).map((r) => r.id) });
  }
  const steps = records.reduce((a, t) => a + t.steps, 0);
  const replayed = records.reduce((a, t) => a + t.replayedSteps, 0);
  const regressed = result.corpus.filter((c) => c.status === "regressed");
  const reasons: string[] = [];
  if (!result.scorecard.valid) reasons.push("campaign invalid: the control scenario fails");
  if (result.scorecard.score < config.gate.minScore) reasons.push(`score ${result.scorecard.score} < minScore ${config.gate.minScore}`);
  if (config.gate.failOnNewCounterexample) {
    if (result.counterexamples.length) reasons.push(`${plural(result.counterexamples.length, "new counterexample")}: ${result.counterexamples.map((c) => c.id).join(", ")}`);
    if (regressed.length) reasons.push(`${plural(regressed.length, "regressed counterexample")}: ${regressed.map((c) => c.id).join(", ")}`);
  }
  const summary: RunSummary = {
    version: 1, campaignId, world: world.id, worldKind: stack.built.kind, model: stack.model, executor: stack.executor, seed, k, fuzzBudget,
    startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), durationMs: finishedAt.getTime() - startedAt.getTime(),
    policy: { source: pol.baseline ? pol.source : relative(ctx.cwd, pol.path), baseline: pol.baseline },
    scorecard: result.scorecard, grid, ...(result.fuzzStats ? { fuzz: result.fuzzStats } : {}),
    counterexamples: result.counterexamples,
    corpus: result.corpusResults.map((r) => { const c = result.corpus.find((x) => x.id === r.id)!; return { id: r.id, invariantId: c.invariantId, status: c.status, passes: r.passes, fails: r.fails, errored: r.errored }; }),
    flakes: result.flakes, trials: records.length, costUsd: result.costUsd, judgeCostUsd: stack.roles.meter.usd,
    cache: { replayedSteps: replayed, steps, hitRate: steps > 0 ? replayed / steps : 0 },
    notes: [...stack.warnings, ...stack.built.notes],
    gate: { passed: reasons.length === 0, reasons, minScore: config.gate.minScore, failOnNewCounterexample: config.gate.failOnNewCounterexample },
  };

  // Local results first: they must survive any upload failure.
  saveCorpus(dir, result.corpus);
  const runPath = writeRun(dir, summary, records, result.corpus);
  const runRel = relative(ctx.cwd, runPath) || runPath;

  let exit: number = summary.gate.passed ? EXIT.pass : EXIT.gate;
  if (o.upload) {
    const copts = clientFromEnv(ctx.env, o.uploadFetch ? { fetch: o.uploadFetch } : {});
    const required = o.ci && ctx.env.FAULTLINE_REQUIRE_UPLOAD === "1";
    let failure: string | undefined;
    if (!copts) failure = "FAULTLINE_TOKEN is not set";
    else {
      const up = await uploadRun(new IngestClient(copts), {
        summary, trials: records, config: config as unknown as Record<string, unknown>, source: o.ci || ctx.env.CI ? "ci" : "cli", git: gitInfo(ctx.env, (a) => git(ctx.cwd, a)),
      });
      if (up.ok) summary.remote = { campaignId: up.campaignId!, dashboardUrl: up.dashboardUrl };
      else failure = up.error;
    }
    if (failure) { warn(`upload failed (results are saved locally in ${runRel}): ${failure}`); if (required) exit = EXIT.error; }
    else writeSummary(runPath, summary);
  }

  ctx.out(renderReport(summary, style, runRel));
  if (o.ci) {
    const md = renderMarkdown(summary);
    writeFileSync(join(runPath, "report.md"), md);
    if (ctx.env.GITHUB_STEP_SUMMARY) appendFileSync(ctx.env.GITHUB_STEP_SUMMARY, md + "\n");
  }
  return exit;
}
