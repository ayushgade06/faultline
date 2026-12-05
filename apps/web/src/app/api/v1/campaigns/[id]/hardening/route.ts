import { connection } from "next/server";
import { HardeningSchema, type Scorecard } from "@faultline/engine";
import type { CrumplePolicy } from "@faultline/crumple";
import { apiError } from "@/lib/api";
import { insertHardening } from "@/db/writes";
import { authenticate, internal, isResponse, ownedCampaign, readBody } from "@/lib/ingest";

export async function POST(req: Request, ctx: RouteContext<"/api/v1/campaigns/[id]/hardening">) {
  await connection();
  try {
    const p = await authenticate(req);
    if (isResponse(p)) return p;
    const c = await ownedCampaign(p, (await ctx.params).id);
    if (!c) return apiError(404, "not_found", "campaign not found");
    const b = await readBody(req, HardeningSchema);
    if (isResponse(b)) return b;
    const h = b.data;
    // CLI iterations carry the candidate's held-out score as `scoreB`; the accepted one (else the best) is the "after" number
    const scored = h.iterations.map((i) => ({ s: typeof i.scoreB === "number" ? i.scoreB : undefined, ok: (i.gate as { accepted?: boolean } | undefined)?.accepted === true }));
    const afterScoreB = scored.find((x) => x.ok)?.s ?? Math.max(...scored.map((x) => x.s ?? -1), -1);
    const hardeningId = await insertHardening(c.id, {
      verdict: h.verdict, iterations: h.iterations, baselineB: h.baselineB as Scorecard, policy: h.policy as CrumplePolicy | undefined,
      ...(afterScoreB >= 0 ? { afterScoreB } : {}),
    });
    return Response.json({ hardeningId }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (e) { return internal(e); }
}
