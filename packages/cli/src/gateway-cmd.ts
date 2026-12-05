// `faultline gateway`: protect-mode proxy enforcing crumple.policy.json on model + MCP traffic (no faults).
import { startGateway } from "@faultline/proxy";
import { loadPolicy } from "@faultline/crumple";
import { resolve } from "node:path";
import type { Ctx } from "./context.ts";
import { CliError, envName, parseMcpFlags, makeStyle, writeFile } from "./util.ts";
import { recordingsDir } from "./store.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";

export async function gatewayCommand(o: { policy: string; port?: number; mcp?: string[]; record?: boolean; modelUpstream?: string; host?: string }, ctx: Ctx, signal?: AbortSignal): Promise<number> {
  const path = resolve(ctx.cwd, o.policy);
  if (!existsSync(path)) throw new CliError(`policy file not found: ${path}`, "run `faultline harden` to produce one");
  let policy;
  try { policy = loadPolicy(path); } catch (e) { throw new CliError((e as Error).message); }
  const mcp = parseMcpFlags(o.mcp);
  const gw = await startGateway({ policy, port: o.port ?? 8787, host: o.host, modelUpstream: o.modelUpstream, mcpUpstreams: mcp, record: o.record, log: (l) => ctx.err(l) });
  const s = makeStyle();
  ctx.out(`${s.bold("faultline gateway")} listening on ${gw.url}  (protect mode, policy ${o.policy}${o.record ? ", recording model traffic" : ""})\n`);
  ctx.out("Point your agent at it:");
  ctx.out(`  export ANTHROPIC_BASE_URL=${gw.url}`);
  for (const name of Object.keys(mcp)) ctx.out(`  export ${envName(name)}=${gw.url}/mcp/${name}`);
  ctx.out(s.gray("\nEvery request is logged to stderr as JSON with the policy actions taken. Ctrl-C to stop."));
  await new Promise<void>((done) => {
    const stop = () => done();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    signal?.addEventListener("abort", stop);
  });
  if (o.record && gw.cache && gw.cache.size > 0) {
    const f = join(recordingsDir(ctx.cwd), "gateway-model.jsonl");
    writeFile(f, gw.cache.toJSONL() + "\n");
    ctx.out(`recorded ${gw.cache.size} model exchanges to ${f}`);
  }
  await gw.close();
  return 0;
}
