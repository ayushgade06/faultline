export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** sleep waits ms*scale real time; now() is VIRTUAL ms since creation (elapsed/scale). */
export function createRealClock(scale = 1): Clock {
  const t0 = Date.now();
  return {
    now: () => (Date.now() - t0) / scale,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms * scale)),
  };
}

/**
 * Deterministic auto-advancing clock. Sleeps register timers; once microtasks settle (setImmediate)
 * the earliest-deadline timers fire in registration order and now() jumps to their deadline.
 * ponytail: abandoned timers (race losers) still advance now() when nothing else is pending.
 */
export function createFakeClock(): Clock {
  let now = 0;
  let order = 0;
  let scheduled = false;
  const timers: { at: number; order: number; resolve: () => void }[] = [];
  const flush = () => {
    scheduled = false;
    if (!timers.length) return;
    const at = Math.min(...timers.map((t) => t.at));
    now = at;
    const due = timers.filter((t) => t.at === at).sort((a, b) => a.order - b.order);
    for (const t of due) timers.splice(timers.indexOf(t), 1);
    for (const t of due) t.resolve();
    if (timers.length) schedule();
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    setImmediate(flush);
  };
  return {
    now: () => now,
    sleep: (ms) =>
      new Promise((resolve) => {
        timers.push({ at: now + Math.max(0, ms), order: order++, resolve });
        schedule();
      }),
  };
}
