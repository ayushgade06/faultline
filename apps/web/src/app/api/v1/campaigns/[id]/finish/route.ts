import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { FinishSchema, type Scorecard } from "@faultline/engine";
import { getDb } from "@/db";
import { trials } from "@/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { finishCampaign } from "@/db/writes";
import { env } from "@/env";
import { baseComparison } from "@/db/baseline";
import { authenticate, internal, isResponse, ownedCampaign, readBody } from "@/lib/ingest";

// judgeCostUsd is optional and additive: older CLIs omit it and the dashboard then says "agent only".
const Body = FinishSchema.extend({ judgeCostUsd: z.number().nonnegative().optional() });

export async function POST(req: Request, ctx: RouteContext<"/api/v1/campaigns/[id]/finish">) {
  await connection();
  try {
    const p = await authenticate(req);
    if (isResponse(p)) return p;
    const c = await ownedCampaign(p, (await ctx.params).id);
    if (!c) return apiError(404, "not_found", "campaign not found");
    const b = await readBody(req, Body);
    if (isResponse(b)) return b;
    const [{ n } = { n: 0 }] = await getDb().select({ n: sql<number>`count(*)::int` }).from(trials).where(eq(trials.campaignId, c.id));
    await finishCampaign(c.id, { scorecard: b.data.scorecard as Scorecard, costUsd: b.data.costUsd, judgeCostUsd: b.data.judgeCostUsd, trialsTotal: n }, b.data.fuzzStats);
    const origin = env.PUBLIC_BASE_URL ?? new URL(req.url).origin;
    const cmp = await baseComparison(p.projectId, c.id, b.data.scorecard.score);
    return Response.json({ dashboardUrl: `${origin.replace(/\/$/, "")}/campaigns/${c.id}`, ...(cmp ? { baseComparison: cmp } : {}) }, { headers: { "cache-control": "no-store" } });
  } catch (e) { return internal(e); }
}
