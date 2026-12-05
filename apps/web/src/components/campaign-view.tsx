"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ShieldCheck, TriangleExclamationPoint, Wrench } from "lucide-react";
import type { CampaignDetail } from "@/db/queries";
import { ScoreDial, CategoryBars, SuiteGrid, FuzzChart, type SuiteCell } from "./charts";
import { Panel, Stars, Stat, StatusIcon, EmptyState } from "./ui";
import { describeFault, worldName, pct, usd, ms, when } from "@/lib/format";

const LIVE = new Set(["queued", "running"]);

export function CampaignView({ initial }: { initial: CampaignDetail }) {
  const [data, setData] = useState(initial);
  const [pollError, setPollError] = useState<string | null>(null);
  const { campaign: c, trials, counterexamples: cxs } = data;
  const live = LIVE.has(c.status);

  useEffect(() => {
    if (!live) return;
    let stop = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/campaigns/${c.id}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (!stop) { setData(await res.json()); setPollError(null); }
      } catch (e) {
        if (!stop) setPollError(e instanceof Error ? e.message : "network error");
      }
    };
    const t = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [live, c.id]);

  const sc = c.scorecard;
  const scoreByScenario = new Map(sc?.scenarios.map((s) => [s.scenarioId, s]) ?? []);
  const suiteRows = groupSuite(trials, scoreByScenario);
  const fuzz = trials.filter((t) => t.kind === "fuzz");
  const done = trials.length;
  const agentCost = sc?.costUsd ?? c.costUsd ?? 0;

  return (
    <div className="space-y-4 pb-16">
      <div className="flex flex-wrap items-end justify-between gap-4 pt-10">
        <div className="min-w-0">
          <p className="text-sm text-muted">
            {worldName(c.world)} <span className="text-faint">/</span> <span className="font-mono">{c.model}</span>
          </p>
          <h1 className="mt-1 text-xl font-semibold tracking-[-0.02em]">{c.label ?? `Campaign ${c.id.slice(0, 8)}`}</h1>
          <p className="mt-1.5 text-xs text-faint">
            Started {when(c.createdAt)}{c.finishedAt ? `, finished ${when(c.finishedAt)}` : ""}{c.gitSha ? `, commit ${c.gitSha.slice(0, 7)}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data.hardening || c.status === "completed" ? (
            <Link href={`/campaigns/${c.id}/harden`}
              className="inline-flex items-center gap-2 rounded-chip border border-line-strong px-3.5 py-2 text-sm hover:bg-raised">
              <Wrench size={15} aria-hidden /> {data.hardening ? "View hardening" : "Hardening"}
            </Link>
          ) : null}
        </div>
      </div>

      <StatusLine status={c.status} phase={c.phase} done={done} total={c.trialsTotal} error={c.error} pollError={pollError} />

      <div className="grid gap-4 lg:grid-cols-12">
        <Panel title="Resilience score" className="lg:col-span-4" id="score">
          <div className="flex items-center gap-5 p-4">
            <ScoreDial score={c.score} size={136} muted={c.valid === false} />
            <div className="space-y-2.5">
              <Stars n={c.stars} muted={c.valid === false} />
              {c.valid == null ? (
                <p className="text-xs text-muted">Validity is decided when the control scenario finishes.</p>
              ) : c.valid ? (
                <p className="flex items-center gap-1.5 text-xs text-pass"><ShieldCheck size={14} aria-hidden /> Valid: control passed</p>
              ) : (
                <>
                  <p className="flex items-center gap-1.5 text-sm font-medium text-fail"><TriangleExclamationPoint size={14} aria-hidden /> Invalid: control failed</p>
                  <p className="text-xs text-muted">The score is not meaningful until the no-fault control passes.</p>
                </>
              )}
              {sc && <p className="text-xs text-muted">pass^k on <span className="font-mono text-fg">{pct(sc.passK)}</span> of scenarios</p>}
            </div>
          </div>
        </Panel>
        <Panel title="Categories" className="lg:col-span-4" id="cats" aside="weighted 25/20/20/15/15/5">
          <div className="p-4">
            {c.categoryScores && Object.keys(c.categoryScores).length
              ? <CategoryBars categories={c.categoryScores} />
              : <p className="text-sm text-muted">Category scores appear once the standard suite is scored.</p>}
          </div>
        </Panel>
        <Panel title="Run" className="lg:col-span-4" id="run">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 p-4">
            <Stat label="Trials" value={`${done}${c.trialsTotal ? ` / ${c.trialsTotal}` : ""}`} hint={sc ? `${sc.errored} errored, excluded` : undefined} />
            <Stat label="Cost" value={usd(agentCost + (c.judgeCostUsd ?? 0))}
              hint={c.judgeCostUsd != null ? `agent ${usd(agentCost)} · judge/engineer ${usd(c.judgeCostUsd)}` : "agent only"} />
            <Stat label="Latency p50 / p95" value={sc ? `${ms(sc.latencyMs.p50)} / ${ms(sc.latencyMs.p95)}` : "–"} />
            <Stat label="Replay cache hits" value={pct(sc?.cacheHitRate ?? c.cacheHitRate)} />
          </dl>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        <Panel title="Standard suite" className="lg:col-span-7" id="suite" aside={suiteRows.length ? `${suiteRows.length} scenarios` : undefined}>
          {suiteRows.length
            ? <SuiteGrid rows={suiteRows} />
            : <div className="p-4"><p className="text-sm text-muted">{live ? "Suite trials will appear here as they finish." : "This campaign ran no standard-suite trials."}</p></div>}
        </Panel>
        <Panel title="Counterexamples" className="lg:col-span-5" id="cx" aside={cxs.length ? `${cxs.length} shrunk` : undefined}>
          {cxs.length ? (
            <ul>
              {cxs.map((x) => (
                <li key={x.id} className="border-t border-line first:border-t-0">
                  <Link href={`/counterexamples/${encodeURIComponent(x.id)}`} className="block px-4 py-3 hover:bg-raised">
                    <p className="flex items-center gap-2 text-sm">
                      <StatusIcon status="fail" />
                      <span className="font-mono">{x.invariantId}</span>
                    </p>
                    <p className="mt-1 text-sm text-muted">{x.story ?? x.minimalSchedule.map(describeFault).join(", then ")}</p>
                    <p className="mt-1 font-mono text-2xs text-faint">
                      {x.minimalSchedule.length} fault{x.minimalSchedule.length === 1 ? "" : "s"} (from {x.originalSize}), reproduces {Math.round(x.reproRate * (x.reproRuns ?? 3))}/{x.reproRuns ?? 3}, seed {x.seed}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="p-4">
              <EmptyState title={live ? "No counterexamples yet" : "No counterexamples"}>
                {live
                  ? "Violations are confirmed by replay and shrunk before they are listed here."
                  : <>The agent survived {fuzz.length} fuzz trials. That is not proof of absence; see <Link className="underline underline-offset-4" href="/methodology#limitations">Methodology</Link>.</>}
              </EmptyState>
            </div>
          )}
        </Panel>
      </div>

      <Panel title="Fuzz campaign" id="fuzz" aside={fuzz.length ? `${fuzz.length} trials` : undefined}>
        <div className="p-4">
          {fuzz.length
            ? <FuzzChart points={fuzz.map((t) => ({ coverage: t.coverage, violated: t.outcome === "fail" }))} />
            : <p className="text-sm text-muted">{live ? "The fuzz timeline starts after the standard suite." : "This campaign ran no fuzz trials."}</p>}
        </div>
      </Panel>
    </div>
  );
}

function StatusLine({ status, phase, done, total, error, pollError }: {
  status: string; phase: string | null; done: number; total: number | null; error: string | null; pollError: string | null;
}) {
  const live = LIVE.has(status);
  const frac = total ? Math.min(1, done / total) : null;
  return (
    <div className="rounded-panel border border-line bg-surface px-4 py-3">
      <div role="status" aria-live="polite" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {status === "completed" && <span className="flex items-center gap-1.5 text-pass"><StatusIcon status="pass" /> Completed</span>}
        {status === "failed" && <span className="flex items-center gap-1.5 text-fail"><StatusIcon status="fail" /> Campaign failed</span>}
        {live && (
          <span className="flex items-center gap-2">
            <span className="relative flex size-2.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-hazard opacity-60" /><span className="relative inline-flex size-2.5 rounded-full bg-hazard" /></span>
            {status === "queued" ? "Queued" : `Running${phase ? `: ${phase}` : ""}`}
          </span>
        )}
        <span className="tnum font-mono text-xs text-muted">{done}{total ? ` of ${total}` : ""} trials</span>
        {error && <span className="text-xs text-fail">{error}</span>}
        {pollError && <span className="text-xs text-fault">Live updates paused ({pollError}); retrying.</span>}
      </div>
      {live && frac != null && (
        <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-line" aria-hidden>
          <div className="h-full bg-hazard transition-[width] duration-500" style={{ width: `${frac * 100}%` }} />
        </div>
      )}
    </div>
  );
}

function groupSuite(trials: CampaignDetail["trials"], scores: Map<string, import("@faultline/engine").ScenarioScore>) {
  const rows = new Map<string, SuiteCell[]>();
  for (const t of trials) {
    if (t.kind !== "suite" && t.kind !== "control") continue;
    const id = t.scenarioId ?? "?";
    if (!rows.has(id)) rows.set(id, []);
    rows.get(id)!.push({ trialId: t.id, outcome: t.outcome, seed: t.seed });
  }
  for (const s of scores.keys()) if (!rows.has(s)) rows.set(s, []);
  return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([scenarioId, cells]) => {
    const s = scores.get(scenarioId);
    return { scenarioId, name: s?.name, category: s?.category, cells, score: s };
  });
}
