import { expect, test } from "vitest";
import { canonicalJson, ev, scheduleHash, validateSchedule } from "./schedule.ts";

test("hash is deterministic and key-order independent", () => {
  const a = [{ target: "t", nth: 1, fault: "timeout", params: { a: 1, b: 2 } }] as any;
  const b = [{ fault: "timeout", params: { b: 2, a: 1 }, nth: 1, target: "t" }] as any;
  expect(scheduleHash(a)).toBe(scheduleHash(b));
  expect(scheduleHash(a)).toHaveLength(16);
  expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  expect(scheduleHash([ev("t", 2, "timeout")])).not.toBe(scheduleHash([ev("t", 1, "timeout")]));
});

test("validateSchedule", () => {
  expect(validateSchedule([ev("t", "all", "persistent_outage")])).toHaveLength(1);
  expect(() => validateSchedule([{ target: "t", nth: 0, fault: "timeout" }])).toThrow();
  expect(() => validateSchedule([{ target: "t", nth: 1, fault: "nope" }])).toThrow();
});
