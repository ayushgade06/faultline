import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { Zap, ArrowRight } from "lucide-react";
import { getFeaturedCampaign } from "@/db/queries";
import { env } from "@/env";
import { Container, ButtonLink, Skeleton, StatusBadge, Stars } from "@/components/ui";
import { CopyCommand } from "@/components/copy-button";
import { ArchitectureDiagram } from "@/components/architecture";
import { describeFault, worldName, when } from "@/lib/format";

const STEPS = [
  { name: "Intercept", body: "A local proxy sits between your agent, the Claude API and its MCP tools.", eg: "ANTHROPIC_BASE_URL=<proxy>" },
  { name: "Fuzz", body: "Thousands of fault schedules run against invariants you declare over world state.", eg: "npx faultline test" },
  { name: "Shrink", body: "Every violation is replayed and cut down to the smallest schedule that still breaks.", eg: "npx faultline replay <id>" },
  { name: "Harden & enforce", body: "Policy patches must fix the failures and pass held-out ones before they ship to the gateway.", eg: "npx faultline harden" },
];

export default function Home() {
  return (
    <>
      <Container className="grid gap-10 pb-16 pt-16 lg:grid-cols-12 lg:pt-24">
        <div className="min-w-0 lg:col-span-6">
          <h1 className="max-w-[14ch] text-[2.5rem] font-semibold leading-[1.02] tracking-[-0.04em] sm:text-display">
            Find the smallest failure that breaks your agent.
          </h1>
          <p className="mt-6 max-w-[52ch] text-base text-muted">
            Faultline is property-based chaos testing for AI agents. It injects real production faults, checks invariants
            you declare, shrinks every violation to a minimal deterministic reproduction, then proves the fix on failures
            it never saw.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <ButtonLink href="/demo">Crash-test a reference agent</ButtonLink>
            <ButtonLink href="/methodology" variant="ghost">How it works</ButtonLink>
          </div>
          <div className="mt-10 max-w-md">
            <p className="mb-2 text-xs text-muted">Or run it on your own agent</p>
            <CopyCommand command="npx faultline init && npx faultline test" label="Copy" />
          </div>
        </div>
        <div className="min-w-0 lg:col-span-6">
          <Suspense fallback={<FeaturedSkeleton />}>
            <Featured />
          </Suspense>
        </div>
      </Container>

      <section aria-labelledby="loop-h" className="border-y border-line bg-surface">
        <Container className="py-12">
          <h2 id="loop-h" className="text-lg font-semibold tracking-[-0.01em]">One loop, from fault to fix</h2>
          <ol className="mt-8 grid gap-8 md:grid-cols-4 md:gap-0">
            {STEPS.map((s, i) => (
              <li key={s.name} className="relative md:pr-8">
                <div className="flex items-center gap-3">
                  <span className="tnum flex size-7 shrink-0 items-center justify-center rounded-full border border-line-strong font-mono text-xs">{i + 1}</span>
                  <span className="hidden h-px flex-1 bg-line-strong md:block" aria-hidden />
                </div>
                <h3 className="mt-4 font-medium">{s.name}</h3>
                <p className="mt-1.5 text-sm text-muted">{s.body}</p>
                <p className="mt-3 break-words font-mono text-xs text-faint">{s.eg}</p>
              </li>
            ))}
          </ol>
        </Container>
      </section>

      <Container className="grid gap-10 py-16 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-4">
          <h2 className="text-lg font-semibold tracking-[-0.01em]">The proxy that breaks it is the proxy that protects it</h2>
          <p className="mt-3 max-w-[48ch] text-sm text-muted">
            In testing, Faultline injects 429s, timeouts, commit-then-error, schema drift and prompt injection. In production,
            the same proxy runs the policy that survived the held-out gate: retries that honour Retry-After, idempotency keys,
            circuit breakers, injection fences and loop breakers.
          </p>
          <Link href="/docs" className="mt-5 inline-flex items-center gap-1.5 text-sm hover:underline">Read the docs <ArrowRight size={14} aria-hidden /></Link>
        </div>
        <div className="min-w-0 lg:col-span-8">
          <ArchitectureDiagram />
        </div>
      </Container>
    </>
  );
}

