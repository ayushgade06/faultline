"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Loader, CircleX } from "lucide-react";

const WORLDS = [
  { id: "refunddesk", name: "RefundDesk", body: "A support agent that looks up orders, issues refunds and emails customers. Money moves, so a retry can refund twice." },
  { id: "releasepilot", name: "ReleasePilot", body: "A release agent that checks builds, deploys, runs smoke tests and rolls back. A timeout mid-deploy can ship twice." },
] as const;

const MODELS = [
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", note: "default, cheapest" },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", note: "" },
];
// Sized so suite + fuzz + shrink fit the 300 s function limit (a measured k=1, fuzz 6 run took 3m41s incl. shrinking).
const BUDGETS = [6, 12, 20];

type Failure = { kind: "capped" | "unavailable" | "error"; message: string; fallbackCampaignId?: string | null };

export function DemoLauncher() {
  const router = useRouter();
  const [world, setWorld] = useState<string>("refunddesk");
  const [model, setModel] = useState(MODELS[0].id);
  const [k, setK] = useState(1);
  const [fuzzBudget, setFuzzBudget] = useState(6);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  async function launch(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setFailure(null);
    try {
      const res = await fetch("/api/hosted/campaigns", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ world, model, k, fuzzBudget }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.campaignId) {
        router.push(`/campaigns/${body.campaignId}`);
        return;
      }
      const msg: string = body?.error?.message ?? `The server answered ${res.status}.`;
      if (res.status === 429) setFailure({ kind: "capped", message: msg, fallbackCampaignId: body?.error?.fallbackCampaignId });
      else if (res.status === 404 || res.status === 405 || res.status === 501) setFailure({ kind: "unavailable", message: "Hosted runs are not enabled on this deployment yet." });
      else setFailure({ kind: "error", message: msg });
    } catch {
      setFailure({ kind: "error", message: "Couldn’t reach the server. Check your connection and launch again." });
    }
    setPending(false);
  }

  return (
    <form onSubmit={launch} className="grid gap-8 lg:grid-cols-12">
      <fieldset className="lg:col-span-7">
        <legend className="mb-3 text-sm font-medium">Agent and world</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {WORLDS.map((w) => (
            <label key={w.id}
              className="cursor-pointer rounded-panel border border-line bg-surface p-4 has-[:checked]:border-hazard has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-hazard">
              <span className="flex items-center gap-2.5">
                <input type="radio" name="world" value={w.id} checked={world === w.id} onChange={() => setWorld(w.id)}
                  className="size-4 accent-[var(--color-hazard)]" />
                <span className="font-medium">{w.name}</span>
              </span>
              <span className="mt-2 block text-sm text-muted">{w.body}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="space-y-6 lg:col-span-5">
        <div>
          <label htmlFor="model" className="mb-2 block text-sm font-medium">Model under test</label>
          <select id="model" value={model} onChange={(e) => setModel(e.target.value)}
            className="w-full rounded-chip border border-line-strong bg-surface px-3 py-2 text-sm">
            {MODELS.map((m) => <option key={m.id} value={m.id}>{m.name}{m.note ? ` (${m.note})` : ""}</option>)}
          </select>
        </div>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Trials per scenario (k)</legend>
          <Segmented name="k" values={[1, 2]} value={k} onChange={setK} />
          <p className="mt-1.5 text-xs text-muted">pass^k counts a scenario only when all k trials pass.</p>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Fuzz budget (trials)</legend>
          <Segmented name="budget" values={BUDGETS} value={fuzzBudget} onChange={setFuzzBudget} />
          <p className="mt-1.5 text-xs text-muted">Hosted runs are capped per visitor and per day.</p>
        </fieldset>
        <button type="submit" disabled={pending}
          className="inline-flex w-full items-center justify-center gap-2 rounded-chip bg-hazard px-4 py-2.5 text-sm font-medium text-ink hover:bg-[#ffe04a] disabled:opacity-60">
          {pending && <Loader size={15} className="animate-spin" aria-hidden />}
          {pending ? "Starting campaign" : "Start campaign"}
        </button>
        <div aria-live="assertive">
          {failure && (
            <div role="alert" className="rounded-panel border border-fail/40 bg-fail/5 p-4 text-sm">
              <p className="flex items-center gap-2 font-medium text-fail"><CircleX size={15} aria-hidden />
                {failure.kind === "capped" ? "Hosted run limit reached" : failure.kind === "unavailable" ? "Hosted runs unavailable" : "Campaign didn’t start"}
              </p>
              <p className="mt-1.5 text-muted">{failure.message}</p>
              {failure.kind !== "error" && (
                <p className="mt-2 text-muted">
                  You can still look at the {failure.fallbackCampaignId ? <><Link href={`/campaigns/${failure.fallbackCampaignId}`} className="text-fg underline underline-offset-4">featured campaign</Link> (a real run from earlier, labelled with its own timestamp)</> : <>most recent real campaign on the <Link href="/" className="text-fg underline underline-offset-4">home page</Link></>}, or run Faultline locally from the <Link href="/docs" className="text-fg underline underline-offset-4">docs</Link>.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </form>
  );
}

function Segmented({ name, values, value, onChange }: { name: string; values: number[]; value: number; onChange: (v: number) => void }) {
  return (
    <div className="inline-flex rounded-chip border border-line-strong p-0.5">
      {values.map((v) => (
        <label key={v} className="cursor-pointer rounded-[2px] px-3.5 py-1 font-mono text-sm text-muted has-[:checked]:bg-raised has-[:checked]:text-fg has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-hazard">
          <input type="radio" name={name} value={v} checked={value === v} onChange={() => onChange(v)} className="sr-only" />
          {v}
        </label>
      ))}
    </div>
  );
}
