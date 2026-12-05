import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CounterexampleBatchSchema, CreateCampaignSchema, FinishSchema, MAX_REQUEST_BYTES, TrialBatchSchema, type Counterexample, type Scorecard } from "@faultline/engine";
import { chunkTrials, clientFromEnv, IngestClient, toTrialUpload, uploadRun } from "./upload.ts";
import type { RunSummary, TrialRecord } from "./store.ts";

const scorecard: Scorecard = {
  score: 70, stars: 3, valid: true, categories: { side_effect: 50 }, scenarios: [{ scenarioId: "S00", name: "Control", category: "control", k: 1, passes: 1, fails: 0, errored: 0, passRate: 1, passK: true, ciLow: 0.2, ciHigh: 1 }],
  passK: 1, trials: 1, errored: 0, costUsd: 0.01, latencyMs: { p50: 10, p95: 20 }, cacheHitRate: 0,
};
const cx: Counterexample = {
  id: "cx-abc", fingerprint: "abc", world: "refunddesk", invariantId: "one-refund-per-order", seed: 11, minimalSchedule: [{ target: "issue_refund", nth: 1, fault: "commit_then_error" }],
  originalSchedule: [{ target: "issue_refund", nth: 1, fault: "commit_then_error" }], originalSize: 1, reproRate: 1, reproRuns: 3, shrinkEvaluations: 4, status: "open", trialId: "t1", story: "x", firstSeen: "2026-01-01T00:00:00Z",
};
const trial = (i: number, kb = 1): TrialRecord => ({
  input: { trialId: `t${i}`, kind: "suite", scenarioId: "S00", seed: 11, schedule: [], policy: {} as never },
  task: { id: "a", prompt: "p", facts: {} }, trace: Array.from({ length: Math.max(1, kb) }, (_, j) => ({ seq: j, t: j, type: "final", text: "x".repeat(1000) }) as never),
  initialState: {}, finalState: {}, finalText: "done", usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.001 }, steps: 1, replayedSteps: 0, durationMs: 5,
  outcome: "pass", invariantResults: [{ id: "i", passed: true }], phase: "suite",
});
const summary = { world: "refunddesk", model: "claude-haiku-5-5", scorecard, counterexamples: [cx], costUsd: 0.01, fuzz: undefined } as unknown as RunSummary;

let server: ReturnType<typeof createServer>;
let url: string;
const log: { path: string; auth?: string; bytes: number; body: any }[] = [];
let failNext = 0;
let reject401 = false;
beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const send = (s: number, b: unknown) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(b)); };
      if (reject401 || req.headers.authorization !== "Bearer tok") return send(401, { error: { code: "unauthorized", message: "bad token" } });
      if (failNext > 0) { failNext--; return send(503, { error: { code: "internal", message: "try later" } }); }
      if (raw.length > MAX_REQUEST_BYTES) return send(413, { error: { code: "payload_too_large", message: "too big" } });
      const body = JSON.parse(raw.toString());
      log.push({ path: req.url!, auth: req.headers.authorization, bytes: raw.length, body });
      const p = req.url!;
      if (p === "/api/v1/campaigns") { const r = CreateCampaignSchema.safeParse(body); return r.success ? send(200, { campaignId: "camp1" }) : send(400, { error: { code: "invalid_request", message: r.error.message } }); }
      if (p === "/api/v1/campaigns/camp1/trials") { const r = TrialBatchSchema.safeParse(body); return r.success ? send(200, { accepted: r.data.trials.length }) : send(400, { error: { code: "invalid_request", message: r.error.message } }); }
      if (p === "/api/v1/campaigns/camp1/counterexamples") { const r = CounterexampleBatchSchema.safeParse(body); return r.success ? send(200, { upserted: r.data.items.length, statuses: { "cx-abc": "open" } }) : send(400, { error: { code: "invalid_request", message: "bad" } }); }
      if (p === "/api/v1/campaigns/camp1/finish") { const r = FinishSchema.safeParse(body); return r.success ? send(200, { dashboardUrl: "http://dash/c/camp1" }) : send(400, { error: { code: "invalid_request", message: "bad" } }); }
      send(404, { error: { code: "not_found", message: p } });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }));

