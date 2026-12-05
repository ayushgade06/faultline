import { loadConfig } from "./config.ts";
import type { Ctx } from "./context.ts";
import { renderMarkdown, renderReport } from "./report.ts";
import { readSummary, resolveRun } from "./store.ts";
import { CliError, makeStyle } from "./util.ts";

/** `faultline report`: re-render a stored run (terminal by default, or md/json). */
export function reportCommand(o: { config?: string; run?: string; format?: string }, ctx: Ctx): number {
  const { dir } = loadConfig(ctx.cwd, o.config);
  const run = resolveRun(dir, o.run ?? "latest");
  const s = readSummary(run.path);
  const f = o.format ?? "text";
  if (f === "json") ctx.out(JSON.stringify(s, null, 2));
  else if (f === "md") ctx.out(renderMarkdown(s));
  else if (f === "text") ctx.out(renderReport(s, makeStyle(), `.faultline/runs/${run.id}`));
  else throw new CliError(`unknown format "${f}"`, "use md, json or text");
  return 0;
}
