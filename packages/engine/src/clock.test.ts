import { expect, test } from "vitest";
import { createFakeClock, createRealClock } from "./clock.ts";

test("fake clock: race resolves with earliest, time advances virtually", async () => {
  const c = createFakeClock();
  const w = await Promise.race([c.sleep(30000).then(() => "slow"), c.sleep(5000).then(() => "fast")]);
  expect(w).toBe("fast");
  expect(c.now()).toBe(5000);
});

test("fake clock: ties fire in registration order; microtasks settle first", async () => {
  const c = createFakeClock();
  const log: string[] = [];
  const a = c.sleep(10).then(() => log.push("a"));
  const b = c.sleep(10).then(() => log.push("b"));
  await Promise.resolve().then(() => log.push("micro"));
  await Promise.all([a, b]);
  expect(log).toEqual(["micro", "a", "b"]);
});

test("real clock: virtual now with scale", async () => {
  const c = createRealClock(0.01);
  await c.sleep(1000); // 10ms real
  expect(c.now()).toBeGreaterThanOrEqual(900);
});
