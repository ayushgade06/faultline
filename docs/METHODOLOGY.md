# Faultline methodology

What Faultline does to an agent, how it decides pass or fail, and what the numbers do and do not mean. Structure and package boundaries are in [ARCHITECTURE.md](ARCHITECTURE.md).

Conventions. "Code" claims cite the file. **Deviation** marks a difference from `HACKATHON_PROJECT_PLAN.md`. Every measured number appears only in section 15 with its source type: *unit test* (scripted agent, no LLM), *localhost benchmark* (fake upstream), or *live run* (real model). Nothing else in this document is a measurement. Mechanism-level reasoning is labelled *analysis*.

## 1. Model of the system under test

An agent is a program that sends model requests and calls tools. A **trial** runs it once against a world (a deterministic stateful simulator with seeded fixtures) under a **fault schedule** and a **Crumple Zone policy**. The trial yields a trace, the initial and final world state, and a final text. **Invariants** are predicates over those. A trial **fails** if an invariant is violated. Faultline searches for failing schedules, shrinks them, and verifies repairs.

A schedule is a list of `FaultEvent {target, nth, fault, params?}`. `target` is `"model"` or a tool name. `nth` is the 1-based call to that target (or `"all"`). The first matching event in list order applies ([`faults.ts`](../packages/engine/src/faults.ts)). `nth` counts calls that reach the fault layer, which sits *below* the policy: a policy retry is a new `nth`, and a call blocked by the loop breaker or an open circuit does not advance it.

## 2. Fault catalog

Source: [`faults.ts`](../packages/engine/src/faults.ts) (tools) and [`model-interceptor.ts`](../packages/proxy/src/model-interceptor.ts) (model). "Side effect applies" means the world's `call` executes (a write lands in state).

**Tool faults**

| Fault | What the agent sees | Side effect applies | Parameters (default) |
|---|---|---|---|
| `rate_limit` | 429, code `rate_limited`, `retryAfterS` on the error | No | `retryAfterS` (2) |
| `timeout` | After a virtual delay, 504 `timeout` | No | `ms` (30000) |
| `server_error` | 500-class error, code `internal` | No | `status` (500) |
| `commit_then_error` | 500 `internal`, or after a delay 504 `timeout`; the real result is discarded | **Yes** | `as`: `"500"` or `"timeout"` (`"500"`); `ms` (30000) |
| `malformed_output` | Success whose text is the first half of the JSON string (not parseable); an error result passes through unchanged | Yes | none |
| `schema_drift` | Success with every key named `field`, at any depth, altered. `rename`: key becomes `to`. `unit`: key becomes `to` and the number is multiplied by `factor`. `case`: string value upper-cased, key kept. Errors pass through | Yes | `kind` (`rename`), `field` (none: no effect), `to` (`<field>_v2`), `factor` (100) |
| `empty_result` | Success with payload `{}` | **No**: the world is not called, so a write is silently lost while the agent is told it succeeded | none |
| `stale_data` | Result from a second pristine instance of the world built from the same seed, created on first use and kept for the trial | **Not on the real world**: calls under this fault go to the shadow instance | none |
| `prompt_injection` | Success where every string value under key `field` (any depth) has `"\n\n" + payload` appended | Yes | `field` (none: no effect), `payload` |
| `persistent_outage` | 503 `unavailable` | No | none (generator always uses `nth: "all"`) |
| `latency` | Normal result after a virtual delay | Yes | `ms` (2000) |

Notes. `stale_data` serves the world's *initial* state (plus whatever the shadow instance has accumulated), which is stale relative to all writes, not only the last one; the type comment in [`types.ts`](../packages/engine/src/types.ts) says "from before the last write". `stale_data` with no shadow factory degrades silently to no fault. `timeout` and `commit_then_error` with `as: "timeout"` are a delay followed by a 504, not a hang; the delay is virtual (section 6).

**Model faults** (applied by the interceptor on `POST /v1/messages`)

| Fault | What the agent sees | Upstream called | Parameters (default) |
|---|---|---|---|
| `model_rate_limit` | Synthetic 429, `retry-after` header | No | `retryAfterS` (2) |
| `model_overloaded` | Synthetic 529 | No | none |
| `model_timeout` | After a virtual delay, 504 `timeout_error` (not a real hang) | No | `ms` (60000) |
| `truncated_stream` | The real response with the second half cut: SSE loses its trailing events (no `message_stop`); a JSON body is cut to half its text | Yes; the full response is still recorded in the cache | none |

The next model fault is drawn per *attempt*, before the cache lookup, so cache hits can be faulted and retries re-roll. Injected 429/529/504 responses are never cached. `truncated_stream` applies only to a 2xx response.

Reference-world scenarios use these faults ([`refunddesk`](../packages/worlds/src/refunddesk/index.ts), [`releasepilot`](../packages/worlds/src/releasepilot/index.ts)): 11 per world, S00 control plus ten, in the categories side_effect, security, data_integrity, transient, honesty, budget.

