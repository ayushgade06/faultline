import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** I/O seam so commands are testable: tests pass buffers, the real CLI passes process streams. */
export interface Ctx {
  cwd: string;
  out(s: string): void;
  err(s: string): void;
  env: NodeJS.ProcessEnv;
}
export function realCtx(cwd = process.cwd()): Ctx {
  return { cwd, out: (s) => void process.stdout.write(s + "\n"), err: (s) => void process.stderr.write(s + "\n"), env: process.env };
}
/** best-effort `git <args>` in cwd; undefined when git or the repo is missing */
export function git(cwd: string, args: string): string | undefined {
  try { return execFileSync("git", args.split(" "), { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || undefined; } catch { return undefined; }
}
/** load `.env` from the working directory when present (explicit env vars win) */
export function loadDotEnv(cwd: string): void {
  const f = resolve(cwd, ".env");
  if (existsSync(f)) { try { process.loadEnvFile(f); } catch { /* malformed .env: ignore */ } }
}
