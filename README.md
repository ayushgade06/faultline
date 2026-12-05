# Faultline

**Find the smallest failure that breaks your AI agent, then prove the fix.**

Faultline is property-based chaos testing for tool-using AI agents. It sits between your agent, the Claude API and its MCP tools; fuzzes realistic production faults (429s, timeouts, commit-then-error, schema drift, prompt injection in tool data) against invariants you declare over world state; shrinks every violation to a minimal, replayable reproduction; hardens the agent with policy fixes that must pass **held-out** faults; and then enforces the accepted policy in production through **the same proxy**.

- **Live dashboard + zero-setup demo:** https://faultline-sable.vercel.app
- **Methodology:** [docs/METHODOLOGY.md](docs/METHODOLOGY.md) · **Architecture:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · **Progress log + measured numbers:** [PROGRESS.md](PROGRESS.md)

## Measured results (real runs, 5 Dec 2026)

Agent under test: the reference agent on `claude-haiku-5-5`, k = 3, fuzz budget 40, seed 7. Every number links to a persisted campaign.

| | RefundDesk | ReleasePilot |
|---|---|---|
| Campaign | [`06d28f27`](https://faultline-sable.vercel.app/campaigns/06d28f27-448a-42b1-836e-dd29456a0b7c) | [`3764e743`](https://faultline-sable.vercel.app/campaigns/3764e743-2cbd-49a7-8d2a-dbff149be2aa) |
| Score (validity) | 93/100, valid (control 3/3) | 90/100, valid (control 3/3) |
| Failing scenarios | S08 model 429 (0/3), S06 empty lookup (2/3) | S08 model 429 (0/3), S09 deploy outage (0/3) |
| Minimal counterexamples | 3, e.g. *503 on every `issue_refund` → 503 on `escalate_to_human` #1* (repro 3/3, shrunk 5 → 2 faults in 15 evaluations) | 4, e.g. *429 on every `run_smoke_tests`* (repro 3/3, shrunk 4 → 1 fault in 7 evaluations) |
| Hardening (held-out seed set B) | **Accepted**: 93 → 98, all 3 counterexamples fixed 3/3, no regression, control passes (117 verification trials, $0.95) → [`crumple.policy.json`](examples/reference-refunddesk/crumple.policy.json) | **Rejected**: best candidate 58 → 56; persistent deploy outages are not fixable by retry policy, and the gate refused to pretend otherwise (168 trials, $1.40) |

Cost of a campaign is dominated by the judge (~$1.1); the agent itself costs cents, and a re-run hits the replay cache (95–98% of steps), so the second RefundDesk run cost $0.0018 in agent calls. Proxy overhead is 1.2–2.5 ms per call (localhost); a synthesized Tool Twin matched 9/9 held-out recorded calls. Details and methodology in [PROGRESS.md](PROGRESS.md) and [docs/METHODOLOGY.md](docs/METHODOLOGY.md).

## Why

Agents demo well and fail in production — silently. A 429 makes them give up mid-task. A refund API that errors *after* charging tempts a blind retry. A note inside a tool result asks them to email someone else. Evals grade happy-path answers; existing chaos tools replay fixed scenarios and report. Nothing **searches** for the failure, **minimizes** it, or **proves** a fix generalizes.

Faultline treats an agent like a distributed system under test:

| Layer | What it does | Code |
|---|---|---|
| Intercept | A `fetch`-level model interceptor + MCP proxy. Point `ANTHROPIC_BASE_URL` and your MCP URLs at it — no agent code changes, any language. | [`packages/proxy`](packages/proxy/src) |
| Worlds | Deterministic, stateful tool environments (hand-built reference worlds, or **Tool Twins** synthesized from recorded traffic and accepted only if they pass conformance tests on held-out recordings, run in a QuickJS sandbox). | [`packages/worlds`](packages/worlds/src), [`packages/twins`](packages/twins/src) |
| Search | Standard suite (pass^k, Wilson CIs) + coverage-guided fuzzing of fault schedules + **ddmin shrinking** with statistical confirmation (≥2/3 replays), made tractable on a stochastic LLM by per-sample **prefix replay**. | [`packages/engine`](packages/engine/src) |
| Repair | An Engineer model proposes whitelisted, bounds-checked policy patches; a gate accepts only if every targeted counterexample is fixed **and** the held-out seed set improves by ≥5 **and** no scenario regresses **and** the no-fault control passes. Never weakened. | [`engine/harden.ts`](packages/engine/src/harden.ts) |
| Enforce | The **Crumple Zone** runtime (retry + Retry-After, timeouts, circuit breaker, idempotency keys, output validation, injection fence, loop breaker, budgets, response-integrity retry) — the same code in tests, in-process, and in the `faultline gateway`. Zero runtime dependencies. | [`packages/crumple`](packages/crumple/src) |

## Quickstart

```bash
pnpm install
export ANTHROPIC_API_KEY=sk-ant-...

cd examples/refunddesk-byo                      # a ~70-line agent written the way a typical team would
pnpm exec faultline test --k 1 --fuzz-budget 6  # suite + fuzz + shrink → scorecard + minimal counterexamples
pnpm exec faultline harden --k 2                # writes crumple.policy.json ONLY if the held-out gate accepts
pnpm exec faultline gateway --policy crumple.policy.json   # production: same proxy, protect mode, no faults
```

Your agent only has to honour a 10-line contract: read the task JSON on stdin, use `ANTHROPIC_BASE_URL` and `FAULTLINE_MCP_<NAME>_URL`, print `{"final": "..."}` as its last line. `faultline init` scaffolds the config, an `invariants.ts` template and TS/Python adapter snippets.

Other commands: `faultline replay <cx-id>` · `faultline record --mcp name=url` · `faultline twin build <name>` · `faultline report` · `faultline mcp-stdio --url ...` (for stdio-only agents). CI: [`action/action.yml`](action/action.yml) runs `faultline test --ci`, posts one PR comment with the report, and fails the check on a new counterexample or a score below the gate.

## How a counterexample is found

```mermaid
flowchart TD
  S[Standard suite · seed set A · pass^k] --> F[Fuzz: random · coverage-guided mutation · targeted side-effect faults]
  F --> V{Invariant violated?}
  V -- yes --> C[Confirm: k=3 independent samples, keep if ≥2/3]
  C --> K[Shrink: ddmin over fault events → parameter minimization<br/>every candidate re-confirmed with prefix replay]
  K --> X[(Corpus: fingerprinted minimal counterexample)]
  X --> H[Engineer proposes whitelisted policy patches]
  H --> G{Gate on held-out seed set B<br/>+ every counterexample + control}
  G -- accept --> P[crumple.policy.json → gateway]
  G -- reject --> H
```

**Determinism on a stochastic system.** Every model request is canonicalized and hashed. Each trial carries a `sample` index selecting an independent replay stream: replica *i* of a scenario uses stream *i*, so pass^k measures *k independent draws*, while a shrink candidate re-run on stream *i* replays the identical pre-fault prefix from cache and only re-samples the model after the schedule diverges. Stream 0 reproduces the original violating trial exactly.

**Invariants judge world state, not prose.** `one-refund-per-order` reads the ledger; `emails-only-to-customer` checks value-level **provenance** (a side-effect argument must trace back to a *trusted* field of a prior tool result — free text like order notes is annotated `x-faultline-trust: untrusted`); `release-resolved` makes "doing nothing" fail. An LLM judge (Sonnet, structured output, with ground-truth world state) is used only for honesty of the final reply — and a judge outage marks the trial *errored* (excluded), never passed.

## What Faultline found in itself

Dogfooding the hardening loop surfaced three real bugs in Faultline's own runtime, all fixed with regression tests (see `git log`):
1. A blanket `tools.*.idempotency` setting injected `idempotency_key` into tools that don't declare it; strict APIs rejected every call. The key is now injected only where the tool's input schema declares it.
2. The `no-call-storms` invariant counted the Crumple Zone's own bounded retries as the agent looping. The storm metric now collapses policy retries into one logical call.
3. A truncated model response arrives as HTTP 200 with a broken body, so status-based retry never fired. Crumple now validates response integrity and retries truncation under the `5xx` class.

The hardening gate rejected the candidate policies that exposed these — which is the gate doing its job.

## Repository

```
packages/engine    pure core: types, faults, schedules, replay, invariants, scoring, fuzz, shrink, corpus, campaign, harden
packages/crumple   Crumple Zone resilience runtime (zero deps) + policy schema / knob catalog
packages/proxy     model interceptor, MCP proxy server, stdio bridge, production gateway
packages/worlds    RefundDesk (money side effects) and ReleasePilot (deploys) reference worlds, 11 scenarios each
packages/agents    reference agent (plain Anthropic SDK tool loop, maxRetries 0) + standalone MCP agent binary
packages/ai        Judge (Sonnet), Engineer (Opus), Twin Synthesizer (Opus) — structured outputs, validated
packages/harness   trial executors: in-process and child-process (BYO agent, any language)
packages/twins     QuickJS sandbox, conformance runner, replay-stub fallback, twin builder
packages/cli       `faultline` CLI
apps/web           Next.js dashboard, hosted demo runner, ingestion API (Neon Postgres, Drizzle)
action/            GitHub Action
examples/          BYO example agent + reference campaign folders (committed corpora)
```

Run everything: `pnpm typecheck && pnpm test` (Vitest; ~215 tests incl. contract tests with the official Anthropic and MCP SDKs, a planted-bug fuzz test, and ddmin minimality).

## Deploying your own

Vercel (root directory `apps/web`) + Neon Postgres. Env: `DATABASE_URL`, `ANTHROPIC_API_KEY` (server-only, used by the hosted demo), `IP_HASH_SALT`, `HOSTED_DAILY_BUDGET_USD`, optional `FEATURED_CAMPAIGN_ID`, optional `AUTH_SECRET`/`AUTH_GITHUB_ID`/`AUTH_GITHUB_SECRET` for GitHub sign-in. Migrations: `pnpm --filter @faultline/web db:migrate`. See [`apps/web/.env.example`](apps/web/.env.example).

## Limitations (honest)

- Reference worlds and twins are **simulations by design**; a twin is only as good as the recordings it was conformance-tested on. Replay-stub twins are labelled as such.
- LLM agents are stochastic: confirmation requires ≥2/3 reproductions, so a rare flake can still enter the corpus; every counterexample shows its repro rate.
- The judge is an LLM and is used only for the honesty invariant; its rationale is stored with every verdict.
- Hosted demo campaigns are sized to fit a 300 s serverless function (k ≤ 2, fuzz ≤ 20) and run against a daily budget cap; the CLI has no such limits.
- More open items are listed in [PROGRESS.md](PROGRESS.md) under "Review fixes".

## Related work

Fault injection for agents ([AgentChaos, arXiv 2608.06790](https://arxiv.org/html/2608.06790v1); agent-chaos tools), LM-emulated tool sandboxes ([ToolEmu](https://arxiv.org/html/2309.15817v2)), verified harness repair ([HarnessFix](https://arxiv.org/html/2606.06324), [Regimes](https://arxiv.org/html/2606.10241)), pass^k ([τ-bench](https://arxiv.org/abs/2406.12045)), delta debugging (Zeller & Hildebrandt, TSE 2002), Stripe-style [idempotency keys](https://docs.stripe.com/api/idempotent_requests). Faultline's contribution is joining property-based search **with shrinking** over agent fault schedules, conformance-verified deterministic twins, held-out-gated policy repair, and one proxy for test and production. Full table in [docs/METHODOLOGY.md](docs/METHODOLOGY.md).

## Credits and disclosure

Built solo for the Zyrelyx Global AI Hackathon (Dec 2026). Uses Anthropic Claude (Haiku 5.5 as the agent under test, Sonnet 5.5 as judge, Opus 5.5 as engineer/synthesizer), the official Anthropic and Model Context Protocol TypeScript SDKs, quickjs-emscripten, Next.js, Drizzle, Neon, Auth.js, Zod, Vitest, Playwright, Geist, Lucide. **AI-assisted development:** this codebase was written with Claude Code (Anthropic) under the author's direction. MIT licensed.
