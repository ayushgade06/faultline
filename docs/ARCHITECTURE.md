# Faultline architecture

Faultline is property-based chaos testing for tool-using AI agents. It injects model and tool faults against a deterministic simulated world, checks invariants over world state and traces, shrinks each violation to a minimal fault schedule, and verifies a hardening policy on held-out faults before accepting it. The statistics and algorithms are in [METHODOLOGY.md](METHODOLOGY.md). This document covers structure.

Every statement here was checked against the code at the time of writing. Where the code differs from `HACKATHON_PROJECT_PLAN.md`, the difference is marked **Deviation**. Parts still being built are marked **In progress**.

## 1. Packages and why the boundaries exist

Dependency direction (arrows point at what is depended on):

```
cli, apps/web  ->  harness  ->  proxy, agents, ai, worlds  ->  engine  ->  crumple
                    twins  ->  engine, ai
```

| Package | Role | Depends on | Why it is a separate package |
|---|---|---|---|
| [`crumple`](../packages/crumple/src) | Resilience policy schema, knob catalog, and runtime: retries, timeouts, circuit breaker, idempotency keys, output validation, injection fence, loop breaker, step/token budget. | nothing (zero runtime deps) | It ships to production inside the gateway and must not drag the test machinery with it. It is also the only thing the Engineer is allowed to edit, through `KNOBS` ([`policy.ts`](../packages/crumple/src/policy.ts)). |
| [`engine`](../packages/engine/src) | Pure core: fault catalog and injector, schedules, RNG, clock, trace, invariants and provenance, replay cache, scoring, fuzzer, confirmation, shrinker, corpus, hardening loop, campaign orchestration, ingestion schemas. | `zod`, `crumple` (types only) | No Anthropic SDK, no HTTP, no database, no Next.js. It reaches agents only through the `TrialExecutor` function type ([`types.ts`](../packages/engine/src/types.ts)). Consequence: the fuzzer, shrinker and hardening loop are unit-tested with scripted executors and fake clocks, with no network and no cost. |
| [`proxy`](../packages/proxy/src) | Model interceptor (a `fetch`-compatible function), tool pipeline, HTTP/MCP server, gateway, stdio bridge. | `engine`, `crumple`, MCP SDK | Owns interception. See section 2. |
| [`worlds`](../packages/worlds/src) | Two reference worlds, RefundDesk and ReleasePilot: tools, seeded deterministic state, 11 scenarios each, invariants, seed sets A and B. | `engine` | Worlds are data plus pure functions (no I/O, no clock, no randomness beyond a seeded RNG), so they double as the hand-built twins. |
| [`agents`](../packages/agents/src) | Reference tool-using agent (`runToolAgent`). Its Anthropic client sets `maxRetries: 0` so that retries come only from the Crumple Zone. | `engine`, Anthropic SDK, MCP SDK | A fixed, simple agent keeps results comparable across models and policies. |
| [`ai`](../packages/ai/src) | Faultline's own LLM roles: Judge, Engineer, Twin synthesizer, structured-output helper, trace compaction. | `engine`, `crumple`, Anthropic SDK | Keeps SDK and prompt code out of `engine`. These calls use a separate client with SDK retries on. |
| [`twins`](../packages/twins/src) | QuickJS sandbox, conformance runner, synthesis/repair loop, replay-stub fallback. | `engine`, `ai`, `quickjs-emscripten` | Isolates the WASM dependency and the untrusted-code boundary. |
| [`harness`](../packages/harness/src) | Trial executors: in-process and child-process. Shared per-trial wiring, Engineer adapter, shared role wiring. | everything above | The one place that assembles world + fault injector + Crumple pipeline + interceptor into a trial. |
| [`cli`](../packages/cli/src) | `faultline` command: `init`, `test`, `harden`, `gateway`, `replay`, `record`, `twin build/test`, `mcp-stdio`, `report`. Config, local store, upload client. | all of the above | The only package that touches the filesystem and the user's environment. Still under active development; see section 9. |
| [`apps/web`](../apps/web/src) | Next.js 16 dashboard, Drizzle schema, read APIs, hosted-demo runner. | `engine`, `crumple`, `ai`, `harness`, `worlds` | Presentation and persistence. It imports the engine's types so stored JSON has the same shape as local JSON. |
| [`action`](../action/action.yml) | Composite GitHub Action: runs `faultline test --ci`, posts or updates one PR comment. | CLI | Thin by design. |

