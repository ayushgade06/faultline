import { connection } from "next/server";
import { getCampaign } from "@/db/queries";
import { reapStale } from "@/db/writes";
import { apiError } from "@/lib/api";

export async function GET(_req: Request, ctx: RouteContext<"/api/campaigns/[id]">) {
  await connection();
  const { id } = await ctx.params;
  try {
    let data = await getCampaign(id);
    if (!data) return apiError(404, "not_found", "campaign not found");
    const { campaign: c, hardening: h } = data;
    if (await reapStale(c.id, c.createdAt, c.source, c.status, h)) data = (await getCampaign(id)) ?? data;
    return Response.json(data, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return apiError(500, "internal", e instanceof Error ? e.message : "query failed");
  }
}
