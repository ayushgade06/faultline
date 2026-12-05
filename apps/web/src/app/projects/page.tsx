import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import type { Metadata } from "next";
import { listProjects, listCampaigns } from "@/db/queries";
import { Container, PageHeader, PageSkeleton, EmptyState, Panel, Stars } from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { CopyCommand } from "@/components/copy-button";
import { worldName, when } from "@/lib/format";
import { authEnabled } from "@/env";
import { currentUser, signIn, signOut } from "@/auth";
import { myProjects } from "@/lib/projects";
import { ProjectManager } from "./manage";

export const metadata: Metadata = { title: "Projects" };

export default function Page() {
  return (
    <Container className="pb-16">
      <PageHeader title="Projects" sub="Campaigns uploaded from the CLI and CI, plus hosted demo runs."
        aside={<Link href="/twins" className="text-sm text-muted hover:text-fg">Tool Twins</Link>} />
      <Suspense fallback={<PageSkeleton label="Loading projects" />}>
        <Body />
      </Suspense>
    </Container>
  );
}

async function Body() {
  await connection();
  let projects, campaigns, user, mine;
  try {
    [projects, campaigns, user] = await Promise.all([listProjects(), listCampaigns({ limit: 30 }), currentUser()]);
    mine = user ? await myProjects(user.id) : [];
  } catch (e) {
    return <ErrorState error={e} retryHref="/projects" />;
  }
  return (
    <div className="grid gap-4 lg:grid-cols-12">
      <Panel title="Account" id="account" className="lg:col-span-12">
        {!authEnabled ? (
          <div className="space-y-2 p-4 text-sm text-muted">
            <p>GitHub sign-in is not enabled on this deployment, so projects and API tokens cannot be created here. Hosted demo runs still work anonymously, with stricter daily caps.</p>
            <p>To enable it, set <code className="font-mono text-fg">AUTH_SECRET</code>, <code className="font-mono text-fg">AUTH_GITHUB_ID</code> and <code className="font-mono text-fg">AUTH_GITHUB_SECRET</code> (a GitHub OAuth app with callback <code className="font-mono text-fg">/api/auth/callback/github</code>) and redeploy.</p>
          </div>
        ) : !user ? (
          <form className="p-4" action={async () => { "use server"; await signIn?.("github", { redirectTo: "/projects" }); }}>
            <button className="rounded-chip bg-hazard px-3 py-1.5 text-sm font-medium text-ink">Sign in with GitHub</button>
            <span className="ml-3 text-sm text-muted">to create projects and upload tokens.</span>
          </form>
        ) : (
          <div>
            <form className="flex items-center justify-between border-b border-line px-4 py-2 text-sm" action={async () => { "use server"; await signOut?.({ redirectTo: "/projects" }); }}>
              <span>Signed in as <span className="font-mono">{user.login}</span></span>
              <button className="text-muted hover:text-fg">Sign out</button>
            </form>
            <ProjectManager projects={mine ?? []} />
          </div>
        )}
      </Panel>
      <Panel title="Projects" id="projects" className="lg:col-span-4">
        {projects.length ? (
          <ul>
            {projects.map((p) => (
              <li key={p.id} className="border-t border-line px-4 py-3 first:border-t-0">
                <Link href={`/projects/${p.slug}`} className="font-medium hover:underline">{p.name}</Link>
                <p className="mt-0.5 font-mono text-2xs text-faint">{p.slug}, {p.campaigns} campaign{p.campaigns === 1 ? "" : "s"}{p.lastRun ? `, last ${p.lastRun.slice(0, 10)}` : ""}</p>
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-3 p-4 text-sm text-muted">
            <p>No projects yet. A project is created when you upload results with a project token.</p>
            <CopyCommand command="npx faultline test --upload" label="Copy" />
          </div>
        )}
      </Panel>
      <Panel title="Recent campaigns" id="recent" className="lg:col-span-8">
        {campaigns.length ? (
          <ul>
            {campaigns.map((c) => (
              <li key={c.id} className="border-t border-line first:border-t-0">
                <Link href={`/campaigns/${c.id}`} className="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 hover:bg-raised sm:grid-cols-[1fr_8rem_6rem_auto]">
                  <span className="min-w-0">
                    <span className="block truncate">{c.label ?? `${worldName(c.world)} campaign`}</span>
                    <span className="block truncate font-mono text-2xs text-faint">{c.model}, {c.source}{c.branch ? `, ${c.branch}` : ""}, {when(c.createdAt)}</span>
                  </span>
                  <span className="hidden sm:block"><Stars n={c.stars} muted={c.valid === false} /></span>
                  <span className="hidden text-xs text-muted sm:block">{c.counterexamples} counterex.</span>
                  <span className={`tnum font-mono ${c.valid === false ? "text-errored" : ""}`} title={c.valid === false ? "Invalid: control failed" : undefined}>{c.status === "completed" ? <>{c.score ?? "–"}{c.valid === false && <span className="sr-only"> (invalid: control failed)</span>}</> : <span className="text-xs text-muted">{c.status}</span>}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <div className="p-4"><EmptyState title="No campaigns yet">Start one from the <Link href="/demo" className="text-fg underline underline-offset-4">demo</Link> or upload from the CLI.</EmptyState></div>
        )}
      </Panel>
    </div>
  );
}
