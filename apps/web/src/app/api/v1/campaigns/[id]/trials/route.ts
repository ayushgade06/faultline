import { connection } from "next/server";
import { eq, and, sql } from "drizzle-orm";
import { TrialBatchSchema } from "@faultline/engine";
import { getDb } from "@/db";
import { trials } from "@/db/schema";
import { apiError } from "@/lib/api";
import { appendTrials, coverageTracker, type TrialLike } from "@/db/writes";
import { authenticate, internal, isResponse, ownedCampaign, readBody } from "@/lib/ingest";

export async function POST(req: Request, ctx: RouteContext<"/api/v1/campaigns/[id]/trials">) {
  await connection();
  try {
    const p = await authenticate(req);
    if (isResponse(p)) return p;
    const c = await ownedCampaign(p, (await ctx.params).id);
    if (!c) return apiError(404, "not_found", "campaign not found");
    const b = await readBody(req, TrialBatchSchema);
    if (isResponse(b)) return b;
    const items: TrialLike[] = b.data.trials.map((t) => ({
      id: t.trialId, kind: t.kind as TrialLike["kind"], scenarioId: t.scenarioId, seed: t.seed, schedule: t.schedule as TrialLike["schedule"],
      outcome: t.outcome, invariantResults: t.invariantResults as TrialLike["invariantResults"], trace: t.trace as unknown as TrialLike["trace"],
      finalText: t.finalText, steps: t.steps, replayedSteps: t.replayedSteps, usage: t.usage, durationMs: t.durationMs,
    }));
    // ponytail: cumulative fuzz coverage is only computed when this is the campaign's first fuzz batch; later batches store null
    // (the chart treats null as unknown). Persisting the seen-set per campaign would fix it.
    const [{ n } = { n: 0 }] = await getDb().select({ n: sql<number>`count(*)::int` }).from(trials).where(and(eq(trials.campaignId, c.id), eq(trials.kind, "fuzz")));
    const accepted = await appendTrials(c.id, items, n === 0 ? { coverage: coverageTracker() } : {});
    return Response.json({ accepted }, { headers: { "cache-control": "no-store" } });
  } catch (e) { return internal(e); }
}