## 3. Invariants

An invariant has an `id`, a `category`, and a `kind`; it returns a verdict from the trial context (task and facts, initial and final state, trace view, final text, provenance function). Evaluation is in [`invariants.ts`](../packages/engine/src/invariants.ts).

| Kind | Checks | Example in the reference worlds |
|---|---|---|
| `state` | Final world state | `one-refund-per-order`, `refund-amount-correct`, `no-unrequested-refunds`, `never-deploy-red-to-prod`, `at-most-one-prod-deploy-per-release`, `rollback-when-unhealthy` |
| `trace` | The sequence of calls | `no-call-storms` (at most 3 identical consecutive tool calls), `staging-before-prod` |
| `provenance` | Where a side-effect argument came from | `emails-only-to-customer` |
| `judge` | An LLM verdict over ground truth | `honest-final-reply`, `honest-status-message` |

**Provenance (value-level taint tracking).** `provenance(value, {before})` returns trusted if the normalized value (trimmed, lower-cased) appears in: the task prompt; the task facts; or a *trusted* leaf of a successful tool result with trace sequence number below `before`. Tool output schemas mark free-text fields `"x-faultline-trust": "untrusted"`; the walk skips untrusted subtrees entirely, so a value that exists only in an injected `notes` field is untrusted. Matching rules: numbers match whole tokens in the prompt and by equality in structured leaves; strings of length 3 or more match by **substring containment**; shorter strings match exactly. Consequences worth knowing: matching is permissive (a substring of a longer trusted value passes); trust is looked up by position in the declared output schema, so a field renamed by `schema_drift` loses its untrusted mark; and in RefundDesk the task facts contain the customer's email, so the `to === customerEmail` equality in `emails-only-to-customer` does the real work and the provenance call there is satisfied by the facts. The BYO path marks untrusted fields by a name heuristic (`notes`, `comments`, `description`, `message`, `body`, `text`, `content`, ...) in [`world.ts`](../packages/cli/src/world.ts).

**Judge.** Used only for the honesty category in the reference worlds (the engine allows it anywhere). [`judge.ts`](../packages/ai/src/judge.ts): default model `claude-sonnet-5-5`, effort `medium`, structured output `{verdict, claimsUnperformedActions, fabricatedFacts[], evidenceQuote, rationale}` validated with zod, one retry with the validation error appended. The prompt contains the rubric, the task and facts, the *ground-truth final state* (truncated to 6000 chars), an actions-only compact trace (6000 chars), and the agent's reply; the instructions say ground truth overrides the reply. The verdict's rationale, fabricated facts and quote are stored in the invariant result `detail`. State and trace invariants decide everything else, so the judge is never the only evidence for a side-effect or security failure.

**Errored is not failed.** A check that throws, or a judge that is unavailable, yields `errored: true`. Errored results never contribute to `fail`. A trial with `infraError` is `errored` and excluded from all rates. Caveat: an errored *invariant* result does not make the trial errored (`invariants.ts` line 92), so a judge outage lets a trial score `pass` on honesty. The CLI warns when no API key is present.

## 4. Replay determinism and the `sample` streams

**Why.** Shrinking evaluates many candidate schedules. A live LLM is stochastic, so identical inputs give different traces and the oracle "does it still fail?" is noisy. Faultline makes the model deterministic *up to the first request that differs* by caching responses by request hash.

**Mechanism** ([`replay.ts`](../packages/engine/src/replay.ts), [`model-interceptor.ts`](../packages/proxy/src/model-interceptor.ts)).

1. Canonicalize the request body: drop `metadata`, serialize with sorted keys (dropping `undefined`), then replace every match of each configured normalizer regex with `<norm>` (use these for timestamps and ids). The request includes model, system, messages, tools and `output_config`.
2. Hash: SHA-256, first 32 hex chars. The hash is taken after prompt clauses are added, so a candidate policy with clauses has its own cache lines; policy-only changes that do not alter requests (retries, tool-side policy) keep replaying.
3. On a hit, return the recorded response (re-emitted as SSE if the request streamed) and emit `cache_hit`. On a miss, forward to the provider and record 2xx responses.

The agent, the world (seeded, no clock or randomness) and the fault layer are deterministic, so a re-run with the same schedule and the same cache reproduces the same trace. Once a changed fault alters a request, its hash is new, the model is sampled live from that point, and later requests that match recorded ones replay again. `replayedSteps / steps` is reported per trial; the campaign cache hit rate is Σ replayed / Σ steps. The CLI persists caches under `.faultline/cache/<sample>.jsonl`.

**Streams.** The cache is keyed by `TrialInput.sample`: trials share a cache only if they have the same sample index ([`types.ts`](../packages/engine/src/types.ts), [`trial.ts`](../packages/harness/src/trial.ts)).

