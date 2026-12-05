"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Wrench, Loader } from "lucide-react";

/** POST /api/campaigns/:id/harden (plan §17.2) is implemented by the hosted runner. */
export function StartHardening({ campaignId, disabled }: { campaignId: string; disabled?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <button type="button" disabled={disabled || pending}
        onClick={async () => {
          setPending(true); setErr(null);
          try {
            const res = await fetch(`/api/campaigns/${campaignId}/harden`, { method: "POST" });
            const body = await res.json().catch(() => null);
            if (res.ok) { router.refresh(); return; }
            setErr(res.status === 404 || res.status === 405 ? "Hardening runs are not enabled on this deployment yet." : body?.error?.message ?? `The server answered ${res.status}.`);
          } catch { setErr("Couldn’t reach the server. Try again."); }
          setPending(false);
        }}
        className="inline-flex items-center gap-2 rounded-chip bg-hazard px-4 py-2 text-sm font-medium text-ink hover:bg-[#ffe04a] disabled:opacity-50">
        {pending ? <Loader size={15} className="animate-spin" aria-hidden /> : <Wrench size={15} aria-hidden />}
        Harden this agent
      </button>
      <p aria-live="polite" className="text-sm text-fail">{err}</p>
    </div>
  );
}
