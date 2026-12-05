# Faultline — PROGRESS

Source of truth: `HACKATHON_PROJECT_PLAN.md` (sections 14–19). This file tracks milestones, decisions, deviations, measured numbers (with campaign IDs) and known issues.

## Milestones
| M | Status | Notes |
|---|---|---|
| M0 Monorepo, CI, deploy skeleton | done | public repo github.com/ayushgade06/faultline, CI green (typecheck + tests + web build) |
| M1 Engine primitives + RefundDesk | done | |
| M2 Crumple Zone | done | + response-integrity retry, schema-aware idempotency (dogfooding fixes) |
| M3 Reference agent + runner + invariants + scoring | done | |
| M4 Proxies | done | 1.2–2.5 ms overhead (localhost) |
| M5 CLI + ReleasePilot | done | |
| M6 Fuzzer + shrinker + corpus | done | corpora committed under examples/reference-*/.faultline/corpus |
| M7 Hardening + gateway | done | RefundDesk ACCEPTED 93→98 held-out; ReleasePilot REJECTED 58→56 (gate held) |
| M8 Web foundation | done | deployed: faultline-sable.vercel.app (Neon) |
| M9 Dashboard UI | done | polish pass: invalid states muted, judge cost, engine cx ids, project pages, 390px check. Playwright journey still needs E2E_CAMPAIGN_ID run |
| M10 Hosted demo | done | live, $5/day cap, k≤2 fuzz≤20 |
| M11 Tool twins | done | live Opus synthesis 9/9 held-out conformance |
| M12 GitHub Action | partial | action.yml written; demo PRs need ANTHROPIC_API_KEY as a repo secret (manual) |
| M13 Leaderboard + field study | partial | leaderboard derived from real campaigns (2 rows); no multi-model sweep or field study |
| M14 Reliability/perf/security | partial | secret scan clean, tokens hashed, caps; no load test |
| M15 Docs + submission | done | README with measured results, docs/SUBMISSION.md |

## Decisions & deviations
- **No build step for workspace packages.** Packages export `./src/index.ts`; Node ≥22.18 runs TS via native type stripping (`erasableSyntaxOnly` enforced in tsconfig). Next.js consumes them via `transpilePackages`. The CLI gets an esbuild bundle only for npm distribution.
- **Interception = one code path.** The model "proxy" core is a `fetch`-compatible interceptor; the HTTP proxy server wraps it, and in-process trials pass it to the Anthropic SDK as `fetch`. Same for tools: one tool pipeline (fault layer → Crumple Zone → world/upstream) used in-process and behind the MCP proxy.
- Extra packages beyond plan §15.6: `ai` (Judge/Engineer/Synthesizer LLM roles), `harness` (trial executors: in-process + child-process), `twins` (QuickJS sandbox + synthesis + conformance). Reason: keeps `engine` pure (no SDK/network imports).
- Hosting: **Vercel** (user instruction) + **Neon Postgres** project `faultline` (`plain-rain-35903263`, aws-ap-southeast-1).