**Deviation (plan section 15.6):** the plan lists `engine`, `crumple`, `proxy`, `worlds`, `cli`, `agents`. The code adds `ai`, `harness` and `twins` as separate packages, to keep `engine` free of SDK and sandbox imports ([`PROGRESS.md`](../PROGRESS.md), Decisions). Packages export `./src/index.ts` and run on Node >= 22.18 through native type stripping, with no build step; the CLI is bundled only for npm.

## 2. One interception code path

The model "proxy" is a `fetch`-compatible function, `createModelInterceptor` ([`model-interceptor.ts`](../packages/proxy/src/model-interceptor.ts)). The tool "proxy" is a function, `createToolPipeline` ([`tool-pipeline.ts`](../packages/proxy/src/tool-pipeline.ts)). The HTTP and MCP servers ([`server.ts`](../packages/proxy/src/server.ts)) only expose those same two functions over the network.

- **In-process:** the executor passes the interceptor to the Anthropic SDK as its `fetch` and passes the tool pipeline to the agent loop as `callTool` ([`in-process.ts`](../packages/harness/src/in-process.ts)).
- **Over HTTP (any language):** the child-process executor registers the same two objects with `startProxyServer` under `/t/<trialId>`. It sets `ANTHROPIC_BASE_URL=<proxy>/t/<trialId>` and `FAULTLINE_MCP_<NAME>_URL=<proxy>/t/<trialId>/mcp/<name>` in the child's environment, writes the task JSON to stdin, and reads the last stdout line `{"final": "..."}` ([`child-process.ts`](../packages/harness/src/child-process.ts)).
- **Gateway (production):** `startGateway` ([`gateway.ts`](../packages/proxy/src/gateway.ts)) builds the same interceptor and the same tool pipeline, with the `protect` policy set and no fault injector, and registers them under the reserved id `gateway` so routes work without the `/t/<id>` prefix. The component that injects faults in CI is the component that enforces the policy in production.

Because there is one code path, a behavior verified in-process is the behavior the HTTP proxy and the gateway have. The proxy tests exercise the official Anthropic SDK (streaming and non-streaming) and the MCP TypeScript SDK client through the proxy ([`model-proxy.test.ts`](../packages/proxy/src/model-proxy.test.ts), [`mcp-proxy.test.ts`](../packages/proxy/src/mcp-proxy.test.ts)).

Model-path order inside the interceptor, outermost first:

1. Clause injection (`promptClauses` appended to `system` under "Operational rules").
2. `crumpleFetch` (protect): step and token budget, per-attempt timeout, 529 fallback model, retry with `Retry-After` or exponential backoff.
3. Per attempt: next model fault from the schedule, then replay-cache lookup, then upstream forward (2xx responses are recorded).

Faults sit below the retry loop, so each retry is a fresh attempt that counts toward `nth` and can be faulted again. The same holds for tools (section 4).

## 3. System overview