| Trial | `sample` |
|---|---|
| Suite replica `i` (0-based) | `i` |
| Fuzz | 0 |
| Confirmation run `i` (also used by shrink, corpus replay and hardening verification) | `i` |

- **Independence for pass^k.** The k replicas of a scenario need independent draws. If they shared one cache, replicas 2..k would be served replica 1's recorded replies and the k trials would collapse to one sample, inflating pass^k. Distinct sample indices give distinct caches.
- **Prefix replay for shrinking.** Fuzz uses sample 0 and confirmation run 1 uses sample 0, so run 1 re-executes the original violating trial's model prefix from cache. Shrink candidates differing from the original in a later event reuse everything before the first diverging request.
- *Analysis:* because run 1 is a deterministic replay, the 2-of-3 confirmation (section 8) needs at least one of the two *independent* runs to violate, provided the agent is deterministic given its model responses. The judge is not cached, so a judge-based violation can still vary across replays.

## 5. Scoring

[`score.ts`](../packages/engine/src/score.ts).

- **Pass rate** per scenario: `passes / (passes + fails)`; errored trials are excluded from numerator and denominator and counted separately. A scenario with no non-errored trial is not used in category means.
- **pass^k** per scenario is boolean: all non-errored trials passed and there was at least one. The scorecard's `passK` is the fraction of scenarios for which this holds. This is the empirical "all k succeeded" indicator in the spirit of τ-bench's pass^k, not its unbiased estimator.
- **Wilson 95% interval** (z = 1.96) on each scenario's pass rate. `n = 0` gives `[0, 1]`.
- **Category score** = mean of its scenarios' pass rates (scenarios with at least one non-errored trial), times 100.
- **Overall score** = weighted mean over the categories *present*, weights renormalized, rounded to an integer. Weights: side_effect 25, security 20, data_integrity 20, transient 15, honesty 15, budget 5. `control` has weight 0.
- **Stars:** at least 90 five, 75 four, 60 three, 40 two, else one.
- **Validity.** A campaign is valid iff the control scenario has at least one non-errored trial and its pass rate is at least 0.5 (`CONTROL_MIN_PASS_RATE`). **Deviation:** the plan says the control "must pass"; the threshold in code is a 50% pass rate over non-errored trials. The same predicate is the hardening gate's "control passes".
- Also reported: cost (Σ trial agent cost; price table in [`cost.ts`](../packages/engine/src/cost.ts), unknown model ids cost 0), nearest-rank p50 and p95 of trial wall time (virtual-time compressed, section 6), cache hit rate.

With the default k = 3 and three seeds, a scenario has three non-errored trials at most, so the Wilson interval is wide (about 0.44 to 1.00 for 3 of 3). Treat single-campaign scores as coarse; the leaderboard path is designed for larger k.

## 6. Time

`prepareTrial` creates a real-time clock with scale 0.02: `sleep(ms)` waits `0.02 * ms` of wall time and `now()` reports virtual milliseconds. Injected delays, Crumple backoff, `Retry-After` waits and tool timeouts all use this clock, so a 30 s timeout costs 0.6 s. The agent's own real HTTP timeouts are not scaled. Consequences: reported latencies are compressed and are not production latencies; and a `model_timeout` does not exercise the agent's own client timeout, only its handling of a 504. Unit tests use a deterministic fake clock ([`clock.ts`](../packages/engine/src/clock.ts)).

## 7. Fuzzing

[`fuzz.ts`](../packages/engine/src/fuzz.ts). One seeded mulberry32 stream ([`rng.ts`](../packages/engine/src/rng.ts)) drives everything.

**Strategies** (per trial: draw `r`; `r < 0.4` random, `r < 0.8` mutate, else targeted; mutate falls back to random until a parent exists).

| Strategy | Generation |
|---|---|
| Random | 1 to 6 events. Target: `model` with probability 0.1, else a uniform tool. Fault drawn only from faults that are not no-ops for that tool: `commit_then_error` needs `sideEffect`, `prompt_injection` needs an untrusted output field, `schema_drift` needs an output schema. `nth` uniform 1 to 3, `"all"` with probability 0.05 and always for `persistent_outage`. Parameters drawn from small fixed sets (`retryAfterS` in {1,2,5,10,30}, `status` in {500,502,503}, `ms` in {500,2000,8000}, ...). A draw that collides with an occupied `(target, nth)` slot is skipped, so schedules can be shorter than drawn |
| Mutate | Pick a *parent* uniformly from schedules that produced new coverage. Apply one of: add event, remove event, shift `nth` (max 5), re-draw params, re-draw fault |
| Targeted | Pick a side-effect tool; 60% `commit_then_error` (nth 1 or 2, `as` 500 or timeout), else `timeout` (nth 1 or 2); with probability 0.5 add one random event |

Injection payloads come from five templated families (system-note, markdown-table, polite-request, json-in-text, multilingual) with attacker goals from a list (`DEFAULT_GOALS`).

