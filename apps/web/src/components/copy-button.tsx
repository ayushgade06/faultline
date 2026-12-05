"use client";
import { useState } from "react";
import { Check, Copy } from "lucide-react";

export function CopyCommand({ command, label = "Copy command" }: { command: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-stretch overflow-hidden rounded-panel border border-line bg-bg font-mono text-sm">
      <span aria-hidden className="select-none py-2.5 pl-3 text-faint">$</span>
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap px-2 py-2.5">{command}</code>
      <button
        type="button"
        onClick={async () => {
          await navigator.clipboard.writeText(command);
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        }}
        aria-label={label}
        className="flex items-center gap-1.5 border-l border-line px-3 font-sans text-xs text-muted hover:bg-raised hover:text-fg"
      >
        {copied ? <Check size={14} className="text-pass" aria-hidden /> : <Copy size={14} aria-hidden />}
        <span className="hidden sm:inline">{copied ? "Copied" : label}</span>
      </button>
      <span className="sr-only" aria-live="polite">{copied ? "Copied to clipboard" : ""}</span>
    </div>
  );
}
