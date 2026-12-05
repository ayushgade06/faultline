import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export const MESSAGE = {
  id: "msg_fake1", type: "message", role: "assistant", model: "claude-haiku-5-5",
  content: [
    { type: "text", text: "Looking it up.", citations: null },
    { type: "tool_use", id: "toolu_1", name: "lookup", input: { order: "A-1" } },
  ],
  stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 12, output_tokens: 7 },
};

const sse = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify({ type, ...(data as object) })}\n\n`;
export const SSE_TEXT = [
  sse("message_start", { message: { ...MESSAGE, content: [], stop_reason: null, usage: { input_tokens: 12, output_tokens: 1 } } }),
  sse("content_block_start", { index: 0, content_block: { type: "text", text: "", citations: null } }),
  sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Looking " } }),
  sse("content_block_delta", { index: 0, delta: { type: "text_delta", text: "it up." } }),
  sse("content_block_stop", { index: 0 }),
  sse("content_block_start", { index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "lookup", input: {} } }),
  sse("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '{"order":' } }),
  sse("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: '"A-1"}' } }),
  sse("content_block_stop", { index: 1 }),
  sse("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 7 } }),
  sse("message_stop", {}),
].join("");

export interface Seen { url: string; headers: Record<string, string | string[] | undefined>; body: any }

/** Minimal fake Anthropic API. `failures` is a queue of statuses to answer with before succeeding. */
export async function startFakeAnthropic() {
  const seen: Seen[] = [];
  const failures: { status: number; retryAfter?: string }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ url: req.url ?? "", headers: req.headers, body });
      const f = failures.shift();
      if (f) {
        res.writeHead(f.status, { "content-type": "application/json", ...(f.retryAfter ? { "retry-after": f.retryAfter } : {}) });
        return res.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "slow down" } }));
      }
      if (body.stream) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        // two writes so chunks are not trivially one buffer
        const mid = Math.floor(SSE_TEXT.length / 2);
        res.write(SSE_TEXT.slice(0, mid));
        setTimeout(() => res.end(SSE_TEXT.slice(mid)), 2);
      } else {
        res.writeHead(200, { "content-type": "application/json", "request-id": "req_fake" });
        res.end(JSON.stringify(MESSAGE));
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen, failures,
    close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
}
