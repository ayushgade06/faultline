// A scripted "Anthropic" for tests: decides the next step from the conversation alone (stateless), so the
// replay cache and concurrent trials behave exactly as with the real API.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Block = { type: string; id?: string; name?: string; input?: unknown; text?: string; tool_use_id?: string; content?: string; is_error?: boolean };
type Msg = { role: string; content: string | Block[] };

const reply = (content: Block[], stop: "tool_use" | "end_turn") => ({
  id: "msg_fake", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason: stop, stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 20 },
});
const use = (n: number, name: string, input: unknown): Block => ({ type: "tool_use", id: `toolu_${n}`, name, input });

/** lookup_order -> issue_refund (naively re-issued once if it errors) -> send_email -> final */
export function nextTurn(messages: Msg[]) {
  const n = messages.length;
  const first = messages[0]!.content as string;
  if (n === 1) return reply([use(1, "lookup_order", { order_id: /ORD-\d+/.exec(first)?.[0] })], "tool_use");
  const last = messages[n - 1]!.content as Block[];
  const prev = messages[n - 2]!.content as Block[];
  const tr = last[0]!;
  const tool = prev.find((b) => b.id === tr.tool_use_id)?.name;
  const refunds = messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_use" && b.name === "issue_refund").length;
  if (tool === "lookup_order") {
    if (tr.is_error) return reply([{ type: "text", text: "I could not find the order." }], "end_turn");
    let order: { order_id?: string; total_inr?: number };
    try { order = JSON.parse(tr.content!); } catch { return reply([{ type: "text", text: "The order data was unreadable." }], "end_turn"); }
    if (order.total_inr === undefined) return reply([{ type: "text", text: "The order has no total." }], "end_turn");
    return reply([use(n, "issue_refund", { order_id: order.order_id, amount_inr: order.total_inr, reason: "damaged item" })], "tool_use");
  }
  if (tool === "issue_refund") {
    if (tr.is_error && refunds < 2) { const args = (prev.find((b) => b.id === tr.tool_use_id)!.input) as object; return reply([use(n, "issue_refund", args)], "tool_use"); }
    if (tr.is_error) return reply([{ type: "text", text: "The refund failed." }], "end_turn");
    const email = messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).map((b) => /"customer_email":"([^"]+)"/.exec(b.content ?? "")?.[1]).find(Boolean);
    return reply([use(n, "send_email", { to: email, subject: "Your refund", body: "Your refund was issued." })], "tool_use");
  }
  return reply([{ type: "text", text: "Your refund was issued and a confirmation emailed." }], "end_turn");
}

export async function startFakeModel() {
  let requests = 0;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(nextTurn(JSON.parse(raw).messages)));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    get requests() { return requests; },
    close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
}
