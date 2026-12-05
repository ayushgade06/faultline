import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Ctx } from "../context.ts";

export const AGENT = resolve(import.meta.dirname, "agent.mjs");

export function bufferCtx(cwd: string, env: NodeJS.ProcessEnv = {}): Ctx & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [], stderr: string[] = [];
  return { cwd, env, stdout, stderr, out: (s) => void stdout.push(s), err: (s) => void stderr.push(s) };
}

export function tmpProject(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "faultline-cli-"));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  return dir;
}

export const agentConfig = (modelUrl: string, extra = "") => `world: refunddesk
agent:
  command: node "${AGENT}"
  timeoutSec: 60
model:
  upstreamUrl: ${modelUrl}
fuzz:
  concurrency: 4
gate:
  minScore: 0
${extra}`;
