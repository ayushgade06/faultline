import { canonicalizeModelRequest, requestHash } from "@faultline/engine";
import type { Clock, FaultEvent, ReplayCache, TraceEventInput } from "@faultline/engine";
import { BASELINE_POLICY, crumpleFetch, systemPrompt } from "@faultline/crumple";
import type { CrumplePolicy } from "@faultline/crumple";

export interface ModelInterceptorOpts {
  upstream: typeof fetch;
  /** e.g. https://api.anthropic.com; when set, request path+query are re-rooted here */
  upstreamBaseUrl?: string;
  cache?: ReplayCache;
  /** serve cached responses on hash hit (misses are forwarded and recorded) */
  replay?: boolean;
  /** store 2xx responses in the cache */
  record?: boolean;
  normalizers?: (string | RegExp)[];
  faults?: { nextModelFault(): FaultEvent | undefined };
  protect?: CrumplePolicy;
  /** defaults to protect.promptClauses */
  promptClauses?: string[];
  clock: Clock;
  /**
   * Clock for the protect layer (model timeouts, retry waits). Real upstream latency is real time, so when
   * `clock` is a compressed virtual clock (fast injected delays) the policy must still time real calls in
   * real time, or every genuine API call looks like a timeout. Defaults to `clock`.
   */
  protectClock?: Clock;
  emit: (e: TraceEventInput) => void;
  onUsage?: (model: string, inTok: number, outTok: number) => void;
}

export interface ModelStats { requests: number; cacheHits: number; inputTokens: number; outputTokens: number }
export type ModelInterceptor = typeof fetch & { getStats(): ModelStats };

type Json = Record<string, any>;
const MESSAGES = /\/v1\/messages\/?$/;
const CACHE_HEADER = "x-faultline-cache";
const jsonHeaders = { "content-type": "application/json" };
const errBody = (type: string, message: string) => JSON.stringify({ type: "error", error: { type, message } });

/** parse SSE text into the JSON `data:` payloads */
export function parseSse(text: string): Json[] {
  const out: Json[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
    if (!data) continue;
    try { out.push(JSON.parse(data)); } catch { /* partial trailing event of a truncated stream */ }
  }
  return out;
}

/** rebuild the final Message from SSE events (partial if the stream was cut) */
export function reconstructMessage(events: Json[]): Json {
  const msg: Json = { content: [], stop_reason: null, usage: {} };
  const partial: string[] = [];
  for (const e of events) {
    if (e.type === "message_start") Object.assign(msg, e.message, { content: [] }), (msg.usage = { ...e.message?.usage });
    else if (e.type === "content_block_start") { msg.content[e.index] = { ...e.content_block }; partial[e.index] = ""; }
    else if (e.type === "content_block_delta") {
      const b = msg.content[e.index];
      if (!b) continue;
      if (e.delta.type === "text_delta") b.text = (b.text ?? "") + e.delta.text;
      else if (e.delta.type === "input_json_delta") partial[e.index] += e.delta.partial_json;
    } else if (e.type === "content_block_stop") {
      const b = msg.content[e.index];
      if (b?.type === "tool_use" && partial[e.index]) { try { b.input = JSON.parse(partial[e.index]!); } catch { b.input = {}; } }
    } else if (e.type === "message_delta") {
      msg.stop_reason = e.delta?.stop_reason ?? msg.stop_reason;
      Object.assign(msg.usage, e.usage);
    }
  }
  return msg;
}

function summarize(msg: Json) {
  const blocks: Json[] = Array.isArray(msg.content) ? msg.content.filter(Boolean) : [];
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
  const toolUses = blocks.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input ?? {} }));
  return {
    stopReason: (msg.stop_reason ?? null) as string | null,
    ...(text ? { text } : {}),
    toolUses,
    usage: { inputTokens: msg.usage?.input_tokens ?? 0, outputTokens: msg.usage?.output_tokens ?? 0 },
    model: (msg.model ?? "") as string,
  };
}

/** pass the body through chunk-for-chunk; call done(fullText) just before the stream closes */
function tap(res: Response, done: (text: string) => void): Response {
  if (!res.body) { done(""); return res; }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let acc = "";
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      const r = await reader.read();
      if (r.done) {
        acc += dec.decode();
        try { done(acc); } finally { c.close(); }
      } else {
        acc += dec.decode(r.value, { stream: true });
        c.enqueue(r.value);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

const HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "accept-encoding", "content-encoding", "keep-alive"]);
const headersObj = (h: Headers) => { const o: Record<string, string> = {}; h.forEach((v, k) => { if (!HOP.has(k)) o[k] = v; }); return o; };

/** drop the SSE tail so the stream ends mid-response without message_stop */
function truncateSse(text: string): string {
  const events = text.split(/\r?\n\r?\n/).filter((b) => b.trim());
  return events.slice(0, Math.max(1, Math.floor(events.length / 2))).join("\n\n") + "\n\n";
}

