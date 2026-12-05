import { connection } from "next/server";
import { z } from "zod";
import { apiError } from "@/lib/api";
import { createProject, requireUser } from "@/lib/projects";
import { isResponse } from "@/lib/ingest";

const Body = z.object({ name: z.string().trim().min(1).max(80), public: z.boolean().default(false) });

export async function POST(req: Request) {
  await connection();
  const u = await requireUser();
  if (isResponse(u)) return u;
  const b = Body.safeParse(await req.json().catch(() => null));
  if (!b.success) return apiError(400, "invalid_request", "name is required (1-80 chars)");
  const p = await createProject(u.id, b.data.name, b.data.public);
  return Response.json({ id: p.id, slug: p.slug, name: p.name, public: p.public }, { status: 201 });
}
