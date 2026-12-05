// Session-authenticated project management (owner only). Tokens are shown once; only their SHA-256 hash is stored.
import { and, eq, inArray } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { getDb } from "@/db";
import { apiTokens, projects } from "@/db/schema";
import { currentUser, type CurrentUser } from "@/auth";
import { apiError } from "./api";
import { hashToken, newToken } from "./caps";

export const slugify = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";

export async function requireUser(): Promise<CurrentUser | Response> {
  const u = await currentUser();
  return u ?? apiError(401, "unauthorized", "sign in with GitHub first");
}

/** The project if `user` owns it; null otherwise (callers answer 404 so ids of others' projects never leak). */
export async function ownedProject(slug: string, userId: string) {
  const [p] = await getDb().select().from(projects).where(and(eq(projects.slug, slug), eq(projects.ownerId, userId))).limit(1);
  return p ?? null;
}

export async function createProject(userId: string, name: string, isPublic: boolean) {
  const slug = `${slugify(name)}-${randomBytes(2).toString("hex")}`;
  const [p] = await getDb().insert(projects).values({ ownerId: userId, name, slug, public: isPublic }).returning();
  return p!;
}

export async function createToken(projectId: string, label: string) {
  const token = newToken();
  const [row] = await getDb().insert(apiTokens).values({ projectId, label, tokenHash: hashToken(token) }).returning({ id: apiTokens.id });
  return { id: row!.id, token };
}

export async function myProjects(userId: string) {
  const db = getDb();
  const ps = await db.select().from(projects).where(eq(projects.ownerId, userId));
  const toks = ps.length
    ? await db.select({ id: apiTokens.id, projectId: apiTokens.projectId, label: apiTokens.label, lastUsedAt: apiTokens.lastUsedAt, createdAt: apiTokens.createdAt }).from(apiTokens).where(inArray(apiTokens.projectId, ps.map((p) => p.id)))
    : [];
  return ps.map((p) => ({
    slug: p.slug, name: p.name, public: p.public,
    tokens: toks.filter((t) => t.projectId === p.id).map((t) => ({ id: t.id, label: t.label, lastUsedAt: t.lastUsedAt?.toISOString() ?? null })),
  }));
}
