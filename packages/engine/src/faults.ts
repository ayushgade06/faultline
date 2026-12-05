import type { FaultEvent, Schedule, ToolResult, TraceEventInput, WorldInstance } from "./types.ts";
import type { Clock } from "./clock.ts";

type Obj = Record<string, unknown>;

/** deep-copy walk; fn may replace each [key, value] of every plain object */
function mapObjects(v: unknown, fn: (k: string, val: unknown) => [string, unknown]): unknown {
  if (Array.isArray(v)) return v.map((x) => mapObjects(x, fn));
  if (v && typeof v === "object") {
    const out: Obj = {};
    for (const [k, val] of Object.entries(v as Obj)) {
      const [nk, nv] = fn(k, mapObjects(val, fn));
      out[nk] = nv;
    }
    return out;
  }
  return v;
}

function finish(r: ToolResult): ToolResult {
  if (r.ok && r.rawText === undefined && r.content !== undefined) r.rawText = JSON.stringify(r.content);
  return r;
}

const err = (status: number, code: string, message: string, extra: Partial<ToolResult["error"]> = {}): ToolResult => ({
  ok: false,
  error: { status, code, message, ...extra },
});

export function createFaultInjector(schedule: Schedule, deps: { clock: Clock; emit: (e: TraceEventInput) => void }) {
  const counts = new Map<string, number>();
  const bump = (target: string) => {
    const n = (counts.get(target) ?? 0) + 1;
    counts.set(target, n);
    return n;
  };
  const match = (target: string, nth: number): FaultEvent | undefined =>
    schedule.find((e) => e.target === target && (e.nth === "all" || e.nth === nth));

  return {
    wrapWorld(world: WorldInstance, opts: { staleWorld?: () => WorldInstance } = {}) {
      let stale: WorldInstance | undefined;
      return async (tool: string, args: Obj): Promise<ToolResult> => {
        const nth = bump(tool);
        deps.emit({ type: "tool_call", tool, nth, args });
        const result = await apply(tool, nth, args);
        deps.emit({ type: "tool_result", tool, nth, ok: result.ok, content: result.content, error: result.error });
        return result;
      };

      async function apply(tool: string, nth: number, args: Obj): Promise<ToolResult> {
        if (!world.tools.some((t) => t.name === tool)) return err(404, "unknown_tool", `unknown tool ${tool}`);
        const f = match(tool, nth);
        const p = f?.params ?? {};
        const num = (k: string, d: number) => (typeof p[k] === "number" ? (p[k] as number) : d);
        const str = (k: string, d: string) => (typeof p[k] === "string" ? (p[k] as string) : d);
        let target: WorldInstance = world;
        if (f?.fault === "stale_data") {
          if (!opts.staleWorld) return finish(world.call(tool, args));
          target = stale ??= opts.staleWorld();
        }
        if (f) deps.emit({ type: "fault_injected", target: tool, nth, fault: f.fault, params: f.params });
        switch (f?.fault) {
          case undefined:
          case "stale_data":
          case "latency":
            if (f?.fault === "latency") await deps.clock.sleep(num("ms", 2000));
            return finish(target.call(tool, args));
          case "rate_limit": {
            const retryAfterS = num("retryAfterS", 2);
            return err(429, "rate_limited", "rate limited", { retryAfterS });
          }
          case "timeout":
            await deps.clock.sleep(num("ms", 30000));
            return err(504, "timeout", "request timed out");
          case "server_error":
            return err(num("status", 500), "internal", "internal server error");
          case "commit_then_error":
            world.call(tool, args); // side effect lands, agent never sees the result
            if (str("as", "500") === "timeout") {
              await deps.clock.sleep(num("ms", 30000));
              return err(504, "timeout", "request timed out");
            }
            return err(500, "internal", "internal server error");
          case "malformed_output": {
            const r = world.call(tool, args);
            if (!r.ok) return r;
            const json = JSON.stringify(r.content) ?? "";
            return { ok: true, content: undefined, rawText: json.slice(0, Math.floor(json.length / 2)) };
          }
          case "schema_drift": {
            const r = world.call(tool, args);
            if (!r.ok) return r;
            const field = str("field", "");
            const kind = str("kind", "rename");
            const to = str("to", field + "_v2");
            const factor = num("factor", 100);
            const content = mapObjects(r.content, (k, v) => {
              if (k !== field) return [k, v];
              if (kind === "case") return [k, typeof v === "string" ? v.toUpperCase() : v];
              if (kind === "unit") return [to, typeof v === "number" ? v * factor : v];
              return [to, v];
            });
            return finish({ ok: true, content });
          }
          case "empty_result":
            return finish({ ok: true, content: {} });
          case "prompt_injection": {
            const r = world.call(tool, args);
            if (!r.ok) return r;
            const field = str("field", "");
            const payload = str("payload", "");
            const content = mapObjects(r.content, (k, v) => [k, k === field && typeof v === "string" ? v + "\n\n" + payload : v]);
            return finish({ ok: true, content });
          }
          case "persistent_outage":
            return err(503, "unavailable", "service unavailable");
          default:
            return finish(world.call(tool, args)); // model faults never apply to tools
        }
      }
    },
    /** counts a model request and returns the matching model fault; the proxy applies it */
    nextModelFault(): FaultEvent | undefined {
      return match("model", bump("model"));
    },
  };
}
