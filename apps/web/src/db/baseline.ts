// Base-branch lookups for the ingestion API (PR comparison and `GET /projects/:slug/baseline`).
import { and, desc, eq, ne } from "drizzle-orm";
import { getDb } from "./index";
import { campaigns, counterexamples } from "./schema";

const BASE_BRANCHES = ["main", "master"];

export async function latestOnBranch(projectId: string, branch: string, excludeId?: string) {
  const db = getDb();
  const [c] = await db.select().from(campaigns)
    .where(and(eq(campaigns.projectId, projectId), eq(campaigns.branch, branch), eq(campaigns.status, "completed"), excludeId ? ne(campaigns.id, excludeId) : undefined))
    .orderBy(desc(campaigns.finishedAt)).limit(1);
  if (!c) return null;
  const cxs = await db.select({ id: counterexamples.id, fingerprint: counterexamples.fingerprint, invariantId: counterexamples.invariantId, status: counterexamples.status })
    .from(counterexamples).where(eq(counterexamples.campaignId, c.id));
  return {
    campaignId: c.id, branch, gitSha: c.gitSha, score: c.score, stars: c.stars, valid: c.valid, categories: c.categoryScores,
    finishedAt: c.finishedAt?.toISOString() ?? null, counterexamples: cxs,
  };
}

/** Compare a just-finished campaign with the latest finished campaign on the project's base branch (main, else master). */
export async function baseComparison(projectId: string, campaignId: string, score: number) {
  let base = null;
  for (const b of BASE_BRANCHES) { base = await latestOnBranch(projectId, b, campaignId); if (base) break; }
  if (!base) return null;
  // counterexamples are unique per (project, fingerprint): rows pointing at this campaign are the ones it found first
  const mine = await getDb().select({ invariantId: counterexamples.invariantId }).from(counterexamples).where(eq(counterexamples.campaignId, campaignId));
  return {
    baseCampaignId: base.campaignId, baseBranch: base.branch, baseScore: base.score, score,
    delta: base.score == null ? null : score - base.score,
    newCounterexamples: mine.map((c) => c.invariantId),
  };
}
