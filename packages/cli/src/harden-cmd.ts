// `faultline harden`: Engineer proposes patches, candidates are verified on the targeted counterexamples and the
// held-out seed set B, and a policy is written ONLY if the gate accepts. A rejection is reported honestly.
import { join, relative, resolve } from "node:path";
import { harden, updateStatuses, type Counterexample, type HardenEvent, type HardenResult, type Scorecard } from "@faultline/engine";
import { adaptEngineer, engineerApplyPatch } from "@faultline/harness";
import { loadConfig } from "./config.ts";
import type { Ctx } from "./context.ts";
import { createStack } from "./stack.ts";
import { loadCorpus, readSummary, resolvePolicy, resolveRun, saveCorpus, traceLookup, writeSummary } from "./store.ts";
import { clientFromEnv, gitInfo, IngestClient, UploadError } from "./upload.ts";
import { CliError, makeStyle, plural, usd, writeFile } from "./util.ts";
import { EXIT } from "./test-cmd.ts";

export interface HardenOptions {
  config?: string;
  run?: string;
  k?: number;
  concurrency?: number;
  model?: string;
  inProcess?: boolean;
  upload?: boolean;
  maxIterations?: number;
  /** test seams */
  engineer?: Parameters<typeof adaptEngineer>[0];
  roleFetch?: typeof fetch;
  uploadFetch?: typeof fetch;
}

export function promptClausesMarkdown(clauses: string[], source: string): string {
  return [
    "# Prompt clauses (from `faultline harden`)", "",
    `Verified in ${source}. The model proxy appended these to the system prompt under "Operational rules" during verification.`,
    "`faultline gateway --policy crumple.policy.json` injects them into model requests automatically; if you do not run the gateway, add them to your system prompt yourself.", "",
    "```text", "Operational rules:", ...clauses.map((c, i) => `${i + 1}. ${c}`), "```", "",
  ].join("\n");
}

const tick = (ok: boolean, s = makeStyle()) => (ok ? s.green("✓") : s.red("✗"));

export function renderHardening(r: HardenResult, targeted: Counterexample[], runId: string, s = makeStyle(), costUsd = 0): string {
  const L: string[] = [];
  const last = r.iterations[r.iterations.length - 1];
  const after = r.iterations.filter((i) => i.scorecardB).map((i) => i.scorecardB!.score);
  L.push(`${s.bold("faultline harden")}  run ${runId}`, "");
  L.push(`${r.verdict === "accepted" ? s.green(s.bold("ACCEPTED")) : s.red(s.bold("REJECTED"))} after ${plural(r.iterations.length, "iteration")}`);
  const finalScore = (r.verdict === "accepted" ? last?.scorecardB?.score : after.length ? Math.max(...after) : undefined);
  L.push(`  held-out (seed set B) score: ${r.baselineB.score} → ${finalScore ?? "n/a"}${r.verdict === "accepted" ? "" : "  (best candidate; not adopted)"}`, "");
  r.iterations.forEach((it) => {
    L.push(s.bold(`iteration ${it.iteration}  ${it.gate.accepted ? s.green("accepted") : s.red("rejected")}${it.scorecardB ? `  held-out ${r.baselineB.score} → ${it.scorecardB.score}` : ""}`));
    for (const p of it.applied) L.push(`  + ${p.kind === "policy" ? `${p.path} = ${JSON.stringify(p.value)}` : `prompt clause: "${p.text}"`}  ${s.gray(p.rationale)}`);
    for (const d of it.dropped) L.push(`  ${s.yellow("- dropped")} ${d.patch.kind === "policy" ? d.patch.path : "prompt clause"}: ${d.error}`);
    for (const c of it.cxResults) L.push(`  ${tick(c.fixed, s)} ${c.id}  ${c.passes}/${c.passes + c.fails} clean replays${c.errored ? `, ${c.errored} errored` : ""}`);
    const g = it.gate;
    L.push(`  gate: ${tick(g.cxFixed, s)} counterexamples fixed  ${tick(g.scoreImproved, s)} held-out score +5  ${tick(g.noRegression, s)} no scenario regression  ${tick(g.controlPasses, s)} control passes`);
    for (const reason of g.reasons) L.push(s.gray(`    ${reason}`));
    L.push("");
  });
  if (r.verdict === "rejected") L.push(s.yellow("No policy was written. The gate was not relaxed; see hardening.md for the evidence."));
  L.push(s.gray(`${plural(targeted.length, "targeted counterexample")} · ${plural(r.trials.length, "verification trial")} · agent cost ${usd(r.trials.reduce((a, t) => a + t.usage.costUsd, 0))}${costUsd ? ` · engineer/judge ${usd(costUsd)}` : ""}`));
  return L.join("\n");
}

