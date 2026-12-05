import { expect, test } from "vitest";
import { ReplayCache, canonicalizeModelRequest, requestHash } from "./replay.ts";

test("canonicalization ignores key order + metadata; normalizers strip timestamps", () => {
  const a = canonicalizeModelRequest({ model: "m", metadata: { u: 1 }, messages: [{ role: "user", content: "t=2026-01-01T10:00:00Z" }] }, [/\d{4}-\d\d-\d\dT[\d:]+Z/]);
  const b = canonicalizeModelRequest(JSON.stringify({ messages: [{ content: "t=2027-05-05T01:02:03Z", role: "user" }], metadata: { u: 2 }, model: "m" }), [/\d{4}-\d\d-\d\dT[\d:]+Z/]);
  expect(a).toBe(b);
  expect(requestHash(a)).toHaveLength(32);
});

test("JSONL round trip + counters", () => {
  const c = new ReplayCache();
  c.set("h1", { status: 200, headers: { a: "b" }, body: "x\ny", recordedAt: "now" });
  const d = ReplayCache.fromJSONL(c.toJSONL());
  expect(d.size).toBe(1);
  expect(d.get("h1")?.body).toBe("x\ny");
  d.get("nope");
  expect([d.hits, d.misses]).toEqual([1, 1]);
});