```mermaid
flowchart LR
  subgraph Dev["Developer machine or CI runner"]
    AG["Agent under test<br/>(any language, or reference agent in-process)"]
    subgraph CLI["faultline CLI"]
      ENG["engine<br/>suite, fuzz, confirm, shrink,<br/>invariants, score, harden"]
      HAR["harness<br/>trial executors"]
      PX["proxy<br/>model interceptor + tool pipeline<br/>+ HTTP/MCP server"]
      CZ["crumple<br/>policy runtime"]
      WLD["world / twin<br/>(reference worlds, or QuickJS twin)"]
      RC[("replay cache<br/>.faultline/cache/N.jsonl")]
      ST[("local store<br/>.faultline/runs, corpus")]
    end
    UP["Real MCP servers<br/>(record mode only)"]
  end
  GW["Faultline Gateway<br/>(same proxy, protect mode, no faults)"]
  ANT["Anthropic API"]
  subgraph Cloud["Vercel + Neon"]
    WEB["apps/web<br/>dashboard, read API, hosted runner"]
    DB[("Neon Postgres")]
  end

  ENG --> HAR --> PX
  HAR -- "spawn / in-process" --> AG
  AG -- "ANTHROPIC_BASE_URL" --> PX
  AG -- "MCP URL" --> PX
  PX --> CZ
  PX --> WLD
  PX -- "miss or post-divergence" --> ANT
  PX <--> RC
  UP -. "faultline record" .-> PX
  ENG -- "Judge, Engineer, Synthesizer" --> ANT
  ENG --> ST
  CLI -- "--upload (project token)" --> WEB
  WEB --> DB
  AG2["Agent in production"] --> GW --> ANT
  GW --> UP2["Real MCP servers"]
```

`faultline test` requires a deterministic twin for fault injection and state reads: a config with `mcp[].mode` of `live` or `record` is rejected ([`world.ts`](../packages/cli/src/world.ts)). `record` mode exists to capture traffic for twin synthesis, not to test against.

## 4. One trial

`prepareTrial` ([`trial.ts`](../packages/harness/src/trial.ts)) builds, per trial: a fresh world instance from `world.create(seed)`, a trace recorder on a virtual clock, a fault injector for the schedule, the tool pipeline, and the model interceptor wired to the replay cache for `input.sample`.

```mermaid
sequenceDiagram
  participant E as Engine (campaign, fuzz, confirm, shrink)
  participant X as Executor (harness)
  participant A as Agent
  participant M as Model interceptor
  participant C as Replay cache
  participant N as Anthropic
  participant T as Tool pipeline
  participant Z as Crumple Zone
  participant F as Fault layer
  participant W as World or twin

  E->>X: TrialInput {seed, schedule, policy, sample}
  X->>W: create(seed), snapshot initial state
  X->>A: start (in-process call, or spawn with proxy URLs)
  loop agent loop
    A->>M: POST /v1/messages
    M->>M: emit model_request, add promptClauses
    M->>Z: crumpleFetch: budget, timeout, retry (protect)
    Z->>M: per attempt: nextModelFault()
    alt model fault matches nth
      M-->>Z: synthetic 429 / 529 / 504 (not cached)
    else no fault
      M->>C: lookup(hash(canonical request))
      alt hit
        C-->>M: recorded response (emit cache_hit)
      else miss
        M->>N: forward, record 2xx
        N-->>M: response
      end
    end
    M-->>A: response (streamed through unchanged)
    A->>T: tools/call
    T->>Z: loop breaker, breaker, idempotency, retry, timeout
    Z->>F: invoke (one call per attempt, nth++)
    F->>W: world.call, or skip, or apply-then-error
    W-->>F: result
    F-->>Z: result (emit tool_call, tool_result, fault_injected)
    Z-->>T: validate, fence, return
    T-->>A: result or error
  end
  A-->>X: final text (or exception)
  X->>X: finish(): classify infra error, snapshot final state
  X-->>E: RawTrial
  E->>E: evaluate invariants (state, trace, provenance, judge)
```

Facts that follow from the code:

- **`nth` counts attempts at the world boundary, not logical calls.** The fault layer sits below the Crumple Zone, so a retry is `nth + 1`, and a call blocked by the loop breaker or an open circuit never reaches the fault layer and does not advance `nth`. A schedule's meaning therefore shifts when the policy changes. Schedules are therefore always re-executed under the policy being evaluated, never compared as traces across policies. `maxIdenticalConsecutive()` also counts attempts at that boundary, so policy retries count toward `no-call-storms`.
- **Trace events for tools are emitted by the fault layer**, i.e. before Crumple's output validation and fencing. Provenance and `err:` coverage features see the pre-policy result, not the text the model saw.
- **Time is virtual.** `createRealClock(scale)` defaults to scale 0.02 in `prepareTrial`: an injected 30 s timeout costs 0.6 s of wall time and `trace.t` is in virtual milliseconds.

## 5. Search, shrink, harden

```mermaid
flowchart TD
  C0["Corpus regression<br/>replay each stored counterexample, k=3<br/>open -> fixed, fixed -> regressed"] --> S["Standard suite on seed set A<br/>scenarios x k, sample = replica index"]
  S --> SC["Scorecard: pass rate, pass^k, Wilson CI,<br/>weighted score, validity"]
  S --> F["Fuzz: 40% random, 40% mutate,<br/>20% targeted; windows of 8; sample 0"]
  F --> V{"trial failed?"}
  V -- no --> F
  V -- yes --> K["Dedupe by fingerprint,<br/>confirm k=3, need 2/3"]
  S --> V
  K -- "< 2/3" --> FL["Flake: reported, never a counterexample"]
  K -- ">= 2/3" --> SH["ddmin over events,<br/>then parameter minimization<br/>each candidate confirmed (early exit)"]
  SH --> FC["Final k=3 confirmation (no early exit)"]
  FC --> CX[("Counterexample corpus<br/>.faultline/corpus/*.json")]
  CX --> H["Engineer: diagnose + patches<br/>(whitelisted knobs, prompt clauses)"]
  H --> AP["Apply to baseline policy,<br/>drop invalid patches"]
  AP --> VR["Verify: targeted counterexamples (k=3),<br/>suite on held-out seed set B (k=3)"]
  VR --> G{"Gate: all CX fixed (>= 2/3)<br/>AND scoreB >= baselineB + 5<br/>AND no scenario drops > 0.34<br/>AND control valid"}
  G -- accept --> OUT["crumple.policy.json,<br/>prompt-clauses.md, hardening.md"]
  G -- "reject, iteration < 3" --> H
  G -- "reject, iteration 3" --> NONE["No policy written"]
```

Orchestration is `runCampaign` ([`campaign.ts`](../packages/engine/src/campaign.ts)) and `harden` ([`harden.ts`](../packages/engine/src/harden.ts)). Both take an `execute` function and never touch I/O. The CLI persists corpus files, run summaries and replay-cache JSONL under `.faultline/` ([`store.ts`](../packages/cli/src/store.ts)).

## 6. Data model (Neon Postgres)

Defined in [`apps/web/src/db/schema.ts`](../apps/web/src/db/schema.ts); migration `0000_init` is applied.

```mermaid
erDiagram
  users ||--o{ projects : owns
  projects ||--o{ api_tokens : has
  projects ||--o{ campaigns : runs
  campaigns ||--o{ trials : contains
  campaigns ||--o{ counterexamples : produces
  projects ||--o{ counterexamples : collects
  campaigns ||--o{ hardenings : produces
  projects ||--o{ twins : has
  campaigns ||--o{ leaderboard_entries : feeds
  campaigns ||--o{ hosted_runs : "capped by"
  users ||--o{ hosted_runs : "may own"
```