function FeaturedSkeleton() {
  return (
    <div role="status" className="space-y-4 rounded-panel border border-line bg-surface p-6">
      <span className="sr-only">Loading featured counterexample</span>
      <Skeleton className="h-4 w-48" />
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-7 w-3/4" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

async function Featured() {
  await connection();
  let data;
  try {
    data = await getFeaturedCampaign(env.FEATURED_CAMPAIGN_ID);
  } catch {
    data = undefined;
  }
  if (!data) {
    return (
      <div className="rounded-panel border border-dashed border-line-strong p-6">
        <p className="font-medium">No featured campaign yet</p>
        <p className="mt-2 max-w-[56ch] text-sm text-muted">
          {data === undefined
            ? "The results database is unreachable right now, so there is nothing real to show here."
            : "This card shows a counterexample from a real, persisted campaign, and none has been published yet. Run one against a reference agent and watch it happen."}
        </p>
        <div className="mt-5"><ButtonLink href="/demo" variant="ghost">Start a campaign</ButtonLink></div>
        <p className="mt-6 border-t border-line pt-4 text-sm text-muted">
          The before and after verdict from hardening appears here too, once a featured campaign has been hardened.
        </p>
      </div>
    );
  }
  const { campaign: c, counterexample: cx, hardening: h } = data;
  return (
    <div className="space-y-3">
      <article className="rounded-panel border border-line bg-surface">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3 text-xs text-muted">
          <span>{worldName(c.world)}, <span className="font-mono">{c.model}</span>{c.valid === false && <span className="text-fail"> · Invalid: control failed</span>}</span>
          <Link href={`/campaigns/${c.id}`} className="hover:text-fg">recorded {when(c.finishedAt ?? c.createdAt)}</Link>
        </header>
        {cx ? (
          <div className="p-5">
            <StatusBadge status="fail">Violates <span className="font-mono">{cx.invariantId}</span></StatusBadge>
            <ol className="mt-4 space-y-2">
              {cx.minimalSchedule.map((ev, k) => (
                <li key={k} className="flex items-start gap-2.5 text-lg leading-snug">
                  <Zap size={18} className="mt-1 shrink-0 text-fault" aria-hidden />
                  <span>{describeFault(ev)}</span>
                </li>
              ))}
            </ol>
            {cx.story && <p className="mt-4 text-sm text-muted">{cx.story}</p>}
            <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 border-t border-line pt-4">
              <div><dt className="text-xs text-muted">Shrunk from</dt><dd className="tnum font-mono">{cx.originalSize} faults</dd></div>
              <div><dt className="text-xs text-muted">Reproduces</dt><dd className="tnum font-mono">{Math.round(cx.reproRate * (cx.reproRuns ?? 3))}/{cx.reproRuns ?? 3}</dd></div>
              <div><dt className="text-xs text-muted">Seed</dt><dd className="tnum font-mono">{cx.seed}</dd></div>
            </dl>
            <Link href={`/counterexamples/${encodeURIComponent(cx.id)}`} className="mt-5 inline-flex items-center gap-1.5 text-sm text-hazard hover:underline">
              Step through the trace <ArrowRight size={14} aria-hidden />
            </Link>
          </div>
        ) : (
          <div className="p-5 text-sm text-muted">
            This campaign found no counterexamples.{" "}
            <Link href={`/campaigns/${c.id}`} className="text-fg underline underline-offset-4">See the campaign</Link>
          </div>
        )}
      </article>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-line bg-surface px-5 py-3.5 text-sm">
        {h?.before && h?.after ? (
          <>
            <span className={h.verdict === "accepted" ? "text-pass" : "text-fail"}>
              Hardening {h.verdict ?? "pending"}
            </span>
            <span className="tnum font-mono">held-out score {h.before.scoreB} → {h.after.scoreB}</span>
            <Link href={`/campaigns/${c.id}/harden`} className="text-muted hover:text-fg">Verdict details</Link>
          </>
        ) : (
          <>
            <span className="flex items-center gap-3"><span className={`tnum font-mono ${c.valid === false ? "text-errored" : ""}`}>{c.score ?? "–"}</span><Stars n={c.stars} muted={c.valid === false} />{c.valid === false && <span className="text-xs text-fail">Invalid: control failed</span>}</span>
            <span className="text-muted">No hardening run on this campaign yet</span>
            <Link href={`/campaigns/${c.id}`} className="text-muted hover:text-fg">Campaign</Link>
          </>
        )}
      </div>
    </div>
  );
}
