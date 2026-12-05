// faultline CLI entry. `run(argv)` returns the exit code (0 pass, 1 gate fail, 2 Faultline error).
import { resolve } from "node:path";
import { Command, CommanderError, InvalidArgumentError } from "commander";
import type { Judge } from "@faultline/harness";
import { realCtx, loadDotEnv, type Ctx } from "./context.ts";
import { CliError, makeStyle } from "./util.ts";
import { gatewayCommand } from "./gateway-cmd.ts";
import { hardenCommand } from "./harden-cmd.ts";
import { initCommand } from "./init-cmd.ts";
import { recordCommand } from "./record-cmd.ts";
import { replayCommand } from "./replay-cmd.ts";
import { reportCommand } from "./report-cmd.ts";
import { testCommand } from "./test-cmd.ts";
import { twinBuildCommand, twinTestCommand } from "./twin-cmd.ts";

export { testCommand, hardenCommand, initCommand, replayCommand, recordCommand, gatewayCommand, reportCommand, twinBuildCommand, twinTestCommand };
export { parseConfig, loadConfig, ConfigSchema } from "./config.ts";
export { IngestClient, uploadRun, chunkTrials } from "./upload.ts";
export const VERSION = "0.1.0";

const int = (v: string) => { const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new InvalidArgumentError("expected a non-negative integer"); return n; };
const usdArg = (v: string) => { const n = Number(v.replace(/^\$/, "")); if (!(n > 0)) throw new InvalidArgumentError("expected a positive dollar amount"); return n; };
const collect = (v: string, prev: string[] = []) => [...prev, v];

export interface Seams { judge?: Judge }

export function buildProgram(getCtx: () => Ctx, done: (code: number) => void, seams: Seams = {}): Command {
  const program = new Command("faultline")
    .description("Property-based chaos testing for AI agents: fuzz, shrink, replay and harden.")
    .version(VERSION)
    .option("-C, --cwd <dir>", "run as if started in <dir>")
    .option("-c, --config <file>", "config file (default faultline.config.yaml)")
    .exitOverride();
  const ctx = () => { const c = getCtx(); const cwd = program.opts().cwd as string | undefined; return cwd ? { ...c, cwd: resolve(c.cwd, cwd) } : c; };
  const cfg = () => program.opts().config as string | undefined;
  const act = <A extends unknown[]>(fn: (...a: A) => Promise<number> | number) => async (...a: A) => { done(await fn(...a)); };

  program.command("init").description("scaffold faultline.config.yaml, invariants.ts, tasks.yaml and agent adapter snippets")
    .option("--world <id>", "use a reference world: refunddesk | releasepilot").option("--force", "overwrite existing files")
    .action(act((o) => initCommand(o, ctx())));

  program.command("test").description("run corpus regression, the standard suite, fuzzing and shrinking")
    .option("--k <n>", "trials per scenario", int).option("--fuzz-budget <n>", "fuzz trials", int)
    .option("--max-cost <usd>", "stop fuzzing after this much agent spend", usdArg).option("--concurrency <n>", "parallel trials", int)
    .option("--seed <n>", "fuzzer seed", int, 1).option("--ci", "write report.md and the GitHub job summary").option("--upload", "upload results (FAULTLINE_URL, FAULTLINE_TOKEN)")
    .option("--policy <path>", "Crumple policy to test under").option("--model <name>", "model the agent should use")
    .option("--in-process", "run the built-in reference agent instead of agent.command (reference worlds only)")
    .action(act((o) => testCommand({ ...o, config: cfg(), ...seams }, ctx())));

  program.command("harden").description("have the Engineer propose a policy and write it only if the held-out gate accepts")
    .option("--run <id>", "campaign id or 'latest'", "latest").option("--k <n>", "verification trials", int, 3).option("--concurrency <n>", "parallel trials", int)
    .option("--model <name>", "agent model").option("--upload", "upload the hardening result")
    .action(act((o) => hardenCommand({ ...o, config: cfg() }, ctx())));

  program.command("gateway").description("protect-mode proxy enforcing a Crumple policy on model and MCP traffic")
    .requiredOption("--policy <path>", "crumple.policy.json").option("--port <n>", "listen port", int, 8787).option("--host <host>", "listen host")
    .option("--mcp <name=url>", "upstream MCP server (repeatable)", collect).option("--model-upstream <url>", "model API upstream")
    .option("--record", "keep a replay cache of model traffic")
    .action(act((o) => gatewayCommand({ ...o, modelUpstream: o.modelUpstream }, ctx())));

  program.command("replay").description("re-run a counterexample under the current policy").argument("<counterexampleId>")
    .option("--k <n>", "runs", int, 3).option("--policy <path>").option("--model <name>").option("--in-process")
    .action(act((id, o) => replayCommand(id, { ...o, config: cfg(), ...seams }, ctx())));

  program.command("record").description("record live MCP traffic into .faultline/recordings (agent run or scripted exploration)")
    .option("--mcp <name=url>", "MCP server to record", collect).option("--explore <n>", "call every tool n times with generated arguments instead of running the agent", int)
    .option("--seed <n>", "exploration seed", int, 1)
    .action(act((o) => recordCommand({ ...o, config: cfg() }, ctx())));

  const twin = program.command("twin").description("synthesize and check executable twins of MCP servers");
  twin.command("build").argument("<name>").description("synthesize a twin (Opus) from recordings and run conformance")
    .action(act((name) => twinBuildCommand(name, { config: cfg() }, ctx())));
  twin.command("test").argument("<name>").description("re-run held-out conformance for a saved twin")
    .action(act((name) => twinTestCommand(name, { config: cfg() }, ctx())));

  program.command("mcp-stdio").description("expose an HTTP MCP endpoint (e.g. the gateway) as a stdio MCP server")
    .requiredOption("--url <mcp-url>", "Streamable HTTP MCP endpoint")
    .action(act(async (o) => { const { runStdioBridge } = await import("@faultline/proxy"); await runStdioBridge({ url: o.url }); return 0; }));

  program.command("report").description("re-render a stored run")
    .option("--run <id>", "campaign id or 'latest'", "latest").option("--format <fmt>", "text | md | json", "text")
    .action(act((o) => reportCommand({ ...o, config: cfg() }, ctx())));

  return program;
}

/** Runs the CLI and returns the process exit code. Never throws. */
export async function run(argv: string[], ctx: Ctx = realCtx(), seams: Seams = {}): Promise<number> {
  let code = 0;
  const program = buildProgram(() => ctx, (c) => { code = c; }, seams);
  program.configureOutput({ writeOut: (s) => ctx.out(s.replace(/\n$/, "")), writeErr: (s) => ctx.err(s.replace(/\n$/, "")) });
  try {
    loadDotEnv(ctx.cwd);
    await program.parseAsync(argv);
    return code;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode === 0 ? 0 : 2; // usage errors are Faultline errors, not gate failures
    const s = makeStyle(!!process.stderr.isTTY && !process.env.NO_COLOR);
    if (e instanceof CliError) ctx.err(`${s.red("faultline:")} ${e.message}${e.hint ? `\n  ${s.gray(`hint: ${e.hint}`)}` : ""}`);
    else ctx.err(`${s.red("faultline: unexpected error:")} ${process.env.FAULTLINE_DEBUG ? (e as Error).stack : (e as Error).message}`);
    return 2;
  }
}
