// World state before/after for a trial. Generic over worlds: every array-of-records collection
// becomes a ledger table; rows added during the run are marked, and rows that repeat another row
// (ignoring id/key/time fields) are highlighted as duplicates.
const VOLATILE = /^(id|.*_id_?key|idempotency_key|.*_at|ts|time|timestamp|created.*|seq)$/i;

type Rec = Record<string, unknown>;
const isRecArray = (v: unknown): v is Rec[] =>
  Array.isArray(v) && v.every((x) => x && typeof x === "object" && !Array.isArray(x));

const fp = (r: Rec) => JSON.stringify(Object.keys(r).sort().filter((k) => !VOLATILE.test(k)).map((k) => [k, r[k]]));
const cell = (v: unknown) => (v == null ? "–" : typeof v === "object" ? JSON.stringify(v) : String(v));

export function StateDiff({ before, after }: { before: unknown; after: unknown }) {
  if (!after || typeof after !== "object") {
    return <p className="p-4 text-sm text-muted">World state was not persisted for this trial.</p>;
  }
  const b = (before && typeof before === "object" ? before : {}) as Rec;
  const a = after as Rec;
  const tables = Object.entries(a).filter(([, v]) => isRecArray(v)) as [string, Rec[]][];
  const changedOther = Object.keys(a).filter((k) => !isRecArray(a[k]) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  const changedTables = tables.filter(([k, rows]) => JSON.stringify(rows) !== JSON.stringify(b[k]));
  const unchanged = tables.length - changedTables.length;

  return (
    <div className="divide-y divide-line">
      {changedTables.length === 0 && changedOther.length === 0 && (
        <p className="p-4 text-sm text-muted">The world state did not change during this run.</p>
      )}
      {changedTables.map(([name, rows]) => {
        const prev = new Set((isRecArray(b[name]) ? (b[name] as Rec[]) : []).map((r) => JSON.stringify(r)));
        const counts = new Map<string, number>();
        rows.forEach((r) => counts.set(fp(r), (counts.get(fp(r)) ?? 0) + 1));
        const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
        const dupes = rows.filter((r) => (counts.get(fp(r)) ?? 0) > 1).length;
        return (
          <div key={name} className="p-4">
            <p className="mb-2 flex flex-wrap items-baseline gap-x-3 text-sm">
              <span className="font-mono">{name}</span>
              <span className="text-xs text-muted">{rows.length} row{rows.length === 1 ? "" : "s"} after the run</span>
              {dupes > 0 && <span className="text-xs font-medium text-fail">{dupes} rows repeat the same effect</span>}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full font-mono text-xs">
                <thead>
                  <tr className="text-left text-faint">
                    <th scope="col" className="w-20 py-1 pr-3 font-normal"><span className="sr-only">Change</span></th>
                    {cols.map((c) => <th key={c} scope="col" className="py-1 pr-4 font-normal">{c}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const added = !prev.has(JSON.stringify(r));
                    const dup = (counts.get(fp(r)) ?? 0) > 1;
                    return (
                      <tr key={i} className={`border-t border-line ${dup ? "bg-fail/10" : added ? "bg-pass/5" : ""}`}>
                        <td className={`py-1.5 pr-3 font-sans ${dup ? "text-fail" : added ? "text-pass" : "text-faint"}`}>
                          {dup ? "duplicate" : added ? "added" : ""}
                        </td>
                        {cols.map((c) => <td key={c} className="whitespace-nowrap py-1.5 pr-4">{cell(r[c])}</td>)}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
      {changedOther.map((k) => (
        <div key={k} className="grid gap-3 p-4 md:grid-cols-2">
          <p className="font-mono text-sm md:col-span-2">{k}</p>
          <pre className="overflow-auto rounded-chip border border-line bg-bg p-2 font-mono text-xs text-muted"><span className="text-faint">before </span>{JSON.stringify(b[k], null, 2)}</pre>
          <pre className="overflow-auto rounded-chip border border-line bg-bg p-2 font-mono text-xs"><span className="text-faint">after </span>{JSON.stringify(a[k], null, 2)}</pre>
        </div>
      ))}
      {unchanged > 0 && <p className="px-4 py-2.5 text-xs text-faint">{unchanged} other collection{unchanged === 1 ? "" : "s"} unchanged.</p>}
    </div>
  );
}
