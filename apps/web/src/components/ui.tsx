import Link from "next/link";
import { CircleCheck, CircleX, CircleSlash, Zap, Shield, Star } from "lucide-react";
import type { ReactNode } from "react";

export function Container({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1240px] px-5 ${className}`}>{children}</div>;
}

export function Panel({ title, aside, children, className = "", id }: {
  title?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string; id?: string;
}) {
  return (
    <section id={id} aria-labelledby={title && id ? `${id}-h` : undefined}
      className={`min-w-0 rounded-panel border border-line bg-surface ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
          <h2 id={id ? `${id}-h` : undefined} className="text-sm font-medium">{title}</h2>
          {aside && <div className="text-xs text-muted">{aside}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export type Status = "pass" | "fail" | "errored" | "fault" | "policy";
const STATUS: Record<Status, { icon: typeof Zap; cls: string; label: string }> = {
  pass: { icon: CircleCheck, cls: "text-pass", label: "Pass" },
  fail: { icon: CircleX, cls: "text-fail", label: "Fail" },
  errored: { icon: CircleSlash, cls: "text-errored", label: "Errored" },
  fault: { icon: Zap, cls: "text-fault", label: "Fault" },
  policy: { icon: Shield, cls: "text-policy", label: "Policy" },
};
export function StatusIcon({ status, size = 14 }: { status: Status; size?: number }) {
  const S = STATUS[status];
  return <S.icon size={size} className={S.cls} aria-hidden />;
}
export function StatusBadge({ status, children }: { status: Status; children?: ReactNode }) {
  const S = STATUS[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${S.cls}`}>
      <S.icon size={14} aria-hidden />
      {children ?? S.label}
    </span>
  );
}

export function Stars({ n, muted }: { n: number | null | undefined; muted?: boolean }) {
  if (n == null) return null;
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${n} of 5 stars`}>
      {[1, 2, 3, 4, 5].map((i) => (
        <Star key={i} size={14} aria-hidden className={i <= n ? (muted ? "fill-errored text-errored" : "fill-hazard text-hazard") : "text-line-strong"} />
      ))}
    </span>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="tnum mt-0.5 font-mono text-base">{value}</dd>
      {hint && <dd className="mt-0.5 text-2xs text-faint">{hint}</dd>}
    </div>
  );
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <code className={`rounded-chip bg-raised px-1.5 py-0.5 font-mono text-[0.92em] ${className}`}>{children}</code>;
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`skeleton ${className}`} />;
}

export function PageSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite" className="space-y-4 py-10">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-8 w-72" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <div className="grid gap-4 md:grid-cols-3">
        <Skeleton className="h-40 md:col-span-2" />
        <Skeleton className="h-40" />
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-panel border border-dashed border-line-strong px-5 py-8">
      <p className="font-medium">{title}</p>
      {children && <div className="max-w-[62ch] text-sm text-muted">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ButtonLink({ href, children, variant = "primary" }: { href: string; children: ReactNode; variant?: "primary" | "ghost" }) {
  const cls = variant === "primary"
    ? "bg-hazard text-ink hover:bg-[#ffe04a]"
    : "border border-line-strong text-fg hover:bg-raised";
  return (
    <Link href={href} className={`inline-flex items-center gap-2 rounded-chip px-4 py-2 text-sm font-medium transition-colors ${cls}`}>
      {children}
    </Link>
  );
}

export function PageHeader({ title, sub, aside }: { title: ReactNode; sub?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 pb-6 pt-10">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-[-0.02em]">{title}</h1>
        {sub && <div className="mt-1.5 text-sm text-muted">{sub}</div>}
      </div>
      {aside}
    </div>
  );
}