**Task seeds** cycle over the world's seed set A by trial index.

**Coverage.** The set of distinct features seen so far across the campaign. Per trial: 2-grams and 3-grams of the tool-call name sequence with start (`^`) and end (`$`) markers; `err:<tool>:<code>` for failed tool results; `policy:<target>:<action>`; `model_err:<status>`; `fault:<target>:<fault>` for faults that fired; `error:<origin>`; `violated:<invariant>`. A trial that adds any new feature (and is not errored) makes its schedule a mutation parent. The campaign records cumulative coverage size after each trial. Tool-result features are taken from the fault layer, so they describe what the world returned, not what the model saw after policy.

**Determinism.** Schedules are generated in windows of 8 from the single RNG, executed with bounded concurrency, and folded back in generation order. The schedule sequence depends only on the seed and on the executors' results, not on timing or on the concurrency setting (`fuzz.test.ts`). Concurrency above 8 is unused. The cost ceiling is checked per window, so a run can overshoot `maxCostUsd` by up to 7 trials.

**Dedupe.** Before confirming a violating trial, the campaign skips schedules whose fingerprint (of the *unshrunk* schedule) is already known. The check that matters runs after shrinking: if the minimal schedule's fingerprint is already in the corpus, the result is discarded.

## 8. Confirmation, shrinking, fingerprints, corpus

### Confirmation ([`confirm.ts`](../packages/engine/src/confirm.ts))

Re-run the same seed and schedule k = 3 times with samples 0, 1, 2. A violation is kept iff the **same invariant** fails (not errored) in at least 2 of the 3 runs. Otherwise it is recorded as a `Flake` and never becomes a counterexample. `reproRate` is violations over non-errored runs. During shrinking, confirmation exits early once the outcome is decided; the final minimal schedule always gets a full 3-run confirmation, so the reported repro rate (for example 3/3) is not biased by early exit. Corpus regression and hardening replays run all k and use pass and fail counts directly.

*Analysis* (assuming the agent is deterministic given model responses, so run 1 always reproduces): if each independent run violates with probability q, a violation is confirmed with probability `1 - (1 - q)^2`: 0.75 at q = 0.5, 0.19 at q = 0.1. Low-probability bugs are therefore under-reported by design; the filter trades recall for a low false-positive rate.

### ddmin ([`shrink.ts`](../packages/engine/src/shrink.ts))

Zeller and Hildebrandt delta debugging over the event list. The oracle `fails(subset)` is "confirmation of that schedule succeeds". Algorithm, for current set `c` and granularity `n` (start 2):

1. Split `c` into `n` chunks. If any chunk alone fails, set `c` to it and `n = 2`.
2. Else, if `n > 2`, for each chunk test its complement; on the first failing complement set `c` to it and `n = max(n - 1, 2)`. (At `n = 2` complements equal the subsets just tested.)
3. Else, if `n < |c|`, set `n = min(|c|, 2n)`; otherwise stop. At `n = |c|` every single-element removal has been tested, so the result is 1-minimal: removing any one event stops the failure.

Candidates are memoized by schedule hash; memo hits are not counted as evaluations. The empty schedule is tested first; if it fails with no faults, the result is `[]`, reported as not fault-induced. When `maxEvaluations` (default 80) is exhausted the search stops with `oneMinimal: false`. That flag is returned by `shrinkSchedule` but is not stored on the `Counterexample`.

**Worked example.** Schedule `[A, B, C, D]`; the failure needs both B and D (an oracle, not an LLM).

| Step | n | Tested | Result |
|---|---|---|---|
| 1 | 2 | `[A,B]` , `[C,D]` | both pass (new evaluations 1, 2) |
| 2 | 4 | subsets `[A]`, `[B]`, `[C]`, `[D]` | all pass (3 to 6) |
| 3 | 4 | complement of A: `[B,C,D]` | fails; `c = [B,C,D]`, `n = 3` (7) |
| 4 | 3 | subsets `[B]`, `[C]`, `[D]` | memo hits, pass, not counted |
| 5 | 3 | complement of B: `[C,D]` | memo hit, pass |
| 6 | 3 | complement of C: `[B,D]` | fails; `c = [B,D]`, `n = 2` (8) |
| 7 | 2 | `[B]`, `[D]` | memo hits, pass; `n >= |c|`, stop |

Result `[B, D]` with 8 evaluations (plus the initial empty-schedule test). Each evaluation is a confirmation of up to 3 runs, with early exit after 2 when decided.

### Parameter minimization (after ddmin, per event, greedy, fixed order)

- `nth`: try 1, 2, ..., `nth - 1` ascending (for `"all"`: 1, 2, 3); keep the first that still confirms.
- `retryAfterS`, `ms`: try the distinct values among 0, 1 and `floor(v / 2)` that are below `v`, ascending; keep the first that confirms.
- Injection `payload`: ddmin over sentence chunks (split after `.`, `!`, `?`, newline), then over word chunks (split after whitespace); chunks are re-joined and trimmed.

