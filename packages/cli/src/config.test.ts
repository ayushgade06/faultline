import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, loadTasks, parseConfig } from "./config.ts";
import { CliError } from "./util.ts";
import { tmpProject } from "./fixtures/harness.ts";

const err = (fn: () => unknown): string => { try { fn(); } catch (e) { expect(e).toBeInstanceOf(CliError); return (e as Error).message; } throw new Error("expected a CliError"); };

describe("config parsing", () => {
  it("applies the F13 defaults to a minimal config", () => {
    const c = parseConfig("world: refunddesk\n");
    expect(c.suite.k).toBe(3);
    expect(c.fuzz).toEqual({ budget: 150, maxCostUsd: 3, concurrency: 4 });
    expect(c.gate).toEqual({ minScore: 80, failOnNewCounterexample: true });
    expect(c.agent.timeoutSec).toBe(120);
    expect(c.policy).toBe("./crumple.policy.json");
    expect(c.model.name).toBe("claude-haiku-5-5");
  });
  it("names the offending path and value type", () => {
    expect(err(() => parseConfig("fuzz:\n  budget: lots\n"))).toMatch(/fuzz\.budget/);
    expect(err(() => parseConfig("gate:\n  minScore: 140\n"))).toMatch(/gate\.minScore/);
  });
  it("rejects typos instead of silently ignoring them", () => {
    expect(err(() => parseConfig("fuzzing:\n  budget: 3\n"))).toMatch(/Unrecognized key.*fuzzing/);
    expect(err(() => parseConfig("fuzz:\n  budgt: 3\n"))).toMatch(/fuzz.*budgt/);
  });
  it("rejects unknown worlds with the available list", () => {
    expect(err(() => parseConfig("world: nope\n"))).toMatch(/refunddesk, releasepilot/);
  });
  it("mcp entries need a twin or an upstream depending on the mode", () => {
    expect(err(() => parseConfig("mcp:\n  - name: shop\n"))).toMatch(/twin/);
    expect(err(() => parseConfig("mcp:\n  - name: shop\n    mode: live\n"))).toMatch(/upstream/);
    expect(parseConfig("mcp:\n  - name: shop\n    mode: live\n    upstream: { url: 'http://localhost:4000/mcp' }\n").mcp[0]!.mode).toBe("live");
  });
  it("reports YAML syntax errors and a missing file", () => {
    expect(err(() => parseConfig("agent: [unclosed\n"))).toMatch(/not valid YAML/);
    expect(err(() => loadConfig(tmpProject()))).toMatch(/not found/);
  });
  it("loads a config file and resolves its directory", () => {
    const dir = tmpProject({ "faultline.config.yaml": "world: releasepilot\nsuite:\n  k: 2\n" });
    const l = loadConfig(dir);
    expect(l.config.world).toBe("releasepilot");
    expect(l.config.suite.k).toBe(2);
    expect(l.dir).toBe(dir);
  });
});

describe("tasks.yaml", () => {
  it("loads a list and fills ids", () => {
    const dir = tmpProject({ "tasks.yaml": "- prompt: hello\n- id: b\n  prompt: bye\n  facts: { x: 1 }\n" });
    expect(loadTasks(join(dir, "tasks.yaml"))).toEqual([{ id: "task-1", prompt: "hello", facts: {} }, { id: "b", prompt: "bye", facts: { x: 1 } }]);
  });
  it("rejects empty and malformed task files", () => {
    const dir = tmpProject({ "empty.yaml": "[]\n", "bad.yaml": "- text: no prompt\n" });
    expect(err(() => loadTasks(join(dir, "empty.yaml")))).toMatch(/at least one task/);
    expect(err(() => loadTasks(join(dir, "bad.yaml")))).toMatch(/prompt/);
    expect(err(() => loadTasks(join(dir, "missing.yaml")))).toMatch(/not found/);
    writeFileSync(join(dir, "x"), "");
  });
});
