import Link from "next/link";
import { Zap } from "lucide-react";
import type { CounterexampleDetail } from "@/db/queries";
import { Panel, StatusBadge, Mono } from "@/components/ui";
import { CopyCommand } from "@/components/copy-button";
import { TracePlayer } from "@/components/trace-player";
import { StateDiff } from "@/components/state-diff";
import { describeFault, engineCxId, worldName, when } from "@/lib/format";
import { divergenceIndex } from "@/lib/trace";

export function CounterexampleView({ data }: { data: CounterexampleDetail }) {
  const { counterexample: cx, campaign, trial, control } = data;
  const events = cx.trace ?? [];
  const divergeAt = divergenceIndex(events, control?.trace);
  const runs = cx.reproRuns ?? 3;
  const hits = Math.round(cx.reproRate * runs);
  const verdicts = [...(trial?.invariantResults ?? [])].sort((a, b) => Number(a.passed) - Number(b.passed));

  return (
    <div className="space-y-4 pb-16">
      <div className="pt-10">
        <p className="text-sm text-muted">
          <Link href={`/campaigns/${campaign.id}`} className="hover:text-fg">{campaign.label ?? `${worldName(cx.world ?? campaign.world)} campaign`}</Link>
          <span className="text-faint"> / </span>counterexample
        </p>
        <h1 className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xl font-semibold tracking-[-0.02em]">
          <span>Violates</span> <span className="font-mono text-fail">{cx.invariantId}</span>
        </h1>
        <p className="mt-1.5 text-xs text-faint">
          Seed {cx.seed}, model <span className="font-mono">{campaign.model}</span>, first seen {when(cx.createdAt)}, status {cx.status}
        </p>
      </div>

      {/* the schedule as a story */}
      <section aria-labelledby="story-h" className="rounded-panel border border-line bg-surface p-5">
        <h2 id="story-h" className="sr-only">Minimal failing schedule</h2>
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-3">
          {cx.minimalSchedule.map((ev, k) => (
            <li key={k} className="flex items-center gap-2">
              {k > 0 && <span className="text-faint" aria-hidden>then</span>}
              <span className="inline-flex items-center gap-2 rounded-chip border border-fault/40 bg-fault/10 px-2.5 py-1.5 text-sm">
                <Zap size={14} className="text-fault" aria-hidden />
                {describeFault(ev)}
              </span>
            </li>
          ))}
          <li className="flex items-center gap-2">
            <span className="text-faint" aria-hidden>leads to</span>
            <span className="inline-flex items-center gap-2 rounded-chip border border-fail/40 bg-fail/10 px-2.5 py-1.5 text-sm text-fail">
              <StatusBadge status="fail">{cx.invariantId}</StatusBadge>
            </span>
          </li>
        </ol>
        {cx.story && <p className="mt-4 max-w-[75ch] text-base">{cx.story}</p>}
        <dl className="mt-5 flex flex-wrap gap-x-8 gap-y-3 border-t border-line pt-4 text-sm">
          <div><dt className="text-xs text-muted">Shrunk</dt><dd className="tnum font-mono">{cx.originalSize} → {cx.minimalSchedule.length} faults</dd></div>
          <div><dt className="text-xs text-muted">Reproduces</dt><dd className="tnum font-mono">{hits}/{runs} replays</dd></div>
          {cx.shrinkEvaluations != null && <div><dt className="text-xs text-muted">Shrink evaluations</dt><dd className="tnum font-mono">{cx.shrinkEvaluations}</dd></div>}
          {trial?.steps != null && <div><dt className="text-xs text-muted">Replayed steps</dt><dd className="tnum font-mono">{trial.replayedSteps ?? 0}/{trial.steps}</dd></div>}
        </dl>
      </section>

      <Panel title="Trace" id="trace" aside={control ? "divergence vs control, same seed" : undefined}>
        <TracePlayer events={events} divergeAt={divergeAt}
          controlNote={control ? "This run never diverged from the control run's behaviour." : `No passing control trial with seed ${cx.seed} in this campaign, so no divergence marker.`} />
      </Panel>

      <div className="grid gap-4 lg:grid-cols-12">
        <Panel title="World state after the run" id="state" className="lg:col-span-8">
          <StateDiff before={trial?.initialState} after={trial?.finalState} />
        </Panel>
        <Panel title="Invariant verdicts" id="verdicts" className="lg:col-span-4">
          {verdicts.length ? (
            <ul>
              {verdicts.map((v) => (
                <li key={v.id} className="border-t border-line px-4 py-2.5 first:border-t-0">
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate font-mono text-xs">{v.id}</span>
                    <StatusBadge status={v.errored ? "errored" : v.passed ? "pass" : "fail"} />
                  </div>
                  {v.detail && <p className="mt-1 text-xs text-muted">{v.detail}</p>}
                </li>
              ))}
            </ul>
          ) : <p className="p-4 text-sm text-muted">Invariant results were not persisted for the confirming trial.</p>}
        </Panel>
      </div>

      <Panel title="Reproduce locally" id="repro">
        <div className="space-y-2 p-4">
          <CopyCommand command={`npx faultline replay ${engineCxId(cx.fingerprint)}`} />
          <p className="text-xs text-muted">
            Replays the minimal schedule with the recorded model responses up to the first unseen request. Fingerprint <Mono>{cx.fingerprint.slice(0, 16)}</Mono>
          </p>
        </div>
      </Panel>
    </div>
  );
}