## New dependencies (reasons)
- `zod` (engine/ai/twins): LLM output + config validation, per plan.
- `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, `quickjs-emscripten`, `commander`, `yaml`: per plan §15.1.
- apps/web: `next` 16.5, `react` 19.3, `tailwindcss` 4 (create-next-app defaults); `drizzle-orm` + `@neondatabase/serverless` (Neon over HTTP, plan §15.1); `drizzle-kit` (dev, migrations); `zod` (env validation); `lucide-react` (status and lane icons, always paired with text); `geist` (self-hosted Geist Sans/Mono, so builds need no font fetch); `@playwright/test` (dev, e2e journey spec). Not added: chart lib (plain SVG), Radix (native radios, details and buttons were enough for a11y). `motion` was tried and removed because CSS transitions were enough.

## Web decisions (apps/web)
- DB deviations from §17.1: traces live in `trials.trace` / `counterexamples.trace` jsonb (no Blob). `trials` and `counterexamples` use the engine's string ids as PKs. `campaigns` adds `scorecard`, `phase`, `events_count`, `featured`, `label`, `error`, and `project_id` is nullable for hosted runs. `trials` adds `ordinal` (fuzz chart x axis), `coverage` (cumulative, optional), `initial_state`, `final_state`, `final_text`. `hardenings` adds `status`, `base_policy`, `error`. New table `hosted_runs`. The jsonb shapes for hardening and twins are defined in `apps/web/src/lib/contracts.ts`, and writers must follow them.
- Next 16 runs with Cache Components on, so every DB read sits under `<Suspense>` with `await connection()`; the Suspense fallbacks are the designed skeletons. Workspace `.ts` imports compile under Turbopack. `transpilePackages` is set, and apps/web tsconfig has `allowImportingTsExtensions`.
- The root `.env` DATABASE_URL contains `&`, so shell `source` cuts it short. Use `pnpm --filter @faultline/web dev:local` or `db:migrate` instead: `scripts/with-env.mjs` loads it with `process.loadEnvFile`.
- Under PPR, `notFound()` inside a streamed Suspense boundary renders the 404 UI but returns HTTP 200. The API routes return real 404s.

## Hosted runner (durable execution decision)
- **Chosen: `after()` in the route handler + DB as the source of truth, with a stale-run reaper. Not Vercel Workflow.** Reason: `runCampaign` and `harden` are single in-memory async functions (replay caches, fuzz corpus, shrink state). One Workflow step per batch of <=6 trials would mean rewriting the engine to be resumable between batches and serialising that state, which is more risk than the remaining time allows. Wrapping the whole campaign in one step adds no durability, since a step has the same duration limit. The `workflow` SDK is also not installed here and needs a `withWorkflow` Next plugin on top of Cache Components.
- How it works: POST /api/hosted/campaigns inserts the campaign (`queued`) and a `hosted_runs` row, answers 201, and `after()` runs the engine in the same function (maxDuration 300 s, a literal in the route and in vercel.json). Every trial, phase change, counterexample and the suite scorecard is written to Postgres as it happens (serial queue), so the UI polls GET /api/campaigns/:id and progress is whatever the DB says. A 235 s deadline aborts fuzz/shrink via the engine's AbortSignal so the scorecard is still written.
- Failure handling: a function killed by a deploy, crash or the platform limit leaves the row `running`. GET /api/campaigns/:id marks hosted runs older than 330 s as `failed` ("runner stopped", partial trials kept), and does the same for hardenings. Truthful, not resumable.
- Measured: RefundDesk, Haiku, k=1, fuzz 6 took 3m41s end to end, so the full hosted size (k=2, fuzz 40) will likely exceed 300 s. See Known issues.
- Revisit Workflow only if runs must survive function death; `db/writes.ts` already has the per-event granularity a step-based port would need.

## Backend decisions
- Counterexample row ids are `<project-or-campaign-id[0..8]>-<engine id>` so the same bug in two campaigns or projects cannot collide on the primary key. The unique (project_id, fingerprint) upsert keeps one row per bug per project (it stays attached to the campaign that found it first).
- Visibility: hosted campaigns and public projects are readable by anyone, private projects only by their owner. Enforced inside `db/queries.ts` (every read), not in pages.
- Caps: anonymous 2 hosted campaigns per UTC day per sha256(ip+salt), signed in 10, global `HOSTED_DAILY_BUDGET_USD` (default 5) summed from `hosted_runs.cost_usd` (in-flight runs count as $0.50). Hardening checks only the global budget and is limited to one per campaign. The 429 body carries `fallbackCampaignId` (FEATURED_CAMPAIGN_ID or newest featured=true).
- Ingestion rate limits are per-instance memory buckets (IP 300/min, token 120/min): a soft limit on serverless.
- Fuzz-chart coverage is only computed for the first fuzz batch of a CLI upload; later batches store null.
- Hosted hardening uses k=2 and at most 2 iterations. Verification trials are not stored as campaign trials (they would pollute the suite grid); only iterations and before/after are persisted.

## Measured numbers
- Hosted RefundDesk/Haiku k=1 fuzz 6: campaign e0fe47f9-c8a4-4714-8883-06d3ba619d5c, 70 trials, score 95 (control failed, so marked invalid), 3 counterexamples, cost $0.469 incl. Judge, 3m41s. Hardening 6b900913-8bef-4707-8946-b89bd33506f3: rejected after 2 iterations (held-out 73 -> 50, 1/3 counterexamples fixed), about $0.67.
- CLI `faultline test --upload` (k=1, fuzz 6, in-process) to project faultline-dev: campaign e4b9f2bd-1b56-4642-b987-cf89a52381af, 66 trials, score 77, 4 counterexamples.

## Campaign results (5 Dec, fixed worlds, haiku-5-5, k=3, fuzz 40, seed 7)
- RefundDesk campaign 06d28f27-448a-42b1-836e-dd29456a0b7c: 93/100 valid, 3 counterexamples. Hardening accepted: held-out 93→98, policy in examples/reference-refunddesk/crumple.policy.json. Featured on the landing page.
- ReleasePilot campaign 3764e743-2cbd-49a7-8d2a-dbff149be2aa: 90/100 valid, 4 counterexamples. Hardening rejected twice (pre- and post-runtime fixes): best 58→56.
- First hardening attempts (before fixes) were rejected and exposed three Faultline bugs: blanket idempotency key on tools without that param; storm metric counting policy retries; truncated 200 responses not retried. Plus: protect-layer model timeouts ran on the compressed virtual clock (fixed: protectClock = real clock).

## Known issues
- Hosted default size (k=2, fuzz 40) probably needs more than 300 s; untested at that size. Set maxDuration 800 on Pro or lower the defaults.
- Control scenario S00 failed in the hosted run (marks the campaign invalid) while the CLI run's control passed. Check whether the in-process agent needs 429 handling under the baseline policy.
- The UI "Reproduce locally" command shows the prefixed counterexample id, which the CLI does not know. Strip the prefix in the UI or store the engine id in a column.
- CLI upload sends `costUsd` without Judge cost ($0.02 recorded vs $0.47 spent).
- GitHub OAuth sign-in is built but unexercised (no credentials).

## Review fixes (docs-builder cross-check of code vs plan, 5 Dec)
Fixed: (1) Crumple budget refusals were classified as provider errors (harness/trial.ts); (2) a judge outage made trials *pass* — now an errored check makes the trial `errored` (excluded), a real violation still wins; (3) gateway model step/token budgets were process-wide — now scoped per `x-faultline-session` header (else per request); (5) `stale_data` description corrected (shadow world at initial state); (7) fuzzer now uses only seed-set-A injection families by default (no held-out leakage); (14) provenance no longer treats hidden `task.facts` as a trusted source.
Open (documented, not blocking): `oneMinimal` not persisted on counterexamples; `origin:"faultline"` never assigned (proxy-side 502 counted as provider); baseline B suite re-run per harden call (model replies replay-cached); `session.maxCostUsd` not enforced; twins' declared side effects not consistency-checked beyond ordered replay; upload limit 4 MB/request (plan said 10 MB); gateway loop breaker counts across conversations; Engineer sees held-out aggregate scores in iteration feedback.
