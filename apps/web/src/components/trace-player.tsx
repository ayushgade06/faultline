"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Cpu, Wrench, Zap, Shield } from "lucide-react";
import type { TraceEvent } from "@faultline/engine";
import { LANES, laneOf, summarize, type Lane } from "@/lib/trace";

const LANE_META: Record<Lane, { label: string; icon: typeof Cpu; dot: string; text: string }> = {
  model: { label: "Model", icon: Cpu, dot: "bg-fg", text: "text-fg" },
  tool: { label: "Tool", icon: Wrench, dot: "bg-muted", text: "text-muted" },
  fault: { label: "Fault", icon: Zap, dot: "bg-fault", text: "text-fault" },
  policy: { label: "Policy", icon: Shield, dot: "bg-policy", text: "text-policy" },
};

function tone(e: TraceEvent) {
  if (e.type === "tool_result" && !e.ok) return "bg-fail";
  if (e.type === "model_error" || e.type === "error") return "bg-fail";
  return LANE_META[laneOf(e)].dot;
}

export function TracePlayer({ events, divergeAt, controlNote }: {
  events: TraceEvent[];
  divergeAt: number | null;
  controlNote?: string;
}) {
  const [i, setI] = useState(divergeAt ?? 0);
  const n = events.length;
  const go = useCallback((to: number) => setI(Math.max(0, Math.min(n - 1, to))), [n]);
  const rootRef = useRef<HTMLDivElement>(null);

  const mounted = useRef(false);
  useEffect(() => {
    // only follow the cursor after the first render, so page load never jumps
    if (!mounted.current) { mounted.current = true; return; }
    rootRef.current?.querySelectorAll<HTMLElement>(`[data-step="${i}"]`).forEach((el) => el.scrollIntoView({ block: "nearest", inline: "nearest" }));
  }, [i]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const el = ev.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if (ev.key === "ArrowRight") { ev.preventDefault(); setI((x) => Math.min(n - 1, x + 1)); }
      else if (ev.key === "ArrowLeft") { ev.preventDefault(); setI((x) => Math.max(0, x - 1)); }
      else if (ev.key === "Home") { ev.preventDefault(); setI(0); }
      else if (ev.key === "End") { ev.preventDefault(); setI(n - 1); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [n]);

  if (!n) return <p className="p-4 text-sm text-muted">No trace was persisted for this counterexample.</p>;
  const cur = events[i];
  const lane = laneOf(cur);
  const L = LANE_META[lane];

  return (
    <div ref={rootRef}>
      {/* controls */}
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous step"
            className="rounded-chip border border-line-strong p-1.5 hover:bg-raised disabled:opacity-40"><ChevronLeft size={16} aria-hidden /></button>
          <button type="button" onClick={() => go(i + 1)} disabled={i === n - 1} aria-label="Next step"
            className="rounded-chip border border-line-strong p-1.5 hover:bg-raised disabled:opacity-40"><ChevronRight size={16} aria-hidden /></button>
        </div>
        <p className="tnum font-mono text-xs text-muted" aria-live="polite">
          Step {i + 1} of {n}{divergeAt === i ? ", divergence from control" : ""}
        </p>
        {divergeAt != null && divergeAt !== i && (
          <button type="button" onClick={() => go(divergeAt)} className="flex items-center gap-1.5 text-xs text-muted hover:text-fg">
            <span className="hazard-stripe inline-block h-3 w-1.5" aria-hidden /> Jump to divergence
          </button>
        )}
        <p className="ml-auto hidden text-2xs text-faint sm:block">Use ← and → to step, Home and End to jump</p>
      </div>

      {/* desktop: lanes as rows, events as columns */}
      <div className="hidden overflow-x-auto md:block">
        <div className="grid " style={{ gridTemplateColumns: `6rem repeat(${n}, minmax(22px, 1fr))`, minWidth: n * 22 + 96 }}>
          {LANES.map((ln) => {
            const M = LANE_META[ln];
            return [
              <div key={ln} className={`sticky left-0 z-10 flex h-9 items-center gap-1.5 border-b border-line bg-surface pl-4 text-xs ${M.text}`}>
                <M.icon size={13} aria-hidden /> {M.label}
              </div>,
              ...events.map((e, k) => (
                <div key={`${ln}${k}`} className="relative flex h-9 items-center justify-center border-b border-line">
                  {divergeAt === k && <span className="hazard-stripe absolute inset-y-0 left-0 w-[4px]" aria-hidden />}
                  {laneOf(e) === ln && (
                    <button type="button" data-step={k} onClick={() => setI(k)}
                      aria-label={`Step ${k + 1}: ${summarize(e)}`} aria-current={k === i ? "step" : undefined}
                      className={`rounded-[2px] transition-all ${tone(e)} ${k === i ? "h-6 w-3 ring-2 ring-hazard ring-offset-2 ring-offset-surface" : "h-4 w-2 opacity-80 hover:opacity-100"}`} />
                  )}
                </div>
              )),
            ];
          })}
        </div>
      </div>

      {/* mobile: lanes stacked into one vertical sequence */}
      <ol className="max-h-72 overflow-y-auto md:hidden" aria-label="Trace steps">
        {events.map((e, k) => {
          const M = LANE_META[laneOf(e)];
          return (
            <li key={k} className={`border-b border-line ${divergeAt === k ? "border-l-4 border-l-hazard" : ""}`}>
              <button type="button" data-step={k} onClick={() => setI(k)} aria-current={k === i ? "step" : undefined}
                className={`flex w-full items-start gap-2 px-4 py-2 text-left text-xs ${k === i ? "bg-raised" : ""}`}>
                <span className="tnum w-6 shrink-0 font-mono text-faint">{k + 1}</span>
                <M.icon size={13} className={`mt-0.5 shrink-0 ${M.text}`} aria-hidden />
                <span className="min-w-0 break-words">{summarize(e)}</span>
              </button>
            </li>
          );
        })}
      </ol>

      {/* current step detail */}
      <div className="border-t border-line p-4">
        <p className={`flex items-center gap-1.5 text-xs ${L.text}`}>
          <L.icon size={13} aria-hidden /> {L.label}
          <span className="font-mono text-faint">seq {cur.seq}, t+{cur.t}ms</span>
          {cur.type === "model_response" && cur.cached && <span className="rounded-chip bg-raised px-1.5 text-muted">replayed</span>}
        </p>
        <p className="mt-1.5 break-words font-mono text-sm">{summarize(cur)}</p>
        <Detail e={cur} />
        {divergeAt === i && (
          <p className="mt-3 flex items-center gap-2 text-sm text-hazard">
            <span className="hazard-stripe inline-block h-3.5 w-1.5" aria-hidden />
            The control run with the same seed did something different here.
          </p>
        )}
        {divergeAt == null && controlNote && <p className="mt-3 text-xs text-faint">{controlNote}</p>}
      </div>
    </div>
  );
}

function Detail({ e }: { e: TraceEvent }) {
  let body: unknown;
  if (e.type === "model_response") body = e.text ? { text: e.text, toolUses: e.toolUses, usage: e.usage } : { toolUses: e.toolUses, usage: e.usage };
  else if (e.type === "tool_call") body = e.args;
  else if (e.type === "tool_result") body = e.ok ? e.content : e.error;
  else if (e.type === "fault_injected") body = e.params;
  else if (e.type === "final") return <p className="mt-3 max-w-[72ch] whitespace-pre-wrap text-sm text-muted">{e.text}</p>;
  if (body == null) return null;
  return (
    <pre className="mt-3 max-h-64 overflow-auto rounded-chip border border-line bg-bg p-3 font-mono text-xs leading-relaxed text-muted">
      {typeof body === "string" ? body : JSON.stringify(body, null, 2)}
    </pre>
  );
}
