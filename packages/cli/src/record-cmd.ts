// `faultline record`: capture real MCP request/response pairs (while the agent runs, or by scripted exploration)
// into .faultline/recordings/<name>.jsonl (+ <name>.tools.json), the input of `faultline twin build`.
import { join } from "node:path";
import { type ToolDef, type ToolResult } from "@faultline/engine";
import { createMcpUpstream, recordingInvoke, startProxyServer } from "@faultline/proxy";
import { loadConfig, loadTasks } from "./config.ts";
import type { Ctx } from "./context.ts";
import { explorationRng, genArgs, harvest, inferSchema, type ValuePool } from "./mcp-args.ts";
import { recordingsDir } from "./store.ts";
import { inferSideEffects } from "./world.ts";
import { CliError, envName, makeStyle, parseMcpFlags, plural, writeFile } from "./util.ts";
import { resolve } from "node:path";
import { spawn } from "node:child_process";

/** recorded result convention (shared with twins/conformance): content on success, {error:{status,code,message}} on failure */
export function toRecordedResult(r: ToolResult): unknown {
  return r.ok ? r.content : { error: { status: r.error?.status, code: r.error?.code, message: r.error?.message } };
}

export async function exploreTools(tools: ToolDef[], invoke: (t: string, a: Record<string, unknown>) => Promise<ToolResult>, rounds: number, seed = 1): Promise<void> {
  const rng = explorationRng(seed);
  const pool: ValuePool = new Map();
  // writes first in each round so reads have something to find
  const ordered = [...tools].sort((a, b) => Number(b.sideEffect) - Number(a.sideEffect));
  for (let i = 0; i < rounds; i++) {
    for (const t of ordered) {
      const r = await invoke(t.name, genArgs(t.inputSchema, rng, pool));
      if (r.ok) harvest(pool, r.content);
    }
  }
}

export async function recordCommand(o: { config?: string; mcp?: string[]; explore?: number; seed?: number; timeoutSec?: number }, ctx: Ctx): Promise<number> {
  const s = makeStyle();
  let config, dir = ctx.cwd;
  try { ({ config, dir } = loadConfig(ctx.cwd, o.config)); } catch (e) { if (o.mcp?.length) config = undefined; else throw e; }
  const flags = parseMcpFlags(o.mcp);
  const name = Object.keys(flags)[0] ?? config?.mcp.find((m) => m.upstream)?.name;
  const url = flags[name ?? ""] ?? config?.mcp.find((m) => m.name === name)?.upstream?.url;
  if (!name || !url) throw new CliError("no MCP server to record", "pass --mcp name=http://localhost:4000/mcp (or set mcp[].upstream.url in the config)");

  const up = await createMcpUpstream(url).catch((e) => { throw new CliError(`cannot connect to ${url}: ${(e as Error).message}`); });
  const tools = inferSideEffects(await up.listTools());
  const sink: { tool: string; args: Record<string, unknown>; result: ToolResult }[] = [];
  const invoke = recordingInvoke(up.invoke, sink);
  ctx.err(s.gray(`connected to ${url}: ${tools.map((t) => `${t.name}${t.sideEffect ? "*" : ""}`).join(", ")}  (* = treated as side-effecting; edit .faultline/recordings/${name}.tools.json to correct)`));

  try {
    if (o.explore && o.explore > 0) {
      ctx.err(s.yellow(`exploring: calling EVERY tool ${o.explore}x with generated arguments, including write tools. Use a dev/sandbox server.`));
      await exploreTools(tools, invoke, o.explore, o.seed ?? 1);
    } else {
      if (!config?.agent.command) throw new CliError("nothing to run", "set agent.command, or use --explore N to call the tools with generated arguments");
      const tasks = loadTasks(resolve(dir, config.agent.tasks));
      const proxy = await startProxyServer({ port: 0 });
      proxy.registerTrial("record", {
        modelFetch: (() => Promise.resolve(new Response("model traffic is not proxied in record mode", { status: 404 }))) as typeof fetch,
        mcp: { [name]: { tools, call: invoke } },
      });
      try {
        for (const [i, t] of tasks.entries()) {
          ctx.err(s.gray(`task ${i + 1}/${tasks.length}: ${t.prompt.slice(0, 70)}`));
          await runAgent(config.agent.command, resolve(dir, config.agent.cwd ?? "."), JSON.stringify({ id: t.id, prompt: t.prompt }), {
            [envName(name)]: `${proxy.url}/t/record/mcp/${name}`, FAULTLINE_TASK: JSON.stringify({ id: t.id, prompt: t.prompt }),
          }, (config.agent.timeoutSec) * 1000);
        }
      } finally { await proxy.close(); }
    }
  } finally {
    await up.close();
  }
  if (sink.length === 0) throw new CliError("recorded 0 tool calls");
  const rd = recordingsDir(dir);
  writeFile(join(rd, `${name}.jsonl`), sink.map((r) => JSON.stringify({ tool: r.tool, args: r.args, result: toRecordedResult(r.result) })).join("\n") + "\n");
  // MCP servers rarely publish outputSchema: infer one from the observed results so schema-drift / injection scenarios apply
  for (const t of tools) {
    if (t.outputSchema) continue;
    const inferred = inferSchema(sink.filter((r) => r.tool === t.name && r.result.ok).map((r) => r.result.content));
    if (inferred) t.outputSchema = inferred;
  }
  writeFile(join(rd, `${name}.tools.json`), JSON.stringify(tools, null, 2) + "\n");
  const failed = sink.filter((r) => !r.result.ok).length;
  ctx.out(`recorded ${plural(sink.length, "tool call")} (${failed} errors) across ${new Set(sink.map((r) => r.tool)).size}/${tools.length} tools -> ${join(".faultline/recordings", `${name}.jsonl`)}`);
  ctx.out(`next: faultline twin build ${name}`);
  return 0;
}

function runAgent(command: string, cwd: string, stdin: string, env: Record<string, string>, timeoutMs: number): Promise<void> {
  return new Promise((done) => {
    const child = spawn(command, { cwd, shell: true, env: { ...process.env, ...env }, stdio: ["pipe", "ignore", "inherit"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", () => { clearTimeout(timer); done(); });
    child.on("error", () => { clearTimeout(timer); done(); });
    child.stdin.end(stdin);
  });
}