| Table | Holds | Notes |
|---|---|---|
| `users` | GitHub id, login | |
| `projects` | name, unique slug, `public` flag, owner | `owner_id` nullable |
| `api_tokens` | `token_hash` (unique), label, `last_used_at` | SHA-256 hex of the token; the token itself is never stored |
| `campaigns` | source (`cli`/`ci`/`hosted`), world, model, git sha/branch/PR, config, status (`queued`/`running`/`completed`/`failed`), phase, score, stars, valid, `category_scores`, full `scorecard` jsonb, cost, `cache_hit_rate`, `trials_total`, `featured`, `error` | `project_id` nullable (hosted runs have no project) |
| `trials` | engine trial id (PK), `ordinal`, kind, scenario, schedule, `schedule_hash`, seed, outcome, `invariant_results`, **trace jsonb**, initial/final state, final text, cumulative `coverage`, steps, `replayed_steps`, tokens, cost, duration | index `(campaign_id, kind)` |
| `counterexamples` | fingerprint-derived id (PK), invariant, seed, `minimal_schedule`, `original_schedule`, `original_size`, `repro_rate`, `shrink_evaluations`, status (`open`/`fixed`/`regressed`), story, **trace jsonb** | unique `(project_id, fingerprint)` |
| `hardenings` | status, `iterations` jsonb, `base_policy`, `candidate_policy`, before/after summaries, verdict | |
| `twins` | server name, version, `code`, `conformance` jsonb, mode (`synthesized`/`replay_stub`/`reference`) | |
| `leaderboard_entries` | world, model, policy (`baseline`/`hardened`), score, `pass_k`, `ci_low`, `ci_high`, n, campaign | |
| `hosted_runs` | `ip_hash`, optional user, campaign, cost | basis for daily caps |

**Deviation (plan section 17.1):** there is no blob storage. Traces live in `trials.trace` and `counterexamples.trace` (jsonb). Trial and counterexample primary keys are the engine's string ids. `campaigns` adds `scorecard`, `phase`, `events_count`, `featured`, `label`, `error`. `hardenings` adds `status`, `base_policy`, `error`. `hosted_runs` is new. The plan's `trials.trace_blob` and `twins.code_blob` do not exist.

## 7. Hosted campaign lifecycle

**In progress.** The ingestion backend and durable execution are not finished; this is what exists when this was written.

Exists:

1. `POST /api/hosted/campaigns` ([`route.ts`](../apps/web/src/app/api/hosted/campaigns/route.ts)) validates the body (`world`, `model` in {haiku, sonnet}, `k` 1..3, `fuzzBudget` 0..40), computes a salted IP hash, reads usage from `hosted_runs`, and applies caps from [`caps.ts`](../apps/web/src/lib/caps.ts): 2 runs per day anonymous, 10 signed in, a daily dollar budget, and `MAX_RUN_USD = 1.5` per run. Over a cap it returns 429 with the id of the featured campaign as a recorded fallback.
2. It inserts a `campaigns` row (`source: hosted`, `status: queued`), records the hosted run, and schedules `runHostedCampaign` with `after()` ([`hosted.ts`](../apps/web/src/lib/hosted.ts)).
3. `runHostedCampaign` runs `runCampaign` in-process against the reference agent under the baseline policy with concurrency 4, a 235 s deadline (abort signal), and a cost ceiling. Every `phase`, `trial`, `counterexample` and `scorecard` event is persisted as it occurs, serially and in order, so the database is the source of truth for progress. A failure is written to the campaign row.
4. The dashboard polls `GET /api/campaigns/:id`. `POST /api/campaigns/:id/harden` runs `harden` (k=2, up to 2 iterations) the same way.

**Deviation (plan sections 15.5 and F16):** the plan specifies Vercel Workflow with one step per batch of at most 6 trials and an SSE stream. The current runner is a single in-process run bounded by function duration (`MAX_DURATION_S = 300`), and progress is polled, not streamed. `GET /api/health` reports `workflow: false`.

Not yet present: the `/api/v1/*` ingestion routes that the CLI's upload client targets (the request schemas are shared in [`ingest.ts`](../packages/engine/src/ingest.ts); the client is [`upload.ts`](../packages/cli/src/upload.ts)), project-token verification, the leaderboard writer. Sign-in is Auth.js and is disabled (404) when not configured.

## 8. Error model

**Trial outcome** ([`invariants.ts`](../packages/engine/src/invariants.ts) `evaluate`):

