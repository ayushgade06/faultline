import Link from "next/link";
import { Suspense } from "react";
import { ArrowUpRight } from "lucide-react";
import { LogoMark } from "./logo";
import { NavLinks } from "./nav-links";

export function TopNav({ githubUrl }: { githubUrl: string }) {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-bg/95 backdrop-blur-sm">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:bg-hazard focus:px-3 focus:py-1 focus:text-ink">
        Skip to content
      </a>
      <nav aria-label="Primary" className="mx-auto flex h-14 max-w-[1240px] items-center gap-6 px-5">
        <Link href="/" className="flex shrink-0 items-center gap-2.5 font-semibold tracking-tight">
          <LogoMark />
          <span>Faultline</span>
        </Link>
        <ul className="-mx-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm">
          {/* active state needs the URL, which is request-time data: stream it in */}
          <Suspense fallback={<NavLinks static />}>
            <NavLinks />
          </Suspense>
          <li className="ml-auto">
            <a href={githubUrl} className="flex items-center gap-1 whitespace-nowrap px-2.5 py-1.5 text-muted hover:text-fg">
              GitHub <ArrowUpRight size={14} aria-hidden />
            </a>
          </li>
        </ul>
      </nav>
    </header>
  );
}
