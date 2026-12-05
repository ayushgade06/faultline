import type { ReactNode } from "react";

/** Long-form layout: sticky table of contents + a measured text column. */
export function DocLayout({ toc, children }: { toc: { id: string; label: string }[]; children: ReactNode }) {
  return (
    <div className="grid gap-10 pb-20 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <nav aria-label="On this page" className="hidden lg:block">
        <ul className="sticky top-20 space-y-1.5 border-l border-line text-sm">
          {toc.map((t) => (
            <li key={t.id}><a href={`#${t.id}`} className="-ml-px block border-l border-transparent pl-3 text-muted hover:border-hazard hover:text-fg">{t.label}</a></li>
          ))}
        </ul>
      </nav>
      <article className="min-w-0 max-w-[72ch] text-[0.95rem] leading-7 text-fg/90
        [&_a]:underline [&_a]:decoration-line-strong [&_a]:underline-offset-4 hover:[&_a]:decoration-hazard
        [&_code]:rounded-chip [&_code]:bg-raised [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.85em]
        [&_h2]:mb-3 [&_h2]:mt-14 [&_h2]:scroll-mt-20 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h2:first-child]:mt-0
        [&_h3]:mb-2 [&_h3]:mt-8 [&_h3]:font-medium
        [&_li]:mt-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mt-3 [&_ul]:list-disc [&_ul]:pl-5
        [&_pre]:mt-4 [&_pre]:overflow-x-auto [&_pre]:rounded-panel [&_pre]:border [&_pre]:border-line [&_pre]:bg-surface [&_pre]:p-4 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:leading-relaxed
        [&_pre_code]:bg-transparent [&_pre_code]:p-0
        [&_table]:mt-4 [&_table]:w-full [&_table]:text-sm [&_td]:border-t [&_td]:border-line [&_td]:py-2 [&_td]:pr-4 [&_td]:align-top [&_th]:pb-2 [&_th]:pr-4 [&_th]:text-left [&_th]:text-xs [&_th]:font-normal [&_th]:text-muted">
        {children}
      </article>
    </div>
  );
}
