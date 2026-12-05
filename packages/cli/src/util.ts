// Small shared helpers: errors, ANSI styling, fs/json helpers, time/format.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** A user-facing failure: printed as `faultline: <message>` and exits 2. */
export class CliError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) {
    super(message);
    this.name = "CliError";
    this.hint = hint;
  }
}

export interface Style {
  enabled: boolean;
  bold(s: string): string; dim(s: string): string; red(s: string): string; green(s: string): string;
  yellow(s: string): string; cyan(s: string): string; gray(s: string): string; magenta(s: string): string;
}
/** Plain ANSI. Respects NO_COLOR and FORCE_COLOR; off when stdout is not a TTY. */
export function makeStyle(enabled = colorDefault()): Style {
  const w = (o: number, c: number) => (s: string) => (enabled ? `\x1b[${o}m${s}\x1b[${c}m` : s);
  return { enabled, bold: w(1, 22), dim: w(2, 22), red: w(31, 39), green: w(32, 39), yellow: w(33, 39), cyan: w(36, 39), gray: w(90, 39), magenta: w(35, 39) };
}
export function colorDefault(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
  return !!process.stdout.isTTY;
}
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
export const visibleLength = (s: string) => stripAnsi(s).length;
export const padEnd = (s: string, n: number) => s + " ".repeat(Math.max(0, n - visibleLength(s)));
export const padStart = (s: string, n: number) => " ".repeat(Math.max(0, n - visibleLength(s))) + s;

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}
export function writeFile(path: string, content: string): void {
  ensureDir(dirname(path));
  writeFileSync(path, content);
}
export function readJson<T = unknown>(path: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new CliError(`cannot read ${path}: ${(e as Error).message}`);
  }
}
export function readJsonl<T = unknown>(path: string): T[] {
  return readFileSync(path, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as T);
}
export const listFiles = (dir: string, ext: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(ext)).sort() : []);

export const usd = (n: number) => `$${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`;
export const pct = (r: number) => `${Math.round(r * 100)}%`;
export function fmtMs(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `name=url` pairs from repeated --mcp flags */
export function parseMcpFlags(flags: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of flags ?? []) {
    const i = f.indexOf("=");
    if (i <= 0 || !/^https?:\/\//.test(f.slice(i + 1))) throw new CliError(`--mcp expects name=http(s)://url, got "${f}"`);
    out[f.slice(0, i)] = f.slice(i + 1);
  }
  return out;
}
export const envName = (mcpName: string) => `FAULTLINE_MCP_${mcpName.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_URL`;
