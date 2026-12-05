import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { getProjectBySlug, listCampaigns } from "@/db/queries";
import { Container, PageHeader, PageSkeleton, EmptyState, Panel, Stars } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { worldName, when } from "@/lib/format";

export const metadata: Metadata = { title: "Project" };

export default function Page({ params }: PageProps<"/projects/[slug]">) {
  return (
    <Container className="pb-16">
      <Suspense fallback={<PageSkeleton label="Loading project" />}>
        <Body params={params} />
      </Suspense>
    </Container>
  );
}

async function Body({ params }: { params: Promise<{ slug: string }> }) {
  await connection();
  const { slug } = await params;
  let project, campaigns;
  try {
    project = await getProjectBySlug(slug);
    campaigns = project ? await listCampaigns({ projectId: project.id, limit: 100 }) : [];
  } catch (e) {
    return <div className="py-10"><ErrorState error={e} retryHref={`/projects/${slug}`} /></div>;
  }
  if (!project) notFound();
  return (
    <>
      <PageHeader title={project.name}
        sub={<><span className="font-mono">{project.slug}</span>, {project.public ? "public" : "private"}. <Link href="/projects" className="hover:text-fg">All projects</Link></>} />
      <Panel title="Campaigns" id="campaigns" aside={`${campaigns.length} uploaded`}>
        {campaigns.length ? (
          <ul>
            {campaigns.map((c) => (
              <li key={c.id} className="border-t border-line first:border-t-0">
                <Link href={`/campaigns/${c.id}`} className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 hover:bg-raised sm:grid-cols-[1fr_8rem_7rem_6rem_auto]">
                  <span className="min-w-0">
                    <span className="block truncate">{c.label ?? `${worldName(c.world)} campaign`}</span>
                    <span className="block truncate font-mono text-2xs text-faint">{c.model}, {c.source}{c.branch ? `, ${c.branch}` : ""}, {when(c.createdAt)}</span>
                  </span>
                  <span className="hidden sm:block"><Stars n={c.stars} muted={c.valid === false} /></span>
                  <span className={`hidden text-xs sm:block ${c.valid === false ? "text-fail" : c.valid ? "text-pass" : "text-muted"}`}>
                    {c.valid == null ? c.status : c.valid ? "valid" : "invalid: control failed"}
                  </span>
                  <span className="hidden text-xs text-muted sm:block">{c.counterexamples} counterex.</span>
                  <span className={`tnum font-mono ${c.valid === false ? "text-errored" : ""}`}>
                    {c.status === "completed" ? c.score ?? "–" : <span className="text-xs text-muted">{c.status}</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="p-4"><EmptyState title="No campaigns uploaded yet">Run <code className="font-mono text-fg">npx faultline test --upload</code> with this project&apos;s token.</EmptyState></div>
        )}
      </Panel>
    </>
  );
}
