import { after, connection } from "next/server";
import { env } from "@/env";
import { currentUser } from "@/auth";
import { getFeaturedCampaign } from "@/db/queries";
import { createCampaign, hostedUsage, recordHostedRun } from "@/db/writes";
import { apiError } from "@/lib/api";
import { checkCaps, clientIp, hashIp, HostedRequestSchema, MAX_RUN_USD } from "@/lib/caps";
import { runHostedCampaign } from "@/lib/hosted";
import { getDb } from "@/db";

export const maxDuration = 300; // keep in sync with MAX_DURATION_S (must be a literal)

async function fallbackId() {
  try { return (await getFeaturedCampaign(env.FEATURED_CAMPAIGN_ID))?.campaign.id ?? null; } catch { return null; }
}

export async function POST(req: Request) {
  await connection();
  if (!env.DATABASE_URL) return apiError(503, "internal", "database is not configured");
  if (!env.ANTHROPIC_API_KEY) return apiError(501, "internal", "Hosted runs are not enabled on this deployment (no model key).");
  const parsed = HostedRequestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "invalid_request", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const body = parsed.data;

  try {
    getDb();
    const user = await currentUser();
    const ipHash = hashIp(clientIp(req), env.IP_HASH_SALT ?? env.AUTH_SECRET ?? "faultline-dev-salt");
    const usage = await hostedUsage(ipHash, user?.id ?? null);
    const denied = checkCaps({ loggedIn: Boolean(user), budgetUsd: env.HOSTED_DAILY_BUDGET_USD, ...usage });
    if (denied) {
      return Response.json({ error: { ...denied, fallbackCampaignId: await fallbackId() } }, { status: 429, headers: { "cache-control": "no-store" } });
    }
    const campaignId = await createCampaign({
      source: "hosted", world: body.world, model: body.model, status: "queued",
      config: { k: body.k, fuzzBudget: body.fuzzBudget, hosted: true },
      trialsTotal: null,
    });
    await recordHostedRun(ipHash, user?.id ?? null, campaignId);
    const left = Math.max(0, env.HOSTED_DAILY_BUDGET_USD - usage.spentUsd);
    after(() => runHostedCampaign(campaignId, body, Math.min(left, MAX_RUN_USD)));
    return Response.json({ campaignId, status: "queued" }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (e) {
    return apiError(500, "internal", e instanceof Error ? e.message : "failed to start campaign");
  }
}
