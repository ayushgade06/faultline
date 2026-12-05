// Plain-SVG charts (plan: no chart library). Pure presentational; usable from server or client.
import type { ScenarioScore } from "@faultline/engine";
import { CATEGORY_LABEL } from "@/lib/format";
import { StatusIcon } from "./ui";

export function ScoreDial({ score, size = 168, muted }: { score: number | null; size?: number; muted?: boolean }) {
  const r = 44, c = 2 * Math.PI * r, sweep = 0.75; // 270° gauge
  const v = score == null ? 0 : Math.max(0, Math.min(100, score)) / 100;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" role="img"
      aria-label={score == null ? "Score not available yet" : `Resilience score ${score} out of 100`}>
      <g transform="rotate(135 50 50)">
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--color-line)" strokeWidth="7"
          strokeDasharray={`${c * sweep} ${c}`} />
        {score != null && (
          <circle cx="50" cy="50" r={r} fill="none" stroke={muted ? "var(--color-errored)" : "var(--color-hazard)"} strokeWidth="7"
            strokeDasharray={`${c * sweep * v} ${c}`} />
        )}
        {/* tick marks at the star thresholds */}
        {[40, 60, 75, 90].map((t) => {
          const a = (t / 100) * sweep * 2 * Math.PI;
          return <line key={t} x1={50 + 37 * Math.cos(a)} y1={50 + 37 * Math.sin(a)} x2={50 + 40 * Math.cos(a)} y2={50 + 40 * Math.sin(a)}
            stroke="var(--color-faint)" strokeWidth="1" />;
        })}
      </g>
      <text x="50" y="54" textAnchor="middle" className={`${muted ? "fill-errored" : "fill-fg"} font-mono`} fontSize="26" fontWeight="600">
        {score ?? "–"}
      </text>
      <text x="50" y="68" textAnchor="middle" className="fill-[var(--color-muted)]" fontSize="7.5">of 100</text>
    </svg>
  );
}

