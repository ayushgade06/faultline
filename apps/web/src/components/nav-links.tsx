"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const items = [
  { href: "/projects", label: "Projects" },
  { href: "/demo", label: "Demo" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/methodology", label: "Methodology" },
  { href: "/docs", label: "Docs" },
];

function Links({ path }: { path: string | null }) {
  return items.map((it) => {
    const active = path != null && (path === it.href || path.startsWith(it.href + "/"));
    return (
      <li key={it.href}>
        <Link href={it.href} aria-current={active ? "page" : undefined}
          className={`block whitespace-nowrap rounded-chip px-2.5 py-1.5 transition-colors ${active ? "bg-raised text-fg" : "text-muted hover:text-fg"}`}>
          {it.label}
        </Link>
      </li>
    );
  });
}

function Live() {
  return <Links path={usePathname()} />;
}

export function NavLinks(props: { static?: boolean }) {
  return props.static ? <Links path={null} /> : <Live />;
}