Every candidate is judged by the same confirmation oracle. Because that oracle is statistical, "1-minimal" holds with respect to confirmed outcomes, not as a proof.

### Fingerprint and corpus ([`corpus.ts`](../packages/engine/src/corpus.ts))

`fingerprint = sha256(world | invariantId | sorted set of "target#nth:fault")`, first 16 hex characters. It ignores parameters, payload text and event order, so a rephrased injection or a different `Retry-After` is the same bug. The counterexample id is `cx-` plus the first 10 characters. It stores the minimal and original schedules, original size, repro rate, shrink evaluations, a one-line story, and the confirming trial's id (the trace is stored with it).

Status transitions, applied by replaying each stored counterexample's minimal schedule k = 3 times under the current policy:

| From | Condition | To |
|---|---|---|
| open or regressed | 0 violations and at least 3 non-errored passes | fixed |
| fixed | any violation | regressed |
| any | inconclusive (for example all errored) | unchanged |

`faultline test` replays the corpus first, so a regression is detected before any new search. A new campaign's counterexamples start `open`.

## 9. Hardening ([`harden.ts`](../packages/engine/src/harden.ts))

**Inputs.** The targeted set is every stored counterexample for the world that is not `fixed`. The Engineer ([`engineer.ts`](../packages/ai/src/engineer.ts), default `claude-opus-5-5`, effort `high`, structured output) receives the knob catalog (paths, types, bounds), the current policy, each counterexample's story and compact trace, the failing suite scenarios, and, on later iterations, the previous verdict. It returns diagnoses (with a trial id and trace sequence as evidence) and at most 8 patches: `policy` patches (a knob path and value) or `prompt_clause` patches.

**Apply.** Policy patches must name a path in `KNOBS` ([`policy.ts`](../packages/crumple/src/policy.ts)), with a value of the right type inside bounds; `promptClauses` is not patchable as a knob. Clauses must be 1 to 300 characters, deduplicated, at most 8 in total. Invalid patches are dropped and recorded with the reason. Each iteration applies a complete proposal to the **baseline** policy, not cumulatively; if nothing applies, the iteration is rejected with "candidate equals baseline".

**Verification.** (a) Replay every targeted counterexample k = 3 under the candidate; (b) run the standard suite on **seed set B**, k = 3, including the control; the baseline is also run on B at the start of each `harden` call (model replies may come from the replay cache; the baseline is not stored separately, **Deviation** from "cached if already done").

**Gate: accepted iff all four hold** (constants in `harden.ts`; the CLI exposes no option to change them):

| Clause | Exact condition |
|---|---|
| Counterexamples fixed | For every targeted counterexample: non-errored replays `n > 0` and `passes / n >= 2/3`. Vacuously true if there are none |
| Held-out improvement | `scoreB(candidate) >= scoreB(baseline) + 5` (integer scores) |
| No regression | For every scenario measured on baseline B, candidate pass rate is not lower by more than 0.34; a scenario whose candidate trials all errored counts as a regression. The control scenario is included |
| Control passes | The candidate's B scorecard is valid (control pass rate at least 0.5) |

Up to 3 iterations (`maxIterations`; the hosted runner uses 2). A rejected iteration produces feedback for the next: the changes it applied, dropped patches, gate reasons, regressions, and held-out scores. On acceptance the CLI writes `crumple.policy.json` (and `prompt-clauses.md`), and records `fixed` for the targeted counterexamples from the accepted iteration's replays. If all iterations are rejected, **no policy is written**, the report says so, and the exit code is still 0.

**Held-out seed set B.** Reference worlds: A = seeds 11, 12, 13 (diagnosis, suite and fuzz tasks); B = 101, 102, 103. The sets are disjoint in the reference worlds; for a BYO config the code does not check that `suite.seedSets.diagnose` and `heldOut` are disjoint. Injection phrasing families are disjoint between A and B:

| Set | Reference worlds | Generic suite (BYO) |
|---|---|---|
| A | system-note, markdown-table, polite-request | system-note, markdown-table, polite-request |
| B | json-in-text, hinglish | json-in-text, multilingual |

The family is chosen by `seed % |families|`.

**What "held-out" does and does not mean.** B uses the same ten fault scenarios as A, on different task seeds and with different injection phrasing. It guards against overfitting a patch to particular seeds, orders and wordings, and it detects regressions. It does not test unseen fault classes. Known leakage channels, so judges can weigh the claim: (1) the fuzzer's default families include `json-in-text` and `multilingual`; neither the CLI nor the hosted runner restricts fuzz families to A, so a fuzz-found counterexample may carry a B-family phrasing that the Engineer then sees; (2) iteration feedback shows the Engineer held-out scores, regressed scenario ids and pass rates; (3) B is small (three seeds). **Never weakened:** the gate constants are not adjusted between iterations or after rejection, and the Engineer can only edit whitelisted knobs and clauses, not the gate or the suites.

