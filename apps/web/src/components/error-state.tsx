import Link from "next/link";
import { CircleX, RotateCcw } from "lucide-react";
import { DbNotConfiguredError } from "@/db";

function reasonOf(error: unknown) {
  if (error instanceof DbNotConfiguredError) return "The database is not configured on this deployment (DATABASE_URL is missing).";
  if (!(error instanceof Error)) return "The database query failed.";
  // drizzle wraps driver errors; show the driver's first line, never the SQL text
  const msg = String((error.cause as Error | undefined)?.message ?? error.message).split("\n")[0];
  return msg.startsWith("Failed query") ? "The database query failed." : `The database query failed: ${msg.slice(0, 160)}`;
}

export function ErrorState({ error, retryHref }: { error: unknown; retryHref: string }) {
  const notConfigured = error instanceof DbNotConfiguredError;
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-panel border border-fail/40 bg-fail/5 px-5 py-6">
      <p className="flex items-center gap-2 font-medium text-fail"><CircleX size={16} aria-hidden /> Couldn’t load this page</p>
      <p className="max-w-[70ch] text-sm text-muted">{reasonOf(error)}</p>
      {!notConfigured && (
        <Link href={retryHref} className="mt-1 inline-flex items-center gap-1.5 text-sm text-fg underline-offset-4 hover:underline">
          <RotateCcw size={14} aria-hidden /> Try again
        </Link>
      )}
    </div>
  );
}
