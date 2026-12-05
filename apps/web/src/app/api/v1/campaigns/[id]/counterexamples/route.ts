import { connection } from "next/server";
import { CounterexampleBatchSchema } from "@faultline/engine";
import { apiError } from "@/lib/api";
import { upsertCounterexamples, type CxInput } from "@/db/writes";
import { authenticate, internal, isResponse, ownedCampaign, readBody } from "@/lib/ingest";

export async function POST(req: Request, ctx: RouteContext<"/api/v1/campaigns/[id]/counterexamples">) {
  await connection();
  try {
    const p = await authenticate(req);
    if (isResponse(p)) return p;
    const c = await ownedCampaign(p, (await ctx.params).id);
    if (!c) return apiError(404, "not_found", "campaign not found");
    const b = await readBody(req, CounterexampleBatchSchema);
    if (isResponse(b)) return b;
    const statuses = await upsertCounterexamples(c.id, p.projectId, b.data.items as CxInput[]);
    return Response.json({ upserted: b.data.items.length, statuses }, { headers: { "cache-control": "no-store" } });
  } catch (e) { return internal(e); }
}
