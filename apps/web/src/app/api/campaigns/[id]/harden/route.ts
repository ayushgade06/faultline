import { after, connection } from "next/server";
import { BASELINE_POLICY } from "@faultline/crumple";
import { env } from "@/env";
import { getCampaign, isUuid } from "@/db/queries";
import { createHardening, hostedUsage } from "@/db/writes";
import { apiError } from "@/lib/api";
import { checkCaps, clientIp, hashIp } from "@/lib/caps";
import { runHostedHardening } from "@/lib/hosted";
import { currentUser } from "@/auth";

export const maxDuration = 300; // keep in sync with MAX_DURATION_S (must be a literal)

/** Start hardening for a finished hosted campaign. One hardening per campaign; a second call returns the existing one. */
export async function POST(req: Request, ctx: RouteContext<"/api/campaigns/[id]/harden">) {
  await connection();
  const { id } = await ctx.params;
  if (!isUuid(id)) return apiError(404, "not_found", "campaign not found");
  if (!env.DATABASE_URL) return apiError(503, "internal", "database is not configured");
  if (!env.ANTHROPIC_API_KEY) return apiError(501, "internal", "Hardening runs are not enabled on this deployment (no model key).");
  try {
    const data = await getCampaign(id);
    if (!data) return apiError(404, "not_found", "campaign not found");
    const c = data.campaign;
    if (c.source !== "hosted") return apiError(400, "invalid_request", "Only hosted campaigns can be hardened from the web. Use `faultline harden --upload` for CLI runs.");
    if (c.status !== "completed") return apiError(400, "invalid_request", "The campaign has not completed yet.");
    if (data.hardening && data.hardening.status !== "failed") return Response.json({ hardeningId: data.hardening.id, status: data.hardening.status }, { status: 200 });
    if (!data.counterexamples.some((x) => x.status !== "fixed") && !c.scorecard?.scenarios.some((s) => s.category !== "control" && s.passRate < 1)) {
      return apiError(400, "invalid_request", "Nothing to harden: no counterexamples and no failing scenarios.");
    }
    const user = await currentUser();
    const ipHash = hashIp(clientIp(req), env.IP_HASH_SALT ?? env.AUTH_SECRET ?? "faultline-dev-salt");
    const usage = await hostedUsage(ipHash, user?.id ?? null);
    // hardening has no per-visitor count (one per campaign); only the shared daily budget applies
    const denied = checkCaps({ loggedIn: true, countToday: 0, budgetUsd: env.HOSTED_DAILY_BUDGET_USD, spentUsd: usage.spentUsd });
    if (denied) return apiError(429, denied.code, denied.message);
    const hardeningId = await createHardening(id, BASELINE_POLICY);
    after(() => runHostedHardening(id, hardeningId));
    return Response.json({ hardeningId, status: "running" }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (e) {
    return apiError(500, "internal", e instanceof Error ? e.message : "failed to start hardening");
  }
}