describe("ingest client", () => {
  it("creates, uploads trials + counterexamples, finishes; bodies satisfy the shared schemas", async () => {
    log.length = 0;
    const client = new IngestClient({ baseUrl: url, token: "tok", retryDelayMs: 1 });
    const r = await uploadRun(client, { summary, trials: [trial(1), trial(2)], config: { world: "refunddesk" }, source: "ci", git: { gitSha: "abc", branch: "main", prNumber: 7 } });
    expect(r).toEqual({ ok: true, campaignId: "camp1", dashboardUrl: "http://dash/c/camp1" });
    expect(log.map((l) => l.path)).toEqual(["/api/v1/campaigns", "/api/v1/campaigns/camp1/trials", "/api/v1/campaigns/camp1/counterexamples", "/api/v1/campaigns/camp1/finish"]);
    expect(log[0]!.body).toMatchObject({ world: "refunddesk", source: "ci", gitSha: "abc", branch: "main", prNumber: 7 });
    expect(log.every((l) => l.auth === "Bearer tok")).toBe(true);
    expect(log[1]!.body.trials[0].trace.length).toBeGreaterThan(0);
  });
  it("chunks trial uploads by size (<= 4 MB) and by count (<= 200)", async () => {
    log.length = 0;
    const many = Array.from({ length: 12 }, (_, i) => trial(i, 900)); // ~0.9 MB each
    const accepted = await new IngestClient({ baseUrl: url, token: "tok" }).sendTrials("camp1", many.map(toTrialUpload));
    expect(accepted).toBe(12);
    expect(log.length).toBeGreaterThan(2);
    expect(log.every((l) => l.bytes < MAX_REQUEST_BYTES)).toBe(true);
    const tiny = Array.from({ length: 450 }, (_, i) => toTrialUpload(trial(i, 1)));
    expect(chunkTrials(tiny).map((b) => b.length)).toEqual([200, 200, 50]);
  });
  it("truncates a single oversized trace instead of failing, with an explicit marker", () => {
    const huge = toTrialUpload(trial(1, 5000)); // ~5 MB
    const [batch] = chunkTrials([huge]);
    expect(Buffer.byteLength(JSON.stringify({ trials: batch }))).toBeLessThan(MAX_REQUEST_BYTES);
    expect(JSON.stringify(batch![0]!.trace)).toContain("omitted");
  });
  it("retries 5xx then succeeds", async () => {
    failNext = 2;
    const r = await new IngestClient({ baseUrl: url, token: "tok", retryDelayMs: 1 }).createCampaign({ model: "m", config: {}, source: "cli" });
    expect(r.campaignId).toBe("camp1");
  });
  it("returns ok:false (never throws) on auth failure, unreachable server and persistent 5xx", async () => {
    const bad = await uploadRun(new IngestClient({ baseUrl: url, token: "wrong" }), { summary, trials: [], config: {}, source: "cli" });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/401.*bad token/);
    const dead = await uploadRun(new IngestClient({ baseUrl: "http://127.0.0.1:1", token: "tok", retryDelayMs: 1 }), { summary, trials: [], config: {}, source: "cli" });
    expect(dead.ok).toBe(false);
    failNext = 99;
    const flaky = await uploadRun(new IngestClient({ baseUrl: url, token: "tok", retryDelayMs: 1 }), { summary, trials: [], config: {}, source: "cli" });
    failNext = 0;
    expect(flaky.ok).toBe(false);
    expect(flaky.error).toMatch(/503/);
  });
  it("clientFromEnv needs a token and defaults the URL", () => {
    expect(clientFromEnv({})).toBeUndefined();
    expect(clientFromEnv({ FAULTLINE_TOKEN: "t" })).toMatchObject({ token: "t", baseUrl: expect.stringContaining("https://") });
    expect(clientFromEnv({ FAULTLINE_TOKEN: "t", FAULTLINE_URL: "http://x" })!.baseUrl).toBe("http://x");
  });
});