export async function hardenCommand(o: HardenOptions, ctx: Ctx): Promise<number> {
  const { config, dir } = loadConfig(ctx.cwd, o.config);
  const style = makeStyle();
  const run = resolveRun(dir, o.run ?? "latest");
  const summary = readSummary(run.path);
  const k = o.k ?? 3;
  if (summary.worldKind !== undefined && summary.world !== (config.world ?? config.mcp[0]?.name)) throw new CliError(`run ${run.id} was for world "${summary.world}", config targets "${config.world ?? config.mcp[0]?.name}"`);
  const pol = resolvePolicy(dir, config, undefined, ctx.cwd);
  const corpus = loadCorpus(dir, (m) => ctx.err(style.yellow(`warning: ${m}`)));
  const targeted = corpus.filter((c) => c.world === summary.world && c.status !== "fixed");
  const failing = summary.scorecard.scenarios.filter((s) => s.category !== "control" && s.passRate < 1 && s.passes + s.fails > 0);
  if (targeted.length === 0 && failing.length === 0) {
    ctx.out(`Nothing to harden: run ${run.id} has no open counterexamples and no failing scenarios.`);
    return EXIT.pass;
  }
  ctx.err(style.gray(`hardening against ${plural(targeted.length, "open counterexample")} and ${plural(failing.length, "failing scenario")} from run ${run.id} (k=${k}, held-out seed set B)`));

  const stack = await createStack({ config, dir, model: o.model ?? summary.model, inProcess: o.inProcess ?? (summary.executor === "in_process" ? true : undefined), roleFetch: o.roleFetch });
  stack.warnings.forEach((w) => ctx.err(style.yellow(`warning: ${w}`)));
  if (!o.engineer && !process.env.ANTHROPIC_API_KEY) { await stack.close(); throw new CliError("ANTHROPIC_API_KEY is not set (needed by the Engineer)"); }
  let n = 0;
  const onEvent = (e: HardenEvent) => {
    if (e.type === "baseline") ctx.err(style.gray(`baseline held-out score ${e.scorecard.score}/100`));
    else if (e.type === "proposal") ctx.err(style.gray(`iteration ${e.iteration}: engineer proposed ${plural(e.output.patches.length, "patch", "patches")}; verifying`));
    else if (e.type === "verdict") ctx.err(`iteration ${e.iteration}: ${e.gate.accepted ? style.green("gate passed") : style.red("gate failed")}`);
    else if (e.type === "trial" && ++n % 10 === 0) ctx.err(style.gray(`  ${n} verification trials...`));
  };
  let result: HardenResult;
  try {
    result = await harden({
      execute: stack.execute, world: stack.built.world, baselinePolicy: pol.policy, counterexamples: targeted, failingScenarios: failing,
      engineer: adaptEngineer(o.engineer ?? stack.roles.engineer, traceLookup(run.path)), applyPatch: engineerApplyPatch,
      k, maxIterations: o.maxIterations, concurrency: o.concurrency ?? config.fuzz.concurrency, idPrefix: `${run.id}-h`, onEvent,
    });
  } finally {
    await stack.close();
  }

  const files: string[] = [];
  writeFile(join(run.path, "hardening.json"), JSON.stringify({ ...result, trials: undefined, trialCount: result.trials.length, costUsd: result.trials.reduce((a, t) => a + t.usage.costUsd, 0) }, null, 2) + "\n");
  writeFile(join(run.path, "hardening.md"), result.report + "\n");
  files.push(relative(ctx.cwd, join(run.path, "hardening.md")));
  if (result.verdict === "accepted" && result.policy) {
    const policyPath = resolve(dir, config.policy);
    writeFile(policyPath, JSON.stringify(result.policy, null, 2) + "\n");
    files.unshift(relative(ctx.cwd, policyPath));
    if (result.policy.promptClauses.length) {
      const p = resolve(dir, "prompt-clauses.md");
      writeFile(p, promptClausesMarkdown(result.policy.promptClauses, run.id));
      files.push(relative(ctx.cwd, p));
    }
    // The accepted candidate's replays are real verification trials: record fixed statuses in the corpus.
    const acc = result.iterations.find((i) => i.gate.accepted)!;
    saveCorpus(dir, updateStatuses(targeted, acc.cxResults));
  }

  ctx.out(renderHardening(result, targeted, run.id, style, stack.roles.meter.usd));
  ctx.out(style.gray(`wrote ${files.join(", ")}`));

  if (o.upload) await uploadHardening(o, ctx, { run, summary, result });
  return EXIT.pass; // hardening itself never fails the build; a rejection is a verdict, not an error
}

async function uploadHardening(o: HardenOptions, ctx: Ctx, a: { run: { path: string; id: string }; summary: ReturnType<typeof readSummary>; result: HardenResult }) {
  const warn = (m: string) => ctx.err(makeStyle().yellow(`warning: ${m}`));
  const copts = clientFromEnv(ctx.env, o.uploadFetch ? { fetch: o.uploadFetch } : {});
  if (!copts) return warn("upload skipped: FAULTLINE_TOKEN is not set");
  const client = new IngestClient(copts);
  try {
    let id = a.summary.remote?.campaignId;
    if (!id) {
      ({ campaignId: id } = await client.createCampaign({ world: a.summary.world, model: a.summary.model, config: {}, source: "cli", ...(gitInfo(ctx.env).gitSha ? { gitSha: gitInfo(ctx.env).gitSha } : {}) }));
      a.summary.remote = { campaignId: id };
      writeSummary(a.run.path, a.summary);
    }
    await client.hardening(id, { verdict: a.result.verdict, iterations: a.result.iterations.map(({ candidate: _c, scorecardB, ...rest }) => ({ ...rest, scoreB: scorecardB?.score })), ...(a.result.policy ? { policy: a.result.policy as unknown as Record<string, unknown> } : {}), baselineB: a.result.baselineB as Scorecard, report: a.result.report });
    ctx.err("hardening uploaded");
  } catch (e) {
    warn(`hardening upload failed (results are saved locally): ${(e as UploadError).message}`);
  }
}
