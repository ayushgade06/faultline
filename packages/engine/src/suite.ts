// Standard suite runner: every scenario × k trials on one seed set (seeds cycle when k > |seeds|).
import type { Execute } from "./confirm.ts";
import type { CrumplePolicy, Scenario, Trial, TrialInput, TrialKind } from "./types.ts";

/** Bounded-concurrency map. Results keep input order regardless of completion order. */
export async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return out;
}

export interface SuiteWorld {
  id: string;
  scenarios: Scenario[];
  seedSets: { A: number[]; B: number[] };
}

export interface SuiteOptions {
  execute: Execute;
  world: SuiteWorld;
  policy: CrumplePolicy;
  k: number;
  seedSet: "A" | "B";
  concurrency?: number;
  promptClauses?: string[];
  /** default: "control" for the control scenario, "suite" otherwise */
  kind?: TrialKind;
  idPrefix?: string;
  /** called as trials complete (completion order) */
  onTrial?: (t: Trial) => void;
}

export function suiteInputs(o: Omit<SuiteOptions, "execute" | "concurrency" | "onTrial">): TrialInput[] {
  const seeds = o.world.seedSets[o.seedSet];
  if (seeds.length === 0) throw new Error(`world ${o.world.id} has no seeds in set ${o.seedSet}`);
  const inputs: TrialInput[] = [];
  for (const s of o.world.scenarios) {
    for (let i = 0; i < o.k; i++) {
      const seed = seeds[i % seeds.length];
      inputs.push({
        trialId: `${o.idPrefix ?? o.world.id}-${s.id}-${o.seedSet}${i + 1}`,
        kind: o.kind ?? (s.category === "control" ? "control" : "suite"),
        scenarioId: s.id,
        sample: i, // independent replay stream per replica, so the k trials are independent draws
        seed,
        schedule: s.schedule(seed, o.seedSet),
        policy: o.policy,
        ...(o.promptClauses ? { promptClauses: o.promptClauses } : {}),
      });
    }
  }
  return inputs;
}

export async function runSuite(o: SuiteOptions): Promise<Trial[]> {
  return mapPool(suiteInputs(o), o.concurrency ?? 1, async (input) => {
    const t = await o.execute(input);
    o.onTrial?.(t);
    return t;
  });
}
