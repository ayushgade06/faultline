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
| M8 Web foundation | todo | |
| M9 Dashboard UI | in progress | |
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

## Measured numbers
(none yet — every number here must cite a persisted campaign/trial ID)

## Known issues
