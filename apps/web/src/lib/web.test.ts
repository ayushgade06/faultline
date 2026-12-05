import { describe, expect, it } from "vitest";
import type { TraceEvent } from "@faultline/engine";
import { lineDiff } from "./diff.ts";
import { divergenceIndex } from "./trace.ts";

describe("lineDiff", () => {
  it("marks changed lines", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual([
      { op: " ", text: "a" }, { op: "-", text: "b" }, { op: "+", text: "B" }, { op: " ", text: "c" },
    ]);
  });
});

describe("divergenceIndex", () => {
  const call = (seq: number, tool: string, args = {}): TraceEvent => ({ seq, t: 0, type: "tool_call", tool, nth: 1, args });
  it("ignores faults and finds the first behavioural difference", () => {
    const control = [call(0, "lookup_order"), call(1, "issue_refund"), { seq: 2, t: 0, type: "final", text: "done" } as TraceEvent];
    const run: TraceEvent[] = [
      call(0, "lookup_order"),
      { seq: 1, t: 0, type: "fault_injected", target: "issue_refund", nth: 1, fault: "commit_then_error" },
      call(2, "issue_refund"),
      call(3, "issue_refund"),
    ];
    expect(divergenceIndex(run, control)).toBe(3);
    expect(divergenceIndex(control, control)).toBeNull();
    expect(divergenceIndex(run, null)).toBeNull();
  });
});
