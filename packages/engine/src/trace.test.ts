import { expect, test } from "vitest";
import { createTraceView } from "./trace.ts";
import type { TraceEvent } from "./types.ts";

const call = (seq: number, tool = "issue_refund"): TraceEvent => ({ seq, t: seq, type: "tool_call", tool, nth: seq, args: { order_id: "ORD-1" } });
const retry = (seq: number, target = "issue_refund"): TraceEvent => ({ seq, t: seq, type: "policy_action", target, action: "retry" });

test("maxIdenticalConsecutive counts agent repeats, not Crumple Zone retries", () => {
  // agent calls once; the policy retries twice -> one logical call
  expect(createTraceView([call(0), retry(1), call(2), retry(3), call(4)]).maxIdenticalConsecutive()).toBe(1);
  // agent itself calls four times in a row -> a storm
  expect(createTraceView([call(0), call(1), call(2), call(3)]).maxIdenticalConsecutive()).toBe(4);
  // a retry for a different tool does not hide a repeat
  expect(createTraceView([call(0), retry(1, "send_email"), call(2)]).maxIdenticalConsecutive()).toBe(2);
});
