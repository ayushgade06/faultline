"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, Plus, Trash2 } from "lucide-react";

export interface MyProject { slug: string; name: string; public: boolean; tokens: { id: string; label: string; lastUsedAt: string | null }[] }

export function ProjectManager({ projects }: { projects: MyProject[] }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [shown, setShown] = useState<{ slug: string; token: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function call(url: string, init: RequestInit) {
    setErr(null);
    const res = await fetch(url, { ...init, headers: { "content-type": "application/json" } });
    const body = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) { setErr(body?.error?.message ?? `The server answered ${res.status}.`); return null; }
    router.refresh();
    return body;
  }

  return (
    <div className="space-y-4 p-4 text-sm">
      <form className="flex gap-2" onSubmit={async (e) => { e.preventDefault(); if (await call("/api/projects", { method: "POST", body: JSON.stringify({ name }) })) setName(""); }}>
        <label className="sr-only" htmlFor="pname">Project name</label>
        <input id="pname" value={name} onChange={(e) => setName(e.target.value)} placeholder="New project name" required maxLength={80}
          className="min-w-0 flex-1 rounded-chip border border-line-strong bg-surface px-3 py-1.5" />
        <button className="inline-flex items-center gap-1.5 rounded-chip bg-hazard px-3 py-1.5 font-medium text-ink"><Plus size={14} aria-hidden />Create</button>
      </form>
      {shown && (
        <div role="status" className="rounded-panel border border-hazard/50 bg-hazard/5 p-3">
          <p className="font-medium">Copy this token now. It is shown once and only its hash is stored.</p>
          <code className="mt-1.5 block break-all font-mono text-xs">{shown.token}</code>
          <p className="mt-1.5 font-mono text-2xs text-faint">FAULTLINE_TOKEN=… npx faultline test --upload</p>
        </div>
      )}
      <p aria-live="polite" className="text-fail">{err}</p>
      <ul className="space-y-3">
        {projects.map((p) => (
          <li key={p.slug} className="rounded-panel border border-line p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0"><span className="font-medium">{p.name}</span> <span className="font-mono text-2xs text-faint">{p.slug}{p.public ? ", public" : ", private"}</span></span>
              <button type="button" className="inline-flex items-center gap-1.5 text-muted hover:text-fg"
                onClick={async () => { const b = await call(`/api/projects/${p.slug}/tokens`, { method: "POST", body: JSON.stringify({ label: "cli" }) }); if (b) setShown({ slug: p.slug, token: b.token }); }}>
                <KeyRound size={14} aria-hidden />New token
              </button>
            </div>
            {p.tokens.map((t) => (
              <p key={t.id} className="mt-2 flex items-center justify-between font-mono text-2xs text-muted">
                <span>{t.label}, {t.lastUsedAt ? `last used ${t.lastUsedAt.slice(0, 10)}` : "never used"}</span>
                <button type="button" aria-label={`Revoke token ${t.label}`} className="text-fail" onClick={() => call(`/api/projects/${p.slug}/tokens/${t.id}`, { method: "DELETE" })}><Trash2 size={13} aria-hidden /></button>
              </p>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
