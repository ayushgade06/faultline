import { beforeEach, describe, expect, it } from "vitest";
import {
  ANON_DAILY, USER_DAILY, bearer, checkCaps, hashIp, hashToken, HostedRequestSchema, newToken, rateLimit, resetRateLimits,
} from "./caps.ts";

describe("checkCaps", () => {
  const base = { loggedIn: false, countToday: 0, spentUsd: 0, budgetUsd: 5 };
  it("allows under every cap", () => expect(checkCaps(base)).toBeNull());
  it("anonymous: 2 per day", () => {
    expect(checkCaps({ ...base, countToday: ANON_DAILY - 1 })).toBeNull();
    expect(checkCaps({ ...base, countToday: ANON_DAILY })?.code).toBe("rate_limited");
  });
  it("logged in: 10 per day", () => {
    expect(checkCaps({ ...base, loggedIn: true, countToday: ANON_DAILY })).toBeNull();
    expect(checkCaps({ ...base, loggedIn: true, countToday: USER_DAILY })?.code).toBe("rate_limited");
  });
  it("global budget wins over per-user limits", () => {
    expect(checkCaps({ ...base, loggedIn: true, spentUsd: 5 })?.code).toBe("budget_exhausted");
    expect(checkCaps({ ...base, spentUsd: 4.99 })).toBeNull();
  });
});

describe("hashIp / tokens", () => {
  it("hashes ip with salt, never returns the ip", () => {
    const h = hashIp("1.2.3.4", "salt");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain("1.2.3.4");
    expect(hashIp("1.2.3.4", "other")).not.toBe(h);
  });
  it("token hash is sha-256 hex and deterministic; tokens are unique and prefixed", () => {
    const t = newToken();
    expect(t.startsWith("flt_")).toBe(true);
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(t)).not.toContain(t);
    expect(newToken()).not.toBe(t);
  });
  it("parses bearer headers", () => {
    const r = (v?: string) => new Request("http://x", v ? { headers: { authorization: v } } : {});
    expect(bearer(r("Bearer abc"))).toBe("abc");
    expect(bearer(r("bearer abc"))).toBe("abc");
    expect(bearer(r("Basic abc"))).toBeNull();
    expect(bearer(r())).toBeNull();
  });
});

describe("rateLimit", () => {
  beforeEach(resetRateLimits);
  it("allows `limit` hits per window then blocks, then recovers", () => {
    expect([1, 2, 3].map(() => rateLimit("k", 2, 1000, 0))).toEqual([true, true, false]);
    expect(rateLimit("other", 2, 1000, 0)).toBe(true);
    expect(rateLimit("k", 2, 1000, 1500)).toBe(true);
  });
});

describe("HostedRequestSchema", () => {
  it("defaults to haiku, k=2, budget 40", () => {
    expect(HostedRequestSchema.parse({ world: "refunddesk" })).toEqual({ world: "refunddesk", model: "claude-haiku-5-5", k: 2, fuzzBudget: 40 });
  });
  it("rejects opus, k>3, fuzzBudget>40, unknown worlds", () => {
    for (const bad of [{ model: "claude-opus-5-5" }, { k: 4 }, { fuzzBudget: 41 }, { world: "nope" }]) {
      expect(HostedRequestSchema.safeParse({ world: "refunddesk", ...bad }).success).toBe(false);
    }
  });
});