export function createModelInterceptor(opts: ModelInterceptorOpts): ModelInterceptor {
  const { clock, emit } = opts;
  const stats: ModelStats = { requests: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0 };
  const clauses = opts.promptClauses ?? opts.protect?.promptClauses ?? [];
  const keep = opts.record || opts.replay;
  let step = 0;
  let modelCalls = 0;

  const hashOf = (body: string) => requestHash(canonicalizeModelRequest(body, opts.normalizers));

  /** innermost: rewrite URL, forward headers unchanged, record 2xx */
  const forward = async (url: string, init: RequestInit, hash: string): Promise<Response> => {
    const u = new URL(url);
    const target = opts.upstreamBaseUrl ? opts.upstreamBaseUrl.replace(/\/$/, "") + u.pathname + u.search : url;
    const headers = new Headers(init.headers);
    headers.delete("accept-encoding"); // body is relayed decoded
    const res = await opts.upstream(target, { ...init, headers });
    if (!keep || !opts.cache || !res.ok) return res;
    const cache = opts.cache;
    const hdrs = headersObj(res.headers);
    return tap(res, (body) => cache.set(hash, { status: res.status, headers: hdrs, body, recordedAt: new Date().toISOString() }));
  };

  /** fault -> replay -> upstream (one invocation per attempt, so protect retries re-roll faults) */
  const inner: typeof fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = String(init.body ?? "");
    const hash = hashOf(body);
    const stream = JSON.parse(body).stream === true;
    const f = opts.faults?.nextModelFault();
    const nth = ++modelCalls;
    if (f) emit({ type: "fault_injected", target: "model", nth, fault: f.fault, params: f.params });
    const p = f?.params ?? {};
    switch (f?.fault) {
      case "model_rate_limit":
        return new Response(errBody("rate_limit_error", "Faultline injected rate limit"), {
          status: 429,
          headers: { ...jsonHeaders, "retry-after": String(typeof p.retryAfterS === "number" ? p.retryAfterS : 2) },
        });
      case "model_overloaded":
        return new Response(errBody("overloaded_error", "Faultline injected overload"), { status: 529, headers: jsonHeaders });
      case "model_timeout":
        await clock.sleep(typeof p.ms === "number" ? p.ms : 60000);
        return new Response(errBody("timeout_error", "Faultline injected timeout"), { status: 504, headers: jsonHeaders });
    }

    let res: Response | undefined;
    if (opts.replay && opts.cache) {
      const hit = opts.cache.get(hash);
      if (hit) {
        stats.cacheHits++;
        emit({ type: "cache_hit", hash, step });
        res = new Response(hit.body, {
          status: hit.status,
          headers: { ...hit.headers, "content-type": stream ? "text/event-stream" : hit.headers["content-type"] ?? "application/json", [CACHE_HEADER]: "hit" },
        });
      }
    }
    res ??= await forward(url, init, hash);

    if (f?.fault === "truncated_stream" && res.ok) {
      const text = await res.text();
      const cut = res.headers.get("content-type")?.includes("event-stream") ? truncateSse(text) : text.slice(0, Math.floor(text.length / 2));
      const h = new Headers(res.headers);
      h.set("x-faultline-fault", "truncated_stream");
      return new Response(cut, { status: res.status, headers: h });
    }
    return res;
  };

  const protectedFetch = opts.protect
    ? crumpleFetch(inner, opts.protect, { clock: opts.protectClock ?? clock, onAction: (a) => emit({ type: "policy_action", target: a.target, action: a.action, detail: a.detail }) })
    : inner;

  const withClauses = (body: Json): Json => {
    if (!clauses.length) return body;
    const rules = systemPrompt("", { ...BASELINE_POLICY, promptClauses: clauses }).trimStart();
    const s = body.system;
    if (Array.isArray(s)) return { ...body, system: [...s, { type: "text", text: rules }] };
    return { ...body, system: s ? systemPrompt(String(s), { ...BASELINE_POLICY, promptClauses: clauses }) : rules };
  };

  const fn: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const u = new URL(req.url);
    const upstreamUrl = opts.upstreamBaseUrl ? opts.upstreamBaseUrl.replace(/\/$/, "") + u.pathname + u.search : req.url;
    if (req.method !== "POST" || !MESSAGES.test(u.pathname)) {
      // non-message endpoints (count_tokens, models, ...) are forwarded untouched
      const headers = new Headers(req.headers);
      headers.delete("accept-encoding");
      return opts.upstream(upstreamUrl, { method: req.method, headers, body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.text(), signal: req.signal });
    }

    const raw = await req.text();
    const parsed = JSON.parse(raw) as Json;
    const body = clauses.length ? JSON.stringify(withClauses(parsed)) : raw;
    const model = String(parsed.model ?? "");
    const myStep = ++step;
    stats.requests++;
    emit({ type: "model_request", step: myStep, model, hash: hashOf(body) });

    const headers = new Headers(req.headers);
    headers.delete("content-length");
    const res = await protectedFetch(req.url, { method: "POST", headers, body, signal: req.signal });

    if (!res.ok) {
      const text = await res.text();
      let message = text;
      try { message = JSON.parse(text).error?.message ?? text; } catch { /* non-JSON error body */ }
      emit({ type: "model_error", step: myStep, status: res.status, message });
      return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    const cached = res.headers.get(CACHE_HEADER) === "hit";
    return tap(res, (text) => {
      const sse = res.headers.get("content-type")?.includes("event-stream");
      let msg: Json;
      try { msg = sse ? reconstructMessage(parseSse(text)) : JSON.parse(text); } catch { msg = {}; }
      const s = summarize(msg);
      emit({ type: "model_response", step: myStep, stopReason: s.stopReason, ...(s.text ? { text: s.text } : {}), toolUses: s.toolUses, usage: s.usage, ...(cached ? { cached: true } : {}) });
      if (!cached) {
        stats.inputTokens += s.usage.inputTokens;
        stats.outputTokens += s.usage.outputTokens;
        opts.onUsage?.(s.model || model, s.usage.inputTokens, s.usage.outputTokens);
      }
    });
  };
  return Object.assign(fn, { getStats: () => ({ ...stats }) });
}
