// Live progress for `faultline test`: one in-place line on a TTY, phase lines otherwise.
import type { CampaignEvent, CampaignPhase } from "@faultline/engine";
import { makeStyle, usd, type Style } from "./util.ts";

const LABEL: Record<CampaignPhase, string> = { corpus: "corpus", suite: "suite", fuzz: "fuzz", shrink: "shrink" };

export class Progress {
  private phase: CampaignPhase | undefined;
  private n = 0;
  private fails = 0;
  private errs = 0;
  private cost = 0;
  private started = 0;
  private totals: Partial<Record<CampaignPhase, number>>;
  private out: { write(s: string): unknown; isTTY?: boolean };
  private s: Style;
  constructor(totals: Partial<Record<CampaignPhase, number>>, out: { write(s: string): unknown; isTTY?: boolean } = process.stderr, s: Style = makeStyle(!!process.stderr.isTTY && !process.env.NO_COLOR)) {
    this.totals = totals;
    this.out = out;
    this.s = s;
  }

  onEvent = (e: CampaignEvent): void => {
    if (e.type === "phase") {
      this.endPhase();
      this.phase = e.phase;
      this.n = this.fails = this.errs = 0;
      this.started = Date.now();
      if (!this.out.isTTY) this.out.write(`${this.s.cyan(LABEL[e.phase].padEnd(7))} ${this.totals[e.phase] ? `${this.totals[e.phase]} trials` : "running"}...\n`);
    } else if (e.type === "trial") {
      this.n++;
      this.cost += e.trial.usage.costUsd;
      if (e.trial.outcome === "fail") this.fails++;
      if (e.trial.outcome === "errored") this.errs++;
      if (this.out.isTTY) this.draw(e.trial.input.scenarioId ?? e.trial.input.trialId.split("-").slice(-1)[0] ?? "", e.trial.outcome);
    } else if (e.type === "counterexample") {
      this.clear();
      this.out.write(`${this.s.red("✗")} counterexample ${this.s.bold(e.counterexample.id)} (${e.counterexample.invariantId}): ${e.counterexample.story}\n`);
    }
  };

  private draw(last: string, outcome: string) {
    const total = this.phase ? this.totals[this.phase] : undefined;
    const w = 20;
    const filled = total ? Math.min(w, Math.round((this.n / total) * w)) : 0;
    const g = outcome === "pass" ? this.s.green("✓") : outcome === "fail" ? this.s.red("✗") : this.s.yellow("!");
    this.out.write(`\r\x1b[2K${this.s.cyan(LABEL[this.phase!].padEnd(7))} ${total ? `${"█".repeat(filled)}${"░".repeat(w - filled)} ${this.n}/${total}` : `${this.n} trials`}  ${this.fails ? this.s.red(`${this.fails} fail`) : this.s.gray("0 fail")}${this.errs ? this.s.yellow(` ${this.errs} err`) : ""}  ${this.s.gray(usd(this.cost))}  ${g} ${this.s.gray(last)}`);
  }
  private clear() { if (this.out.isTTY) this.out.write("\r\x1b[2K"); }
  private endPhase() {
    if (!this.phase) return;
    this.clear();
    const secs = ((Date.now() - this.started) / 1000).toFixed(1);
    this.out.write(`${this.s.cyan(LABEL[this.phase].padEnd(7))} ${this.n} trials, ${this.fails} failed${this.errs ? `, ${this.errs} errored` : ""}  ${this.s.gray(`${secs}s`)}\n`);
    this.phase = undefined;
  }
  end(): void { this.endPhase(); }
}
