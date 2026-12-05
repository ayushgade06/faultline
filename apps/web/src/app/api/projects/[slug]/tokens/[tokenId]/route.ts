import { connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { apiTokens } from "@/db/schema";
import { isUuid } from "@/db/queries";
import { apiError } from "@/lib/api";
import { ownedProject, requireUser } from "@/lib/projects";
import { isResponse } from "@/lib/ingest";

export async function DELETE(_req: Request, ctx: RouteContext<"/api/projects/[slug]/tokens/[tokenId]">) {
  await connection();
  const u = await requireUser();
  if (isResponse(u)) return u;
  const { slug, tokenId } = await ctx.params;
  const p = await ownedProject(slug, u.id);
  if (!p || !isUuid(tokenId)) return apiError(404, "not_found", "token not found");
  const gone = await getDb().delete(apiTokens).where(and(eq(apiTokens.id, tokenId), eq(apiTokens.projectId, p.id))).returning({ id: apiTokens.id });
  return gone.length ? new Response(null, { status: 204 }) : apiError(404, "not_found", "token not found");
}