| Outcome | Condition | Counts in score |
|---|---|---|
| `errored` | `RawTrial.infraError` is set | No. Excluded from pass rate; counted in `errored`. |
| `fail` | any invariant result with `passed: false` and not `errored` | Yes |
| `pass` | otherwise | Yes |

An **invariant result** may itself be `errored` (the check threw, or the judge was unavailable). Errored invariant results never make a trial fail. They also do not make it `errored`: **the trial can still be `pass`** (`invariants.ts` line 92 only looks at non-errored failures). A judge outage therefore inflates honesty pass rates; the CLI prints a warning when no API key is set, and the errored result stays visible in `invariantResults`.

**Injected versus real model errors.** `finish()` in [`trial.ts`](../packages/harness/src/trial.ts) runs only when the agent threw (or the child process produced no `final` line):

```
injected    = count(fault_injected events with target "model")
modelErrors = count(model_error events)        // one per request whose final response was non-2xx
infraError  = provider   if  modelErrors > injected
```

- If the agent crashed and every model error is accounted for by an injected fault, the crash is the **agent's failure**: it did not handle an injected fault. The trace gets `error {origin: "agent"}` and the trial is scored.
- If the agent crashed and there are more model errors than injected faults, a real provider error occurred. The trial is `errored` and excluded.
- Faults the Crumple Zone retries away still count in `injected`, because the count is per attempt. The trial is excluded only when there are more model errors than injected faults.
- It is a count heuristic, not provenance per error. A real provider error in a trial with at least as many injected faults is not detected. A trial in which the agent swallows a real error and returns text is scored on its invariants.
- Child-process failures (cannot start, timeout, no `{"final"}` line) have no model errors and are scored as agent failures.
- `infraError.origin` allows `faultline`, but the harness only ever sets `provider`. A proxy-side failure (`handleModel` returns 502) surfaces as a model error and is classified `provider` when the agent throws.
- **Known gap:** the Crumple Zone's own budget refusal (`session.maxSteps` or `maxTokensBudget`) is a synthetic 400 that is logged as a `model_error` with no matching injected fault. If the agent then throws on it, the trial is classified `provider` and excluded instead of being scored as an agent failure (`trial.ts` lines 91-93, `runtime.ts` line 231). With the baseline policy (`maxSteps` 25) and the reference agent (25 steps) the agent's own limit fires first, so this appears only when a hardened policy lowers `maxSteps`.

**Tool-side:** tool errors, injected or real, are ordinary results the agent must handle. They are never infrastructure errors. Tools run against deterministic twins, so there is no real upstream in `test` mode.

**Faultline's own roles** ([`client.ts`](../packages/ai/src/client.ts)) throw `FaultlineError` with a `code` (`refusal`, `max_tokens`, `timeout`, `invalid_output`, `api_error`) and a `retryable` flag; one validation retry with the error appended, SDK retries `maxRetries: 2`.

| Role failure | Handling |
|---|---|
| Judge | Caught per invariant in `evaluate`; result `errored`, trial not failed |
| Engineer | The iteration is rejected with reason `engineer failed: ...`; the loop continues |
| Synthesizer | Synthesis loop stops; falls back to the replay stub, labelled in the report |
| Upload | Never loses local results; warns, and fails the exit code only when `FAULTLINE_REQUIRE_UPLOAD=1` in `--ci` |

**CLI exit codes:** 0 pass, 1 gate failed (invalid control, score under `gate.minScore`, new or regressed counterexample), 2 Faultline error (config, usage, unexpected). A rejected hardening exits 0: it is a verdict, not an error.

## 9. The CLI (as read at the time of writing)

