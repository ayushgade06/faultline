import { connection } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { createToken, ownedProject, requireUser } from "@/lib/projects";
import { isResponse } from "@/lib/ingest";

const Body = z.object({ label: z.string().trim().min(1).max(60).default("default") });

/** Returns the plaintext token exactly once. */
export async function POST(req: Request, ctx: RouteContext<"/api/projects/[slug]/tokens">) {
  await connection();
  const u = await requireUser();
  if (isResponse(u)) return u;
  const p = await ownedProject((await ctx.params).slug, u.id);
  if (!p) return apiError(404, "not_found", "project not found");
  const b = Body.safeParse(await req.json().catch(() => ({})));
  if (!b.success) return apiError(400, "invalid_request", "label must be 1-60 chars");
  const t = await createToken(p.id, b.data.label);
  return Response.json({ id: t.id, token: t.token, label: b.data.label }, { status: 201, headers: { "cache-control": "no-store" } });
}
