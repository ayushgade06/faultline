// faultline.config.yaml: zod schema (strict, so typos fail loudly) + loaders.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Task } from "@faultline/engine";
import { WORLDS } from "@faultline/worlds";
import { CliError } from "./util.ts";

const Name = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/, "must start with a letter and contain only letters, digits, - and _");
const Seeds = z.array(z.number().int()).min(1);

const McpSchema = z
  .strictObject({
    name: Name,
    mode: z.enum(["twin", "live", "record"]).default("twin"),
    twin: z.string().optional(),
    upstream: z.strictObject({ url: z.string().regex(/^https?:\/\//, "must be an http(s) URL") }).optional(),
  })
  .refine((m) => m.mode !== "twin" || m.twin, { message: 'mode "twin" needs `twin: <dir>`', path: ["twin"] })
  .refine((m) => m.mode === "twin" || m.upstream, { message: `mode "live"/"record" needs \`upstream: { url }\``, path: ["upstream"] });

export const ConfigSchema = z.strictObject({
  world: z.string().refine((w) => w in WORLDS, { message: `unknown world; available: ${Object.keys(WORLDS).join(", ")}` }).optional(),
  agent: z
    .strictObject({
      command: z.string().min(1).optional(),
      tasks: z.string().default("./tasks.yaml"),
      timeoutSec: z.number().positive().default(120),
      cwd: z.string().optional(),
    })
    .prefault({}),
  model: z
    .strictObject({
      provider: z.literal("anthropic").default("anthropic"),
      name: z.string().default("claude-haiku-5-5"),
      /** model API the proxy forwards to (default https://api.anthropic.com) */
      upstreamUrl: z.string().regex(/^https?:\/\//).optional(),
      normalizers: z.array(z.string()).default([]),
    })
    .prefault({}),
  mcp: z.array(McpSchema).default([]),
  invariants: z.string().optional(),
  suite: z
    .strictObject({
      scenarios: z.literal("standard").default("standard"),
      k: z.number().int().min(1).default(3),
      seedSets: z.strictObject({ diagnose: Seeds, heldOut: Seeds }).optional(),
    })
    .prefault({}),
  fuzz: z
    .strictObject({
      budget: z.number().int().min(0).default(150),
      maxCostUsd: z.number().positive().default(3),
      concurrency: z.number().int().min(1).max(16).default(4),
    })
    .prefault({}),
  gate: z
    .strictObject({
      minScore: z.number().min(0).max(100).default(80),
      failOnNewCounterexample: z.boolean().default(true),
    })
    .prefault({}),
  policy: z.string().default("./crumple.policy.json"),
  twin: z.strictObject({ ignorePaths: z.array(z.string()).default([]) }).prefault({}),
});
export type FaultlineConfig = z.infer<typeof ConfigSchema>;

export const CONFIG_FILE = "faultline.config.yaml";

export function formatZodError(file: string, err: z.ZodError): string {
  const lines = err.issues.map((i) => {
    const path = i.path.length ? i.path.join(".") : "(root)";
    const extra = i.code === "unrecognized_keys" ? ` (${(i as { keys: string[] }).keys.join(", ")})` : "";
    return `  ${path}: ${i.message}${extra}`;
  });
  return `invalid ${file}:\n${lines.join("\n")}`;
}

export function parseConfig(text: string, file = CONFIG_FILE): FaultlineConfig {
  let raw: unknown;
  try {
    raw = parseYaml(text) ?? {};
  } catch (e) {
    throw new CliError(`${file} is not valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = ConfigSchema.safeParse(raw);
  if (!r.success) throw new CliError(formatZodError(file, r.error));
  return r.data;
}

export interface LoadedConfig { config: FaultlineConfig; /** directory containing the config: all relative paths resolve from here */ dir: string; file: string }

export function loadConfig(cwd: string, file?: string): LoadedConfig {
  const path = resolve(cwd, file ?? CONFIG_FILE);
  if (!existsSync(path)) throw new CliError(`${file ?? CONFIG_FILE} not found in ${cwd}`, "run `faultline init` to create one");
  return { config: parseConfig(readFileSync(path, "utf8"), file ?? CONFIG_FILE), dir: resolve(path, ".."), file: path };
}

const TaskSchema = z.strictObject({ id: z.string().optional(), prompt: z.string().min(1), facts: z.record(z.string(), z.unknown()).optional() });

/** tasks.yaml: a list of `{prompt, id?, facts?}` (or `{ tasks: [...] }`) */
export function loadTasks(path: string): Task[] {
  if (!existsSync(path)) throw new CliError(`tasks file not found: ${path}`, "create it, or set agent.tasks in faultline.config.yaml");
  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(path, "utf8"));
  } catch (e) {
    throw new CliError(`${path} is not valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  const list = Array.isArray(raw) ? raw : (raw as { tasks?: unknown } | null)?.tasks;
  const r = z.array(TaskSchema).min(1, "needs at least one task").safeParse(list);
  if (!r.success) throw new CliError(formatZodError(path, r.error));
  return r.data.map((t, i) => ({ id: t.id ?? `task-${i + 1}`, prompt: t.prompt, facts: t.facts ?? {} }));
}