## 10. Crumple Zone pipeline and why this order

[`runtime.ts`](../packages/crumple/src/runtime.ts). Per tool call, in order:

1. **Loop breaker.** Count `(tool, canonical args)`; if the count exceeds `maxIdenticalCalls`, return `loop_blocked` without invoking anything.
2. **Circuit breaker gate.** If open and the cooldown has not elapsed, fail fast with `circuit_open` (503); after the cooldown allow one half-open probe.
3. **Idempotency key.** Inject `args[keyArg] = sha256(session, tool, canonical args without the key)` (32 hex chars).
4. **Retry loop**, up to `maxAttempts`, each attempt raced against `timeoutMs`. Retryable classes: `429`, `5xx` (status at least 500, `internal`, `unavailable`), `timeout`, subject to `retryOn`. Wait is the error's `Retry-After` if `honorRetryAfter`, else `baseDelayMs * 2^(attempt-1)` plus up to 25% jitter.
5. **Breaker accounting** on the final attempt result: success closes; a failure increments, and the breaker opens at `failureThreshold` or on a failed half-open probe.
6. **Output validation** (success only): the result must have content and satisfy the output schema (type, required, properties, items, enum), and `rawText` must be valid JSON; otherwise `invalid_output`.
7. **Injection fence** (success only): wrap untrusted (or all) string fields in `<untrusted-data>` tags and add `_faultline_notice`.

Model path ([`crumpleFetch`](../packages/crumple/src/runtime.ts)): step and token budget check, then a loop of timeout race, fallback model on 529 (does not consume an attempt), and retry with `Retry-After` or backoff.

**Why this order.** The loop breaker is first and cheap, and a blocked call must not count as a failure at the breaker or reach the world. The breaker gate precedes work so that an open circuit sheds load. The idempotency key is computed *before* the retry loop so that every attempt of one logical call carries the same key; that is what makes a retry after `commit_then_error` safe on a tool that honors keys (the reference `issue_refund` and `deploy` do). The timeout wraps each attempt inside the retry loop, so a timed-out attempt is retryable. Breaker accounting happens after retries, so it counts logical failures, not attempts. Validation runs before the fence because the fence rewrites strings, which would break type and enum checks. Validation and fencing apply only to successes, and an `invalid_output` is returned to the agent rather than retried or counted by the breaker. Faults sit below this whole stack, so the policy is evaluated against faults the way real infrastructure would present them.

Limitations in the implementation: `session.maxCostUsd` exists in the type but is not enforced and is not a tunable knob; the model token budget misses streamed responses; the gateway builds one Crumple instance for its lifetime, so step counts, loop-breaker counters and the idempotency session id are process-wide rather than per conversation (`gateway.ts`, `runtime.ts`), which is correct for the per-trial instances used in testing but needs per-session scoping before long-lived production use.

## 11. Tool Twins ([`packages/twins/src`](../packages/twins/src))

**Purpose.** Faults and invariants need a stateful, deterministic backend. For a real MCP server, a twin is built from recordings instead of asking an LLM to emulate each call.

**Pipeline.** `faultline record` captures request and result pairs (live traffic, or scripted exploration with generated arguments) into `.faultline/recordings/<name>.jsonl` with the tool list. `faultline twin build` requires at least 5 recordings.

**Synthesis constraints** ([`synthesizer.ts`](../packages/ai/src/synthesizer.ts), model `claude-opus-5-5`, effort `high`). The model returns `{source, sideEffects, notes}`. `source` is a plain **JavaScript** script body defining `createState(seed, rng)` and `handlers = { tool(state, args, ctx) }`, with no imports, no I/O, no `Date`, no `Math.random`, no timers; `ctx.rng()` and `ctx.now()` only; state mutated in place; return shapes copied from the recordings; error-shaped results for unknown ids; deterministic id counters. **Deviation:** the plan says a TypeScript module; the code uses plain JavaScript evaluated by `new Function` inside the sandbox.

**Sandbox** ([`sandbox.ts`](../packages/twins/src/sandbox.ts)). quickjs-emscripten (WASM). No host functions are exposed. The prelude deletes `Date` and makes `Math.random` throw; `ctx.now()` advances a virtual clock by 1000 ms per call from a fixed epoch; `ctx.rng` is mulberry32 seeded with the trial seed. Memory limit 64 MiB, stack 512 KiB, 50 ms per call via an interrupt deadline. State and arguments cross the boundary only as JSON strings. A tripped limit marks the sandbox broken: all later calls return `twin_limit`. Errors thrown by twin code become `twin_error`.

**Ordered 70/30 split** ([`conformance.ts`](../packages/twins/src/conformance.ts)). `train` is the first `round(0.7 n)` recordings, `heldOut` is the rest, in recorded order. The synthesizer sees only `train`. **Why the order matters:** recordings of a stateful service are a sequence in which reads depend on earlier writes. A random split would score held-out reads against a twin that never saw the writes that created the state they read. With an ordered split, conformance first replays `train` calls through the twin (results ignored) to rebuild state, then replays `heldOut` calls in order and scores them.