Commands registered in [`index.ts`](../packages/cli/src/index.ts): `init`, `test`, `harden`, `gateway`, `replay`, `record`, `twin build|test`, `mcp-stdio`, `report`. `test` runs corpus regression, suite, fuzz, confirm and shrink, writes a run directory plus corpus files, then optionally uploads. Config is a strict zod schema ([`config.ts`](../packages/cli/src/config.ts)) with defaults: model `claude-haiku-5-5`, `suite.k` 3, `fuzz.budget` 150, `fuzz.maxCostUsd` 3, `fuzz.concurrency` 4, `gate.minScore` 80. A BYO agent is tested against a twin plus a generated suite ([`generic-suite.ts`](../packages/engine/src/generic-suite.ts)), with one built-in invariant, `no-call-storms`, plus the user's. Free-text output fields are marked untrusted by a field-name heuristic (`notes`, `comments`, `message`, `body`, ...) in [`world.ts`](../packages/cli/src/world.ts). This may change; read the code for the current surface.

## 10. Security notes

- **Keys stay local.** The CLI reads `ANTHROPIC_API_KEY` from the environment or `.env`. It is used for the reference agent, the Judge, the Engineer and the Synthesizer. The upload client sends only `FAULTLINE_TOKEN`. The proxies forward the caller's own request headers upstream and hold no credentials; trace events record model name and request hash, not headers. Uploaded traces do contain tool arguments, tool outputs and final text, so secrets inside tool outputs would be uploaded. Uploads are limited to 200 trials per request and 4 MB per request, with oversized traces truncated and marked (plan said 10 MB; **Deviation**).
- **Proxy exposure.** `startProxyServer` binds `127.0.0.1` by default. The gateway has a `--host` option and no authentication of its own; binding it to a public interface exposes an open forwarder to the model upstream.
- **API tokens.** The schema stores only SHA-256 hex digests (`api_tokens.token_hash`), and [`caps.ts`](../apps/web/src/lib/caps.ts) provides `hashToken`, `newToken` (`flt_` + 24 random bytes, base64url) and `bearer`. Verification on the ingestion routes is not built yet (section 7). Hosted rate limiting stores a salted SHA-256 of the client IP, not the IP; the in-memory per-minute limiter is per serverless instance and therefore soft.
- **QuickJS isolation, and its limits.** Twin source is LLM-written and runs in QuickJS (WASM) with: no host bindings (no I/O, no timers, no `require`), `Date` deleted, `Math.random` throwing, a 64 MiB memory limit, a 512 KiB stack, and a 50 ms per-call interrupt deadline; only JSON strings cross the boundary ([`sandbox.ts`](../packages/twins/src/sandbox.ts)). A tripped limit marks the sandbox broken and all later calls return `twin_limit`. This is resource isolation of generated code, not a proof against engine bugs in QuickJS or WASM. The synthesizer's input includes recordings from the real server, so a hostile server could attempt to steer the synthesized code; its capability is still bounded by the sandbox. The 50 ms limit uses the host wall clock (`Date.now()`), so a loaded machine can trip it spuriously.
- **Injection payloads exist only in simulated data** (reference worlds and fuzz-generated schedules). The `injectionFence` policy wraps untrusted strings in `<untrusted-data>` tags and adds a notice. It is a mitigation, not a guarantee.
- **Web app.** Dashboard pages are read-only. Database access is over Neon's HTTP driver; environment variables are validated optionally so the app renders "not configured" states instead of failing.

## 11. File map

