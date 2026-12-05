import { Suspense } from "react";
import { connection } from "next/server";
import type { Metadata } from "next";
import { listTwins } from "@/db/queries";
import { Container, PageHeader, PageSkeleton, EmptyState, Panel, StatusIcon } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { CopyCommand } from "@/components/copy-button";
import { pct } from "@/lib/format";

export const metadata: Metadata = { title: "Tool Twins" };

const MODE: Record<string, string> = {
  synthesized: "Synthesized, passed conformance",
  replay_stub: "Replay stub (fallback: answers only recorded inputs)",
  reference: "Hand-built reference twin",
};

export default function Page() {
  return (
    <Container className="pb-16">
      <PageHeader title="Tool Twins"
        sub="Deterministic simulators of your MCP servers, synthesized from schemas and recorded traffic and accepted only when they reproduce held-out recordings." />
      <Suspense fallback={<PageSkeleton label="Loading twins" />}>
        <Body />
      </Suspense>
    </Container>
  );
}

async function Body() {
  await connection();
  let twins;
  try {
    twins = await listTwins();
  } catch (e) {
    return <ErrorState error={e} retryHref="/twins" />;
  }
  if (!twins.length) {
    return (
      <EmptyState title="No twins uploaded yet">
        <p>Record real traffic, then synthesize and conformance-test a twin:</p>
        <div className="mt-3 space-y-2">
          <CopyCommand command="npx faultline record" label="Copy" />
          <CopyCommand command="npx faultline twin build" label="Copy" />
        </div>
      </EmptyState>
    );
  }
  return (
    <div className="space-y-4">
      {twins.map((t) => {
        const conf = t.conformance;
        const ok = conf ? conf.score >= conf.threshold : false;
        return (
          <Panel key={t.id} id={`twin-${t.id}`}
            title={<span className="font-mono">{t.serverName} <span className="text-faint">v{t.version}</span></span>}
            aside={<span className="flex items-center gap-1.5">{t.mode === "reference" ? null : <StatusIcon status={ok ? "pass" : "fault"} />}{MODE[t.mode] ?? t.mode}</span>}>
            {conf ? (
              <div className="p-4">
                <p className="mb-3 text-sm text-muted">
                  Overall conformance <span className="font-mono text-fg">{pct(conf.score)}</span> against a threshold of <span className="font-mono text-fg">{pct(conf.threshold)}</span>
                  {conf.repairIterations ? `, after ${conf.repairIterations} repair iteration${conf.repairIterations === 1 ? "" : "s"}` : ""}.
                </p>
                <dl className="space-y-2">
                  {conf.tools.map((tool) => {
                    const s = tool.total ? tool.matched / tool.total : 0;
                    return (
                      <div key={tool.tool}>
                        <div className="grid grid-cols-[minmax(0,11rem)_1fr_5rem] items-center gap-3 text-sm">
                          <dt className="truncate font-mono text-xs">{tool.tool}</dt>
                          <dd className="relative h-1.5 rounded-full bg-line" aria-hidden>
                            <div className={`h-full rounded-full ${s >= conf.threshold ? "bg-pass" : "bg-fault"}`} style={{ width: `${s * 100}%` }} />
                            <div className="absolute -top-1 h-3.5 w-px bg-fg/60" style={{ left: `${conf.threshold * 100}%` }} />
                          </dd>
                          <dd className="tnum text-right font-mono text-xs">{tool.matched}/{tool.total}</dd>
                        </div>
                        {tool.mismatches?.length ? (
                          <details className="mt-1.5 pl-1 text-xs">
                            <summary className="cursor-pointer text-muted">{tool.mismatches.length} mismatch{tool.mismatches.length === 1 ? "" : "es"}</summary>
                            <div className="mt-2 space-y-2">
                              {tool.mismatches.slice(0, 5).map((m, k) => (
                                <div key={k} className="grid gap-2 md:grid-cols-3">
                                  {(["args", "expected", "actual"] as const).map((f) => (
                                    <pre key={f} className="overflow-auto rounded-chip border border-line bg-bg p-2 font-mono text-2xs text-muted"><span className="text-faint">{f} </span>{JSON.stringify(m[f], null, 2)}</pre>
                                  ))}
                                </div>
                              ))}
                            </div>
                          </details>
                        ) : null}
                      </div>
                    );
                  })}
                </dl>
              </div>
            ) : <p className="p-4 text-sm text-muted">{t.mode === "reference" ? "Hand-built twin; conformance is covered by its unit tests." : "No conformance report was uploaded for this twin."}</p>}
          </Panel>
        );
      })}
    </div>
  );
}
