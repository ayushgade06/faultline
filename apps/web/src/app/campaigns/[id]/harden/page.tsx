import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Download, ShieldCheck, ShieldX } from "lucide-react";
import { getCampaign, getHardening } from "@/db/queries";
import { Container, Panel, PageSkeleton, StatusIcon, EmptyState } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { StartHardening } from "./start";
import { lineDiff } from "@/lib/diff";
import { worldName } from "@/lib/format";
import type { HardeningIteration, Patch, VerificationCell } from "@/lib/contracts";

export const metadata: Metadata = { title: "Hardening" };

export default function Page({ params }: PageProps<"/campaigns/[id]/harden">) {
  return (
    <Container>
      <Suspense fallback={<PageSkeleton label="Loading hardening" />}>
        <Body params={params} />
      </Suspense>
    </Container>
  );
}

async function Body({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  let campaign, h;
  try {
    [campaign, h] = await Promise.all([getCampaign(id), getHardening(id)]);
  } catch (e) {
    return <div className="py-10"><ErrorState error={e} retryHref={`/campaigns/${id}/harden`} /></div>;
  }
  if (!campaign) notFound();
  const c = campaign.campaign;
  const openCx = campaign.counterexamples.filter((x) => x.status === "open").length;

  const header = (
    <div className="pt-10">
      <p className="text-sm text-muted">
        <Link href={`/campaigns/${c.id}`} className="hover:text-fg">{c.label ?? `${worldName(c.world)} campaign`}</Link>
        <span className="text-faint"> / </span>hardening
      </p>
      <h1 className="mt-1 text-xl font-semibold tracking-[-0.02em]">Harden the agent, then prove it</h1>
      <p className="mt-1.5 max-w-[70ch] text-sm text-muted">
        Patches are accepted only if they fix the counterexamples, raise the held-out score by at least 5 points, drop no
        scenario by more than a third and keep the control passing.
      </p>
    </div>
  );

  if (!h) {
    return (
      <div className="space-y-4 pb-16">
        {header}
        <EmptyState title="No hardening run for this campaign"
          action={c.status === "completed" ? <StartHardening campaignId={c.id} disabled={openCx === 0} /> : undefined}>
          {c.status !== "completed"
            ? "Hardening starts after the campaign finishes."
            : openCx === 0
              ? "There are no open counterexamples to fix, so there is nothing to harden against."
              : `The Engineer will diagnose ${openCx} open counterexample${openCx === 1 ? "" : "s"} and propose policy patches and prompt clauses.`}
        </EmptyState>
      </div>
    );
  }

  const iters = h.iterations ?? [];
  const last = iters[iters.length - 1];
  const accepted = h.verdict === "accepted";

  return (
    <div className="space-y-4 pb-16">
      {header}

      {h.status === "running" && (
        <p role="status" aria-live="polite" className="rounded-panel border border-line bg-surface px-4 py-3 text-sm">
          Hardening is running: iteration {iters.length || 1} of up to 3. Reload to see progress.
        </p>
      )}
      {h.status === "failed" && (
        <div role="alert" className="rounded-panel border border-fail/40 bg-fail/5 px-4 py-3 text-sm text-fail">
          Hardening failed{h.error ? `: ${h.error}` : "."}
        </div>
      )}

      {h.verdict && (
        <section aria-label="Verdict"
          className={`flex flex-wrap items-center gap-x-6 gap-y-2 rounded-panel border px-5 py-4 ${accepted ? "border-pass/40 bg-pass/5" : "border-fail/40 bg-fail/5"}`}>
          <p className={`flex items-center gap-2 text-lg font-semibold ${accepted ? "text-pass" : "text-fail"}`}>
            {accepted ? <ShieldCheck size={20} aria-hidden /> : <ShieldX size={20} aria-hidden />}
            {accepted ? "Accepted" : "Rejected"}
          </p>
          {h.before && h.after && (
            <p className="tnum font-mono text-sm">held-out score {h.before.scoreB} → {h.after.scoreB}</p>
          )}
          {h.after?.counterexamplesTotal != null && (
            <p className="tnum font-mono text-sm">{h.after.counterexamplesFixed ?? 0}/{h.after.counterexamplesTotal} counterexamples fixed</p>
          )}
          {h.after?.regressions != null && <p className="tnum font-mono text-sm">{h.after.regressions} regressions</p>}
          {h.after?.controlPassed != null && <p className="text-sm">control {h.after.controlPassed ? "passes" : "fails"}</p>}
          {!accepted && last?.reasons?.length ? <p className="w-full text-sm text-muted">{last.reasons.join(" ")}</p> : null}
        </section>
      )}

      {[...iters].reverse().map((it, idx) => (
        <Iteration key={it.n} it={it} latest={idx === 0} />
      ))}

      <Panel title="Policy diff" id="policy" aside="crumple.policy.json">
        {h.basePolicy && h.candidatePolicy ? (
          <PolicyDiff before={h.basePolicy} after={h.candidatePolicy} />
        ) : <p className="p-4 text-sm text-muted">No candidate policy was produced.</p>}
      </Panel>

      <div className="flex flex-wrap gap-2">
        {([["policy", "Policy JSON"], ["md", "Report (Markdown)"], ["report", "Report (JSON)"]] as const).map(([f, label]) => (
          <a key={f} href={`/api/campaigns/${c.id}/export?format=${f}`}
            className="inline-flex items-center gap-2 rounded-chip border border-line-strong px-3.5 py-2 text-sm hover:bg-raised">
            <Download size={15} aria-hidden /> {label}
          </a>
        ))}
        {!accepted && <p className="self-center text-xs text-faint">The policy export is the rejected candidate; it is labelled as such.</p>}
      </div>
    </div>
  );
}

function Iteration({ it, latest }: { it: HardeningIteration; latest: boolean }) {
  const body = (
    <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-12">
      <div className="min-w-0 space-y-4 lg:col-span-5">
        <div>
          <h3 className="mb-2 text-xs text-muted">Diagnosis</h3>
          <ul className="space-y-3">
            {it.diagnosis.map((d, k) => (
              <li key={k} className="text-sm">
                <span className="font-mono text-xs text-faint">{d.counterexampleId ?? d.scenarioId}</span>
                <p className="mt-0.5">{d.rootCause}</p>
                {d.evidence && <p className="mt-0.5 font-mono text-2xs text-faint">evidence: trial {d.evidence.trialId.slice(0, 12)}, seq {d.evidence.seq}</p>}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="min-w-0 space-y-3 lg:col-span-7">
        <h3 className="text-xs text-muted">Patches</h3>
        {it.patches.map((p, k) => <PatchCard key={k} p={p} />)}
        {it.dropped?.map((d, k) => (
          <div key={`d${k}`} className="rounded-panel border border-dashed border-line-strong p-3 text-sm text-muted">
            Dropped {d.patch.kind === "policy" ? <span className="font-mono">{d.patch.path}</span> : "prompt clause"}: {d.reason}
          </div>
        ))}
      </div>
      {it.verification && (
        <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-3 lg:col-span-12">
          <Grid title="Counterexample corpus" cells={it.verification.corpus} />
          <Grid title="Held-out seeds (set B)" cells={it.verification.heldOut} />
          <Grid title="Control" cells={it.verification.control} />
        </div>
      )}
    </div>
  );
  const title = `Iteration ${it.n}${it.verdict ? `: ${it.verdict}` : ""}`;
  if (latest) return <Panel title={title} id={`iter-${it.n}`}>{body}</Panel>;
  return (
    <details className="rounded-panel border border-line bg-surface">
      <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium">{title}</summary>
      <div className="border-t border-line">{body}</div>
    </details>
  );
}

function PatchCard({ p }: { p: Patch }) {
  return (
    <article className="rounded-panel border border-line bg-bg p-3">
      {p.kind === "policy" ? (
        <p className="font-mono text-xs">
          <span className="text-policy">{p.path}</span>
          {"previous" in p && p.previous !== undefined && <><span className="text-faint"> : </span><span className="text-fail line-through">{JSON.stringify(p.previous)}</span></>}
          <span className="text-faint"> → </span><span className="text-pass">{JSON.stringify(p.value)}</span>
        </p>
      ) : (
        <p className="border-l-2 border-policy pl-3 text-sm">{p.text}</p>
      )}
      <p className="mt-2 text-sm text-muted">{p.rationale}</p>
      {p.addresses.length > 0 && <p className="mt-1.5 font-mono text-2xs text-faint">addresses {p.addresses.join(", ")}</p>}
    </article>
  );
}

function Grid({ title, cells }: { title: string; cells: VerificationCell[] }) {
  return (
    <section className="rounded-panel border border-line">
      <h4 className="border-b border-line px-3 py-2 text-xs text-muted">{title}</h4>
      {cells.length === 0 ? <p className="p-3 text-xs text-faint">Not run.</p> : (
        <ul className="divide-y divide-line">
          {cells.map((c) => {
            const ok = c.runs > 0 && c.passes / c.runs >= 2 / 3;
            return (
              <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs">
                <span className="truncate font-mono" title={c.label ?? c.id}>{c.label ?? c.id}</span>
                <span className="flex shrink-0 items-center gap-2 font-mono">
                  {c.baselineRuns != null && <span className="text-faint">{c.baselinePasses}/{c.baselineRuns} →</span>}
                  <span>{c.passes}/{c.runs}</span>
                  <StatusIcon status={ok ? "pass" : "fail"} />
                  <span className="sr-only">{ok ? "passes" : "fails"}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function PolicyDiff({ before, after }: { before: unknown; after: unknown }) {
  const lines = lineDiff(JSON.stringify(before, null, 2), JSON.stringify(after, null, 2));
  // collapse long unchanged runs to 2 lines of context
  const keep = lines.map((l, i) => l.op !== " " || lines.slice(Math.max(0, i - 2), i + 3).some((x) => x.op !== " "));
  const out: (typeof lines[number] | null)[] = [];
  lines.forEach((l, i) => { if (keep[i]) out.push(l); else if (out[out.length - 1] !== null) out.push(null); });
  if (!lines.some((l) => l.op !== " ")) return <p className="p-4 text-sm text-muted">The candidate policy is identical to the base policy.</p>;
  return (
    <pre className="overflow-x-auto py-2 font-mono text-xs leading-relaxed">
      {out.map((l, i) => l === null
        ? <div key={i} className="px-4 text-faint">…</div>
        : <div key={i} className={`px-4 ${l.op === "+" ? "bg-pass/10 text-pass" : l.op === "-" ? "bg-fail/10 text-fail" : "text-muted"}`}>
            <span aria-hidden className="mr-3 select-none">{l.op}</span>
            <span className="sr-only">{l.op === "+" ? "added: " : l.op === "-" ? "removed: " : ""}</span>{l.text}
          </div>)}
    </pre>
  );
}
