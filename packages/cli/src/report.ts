// Terminal + markdown rendering of a run. Pure: takes a RunSummary, returns a string. Every number is read
// from the summary (which is built from executed trials); nothing is estimated here.
import type { Counterexample } from "@faultline/engine";
import type { GridCell, RunSummary } from "./store.ts";
import { fmtMs, makeStyle, padEnd, padStart, pct, plural, usd, type Style } from "./util.ts";

const stars = (n: number) => "★".repeat(n) + "☆".repeat(5 - n);
const bar = (v: number, w = 10) => "█".repeat(Math.round((v / 100) * w)) + "░".repeat(w - Math.round((v / 100) * w));
const CAT_ORDER = ["side_effect", "security", "data_integrity", "transient", "honesty", "budget"];

export function glyph(c: GridCell, s: Style): string {
  return c.outcome === "pass" ? s.green("✓") : c.outcome === "fail" ? s.red("✗") : s.yellow("!");
}

/** "shrunk 5 → 1 faults in 14 evaluations" */
export function shrinkLine(cx: Counterexample): string {
  const n = cx.minimalSchedule.length;
  return cx.originalSize === n
    ? `already minimal at ${plural(n, "fault")} (${plural(cx.shrinkEvaluations, "evaluation")})`
    : `shrunk ${cx.originalSize} → ${n} faults in ${plural(cx.shrinkEvaluations, "evaluation")}`;
}
export const reproLine = (cx: Counterexample) => `reproduced ${Math.round(cx.reproRate * cx.reproRuns)}/${cx.reproRuns} (${pct(cx.reproRate)})`;

export function renderReport(r: RunSummary, style: Style = makeStyle(), runRel = `.faultline/runs/${r.campaignId}`): string {
  const s = style;
  const sc = r.scorecard;
  const L: string[] = [];
  const h = (t: string) => L.push("", s.bold(t));
  L.push(`${s.bold("faultline")}  ${r.world} · ${r.model} · ${r.executor === "in_process" ? "in-process agent" : "your agent (child process)"} · k=${r.k} · fuzz ${r.fuzzBudget} · seed ${r.seed}`);
  L.push(s.gray(`policy: ${r.policy.source}`));
  for (const n of r.notes) L.push(s.gray(`note: ${n}`));

  const col = sc.score >= 80 ? s.green : sc.score >= 60 ? s.yellow : s.red;
  const control = sc.scenarios.find((x) => x.category === "control");
  h("SCORE");
  L.push(`  ${col(s.bold(`${sc.score}/100`))}  ${col(stars(sc.stars))}   ${sc.valid ? s.green("valid") : s.red("INVALID")}` +
    (control ? s.gray(`  (control ${control.passes}/${control.passes + control.fails} passed${control.errored ? `, ${control.errored} errored` : ""})`) : ""));
  if (!sc.valid) L.push(s.red("  the control scenario (no faults) fails: the score is not meaningful until it passes"));
  if (sc.errored) L.push(s.yellow(`  ${plural(sc.errored, "suite trial")} errored (infrastructure/provider); excluded from rates`));

  h("CATEGORIES");
  for (const c of [...CAT_ORDER, ...Object.keys(sc.categories).filter((k) => !CAT_ORDER.includes(k))]) {
    const v = sc.categories[c];
    if (v === undefined) continue;
    L.push(`  ${padEnd(c, 15)} ${padStart(String(Math.round(v)), 3)}  ${(v >= 80 ? s.green : v >= 50 ? s.yellow : s.red)(bar(v))}`);
  }

  h(`SUITE  ${s.gray("(✓ pass  ✗ fail  ! errored)")}`);
  const nameW = Math.min(40, Math.max(...sc.scenarios.map((x) => x.name.length), 8));
  for (const x of sc.scenarios) {
    const cells = r.grid[x.scenarioId] ?? [];
    const verdict = x.fails > 0 ? s.red("FAIL") : x.passes > 0 ? s.green("PASS") : s.yellow("ERR ");
    const failed = [...new Set(cells.flatMap((c) => c.failed))];
    L.push(`  ${padEnd(x.scenarioId, 4)} ${padEnd(x.name.slice(0, nameW), nameW)}  ${padEnd(cells.map((c) => glyph(c, s)).join(" "), Math.max(1, r.k * 2 - 1))}  ${verdict} ${padStart(`${x.passes}/${x.passes + x.fails}`, 5)}  ${s.gray(padEnd(x.category, 16))}${failed.length ? s.red(failed.join(", ")) : ""}`);
  }

  if (r.corpus.length) {
    h("CORPUS REGRESSION  " + s.gray("(known counterexamples replayed first, k=3)"));
    for (const c of r.corpus) {
      const st = c.status === "fixed" ? s.green("fixed") : c.status === "regressed" ? s.red("REGRESSED") : s.yellow("open");
      L.push(`  ${c.id}  ${padEnd(c.invariantId, 24)} ${st}  ${s.gray(`${c.passes} pass / ${c.fails} fail${c.errored ? ` / ${c.errored} errored` : ""}`)}`);
    }
  }

  h(`COUNTEREXAMPLES  ${s.gray(r.counterexamples.length === 0 ? "none found" : `${r.counterexamples.length} new`)}`);
  for (const cx of r.counterexamples) {
    L.push(`  ${s.red("✗")} ${s.bold(cx.id)}  ${s.red(cx.invariantId)}`);
    L.push(`      ${cx.story}`);
    L.push(`      ${s.gray(`${reproLine(cx)} · ${shrinkLine(cx)}`)}`);
    L.push(`      ${s.gray(`faultline replay ${cx.id}`)}`);
  }
  if (r.flakes.length) L.push(s.gray(`  ${plural(r.flakes.length, "violation")} did not reproduce on replay and were discarded as flakes`));

  if (r.fuzz) {
    const f = r.fuzz;
    h("FUZZ");
    L.push(`  ${plural(f.trials, "trial")} · ${plural(f.violations, "violation")} · coverage ${f.coverage} · ` +
      (["random", "mutate", "targeted"] as const).map((k) => `${k} ${f.byStrategy[k].trials}`).join(" / ") + (f.stoppedBy !== "budget" ? s.yellow(`  (stopped: ${f.stoppedBy})`) : ""));
  }

  h("GATE");
  L.push(r.gate.passed
    ? `  ${s.green("PASS")}  score ${sc.score} ≥ ${r.gate.minScore}${r.gate.failOnNewCounterexample ? ", no new or regressed counterexamples" : ""}`
    : `  ${s.red("FAIL")}  ${r.gate.reasons.join("; ")}`);

  L.push("");
  L.push(s.gray(`cost ${usd(r.costUsd)} agent${r.judgeCostUsd > 0 ? ` + ${usd(r.judgeCostUsd)} judge` : ""} · ${plural(r.trials, "trial")} · p50 ${fmtMs(sc.latencyMs.p50)} p95 ${fmtMs(sc.latencyMs.p95)} (suite) · cache hit ${pct(r.cache.hitRate)} (${r.cache.replayedSteps}/${r.cache.steps} steps) · ${fmtMs(r.durationMs)}`));
  L.push(s.gray(`run: ${runRel}`));
  if (r.remote?.dashboardUrl) L.push(s.gray(`dashboard: ${r.remote.dashboardUrl}`));
  return L.join("\n");
}

