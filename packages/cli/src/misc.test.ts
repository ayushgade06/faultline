import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRng } from "@faultline/engine";
import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.ts";
import { run } from "./index.ts";
import { genArgs, harvest, type ValuePool } from "./mcp-args.ts";
import { bufferCtx, tmpProject } from "./fixtures/harness.ts";
import { WORLDS } from "@faultline/worlds";

describe("init", () => {
  it("scaffolds a parseable config (reference world), invariants, tasks, adapters and .faultline", async () => {
    const dir = tmpProject();
    const ctx = bufferCtx(dir);
    expect(await run(["node", "faultline", "-C", dir, "init", "--world", "refunddesk"], ctx)).toBe(0);
    for (const f of ["faultline.config.yaml", "invariants.ts", "tasks.yaml", ".faultline/corpus/.gitkeep", ".faultline/adapters/agent.ts", ".faultline/adapters/agent.py", ".faultline/.gitignore"]) expect(existsSync(join(dir, f))).toBe(true);
    expect(parseConfig(readFileSync(join(dir, "faultline.config.yaml"), "utf8")).world).toBe("refunddesk");
    expect(readFileSync(join(dir, ".faultline/adapters/agent.py"), "utf8")).toContain('print(json.dumps({"final"');
    // refuses to clobber, --force overwrites
    expect(await run(["node", "faultline", "-C", dir, "init"], bufferCtx(dir))).toBe(2);
    expect(await run(["node", "faultline", "-C", dir, "init", "--force"], bufferCtx(dir))).toBe(0);
  });
  it("the BYO template (no world) parses and declares a twin mcp entry", async () => {
    const dir = tmpProject();
    await run(["node", "faultline", "-C", dir, "init"], bufferCtx(dir));
    const c = parseConfig(readFileSync(join(dir, "faultline.config.yaml"), "utf8"));
    expect(c.world).toBeUndefined();
    expect(c.mcp[0]).toMatchObject({ name: "shop", mode: "twin" });
  });
  it("rejects an unknown world", async () => {
    expect(await run(["node", "faultline", "-C", tmpProject(), "init", "--world", "nope"], bufferCtx("."))).toBe(2);
  });
});

describe("exploration argument generation", () => {
  it("produces schema-valid arguments for every reference tool", () => {
    const rng = createRng(3);
    for (const t of WORLDS.refunddesk!.tools) {
      for (let i = 0; i < 20; i++) {
        const args = genArgs(t.inputSchema, rng);
        for (const r of (t.inputSchema.required as string[]) ?? []) expect(args[r]).toBeDefined();
        const props = (t.inputSchema.properties ?? {}) as Record<string, { type: string }>;
        for (const [k, v] of Object.entries(args)) expect(typeof v === (props[k]!.type === "integer" ? "number" : props[k]!.type)).toBe(true);
      }
    }
  });
  it("reuses ids returned by earlier calls", () => {
    const pool: ValuePool = new Map();
    harvest(pool, { order_id: "ORD-7", items: [{ sku: "A" }] });
    const rng = createRng(1);
    const ids = new Set(Array.from({ length: 30 }, () => genArgs({ type: "object", required: ["order_id"], properties: { order_id: { type: "string" } } }, rng, pool).order_id));
    expect(ids.has("ORD-7")).toBe(true);
  });
  it("respects enum, bounds and nested objects", () => {
    const rng = createRng(2);
    for (let i = 0; i < 30; i++) {
      const a = genArgs({ type: "object", required: ["s", "n", "o"], properties: { s: { enum: ["a", "b"] }, n: { type: "integer", minimum: 5, maximum: 7 }, o: { type: "object", required: ["x"], properties: { x: { type: "boolean" } } } } }, rng) as any;
      expect(["a", "b"]).toContain(a.s);
      expect(a.n).toBeGreaterThanOrEqual(5);
      expect(a.n).toBeLessThanOrEqual(7);
      expect(typeof a.o.x).toBe("boolean");
    }
  });
});

describe("schema inference from recordings", () => {
  it("merges samples into a JSON schema", async () => {
    const { inferSchema } = await import("./mcp-args.ts");
    expect(inferSchema([{ id: 1, name: "a", tags: ["x"], meta: { ok: true } }, { id: 2, name: "b", price: 1.5 }])).toEqual({
      type: "object",
      properties: { id: { type: "integer" }, name: { type: "string" }, tags: { type: "array", items: { type: "string" } }, meta: { type: "object", properties: { ok: { type: "boolean" } } }, price: { type: "number" } },
    });
    expect(inferSchema(["text", 3])).toBeUndefined();
  });
});
