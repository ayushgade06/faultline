import { connection } from "next/server";
import { CreateCampaignSchema } from "@faultline/engine";
import { createCampaign } from "@/db/writes";
import { authenticate, internal, isResponse, readBody } from "@/lib/ingest";

export async function POST(req: Request) {
  await connection();
  try {
    const p = await authenticate(req);
    if (isResponse(p)) return p;
    const b = await readBody(req, CreateCampaignSchema);
    if (isResponse(b)) return b;
    const c = b.data;
    const campaignId = await createCampaign({
      projectId: p.projectId, source: c.source, world: c.world, model: c.model, gitSha: c.gitSha, branch: c.branch, prNumber: c.prNumber, config: c.config,
    });
    return Response.json({ campaignId }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (e) { return internal(e); }
}
