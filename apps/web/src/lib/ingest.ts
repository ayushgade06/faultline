// Shared plumbing for /api/v1/*: bearer-token auth (SHA-256 hashes only), rate limits, size-limited JSON bodies.
import { and, eq } from "drizzle-orm";
import { MAX_REQUEST_BYTES } from "@faultline/engine";
import type { z } from "zod";
import { getDb } from "../db/index";
import { apiTokens, campaigns, projects } from "../db/schema";
import { isUuid } from "../db/queries";
import { apiError } from "./api";
import { bearer, clientIp, hashToken, rateLimit } from "./caps";

export interface Principal { projectId: string; slug: string; tokenId: string }

const PER_IP = 300; // requests / minute
const PER_TOKEN = 120;

/** Returns the project the token belongs to, or the error Response to send. */
export async function authenticate(req: Request): Promise<Principal | Response> {
  if (!rateLimit(`ip:${clientIp(req)}`, PER_IP, 60_000)) return apiError(429, "rate_limited", "too many requests from this address");
  const token = bearer(req);
  if (!token) return apiError(401, "unauthorized", "missing Authorization: Bearer <project token>");
  const db = getDb();
  const [row] = await db.select({ tokenId: apiTokens.id, projectId: projects.id, slug: projects.slug })
    .from(apiTokens).innerJoin(projects, eq(apiTokens.projectId, projects.id)).where(eq(apiTokens.tokenHash, hashToken(token))).limit(1);
  if (!row) return apiError(401, "unauthorized", "invalid or revoked token");
  if (!rateLimit(`tok:${row.tokenId}`, PER_TOKEN, 60_000)) return apiError(429, "rate_limited", "too many requests for this token");
  await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.tokenId));
  return { projectId: row.projectId, slug: row.slug, tokenId: row.tokenId };
}

/** Read and validate a JSON body: 413 above MAX_REQUEST_BYTES, 400 on malformed or schema-invalid input. */
export async function readBody<T extends z.ZodType>(req: Request, schema: T): Promise<{ data: z.infer<T> } | Response> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_REQUEST_BYTES) return apiError(413, "payload_too_large", `body exceeds ${MAX_REQUEST_BYTES} bytes`);
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_REQUEST_BYTES) return apiError(413, "payload_too_large", `body exceeds ${MAX_REQUEST_BYTES} bytes`);
  let json: unknown;
  try { json = JSON.parse(text); } catch { return apiError(400, "invalid_request", "body is not valid JSON"); }
  const r = schema.safeParse(json);
  if (!r.success) return apiError(400, "invalid_request", r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`).join("; "));
  return { data: r.data };
}

/** The campaign if it belongs to the principal's project; otherwise a 404 (never reveals other projects' ids). */
export async function ownedCampaign(p: Principal, id: string) {
  if (!isUuid(id)) return null;
  const [c] = await getDb().select().from(campaigns).where(and(eq(campaigns.id, id), eq(campaigns.projectId, p.projectId))).limit(1);
  return c ?? null;
}

export const isResponse = (v: unknown): v is Response => v instanceof Response;

export function internal(e: unknown) {
  console.error("[api/v1]", e);
  return apiError(500, "internal", e instanceof Error ? e.message : "internal error");
}
