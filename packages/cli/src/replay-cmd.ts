// `faultline replay <id>`: re-run a counterexample's minimal schedule k times under the current policy.
import { relative } from "node:path";
import { compactTrace } from "@faultline/ai";
import { describeSchedule, replayCounterexample } from "@faultline/engine";
import { loadConfig } from "./config.ts";
import type { Ctx } from "./context.ts";
import { reproLine, shrinkLine } from "./report.ts";
import { createStack } from "./stack.ts";
import { loadCorpus, resolvePolicy } from "./store.ts";
import { CliError, makeStyle, plural, usd } from "./util.ts";
import { EXIT } from "./test-cmd.ts";

export async function replayCommand(id: string, o: { config?: string; k?: number; policy?: string; model?: string; inProcess?: boolean; roleFetch?: typeof fetch; judge?: import("@faultline/harness").Judge }, ctx: Ctx): Promise<number> {
  const { config, dir } = loadConfig(ctx.cwd, o.config);
  const s = makeStyle();
  const corpus = loadCorpus(dir);
  const matches = corpus.filter((c) => c.id === id || c.id.startsWith(id));
  if (matches.length === 0) throw new CliError(`counterexample "${id}" not found in .faultline/corpus`, corpus.length ? `known: ${corpus.map((c) => c.id).join(", ")}` : "run `faultline test` first");
  if (matches.length > 1) throw new CliError(`"${id}" is ambiguous: ${matches.map((c) => c.id).join(", ")}`);
  const cx = matches[0]!;
  const pol = resolvePolicy(dir, config, o.policy, ctx.cwd);
  const stack = await createStack({ config, dir, model: o.model, inProcess: o.inProcess, roleFetch: o.roleFetch, judge: o.judge });
  stack.warnings.forEach((w) => ctx.err(s.yellow(`warning: ${w}`)));
  const k = o.k ?? 3;
  let r;
  try {
    r = await replayCounterexample(stack.execute, cx, pol.policy, { k, idPrefix: `replay-${Date.now().toString(36)}` });
  } finally {
    await stack.close();
  }
  ctx.out(`${s.bold("faultline replay")} ${s.bold(cx.id)}  violates ${s.red(cx.invariantId)}  (${cx.status})`);
  ctx.out(`  ${cx.story}`);
  ctx.out(s.gray(`  originally ${reproLine(cx)}; ${shrinkLine(cx)}`));
  ctx.out(s.gray(`  schedule: ${describeSchedule(cx.minimalSchedule)}  ·  policy: ${pol.baseline ? "baseline" : relative(ctx.cwd, pol.path)}`), );
  ctx.out("");
  r.trials.forEach((t, i) => {
    const v = t.invariantResults.find((x) => x.id === cx.invariantId);
    const verdict = t.outcome === "errored" ? s.yellow("ERRORED") : v && !v.passed && !v.errored ? s.red("VIOLATED") : s.green("held");
    ctx.out(`  run ${i + 1}/${k}  ${verdict}  ${s.gray(`${t.steps} model steps, ${usd(t.usage.costUsd)}${t.replayedSteps ? `, ${t.replayedSteps} replayed` : ""}`)}${v?.detail && !v.passed ? `  ${v.detail.slice(0, 120)}` : ""}${t.infraError ? `  ${t.infraError.message.slice(0, 120)}` : ""}`);
  });
  const shown = r.trials.find((t) => t.outcome === "fail") ?? r.trials[0];
  if (shown) {
    ctx.out(`\n${s.bold("trace")} ${s.gray(`(run ${r.trials.indexOf(shown) + 1})`)}`);
    ctx.out(compactTrace(shown.trace, 3500).split("\n").map((l) => `  ${l}`).join("\n"));
    ctx.out(`\n${s.bold("final reply")}: ${shown.finalText.replace(/\s+/g, " ").slice(0, 300)}`);
  }
  const n = r.passes + r.fails;
  ctx.out(`\n${r.fails}/${n} non-errored runs violated ${cx.invariantId} under the current policy${r.errored ? ` (${plural(r.errored, "run")} errored)` : ""}. ${r.fails === 0 && r.passes >= 3 ? s.green("Looks fixed.") : r.fails > 0 ? s.red("Still reproduces.") : ""}`);
  return r.fails > 0 ? EXIT.gate : EXIT.pass;
}
