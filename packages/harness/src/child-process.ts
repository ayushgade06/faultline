import { spawn } from "node:child_process";
import type { RawTrial, TrialExecutor, TrialInput } from "@faultline/engine";
import { startProxyServer } from "@faultline/proxy";
import { prepareTrial, type ExecutorDeps } from "./trial.ts";

export interface ChildProcessDeps extends ExecutorDeps {
  /** shell command that starts the user's agent, e.g. "node dist/agent.js" */
  command: string;
  cwd?: string;
  timeoutSec?: number;
  /** MCP server name the agent expects (env FAULTLINE_MCP_<NAME>_URL) */
  mcpName: string;
  env?: Record<string, string>;
}

/**
 * Runs a BYO agent (any language) as a child process per trial. The agent talks to the same
 * interceptor + tool pipeline as in-process trials, served over HTTP:
 *   ANTHROPIC_BASE_URL=<proxy>/t/<trialId>   FAULTLINE_MCP_<NAME>_URL=<proxy>/t/<trialId>/mcp/<name>
 * Contract: task JSON on stdin (and FAULTLINE_TASK); last stdout line {"final": "..."}.
 */
export async function createChildProcessExecutor(deps: ChildProcessDeps): Promise<{ execute: TrialExecutor; close(): Promise<void>; url: string }> {
  const server = await startProxyServer({ port: 0 });
  const execute: TrialExecutor = async (input: TrialInput): Promise<RawTrial> => {
    const t = prepareTrial(input, deps);
    server.registerTrial(input.trialId, { modelFetch: t.modelFetch, mcp: { [deps.mcpName]: { tools: t.tools, call: t.callTool } } });
    const base = `${server.url}/t/${encodeURIComponent(input.trialId)}`;
    const taskJson = JSON.stringify({ prompt: t.task.prompt, id: t.task.id });
    try {
      const { final, error } = await runChild(deps, taskJson, {
        ANTHROPIC_BASE_URL: base,
        [`FAULTLINE_MCP_${deps.mcpName.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_URL`]: `${base}/mcp/${deps.mcpName}`,
        FAULTLINE_TASK: taskJson,
        FAULTLINE_TRIAL_ID: input.trialId,
      });
      return t.finish(final ?? "", error === undefined ? undefined : new Error(error));
    } finally {
      server.unregisterTrial(input.trialId);
    }
  };
  return { execute, close: () => server.close(), url: server.url };
}

function runChild(deps: ChildProcessDeps, stdin: string, env: Record<string, string>): Promise<{ final?: string; error?: string }> {
  return new Promise((resolve) => {
    const child = spawn(deps.command, { cwd: deps.cwd, shell: true, env: { ...process.env, ...deps.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve({ error: `agent timed out after ${deps.timeoutSec ?? 120}s` }); }, (deps.timeoutSec ?? 120) * 1000);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(timer); resolve({ error: `failed to start agent: ${e.message}` }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = out.trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
      try {
        const j = line ? JSON.parse(line) : undefined;
        if (j && typeof j.final === "string") return resolve({ final: j.final });
        if (j && j.error) return resolve({ error: String(j.error) });
      } catch { /* fall through */ }
      resolve({ error: `agent exited ${code} without a {"final"} line. stderr: ${err.slice(-500)}` });
    });
    child.stdin.end(stdin);
  });
}