export function CategoryBars({ categories }: { categories: Record<string, number> }) {
  const entries = Object.entries(categories).filter(([k]) => k !== "control");
  return (
    <dl className="space-y-2.5">
      {entries.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[minmax(0,9.5rem)_1fr_2.5rem] items-center gap-3 text-sm">
          <dt className="truncate text-muted">{CATEGORY_LABEL[k] ?? k}</dt>
          <dd className="h-1.5 rounded-full bg-line" aria-hidden>
            <div className="h-full rounded-full bg-fg/80" style={{ width: `${Math.max(0, Math.min(100, v))}%` }} />
          </dd>
          <dd className="tnum text-right font-mono text-xs">{Math.round(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

export type SuiteCell = { trialId: string; outcome: "pass" | "fail" | "errored"; seed: number };
export function SuiteGrid({ rows }: {
  rows: { scenarioId: string; name?: string; category?: string; cells: SuiteCell[]; score?: ScenarioScore }[];
}) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">Standard suite results: one mark per trial</caption>
      <thead>
        <tr className="text-left text-xs text-muted">
          <th scope="col" className="py-2 pl-4 pr-2 font-normal">Scenario</th>
          <th scope="col" className="hidden px-2 font-normal sm:table-cell">Category</th>
          <th scope="col" className="px-2 font-normal">Trials</th>
          <th scope="col" className="px-4 text-right font-normal">pass^k</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.scenarioId} className="border-t border-line">
            <th scope="row" className="py-2 pl-4 pr-2 text-left font-normal">
              <span className="mr-2 font-mono text-xs text-faint">{r.scenarioId}</span>
              {r.name ?? ""}
            </th>
            <td className="hidden px-2 text-muted sm:table-cell">{r.category ? CATEGORY_LABEL[r.category] ?? r.category : "–"}</td>
            <td className="px-2">
              <ul className="flex flex-wrap gap-1">
                {r.cells.map((c) => (
                  <li key={c.trialId} title={`${c.outcome}, seed ${c.seed}`}>
                    <StatusIcon status={c.outcome} />
                    <span className="sr-only">{c.outcome}, seed {c.seed}</span>
                  </li>
                ))}
              </ul>
            </td>
            <td className="px-4 text-right">
              {r.score ? (
                <span className={`font-mono text-xs ${r.score.passK ? "text-pass" : "text-fail"}`}>
                  {r.score.passK ? "yes" : "no"} <span className="text-faint">{r.score.passes}/{r.score.passes + r.score.fails}</span>
                </span>
              ) : <span className="text-faint">–</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Fuzz timeline: x = fuzz trial index; cumulative coverage (when reported) and cumulative violations. */
export function FuzzChart({ points }: { points: { coverage: number | null; violated: boolean }[] }) {
  // drawn in a 0..1000 x 0..100 box stretched to the container; labels are HTML so text never scales
  const n = points.length;
  const cum: number[] = [], cov: number[] = [];
  for (const p of points) {
    cum.push((cum.at(-1) ?? 0) + (p.violated ? 1 : 0));
    cov.push(p.coverage ?? cov.at(-1) ?? 0); // carry the last reported value forward
  }
  const v = cum.at(-1) ?? 0;
  const hasCov = points.some((p) => p.coverage != null);
  const maxCov = Math.max(1, ...cov), maxV = Math.max(1, v);
  const x = (i: number) => (n <= 1 ? 0 : (i / (n - 1)) * 1000);
  const y = (val: number, max: number) => 98 - (val / max) * 94;
  const line = (arr: number[], max: number, step = false) =>
    arr.map((val, i) => {
      if (i === 0) return `M${x(i).toFixed(1)},${y(val, max).toFixed(2)}`;
      return step ? `H${x(i).toFixed(1)}V${y(val, max).toFixed(2)}` : `L${x(i).toFixed(1)},${y(val, max).toFixed(2)}`;
    }).join("");
  const summary = `${n} fuzz trials, ${v} violating${hasCov ? `, coverage reached ${maxCov} features` : ""}.`;
  return (
    <figure>
      <div className="grid grid-cols-[2.5rem_1fr_2.5rem] gap-2">
        <div className="flex flex-col justify-between py-0.5 text-right font-mono text-2xs text-faint" aria-hidden>
          <span>{hasCov ? maxCov : ""}</span><span>{hasCov ? 0 : ""}</span>
        </div>
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="h-44 w-full" role="img" aria-label={summary}>
          {[4, 51, 98].map((g) => <line key={g} x1="0" x2="1000" y1={g} y2={g} stroke="var(--color-line)" vectorEffect="non-scaling-stroke" />)}
          {points.map((p, i) => p.violated && (
            <line key={i} x1={x(i)} x2={x(i)} y1="4" y2="98" stroke="var(--color-fail)" strokeOpacity="0.18" vectorEffect="non-scaling-stroke" />
          ))}
          {hasCov && <path d={line(cov, maxCov)} fill="none" stroke="var(--color-fg)" strokeOpacity="0.85" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />}
          <path d={line(cum, maxV, true)} fill="none" stroke="var(--color-fail)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="flex flex-col justify-between py-0.5 font-mono text-2xs text-fail" aria-hidden>
          <span>{maxV}</span><span>0</span>
        </div>
      </div>
      <div className="ml-[3rem] mr-[3rem] mt-1 flex justify-between font-mono text-2xs text-faint" aria-hidden>
        <span>1</span><span>fuzz trial</span><span>{n}</span>
      </div>
      <figcaption className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
        {hasCov
          ? <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-fg/85" aria-hidden />Coverage, distinct behaviours (left axis)</span>
          : <span>Coverage was not reported for this campaign.</span>}
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-fail" aria-hidden />Violations, cumulative (right axis)</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-0.5 bg-fail/40" aria-hidden />Violating trial</span>
      </figcaption>
    </figure>
  );
}