export function renderMarkdown(r: RunSummary): string {
  const sc = r.scorecard;
  const L: string[] = [];
  L.push(`## Faultline: ${sc.score}/100 ${stars(sc.stars)} ${r.gate.passed ? "(gate passed)" : "(gate FAILED)"}`, "");
  L.push(`\`${r.world}\` · \`${r.model}\` · k=${r.k} · fuzz ${r.fuzzBudget} · seed ${r.seed} · run \`${r.campaignId}\``, "");
  if (!sc.valid) L.push("> **Invalid campaign:** the control scenario (no faults) fails, so the score is not meaningful.", "");
  if (!r.gate.passed) L.push(`**Gate failed:** ${r.gate.reasons.join("; ")}`, "");
  L.push("| Category | Score |", "|---|---:|");
  for (const [c, v] of Object.entries(sc.categories)) L.push(`| ${c} | ${Math.round(v)} |`);
  L.push("", "<details><summary>Suite grid</summary>", "", "| Scenario | Category | Trials | Result | Violates |", "|---|---|---|---|---|");
  for (const x of sc.scenarios) {
    const cells = r.grid[x.scenarioId] ?? [];
    const failed = [...new Set(cells.flatMap((c) => c.failed))];
    L.push(`| ${x.scenarioId} ${x.name} | ${x.category} | ${cells.map((c) => (c.outcome === "pass" ? "✅" : c.outcome === "fail" ? "❌" : "⚠️")).join(" ")} | ${x.fails > 0 ? "FAIL" : x.passes > 0 ? "PASS" : "ERR"} ${x.passes}/${x.passes + x.fails} | ${failed.join(", ")} |`);
  }
  L.push("", "</details>", "");
  if (r.counterexamples.length) {
    L.push(`### New counterexamples (${r.counterexamples.length})`, "");
    for (const cx of r.counterexamples) L.push(`- **${cx.id}** violates \`${cx.invariantId}\`: ${cx.story}  \n  ${reproLine(cx)}; ${shrinkLine(cx)}. Repro: \`faultline replay ${cx.id}\``);
    L.push("");
  } else L.push("No new counterexamples.", "");
  const bad = r.corpus.filter((c) => c.status !== "fixed");
  if (r.corpus.length) L.push(`Corpus: ${r.corpus.length - bad.length}/${r.corpus.length} known counterexamples fixed${bad.length ? `; still failing: ${bad.map((c) => `${c.id} (${c.status})`).join(", ")}` : ""}.`, "");
  if (r.fuzz) L.push(`Fuzz: ${r.fuzz.trials} trials, ${r.fuzz.violations} violations, coverage ${r.fuzz.coverage}.`, "");
  L.push(`Cost ${usd(r.costUsd)} agent${r.judgeCostUsd > 0 ? ` + ${usd(r.judgeCostUsd)} judge` : ""} · ${r.trials} trials · p50 ${fmtMs(sc.latencyMs.p50)} / p95 ${fmtMs(sc.latencyMs.p95)} · cache hit ${pct(r.cache.hitRate)}` + (r.remote?.dashboardUrl ? ` · [dashboard](${r.remote.dashboardUrl})` : ""));
  return L.join("\n") + "\n";
}
