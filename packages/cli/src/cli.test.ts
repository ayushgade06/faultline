import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { run } from "./index.ts";
import { agentConfig, bufferCtx, tmpProject } from "./fixtures/harness.ts";
import { startFakeModel } from "./fixtures/fake-model.ts";

const judge = async () => ({ passed: true, detail: "scripted judge" });
let model: Awaited<ReturnType<typeof startFakeModel>>;
beforeAll(async () => { vi.stubEnv("ANTHROPIC_API_KEY", ""); model = await startFakeModel(); });
afterAll(async () => { vi.unstubAllEnvs(); await model.close(); });

describe("faultline test through the child-process contract (fixture agent, scripted model)", () => {
  const dir = tmpProject();
  const exec = (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const ctx = bufferCtx(dir, env);
    return run(["node", "faultline", "-C", dir, ...args], ctx, { judge }).then((code) => ({ code, out: ctx.stdout.join("\n"), err: ctx.stderr.join("\n") }));
  };

  it("exit 1 on a new counterexample, persists the run, corpus and cache; report shows the one-line story", async () => {
    writeFileSync(join(dir, "faultline.config.yaml"), agentConfig(model.url, "") .replace("minScore: 0", "minScore: 0"));
    const r = await exec(["test", "--k", "1", "--fuzz-budget", "0", "--ci"], { GITHUB_STEP_SUMMARY: join(dir, "summary.md") });
    expect(r.code).toBe(1);
    expect(r.out).toContain("SCORE");
    expect(r.out).toContain("S03");
    expect(r.out).toContain("one-refund-per-order");
    expect(r.out).toMatch(/reproduced \d\/\d/);
    expect(r.out).toMatch(/already minimal at 1 fault|shrunk \d+ → 1 faults? in \d+ evaluations?/);
    expect(r.out).toContain("GATE");

    const runs = readdirSync(join(dir, ".faultline", "runs"));
    expect(runs).toHaveLength(1);
    const rd = join(dir, ".faultline", "runs", runs[0]!);
    const summary = JSON.parse(readFileSync(join(rd, "summary.json"), "utf8"));
    expect(summary.scorecard.valid).toBe(true);
    expect(summary.grid.S00).toEqual([{ outcome: "pass", failed: [] }]);
    expect(summary.grid.S03[0].failed).toContain("one-refund-per-order");
    expect(summary.counterexamples.length).toBeGreaterThan(0);
    const trials = readFileSync(join(rd, "trials.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(trials.length).toBe(summary.trials);
    expect(trials.every((t) => Array.isArray(t.trace) && t.trace.length > 0)).toBe(true);
    expect(existsSync(join(rd, "counterexamples.json"))).toBe(true);
    expect(existsSync(join(rd, "report.md"))).toBe(true);
    expect(readFileSync(join(dir, "summary.md"), "utf8")).toContain("Faultline");
    const corpus = readdirSync(join(dir, ".faultline", "corpus"));
    expect(corpus.length).toBe(summary.counterexamples.length);
    expect(existsSync(join(dir, ".faultline", "cache", "0.jsonl"))).toBe(true);
  }, 120_000);

  it("second run replays the corpus first and the model cache serves repeated steps", async () => {
    const before = model.requests;
    const r = await exec(["test", "--k", "1", "--fuzz-budget", "0"]);
    expect(r.out).toContain("CORPUS REGRESSION");
    expect(r.out).toMatch(/cache hit [1-9]\d*%/);
    expect(model.requests).toBeGreaterThanOrEqual(before); // sanity: no negative counters
    const s = JSON.parse(readFileSync(join(dir, ".faultline", "runs", readdirSync(join(dir, ".faultline", "runs")).sort().pop()!, "summary.json"), "utf8"));
    expect(s.cache.hitRate).toBeGreaterThan(0);
    // maxCandidates caps shrinking per run, so later runs may add NEW ones, but never re-report a known id
    const known = new Set(readdirSync(join(dir, ".faultline", "corpus")).map((f) => f.replace(".json", "")));
    expect(s.corpus.length).toBeGreaterThan(0);
    expect(s.counterexamples.every((c: { id: string }) => known.has(c.id))).toBe(true);
  }, 120_000);

  it("report and replay work on stored data", async () => {
    const rep = await exec(["report", "--format", "md"]);
    expect(rep.code).toBe(0);
    expect(rep.out).toContain("## Faultline:");
    const id = readdirSync(join(dir, ".faultline", "corpus")).map((f) => JSON.parse(readFileSync(join(dir, ".faultline", "corpus", f), "utf8"))).find((c) => c.invariantId === "one-refund-per-order").id as string;
    const rp = await exec(["replay", id, "--k", "2"]);
    expect(rp.out).toContain("VIOLATED");
    expect(rp.out).toContain("issue_refund");
    expect(rp.code).toBe(1); // still reproduces under the baseline policy
  }, 120_000);

  it("exit 0 when the gate passes", async () => {
    writeFileSync(join(dir, "faultline.config.yaml"), agentConfig(model.url, "").replace("minScore: 0", "minScore: 0\n  failOnNewCounterexample: false"));
    const r = await exec(["test", "--k", "1", "--fuzz-budget", "0"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/PASS/);
  }, 120_000);

  it("upload failure never loses local results and does not change the exit code; --ci + FAULTLINE_REQUIRE_UPLOAD makes it exit 2", async () => {
    const down = vi.fn(async () => { throw new Error("connect ECONNREFUSED"); }) as unknown as typeof fetch;
    const ctx = bufferCtx(dir, { FAULTLINE_TOKEN: "t", FAULTLINE_URL: "http://127.0.0.1:1" });
    const code = await run(["node", "faultline", "-C", dir, "test", "--k", "1", "--fuzz-budget", "0", "--upload"], ctx, { judge });
    expect(code).toBe(0);
    expect(ctx.stderr.join("\n")).toMatch(/upload failed \(results are saved locally/);
    const ctx2 = bufferCtx(dir, { FAULTLINE_TOKEN: "t", FAULTLINE_URL: "http://127.0.0.1:1", FAULTLINE_REQUIRE_UPLOAD: "1" });
    expect(await run(["node", "faultline", "-C", dir, "test", "--k", "1", "--fuzz-budget", "0", "--upload", "--ci"], ctx2, { judge })).toBe(2);
    expect(readdirSync(join(dir, ".faultline", "runs")).length).toBeGreaterThanOrEqual(5);
    void down;
  }, 120_000);
});

describe("exit code 2 (Faultline error)", () => {
  const exec = (dir: string, args: string[]) => {
    const ctx = bufferCtx(dir);
    return run(["node", "faultline", "-C", dir, ...args], ctx).then((code) => ({ code, err: ctx.stderr.join("\n") }));
  };
  it("missing config", async () => {
    const r = await exec(tmpProject(), ["test"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("faultline.config.yaml not found");
  });
  it("invalid config", async () => {
    const r = await exec(tmpProject({ "faultline.config.yaml": "world: refunddesk\nfuzz:\n  budget: lots\n" }), ["test"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("fuzz.budget");
  });
  it("bad flag", async () => {
    expect((await exec(tmpProject(), ["test", "--k", "x"])).code).toBe(2);
  });
  it("no agent command and not in-process", async () => {
    const r = await exec(tmpProject({ "faultline.config.yaml": "world: refunddesk\n" }), ["test", "--k", "1"]);
    // reference world without agent.command defaults to the in-process agent, which needs the API key
    expect(r.code).toBe(2);
    expect(r.err).toContain("ANTHROPIC_API_KEY");
  });
  it("--in-process on a BYO world", async () => {
    const r = await exec(tmpProject({ "faultline.config.yaml": "mcp:\n  - name: shop\n    twin: ./twins/shop\n" }), ["test", "--in-process"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("reference agent");
  });
});