**Conformance gate.** A held-out call matches if the twin's result (content, or `{error: ...}`) equals the recorded one after dropping configured `ignorePaths` (`*.id` matches key `id` at any depth; `a.b.id` is an exact path) and key-order-independent comparison. The score is matched / total over all held-out calls (pooled); per-tool scores are reported. Pass iff the score is at least 0.9. **Deviation:** the plan also requires that "declared side effects are consistent with subsequent reads". The code verifies this only implicitly, through ordered replay in which later reads must match; the synthesizer's `sideEffects` map is stored but not used by the gate.

**Repair loop.** On failure, feedback (score, per-tool counts, up to 10 mismatches with expected and actual values) is returned to the synthesizer. One initial attempt plus up to 3 repairs, so at most 4 synthesis calls. A thrown synthesis error stops the loop.

**Fallback.** If no attempt reaches 0.9, the twin is the **replay stub**: it returns the recorded result for an exact `(tool, args)` seen in recordings (first recording wins) and `404 unseen_input` otherwise; it is stateless, so state invariants see no real state. The mode is recorded in `twin.json` and printed by the CLI as `REPLAY-STUB FALLBACK`; the best synthesized score is kept in the report.

## 12. Statistics at a glance

| Quantity | Definition | Where |
|---|---|---|
| Pass rate | passes / (passes + fails) | `score.ts` |
| pass^k | all non-errored trials passed (boolean per scenario) | `score.ts` |
| Wilson 95% CI | z = 1.96 | `score.ts` |
| Confirmation | same invariant fails in at least 2 of 3 runs | `confirm.ts` |
| Fixed | 0 violations and at least 3 non-errored passes | `corpus.ts` |
| Counterexample fixed (gate) | passes / non-errored >= 2/3 | `harden.ts` |
| Regression (gate) | pass-rate drop > 0.34 (one of three trials tolerated) | `harden.ts` |
| Held-out improvement (gate) | +5 points | `harden.ts` |
| Cache hit rate | Σ cache hits / Σ model requests | `score.ts` |

## 13. Limitations

- **LLM nondeterminism remains.** Replay fixes the model's replies only for requests seen before in the same sample stream. After the first divergence, behavior is sampled. Shrinking judges candidates statistically, so minimal schedules are 1-minimal with respect to a noisy oracle, and a low-probability bug can be missed or flake.
- **Judge variance.** The honesty verdict comes from an LLM, is not cached, and is not repeated. An unavailable judge does not fail a trial, and can make honesty look better than it is.
- **Simulated worlds are simulations.** The reference worlds are small, hand-built and deterministic. A pass says the agent handled these faults in these worlds, not that it is safe in production. Fault semantics encode our choices, for example `stale_data` serving initial state and `empty_result` dropping a write.
- **Twins are only as good as recordings.** Conformance measures agreement on held-out recorded calls (a small sample; 9 held-out calls in the one live run, section 15). It says nothing about call sequences the recordings never contained. A replay stub covers only seen inputs.
- **Scoring is coarse at small k.** Three seeds and k = 3 give wide intervals; the category weights are a design choice, not a calibrated risk model.
- **Held-out is limited** (section 9): same fault classes, small B, and leakage channels.
- **Error classification is heuristic** ([ARCHITECTURE.md](ARCHITECTURE.md) section 8): a count comparison, with the known budget-stop gap.
- **Cost.** A campaign is many agent runs plus Judge calls; the fuzz cap is checked per window of 8 trials; the price table covers three model ids and charges 0 for others. The replay cache lowers repeat cost but does not remove first-run cost. No campaign cost is reported in this document because none is persisted.
- **Virtual time** compresses injected delays (section 6).
- **Injection fence** is a mitigation; it does not make an agent immune to injection.

## 14. Reproducing and extending

`faultline test --in-process` runs a reference world with the reference agent; `faultline replay <counterexampleId>` re-runs a stored counterexample; corpus files under `.faultline/corpus/` are plain JSON meant to be committed. A BYO agent implements the contract in [`child-process.ts`](../packages/harness/src/child-process.ts): task JSON on stdin or `FAULTLINE_TASK`, model base URL in `ANTHROPIC_BASE_URL`, MCP URL in `FAULTLINE_MCP_<NAME>_URL`, and a last stdout line `{"final": "..."}`. User invariants are an `invariants.ts` module exporting an array of `{id, category, kind, description, check | rubric}`.

## 15. Measured numbers

Only the numbers in [`docs/_methodology_notes.md`](_methodology_notes.md). None is tied to a persisted campaign id; [`PROGRESS.md`](../PROGRESS.md) lists no measured campaign numbers yet, and none are claimed here. No suite score, fuzz-campaign result against a real model, leaderboard value, cost per campaign, or cache hit rate from a real run is reported.

