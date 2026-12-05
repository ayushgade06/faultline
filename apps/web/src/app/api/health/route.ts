import { connection } from "next/server";
import { env } from "@/env";
import { dbPing } from "@/db/queries";

export async function GET() {
  await connection();
  const db = env.DATABASE_URL ? await dbPing() : false;
  return Response.json(
    {
      ok: db,
      db,
      anthropic: Boolean(env.ANTHROPIC_API_KEY), // key configured, not a live call
      blob: false, // no blob storage: traces live in Postgres jsonb
      workflow: false, // hosted runner not wired on this deployment yet
      featuredCampaign: env.FEATURED_CAMPAIGN_ID ?? null,
      time: new Date().toISOString(),
    },
    { status: db ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
