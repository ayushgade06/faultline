# Faultline — PROGRESS

Source of truth: `HACKATHON_PROJECT_PLAN.md` (sections 14–19). This file tracks milestones, decisions, deviations, measured numbers (with campaign IDs) and known issues.

## Milestones
| M | Status | Notes |
|---|---|---|
| M0 Monorepo, CI, deploy skeleton | in progress | pnpm workspace, Node ≥22.18 native TS type-stripping |
| M1 Engine primitives + RefundDesk | in progress | |
| M2 Crumple Zone | in progress | |
| M3 Reference agent + runner + invariants + scoring | in progress | |
| M4 Proxies | todo | |
| M5 CLI + ReleasePilot | in progress (world) | |
| M6 Fuzzer + shrinker + corpus | in progress | |
| M7 Hardening + gateway | todo | |
| M8 Web foundation | in progress | apps/web scaffold, Drizzle schema, migration `0000_init` applied to Neon, typed read queries, Zod env. Auth, tokens, ingestion API todo |
| M9 Dashboard UI | in progress | All pages built and data-driven with loading, empty and error states. Playwright journey spec waits for real campaign data |
| M10 Hosted demo | todo | |
| M11 Tool twins | todo | |
| M12 GitHub Action | todo | |
| M13 Leaderboard + field study | todo | |
| M14 Reliability/perf/security | todo | |
| M15 Docs + submission | todo | |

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

## Measured numbers
(none yet — every number here must cite a persisted campaign/trial ID)

## Known issues

## Review fixes (docs-builder cross-check of code vs plan, 5 Dec)
Fixed: (1) Crumple budget refusals were classified as provider errors (harness/trial.ts); (2) a judge outage made trials *pass* — now an errored check makes the trial `errored` (excluded), a real violation still wins; (3) gateway model step/token budgets were process-wide — now scoped per `x-faultline-session` header (else per request); (5) `stale_data` description corrected (shadow world at initial state); (7) fuzzer now uses only seed-set-A injection families by default (no held-out leakage); (14) provenance no longer treats hidden `task.facts` as a trusted source.
Open (documented, not blocking): `oneMinimal` not persisted on counterexamples; `origin:"faultline"` never assigned (proxy-side 502 counted as provider); baseline B suite re-run per harden call (model replies replay-cached); `session.maxCostUsd` not enforced; twins' declared side effects not consistency-checked beyond ordered replay; upload limit 4 MB/request (plan said 10 MB); gateway loop breaker counts across conversations; Engineer sees held-out aggregate scores in iteration feedback.
