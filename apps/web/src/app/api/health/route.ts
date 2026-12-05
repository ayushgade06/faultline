import { connection } from "next/server";
import { env, authEnabled } from "@/env";
import { dbPing } from "@/db/queries";
import { hostedUsage } from "@/db/writes";

export async function GET() {
  await connection();
  const db = env.DATABASE_URL ? await dbPing() : false;
  const hostedEnabled = db && Boolean(env.ANTHROPIC_API_KEY);
  let budgetRemainingUsd: number | null = null;
  if (db) {
    try { budgetRemainingUsd = Math.max(0, env.HOSTED_DAILY_BUDGET_USD - (await hostedUsage("", null)).spentUsd); } catch { /* reported as null */ }
  }
  return Response.json(
    {
      ok: db,
      db,
      anthropic: Boolean(env.ANTHROPIC_API_KEY), // key configured, not a live call
      blob: false, // no blob storage: traces live in Postgres jsonb
      // hosted campaigns run in-process via after() with the DB as progress source; there is no Workflow engine (see PROGRESS.md)
      runner: "after",
      workflow: false,
      hostedEnabled,
      budgetRemainingUsd,
      auth: authEnabled,
      featuredCampaign: env.FEATURED_CAMPAIGN_ID ?? null,
      time: new Date().toISOString(),
    },
    { status: db ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
