import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { TopNav } from "@/components/nav";
import { env } from "@/env";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Faultline: crash-test your AI agent", template: "%s · Faultline" },
  description: "Property-based chaos testing for AI agents. Find the smallest failure that breaks your agent, then prove the fix.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} antialiased`}>
      <body className="flex min-h-screen flex-col">
        <TopNav githubUrl={env.GITHUB_URL} />
        <main id="main" className="flex-1">{children}</main>
        <footer className="border-t border-line">
          <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-3 px-5 py-6 text-xs text-faint">
            <span>Faultline. Every number on this site links to a persisted campaign.</span>
            <a href="/api/health" className="hover:text-muted">System health</a>
          </div>
        </footer>
      </body>
    </html>
  );
}
