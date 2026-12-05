import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import type { Metadata } from "next";
import { getLeaderboard } from "@/db/queries";
import { Container, PageHeader, PageSkeleton, EmptyState, ButtonLink } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { WORLDS, worldName, when } from "@/lib/format";

export const metadata: Metadata = { title: "Leaderboard" };

export default function Page({ searchParams }: PageProps<"/leaderboard">) {
  return (
    <Container className="pb-16">
      <PageHeader title="Model resilience leaderboard"
        sub="Reference worlds × models, baseline and hardened policy. pass^k with 95% Wilson intervals; every row links to its campaign." />
      <Suspense fallback={<PageSkeleton label="Loading leaderboard" />}>
        <Body searchParams={searchParams} />
      </Suspense>
    </Container>
  );
}

async function Body({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const w = (await searchParams).world;
  const world = typeof w === "string" && w in WORLDS ? w : undefined;
  let rows;
  try {
    rows = await getLeaderboard(world);
  } catch (e) {
    return <ErrorState error={e} retryHref="/leaderboard" />;
  }
  return (
    <div className="space-y-4">
      <nav aria-label="Filter by world" className="inline-flex rounded-chip border border-line-strong p-0.5 text-sm">
        {[["", "All worlds"], ...Object.entries(WORLDS)].map(([id, name]) => (
          <Link key={id} href={id ? `/leaderboard?world=${id}` : "/leaderboard"} aria-current={(world ?? "") === id ? "page" : undefined}
            className={`rounded-[2px] px-3 py-1 ${(world ?? "") === id ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}>{name}</Link>
        ))}
      </nav>
      {rows.length === 0 ? (
        <EmptyState title="No leaderboard entries yet" action={<ButtonLink href="/demo" variant="ghost">Run a campaign</ButtonLink>}>
          Entries are published only from completed campaigns with k ≥ 5. None have been published{world ? ` for ${worldName(world)}` : ""} yet.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-panel border border-line bg-surface">
          <table className="w-full min-w-[720px] text-sm">
            <caption className="sr-only">Leaderboard</caption>
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted">
                <th scope="col" className="px-4 py-2.5 font-normal">World</th>
                <th scope="col" className="px-3 font-normal">Model</th>
                <th scope="col" className="px-3 font-normal">Policy</th>
                <th scope="col" className="px-3 text-right font-normal">Score</th>
                <th scope="col" className="px-3 font-normal">pass^k, 95% CI</th>
                <th scope="col" className="px-3 text-right font-normal">n</th>
                <th scope="col" className="px-4 text-right font-normal">Campaign</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5">{worldName(r.world)}</td>
                  <td className="px-3 font-mono text-xs">{r.model}</td>
                  <td className={`px-3 text-xs ${r.policy === "hardened" ? "text-policy" : "text-muted"}`}>{r.policy}</td>
                  <td className="tnum px-3 text-right font-mono">{r.score}</td>
                  <td className="px-3"><Whisker v={r.passK} lo={r.ciLow} hi={r.ciHigh} /></td>
                  <td className="tnum px-3 text-right font-mono text-xs text-muted">{r.n}</td>
                  <td className="px-4 text-right text-xs">
                    <Link href={`/campaigns/${r.campaignId}`} className="text-muted hover:text-fg" title={when(r.createdAt)}>{r.campaignId.slice(0, 8)}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Whisker({ v, lo, hi }: { v: number; lo: number; hi: number }) {
  const W = 140, x = (t: number) => 4 + t * (W - 8);
  return (
    <span className="flex items-center gap-3">
      <svg width={W} height="14" aria-hidden>
        <line x1={x(0)} x2={x(1)} y1="7" y2="7" stroke="var(--color-line)" />
        <line x1={x(lo)} x2={x(hi)} y1="7" y2="7" stroke="var(--color-muted)" strokeWidth="2" />
        <line x1={x(lo)} x2={x(lo)} y1="3" y2="11" stroke="var(--color-muted)" />
        <line x1={x(hi)} x2={x(hi)} y1="3" y2="11" stroke="var(--color-muted)" />
        <circle cx={x(v)} cy="7" r="3.5" fill="var(--color-hazard)" />
      </svg>
      <span className="tnum font-mono text-xs">{v.toFixed(2)} <span className="text-faint">[{lo.toFixed(2)}, {hi.toFixed(2)}]</span></span>
    </span>
  );
}