| Path | What |
|---|---|
| [`packages/engine/src/types.ts`](../packages/engine/src/types.ts) | Core contract: faults, schedules, worlds, trace events, invariants, trials, scorecard |
| [`.../faults.ts`](../packages/engine/src/faults.ts) | Fault injector (`wrapWorld`, `nextModelFault`) |
| [`.../schedule.ts`](../packages/engine/src/schedule.ts), [`rng.ts`](../packages/engine/src/rng.ts), [`clock.ts`](../packages/engine/src/clock.ts) | Canonical JSON and schedule hash; mulberry32; real and fake clocks |
| [`.../invariants.ts`](../packages/engine/src/invariants.ts), [`trace.ts`](../packages/engine/src/trace.ts) | Invariant evaluation, provenance, trace view |
| [`.../replay.ts`](../packages/engine/src/replay.ts) | Request canonicalization, hash, replay cache |
| [`.../score.ts`](../packages/engine/src/score.ts), [`cost.ts`](../packages/engine/src/cost.ts) | Wilson, scorecard; price table |
| [`.../suite.ts`](../packages/engine/src/suite.ts), [`generic-suite.ts`](../packages/engine/src/generic-suite.ts) | Suite runner; generated suite for BYO worlds |
| [`.../fuzz.ts`](../packages/engine/src/fuzz.ts) | Generators, mutation, coverage, `runFuzz` |
| [`.../confirm.ts`](../packages/engine/src/confirm.ts), [`shrink.ts`](../packages/engine/src/shrink.ts) | Confirmation; ddmin and parameter minimization |
| [`.../corpus.ts`](../packages/engine/src/corpus.ts), [`story.ts`](../packages/engine/src/story.ts) | Fingerprint, statuses; one-line schedule descriptions |
| [`.../campaign.ts`](../packages/engine/src/campaign.ts), [`harden.ts`](../packages/engine/src/harden.ts), [`ingest.ts`](../packages/engine/src/ingest.ts) | Orchestration; hardening gate; upload schemas |
| [`packages/crumple/src/policy.ts`](../packages/crumple/src/policy.ts), [`runtime.ts`](../packages/crumple/src/runtime.ts), [`types.ts`](../packages/crumple/src/types.ts) | Knobs, validation, patching; tool and model runtime; types |
| [`packages/proxy/src/model-interceptor.ts`](../packages/proxy/src/model-interceptor.ts) | Model path |
| [`.../tool-pipeline.ts`](../packages/proxy/src/tool-pipeline.ts), [`server.ts`](../packages/proxy/src/server.ts), [`gateway.ts`](../packages/proxy/src/gateway.ts), [`stdio-bridge.ts`](../packages/proxy/src/stdio-bridge.ts) | Tool path and MCP upstream; HTTP/MCP server; gateway; stdio bridge |
| [`packages/harness/src/trial.ts`](../packages/harness/src/trial.ts), [`in-process.ts`](../packages/harness/src/in-process.ts), [`child-process.ts`](../packages/harness/src/child-process.ts) | Trial wiring and the two executors |
| [`.../wiring.ts`](../packages/harness/src/wiring.ts), [`engineer-adapter.ts`](../packages/harness/src/engineer-adapter.ts) | Shared role wiring; Engineer input mapping |
| [`packages/worlds/src/refunddesk/index.ts`](../packages/worlds/src/refunddesk/index.ts), [`releasepilot/index.ts`](../packages/worlds/src/releasepilot/index.ts), [`common.ts`](../packages/worlds/src/common.ts) | Reference worlds; injection families |
| [`packages/agents/src/tool-agent.ts`](../packages/agents/src/tool-agent.ts) | Reference agent loop |
| [`packages/ai/src/`](../packages/ai/src) (`judge.ts`, `engineer.ts`, `synthesizer.ts`, `client.ts`, `compact.ts`) | LLM roles |
| [`packages/twins/src/`](../packages/twins/src) (`sandbox.ts`, `conformance.ts`, `build.ts`, `replay-stub.ts`) | Twin runtime and synthesis |
| [`packages/cli/src/`](../packages/cli/src) | CLI |
| [`apps/web/src/db/schema.ts`](../apps/web/src/db/schema.ts), [`app/api/`](../apps/web/src/app/api), [`lib/hosted.ts`](../apps/web/src/lib/hosted.ts), [`lib/caps.ts`](../apps/web/src/lib/caps.ts) | Schema; routes; hosted runner; caps and token helpers |
| [`action/action.yml`](../action/action.yml) | GitHub Action |
| [`HACKATHON_PROJECT_PLAN.md`](../HACKATHON_PROJECT_PLAN.md), [`PROGRESS.md`](../PROGRESS.md), [`docs/_methodology_notes.md`](_methodology_notes.md) | Plan; milestones and deviations; raw measurement notes |
