// `faultline twin build|test <name>`: synthesize a deterministic twin of a recorded MCP server and report conformance.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ToolDef } from "@faultline/engine";
import { buildTwin, loadTwin, runConformance, saveTwin, splitRecordings, type ConformanceReport, type Recording, type TwinBuildResult } from "@faultline/twins";
import { CONFIG_FILE, loadConfig } from "./config.ts";
import type { Ctx } from "./context.ts";
import { createMeteredRoles } from "./roles.ts";
import { recordingsDir } from "./store.ts";
import { CliError, makeStyle, padEnd, pct, plural, readJson, readJsonl, usd, writeFile, type Style } from "./util.ts";

function locate(ctx: Ctx, configFile?: string): { dir: string; ignorePaths: string[] } {
  if (existsSync(resolve(ctx.cwd, configFile ?? CONFIG_FILE))) { const l = loadConfig(ctx.cwd, configFile); return { dir: l.dir, ignorePaths: l.config.twin.ignorePaths }; }
  return { dir: ctx.cwd, ignorePaths: [] };
}

export function renderConformance(name: string, mode: TwinBuildResult["mode"], rep: ConformanceReport, s: Style): string {
  const L: string[] = [];
  L.push(`${s.bold(`twin ${name}`)}  mode: ${mode === "synthesized" ? s.green("SYNTHESIZED (executable simulator, QuickJS sandbox)") : s.yellow("REPLAY-STUB FALLBACK (serves recorded responses only; synthesis stayed below threshold)")}`);
  L.push(`  held-out conformance: ${(rep.passed ? s.green : s.red)(pct(rep.score))} (${rep.matched}/${rep.total} responses match after normalization; threshold 90%)`);
  for (const t of rep.perTool) L.push(`    ${padEnd(t.tool, 28)} ${padEnd(`${t.matched}/${t.total}`, 7)} ${(t.score >= 0.9 ? s.green : s.red)(pct(t.score))}`);
  for (const m of rep.mismatches.slice(0, 3)) L.push(s.gray(`    mismatch #${m.index} ${m.tool}(${JSON.stringify(m.args).slice(0, 60)}): expected ${JSON.stringify(m.expected).slice(0, 80)} got ${JSON.stringify(m.actual).slice(0, 80)}`));
  return L.join("\n");
}

function inputs(dir: string, name: string): { tools: ToolDef[]; recordings: Recording[] } {
  const rd = recordingsDir(dir);
  if (!existsSync(join(rd, `${name}.jsonl`))) throw new CliError(`no recordings for "${name}" in .faultline/recordings`, `run \`faultline record --mcp ${name}=<url> --explore 30\``);
  return { tools: readJson<ToolDef[]>(join(rd, `${name}.tools.json`)), recordings: readJsonl<Recording>(join(rd, `${name}.jsonl`)) };
}

export async function twinBuildCommand(name: string, o: { config?: string; seed?: number; synthesize?: Parameters<typeof buildTwin>[0]["synthesize"]; roleFetch?: typeof fetch }, ctx: Ctx): Promise<number> {
  const s = makeStyle();
  const { dir, ignorePaths } = locate(ctx, o.config);
  const { tools, recordings } = inputs(dir, name);
  if (recordings.length < 5) throw new CliError(`only ${recordings.length} recordings: need more to hold out a test set`, "record with --explore 30 or more");
  if (!o.synthesize && !process.env.ANTHROPIC_API_KEY) throw new CliError("ANTHROPIC_API_KEY is not set (the Opus synthesizer needs it)");
  const roles = createMeteredRoles({ fetch: o.roleFetch });
  const synthesize = o.synthesize ?? roles.synthesizer;
  ctx.err(s.gray(`synthesizing "${name}" from ${plural(recordings.length, "recording")} (70% train / 30% held-out), up to 3 repair iterations...`));
  const r = await buildTwin({ serverName: name, tools, recordings, synthesize, seed: o.seed ?? 1, ignorePaths });
  const out = join(dir, "twins", name);
  saveTwin(out, r);
  writeFile(join(out, "tools.json"), JSON.stringify(tools, null, 2) + "\n"); // loaded by `faultline test`
  writeFile(join(out, "recordings.jsonl"), recordings.map((x) => JSON.stringify(x)).join("\n") + "\n");
  r.iterations.forEach((it, i) => ctx.err(s.gray(`  attempt ${i + 1}: ${pct(it.score)} held-out`)));
  ctx.out(renderConformance(name, r.mode, r.conformance, s));
  if (r.notes.trim()) ctx.out(s.gray(`  notes: ${r.notes.trim().split("\n").join(" | ").slice(0, 300)}`));
  ctx.out(`\nwrote ${join("twins", name)}  ·  synthesis cost ${usd(roles.meter.usd)}`);
  ctx.out(`use it: mcp: [{ name: ${name}, mode: twin, twin: ./twins/${name} }] in faultline.config.yaml`);
  return 0;
}

export function twinTestCommand(name: string, o: { config?: string }, ctx: Ctx): number {
  const s = makeStyle();
  const { dir, ignorePaths } = locate(ctx, o.config);
  const twinDir = join(dir, "twins", name);
  if (!existsSync(join(twinDir, "twin.json"))) throw new CliError(`twin "${name}" not found at ${twinDir}`, `run \`faultline twin build ${name}\``);
  const twin = loadTwin(twinDir);
  const tools = readJson<ToolDef[]>(join(twinDir, "tools.json"));
  const recs = readJsonl<Recording>(join(twinDir, "recordings.jsonl"));
  if (twin.mode === "synthesized" && twin.source) {
    const { train, heldOut } = splitRecordings(recs, 0.7);
    const rep = runConformance(twin.source, tools, heldOut, { seed: 1, ignorePaths, replayPrefix: train });
    ctx.out(renderConformance(name, "synthesized", rep, s));
    return rep.passed ? 0 : 1;
  }
  ctx.out(renderConformance(name, twin.mode, twin.conformance, s));
  ctx.out(s.yellow("replay-stub twins answer only inputs seen in the recordings; everything else returns 404 unseen_input."));
  return twin.conformance.passed ? 0 : 1;
}
