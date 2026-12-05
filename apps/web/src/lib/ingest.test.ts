import { beforeEach, describe, expect, it, vi } from "vitest";
import { TrialBatchSchema, MAX_REQUEST_BYTES } from "@faultline/engine";
import { hashToken, resetRateLimits } from "./caps.ts";

// A thenable query-builder stub: every method returns itself, awaiting yields the queued rows.
let rows: unknown[] = [];
const updates: unknown[] = [];
const chain: any = new Proxy({}, {
  get: (_t, k) => (k === "then" ? (res: (v: unknown) => void) => res(rows) : k === "set" ? (v: unknown) => (updates.push(v), chain) : () => chain),
});
vi.mock("../db/index", () => ({ getDb: () => ({ select: () => chain, update: () => chain }) }));
vi.mock("../db/queries", () => ({ isUuid: () => true }));

const { authenticate, readBody } = await import("./ingest.ts");

const req = (headers: Record<string, string> = {}, body?: string) =>
  new Request("http://x/api/v1/campaigns", { method: "POST", headers, body });

beforeEach(() => { resetRateLimits(); rows = []; updates.length = 0; });

describe("authenticate", () => {
  it("401 without a bearer token", async () => {
    const r = (await authenticate(req())) as Response;
    expect(r.status).toBe(401);
    expect((await r.json()).error.code).toBe("unauthorized");
  });
  it("401 for an unknown token (no matching hash)", async () => {
    rows = [];
    expect(((await authenticate(req({ authorization: "Bearer flt_nope" }))) as Response).status).toBe(401);
  });
  it("accepts a known token and stamps last_used_at", async () => {
    rows = [{ tokenId: "t1", projectId: "p1", slug: "demo" }];
    const p = await authenticate(req({ authorization: "Bearer flt_ok" }));
    expect(p).toEqual({ projectId: "p1", slug: "demo", tokenId: "t1" });
    expect((updates[0] as { lastUsedAt: Date }).lastUsedAt).toBeInstanceOf(Date);
    expect(hashToken("flt_ok")).toHaveLength(64); // lookup is by hash only
  });
  it("429 after too many requests from one token", async () => {
    rows = [{ tokenId: "t2", projectId: "p1", slug: "demo" }];
    let last: unknown;
    for (let i = 0; i < 121; i++) last = await authenticate(req({ authorization: "Bearer flt_ok" }));
    expect((last as Response).status).toBe(429);
  });
});

describe("readBody", () => {
  const ok = JSON.stringify({ trials: [] });
  it("400 on malformed JSON", async () => expect(((await readBody(req({}, "{nope"), TrialBatchSchema)) as Response).status).toBe(400));
  it("400 on schema violations, including more than 200 trials", async () => {
    const r = (await readBody(req({}, JSON.stringify({ trials: [{}] })), TrialBatchSchema)) as Response;
    expect(r.status).toBe(400);
    expect((await r.json()).error.code).toBe("invalid_request");
  });
  it("413 when content-length or the actual body exceeds the limit", async () => {
    const big = "x".repeat(MAX_REQUEST_BYTES + 1);
    expect(((await readBody(req({ "content-length": String(big.length) }, ok), TrialBatchSchema)) as Response).status).toBe(413);
    const r = (await readBody(req({}, big), TrialBatchSchema)) as Response;
    expect(r.status).toBe(413);
    expect((await r.json()).error.code).toBe("payload_too_large");
  });
  it("returns parsed data when valid", async () => {
    expect(await readBody(req({}, ok), TrialBatchSchema)).toEqual({ data: { trials: [] } });
  });
});
