// Wires config -> world -> executor -> evaluation (+ Judge) -> campaign-ready `execute`. Shared by test/harden/replay.
import { resolve } from "node:path";
import type { Execute, ReplayCache } from "@faultline/engine";
import { createChildProcessExecutor, createInProcessExecutor, withEvaluation, type ExecutorDeps, type Judge } from "@faultline/harness";
import type { FaultlineConfig } from "./config.ts";
import { createMeteredRoles } from "./roles.ts";
import { loadCaches, saveCaches } from "./store.ts";
import { buildWorld, type BuiltWorld } from "./world.ts";
import { CliError } from "./util.ts";

export interface Stack {
  built: BuiltWorld;
  execute: Execute;
  model: string;
  executor: "child_process" | "in_process";
  caches: Map<number, ReplayCache>;
  roles: ReturnType<typeof createMeteredRoles>;
  warnings: string[];
  close(): Promise<void>;
}

export interface StackOptions {
  config: FaultlineConfig;
  dir: string;
  model?: string;
  inProcess?: boolean;
  /** persist/load the replay cache under .faultline/cache (default true) */
  persistCache?: boolean;
  /** test seam: fetch used for Faultline's own Judge/Engineer calls */
  roleFetch?: typeof fetch;
  /** test seam: scripted Judge */
  judge?: Judge;
}

export async function createStack(o: StackOptions): Promise<Stack> {
  const { config, dir } = o;
  const warnings: string[] = [];
  if (o.inProcess && !config.world) throw new CliError("--in-process runs the reference agent, which only exists for `world: refunddesk|releasepilot`", "set agent.command to test your own agent");
  const built = await buildWorld(config, dir);
  const model = o.model ?? config.model.name;
  const apiKey = process.env.ANTHROPIC_API_KEY;
  const roles = createMeteredRoles({ apiKey, fetch: o.roleFetch });
  const hasJudge = built.world.invariants.some((i) => i.kind === "judge");
  if (!apiKey && !o.judge && !o.roleFetch && hasJudge) warnings.push("ANTHROPIC_API_KEY is not set: judge invariants cannot run and are reported as ERRORED. Trials whose only problem is an errored check are excluded from scoring (not counted as passes); real violations still fail.");

  const useInProcess = o.inProcess ?? (!config.agent.command && built.kind === "reference");
  if (useInProcess && built.kind !== "reference") throw new CliError("--in-process runs the reference agent, which only exists for `world: refunddesk|releasepilot`", "set agent.command to test your own agent");
  if (!useInProcess && !config.agent.command) throw new CliError("agent.command is not set in faultline.config.yaml", built.kind === "reference" ? "or pass --in-process to use the reference agent" : undefined);
  if (useInProcess && !apiKey) throw new CliError("ANTHROPIC_API_KEY is not set (needed by the in-process reference agent)");

  const caches = o.persistCache === false ? new Map<number, ReplayCache>() : loadCaches(dir);
  const deps: ExecutorDeps = {
    world: built.world, model, caches, normalizers: config.model.normalizers.map((n) => new RegExp(n, "g")),
    ...(config.model.upstreamUrl ? { upstreamBaseUrl: config.model.upstreamUrl } : {}),
    ...(built.createInstance ? { createInstance: built.createInstance } : {}),
  };
  let close = async () => {};
  let raw;
  if (useInProcess) raw = createInProcessExecutor({ ...deps, apiKey });
  else {
    const cp = await createChildProcessExecutor({
      ...deps, command: config.agent.command!, cwd: resolve(dir, config.agent.cwd ?? "."), timeoutSec: config.agent.timeoutSec,
      mcpName: built.mcpName, env: { FAULTLINE_MODEL: model },
    });
    raw = cp.execute;
    close = cp.close;
  }
  const execute = withEvaluation(raw, built.world, o.judge ?? (apiKey || o.roleFetch ? roles.judge : undefined));
  return {
    built, execute, model, executor: useInProcess ? "in_process" : "child_process", caches, roles, warnings,
    async close() {
      await close();
      built.dispose();
      if (o.persistCache !== false) saveCaches(dir, caches);
    },
  };
}
