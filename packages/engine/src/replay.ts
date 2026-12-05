import { createHash } from "node:crypto";
import { canonicalJson } from "./schedule.ts";

/** Stable string for a model request body: drops `metadata`, sorts keys, then applies normalizers. */
export function canonicalizeModelRequest(body: unknown, normalizers: (string | RegExp)[] = []): string {
  const parsed = typeof body === "string" ? JSON.parse(body) : body;
  let obj = parsed;
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    const { metadata: _m, ...rest } = obj as Record<string, unknown>;
    obj = rest;
  }
  let s = canonicalJson(obj);
  for (const n of normalizers) s = typeof n === "string" ? s.split(n).join("<norm>") : s.replace(new RegExp(n.source, n.flags.includes("g") ? n.flags : n.flags + "g"), "<norm>");
  return s;
}

export function requestHash(canonical: string): string {
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

export interface CachedResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  recordedAt: string;
}

export class ReplayCache {
  hits = 0;
  misses = 0;
  private map = new Map<string, CachedResponse>();
  /** counts a hit/miss */
  get(hash: string): CachedResponse | undefined {
    const r = this.map.get(hash);
    if (r) this.hits++;
    else this.misses++;
    return r;
  }
  set(hash: string, r: CachedResponse): void {
    this.map.set(hash, r);
  }
  has(hash: string): boolean {
    return this.map.has(hash);
  }
  get size(): number {
    return this.map.size;
  }
  toJSONL(): string {
    return [...this.map].map(([hash, r]) => JSON.stringify({ hash, ...r })).join("\n");
  }
  static fromJSONL(text: string): ReplayCache {
    const c = new ReplayCache();
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const { hash, ...r } = JSON.parse(line);
      c.set(hash, r);
    }
    return c;
  }
}
