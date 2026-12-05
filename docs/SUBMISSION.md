# Submission kit

Links: **live** https://faultline-sable.vercel.app · **repo** https://github.com/ayushgade06/faultline (MIT) · featured campaign https://faultline-sable.vercel.app/campaigns/06d28f27-448a-42b1-836e-dd29456a0b7c

## Devpost text

**Tagline:** Find the smallest failure that breaks your AI agent, then prove the fix.

**Inspiration.** Agents pass demos and fail in production on the boring things: a 429, a refund API that errors after it charged, a note in a tool result telling them to email someone else. Evals grade the happy path. Chaos tools replay fixed scenarios. Nothing searches for the failure, shrinks it to something a human can debug, or proves that a fix generalizes.

**What it does.** Faultline is property-based chaos testing for tool-using agents. A proxy sits between the agent, the Claude API and its MCP tools (point `ANTHROPIC_BASE_URL` and the MCP URLs at it, with no code changes, in any language). It:
1. runs a standard fault suite and coverage-guided fuzzing of fault schedules against invariants declared over **world state** (the ledger, the deploy log), not over prose;
2. confirms every violation (≥2/3 independent replays) and **shrinks** it with delta debugging to a minimal reproduction, e.g. *"503 on every issue_refund → 503 on escalate_to_human #1"*, shrunk from 5 faults to 2;
3. **hardens**: an Opus engineer proposes whitelisted policy patches, and a gate accepts only if every counterexample is fixed, a **held-out** seed set improves by ≥5, nothing regresses and the no-fault control passes;
4. **enforces** the accepted policy in production through the same proxy (`faultline gateway`).

**Results (real, linked).** On the reference RefundDesk agent (Haiku 5.5): 93/100, 3 minimal counterexamples, hardening **accepted** with held-out score 93 → 98. On ReleasePilot: 90/100, 4 counterexamples, hardening **rejected** (58 → 56). Persistent deploy outages cannot be fixed with a retry policy, and the gate refused to pretend otherwise. Dogfooding the gate also found three bugs in Faultline's own runtime, all now fixed with regression tests.

**How we built it.** TypeScript monorepo running on Node's native type stripping. Packages: engine (fuzz, ddmin shrink, Wilson CIs, pass^k, per-sample prefix replay for determinism on a stochastic model), the Crumple Zone runtime (zero dependencies), the proxies (Anthropic SDK and MCP SDK), deterministic reference worlds, Tool Twins (Opus-synthesized simulators run in QuickJS and accepted only at ≥90% conformance on held-out recordings), the CLI and a GitHub Action. The dashboard is Next.js 16 on Vercel with Neon Postgres. Models: Haiku 5.5 is the agent under test, Sonnet 5.5 the judge, Opus 5.5 the engineer and synthesizer.

**Challenges.** Making shrinking work on a stochastic agent: every candidate re-runs with cached model responses up to the point where the schedule diverges. Making sure numbers mean something: the first runs exposed ground-truth bugs in the worlds themselves, and invalid campaigns are labelled as invalid instead of being scored.

**What's next.** A multi-model leaderboard, more worlds, and a Python adapter package.

**Built with:** typescript, node.js, next.js, anthropic-claude, model-context-protocol, postgresql, neon, drizzle, vercel, quickjs, vitest, playwright.

**AI disclosure:** built with Claude Code under the author's direction.

## 3-minute demo script

| t | Screen | Say |
|---|---|---|
| 0:00 | Landing page | "Agents fail on 429s and half-committed refunds. Faultline finds the smallest failure and proves the fix." |
| 0:20 | Terminal: `faultline test` on `examples/reference-refunddesk` (replays from cache, ~1 min, or show the recorded log) | Suite grid, fuzz, "shrunk 5 → 2 faults in 15 evaluations". |
| 0:50 | Campaign page 06d28f27 | Score 93 with a valid control, category bars, counterexample list. |
| 1:10 | Counterexample page → step through the trace | "The 503 hits, the agent gives up and never escalates. Two faults, reproduced 3/3." |
| 1:40 | Hardening page | "The first candidate broke everything, so the gate rejected it. The second fixed all three counterexamples, and held-out went 93 → 98. Only then is the policy written." |
| 2:10 | ReleasePilot hardening (rejected) | "Here the gate said no. Retries can't fix a persistent outage, and we don't relax the gate." |
| 2:30 | `/demo` → Crash-test | "Anyone can run it on the live site, with real Claude calls under a daily budget." |
| 2:45 | Architecture diagram | "The proxy that breaks it is the proxy that protects it: `faultline gateway --policy crumple.policy.json`." |

## Screenshots to capture
Landing (featured card), campaign 06d28f27, a counterexample trace, the accepted hardening verdict, the rejected ReleasePilot verdict, the leaderboard, a terminal scorecard.

## Checklist
- [x] Public repo, MIT, no secrets in history (`git grep` for `sk-ant` / `npg_` is clean)
- [x] Live deployment; `/api/health` reports ok
- [x] README with real results, quickstart, architecture, limitations, AI disclosure
- [x] CI green
- [x] Playwright journey passes against production
- [x] Hosted demo verified live: campaign e43a5062-b7b7-4705-b4ac-0a75cb004b5c (RefundDesk, k=1, fuzz 6): 90/100 valid
- [ ] Record and upload the demo video (manual)
- [ ] Submit on Devpost before 7 Dec 2026, 10:30 IST (manual)
- [ ] Optional: add `ANTHROPIC_API_KEY` as a repo secret and open a demo PR to show the Action comment (manual)
