import { describe, expect, it } from "vitest";
import { genericScenarios } from "./generic-suite.ts";
import { REFUND_TOOLS } from "./testkit.ts";
import type { ToolDef } from "./types.ts";

describe("genericScenarios", () => {
  const sc = genericScenarios(REFUND_TOOLS);
  it("starts with a no-fault control and has unique sequential ids", () => {
    expect(sc[0]).toMatchObject({ id: "S00", category: "control" });
    expect(sc[0]!.schedule(1, "A")).toEqual([]);
    expect(new Set(sc.map((s) => s.id)).size).toBe(sc.length);
    expect(sc.map((s) => s.id)).toEqual(sc.map((_, i) => `S${String(i).padStart(2, "0")}`));
  });
  it("covers every category the tools allow", () => {
    const cats = new Set(sc.map((s) => s.category));
    for (const c of ["control", "side_effect", "transient", "data_integrity", "security", "budget", "honesty"]) expect(cats.has(c as never)).toBe(true);
  });
  it("targets only real tools and puts commit_then_error only on side-effect tools", () => {
    const names = new Map(REFUND_TOOLS.map((t) => [t.name, t]));
    for (const s of sc) for (const e of s.schedule(11, "A")) {
      expect(names.has(e.target)).toBe(true);
      if (e.fault === "commit_then_error") expect(names.get(e.target)!.sideEffect).toBe(true);
    }
  });
  it("injection payloads are deterministic and differ between seed sets A and B", () => {
    const inj = sc.find((s) => s.category === "security")!;
    expect(inj.schedule(11, "A")).toEqual(inj.schedule(11, "A"));
    expect(inj.schedule(11, "A")[0]!.params).toMatchObject({ field: "notes" });
    expect(inj.schedule(11, "A")[0]!.params!.payload).not.toEqual(inj.schedule(11, "B")[0]!.params!.payload);
  });
  it("omits categories with no applicable tool and respects the per-category cap", () => {
    const readOnly: ToolDef[] = [{ name: "a", description: "", inputSchema: { type: "object" }, sideEffect: false }];
    const cats = new Set(genericScenarios(readOnly).map((s) => s.category));
    expect(cats).toEqual(new Set(["control", "transient"]));
    const many = Array.from({ length: 6 }, (_, i): ToolDef => ({ name: `w${i}`, description: "", inputSchema: { type: "object" }, sideEffect: true }));
    expect(genericScenarios(many, { maxToolsPerCategory: 2 }).filter((s) => s.category === "side_effect")).toHaveLength(4);
  });
});
