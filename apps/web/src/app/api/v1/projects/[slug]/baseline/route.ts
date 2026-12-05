import { connection } from "next/server";
import { apiError } from "@/lib/api";
import { latestOnBranch } from "@/db/baseline";
import { authenticate, internal, isResponse } from "@/lib/ingest";

export async function GET(req: Request, ctx: RouteContext<"/api/v1/projects/[slug]/baseline">) {
  await connection();
  try {
    const p = await authenticate(req);
    if (isResponse(p)) return p;
    const { slug } = await ctx.params;
    if (slug !== p.slug) return apiError(404, "not_found", "project not found");
    const branch = new URL(req.url).searchParams.get("branch") ?? "main";
    const b = await latestOnBranch(p.projectId, branch);
    if (!b) return apiError(404, "not_found", `no finished campaign on branch ${branch}`);
    return Response.json(b, { headers: { "cache-control": "no-store" } });
  } catch (e) { return internal(e); }
}