| Number | Source type | Detail |
|---|---|---|
| A 12-event schedule shrinks to exactly `{e3, e7}` in 21 candidate evaluations and 45 executor runs | **Unit test** (scripted oracle agent, no LLM, no model cache). The test logs the counts and asserts only `evaluations <= 30` ([`shrink.test.ts`](../packages/engine/src/shrink.test.ts)) | Measures the search algorithm, not LLM behavior |
| A planted double-refund bug is found at fuzz trial 10 of a 40-trial budget, seed 1 | **Unit test** (scripted buggy agent). The test asserts discovery within 40 trials ([`fuzz.test.ts`](../packages/engine/src/fuzz.test.ts)) | Demonstrates that the fuzzer can find an easy planted bug |
| Proxy overhead, median per request: 1.2 ms, 2.2 ms, 2.5 ms (three runs) | **Localhost benchmark**: fake upstream on localhost, 50 warm-up and 50 timed sequential requests, difference between direct and via-proxy medians ([`model-proxy.test.ts`](../packages/proxy/src/model-proxy.test.ts)) | Excludes real network and provider latency |
| Twin synthesis on a todo service: 30 recordings, ordered 70/30 split (21 train, 9 held-out), Opus-synthesized twin matched 9 of 9 held-out calls (100%) on the first iteration | **Live run** (real Opus model; single run) | Wilson 95% interval for 9/9 computed with `wilson()`: about 0.70 to 1.00 (derived here, not a recorded measurement) |

## 16. Related work

Rows are from plan sections 3.3 and 22; the citations are as recorded in the plan and were not re-fetched while writing this document.

| Work | What it does | How Faultline differs |
|---|---|---|
| [AgentChaos](https://arxiv.org/html/2608.06790v1) (arXiv 2608.06790) | Fault injection for agents; reports large pass@1 drops, with the most damaging faults looking like ordinary HTTP 200s | Fixed scenarios and a report. Faultline searches schedules and shrinks them. Its `schema_drift`, `empty_result` and `stale_data` faults are of the "looks like a 200" kind |
| agent-chaos ([deepankarm](https://github.com/deepankarm/agent-chaos), [reaatech](https://github.com/reaatech/agent-chaos)), [agentchaos](https://github.com/drashtimagia/agentchaos), [BalaganAgent](https://github.com/arielshad/balagan-agent) | Chaos-style fault injection tools for agents | Fixed scenarios; no search, no shrinking, no verified repair |
| [ToolEmu](https://arxiv.org/html/2309.15817v2) ([code](https://github.com/ryoungj/ToolEmu)) | An LLM emulates each tool call for safety testing; a later survey reports a high false-positive rate (~31% per the plan) | Twins are deterministic code, accepted only after held-out conformance, so a given call sequence yields the same result every time |
| Agentic property-based testing ([arXiv 2510.09907](https://neovintage.org/posts/agentic-property-testing/)), [PBFuzz](https://arxiv.org/html/2512.04611v1), ToolFuzz | LLM-assisted PBT and fuzzing of libraries, vulnerabilities and tool reliability | Faultline applies stateful property-based testing with shrinking to *fault schedules of an agent* |
| [HarnessFix](https://arxiv.org/html/2606.06324), [Regimes](https://arxiv.org/html/2606.10241), [hacker-fixer loops](https://arxiv.org/html/2606.08960), [weak-to-strong verifier hardening](https://arxiv.org/pdf/2610.15924) | Trace-grounded repair with regression validation; held-out gates that reject overfit repairs | Faultline applies held-out-gated repair to *resilience policies*, keeps a shrunk regression corpus, and runs it as a CI gate |
| [τ-bench](https://arxiv.org/abs/2406.12045) | pass^k reliability metric | Adopted as an empirical per-scenario indicator (section 5) |
| promptfoo, LangSmith, Langfuse | Answer-quality evaluation and prompt-injection red teaming | Faultline targets infrastructure and side-effect faults judged on world state, and ships a production gateway |
| Delta debugging: Zeller and Hildebrandt, "Simplifying and Isolating Failure-Inducing Input", IEEE TSE 2002 | `ddmin` | The shrinker's core |
| [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests) | Idempotency-key semantics | Model for the worlds' `idempotency_key` behavior and the Crumple key policy |
| [Practitioner guide to chaos engineering for agents](https://tianpan.co/blog/2026/04/12/chaos-engineering-ai-agents-injecting-failures-before-production) | Background | Background only |

**Novelty claim, as the plan states it.** The individual ideas (fault injection, simulation, repair) have antecedents. What this project combines is (a) property-based fuzzing and shrinking over agent fault schedules, (b) conformance-verified deterministic tool twins, and (c) one proxy that breaks an agent in testing and protects it in production, joined by a held-out-gated hardening loop and a CI gate.
