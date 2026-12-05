# refunddesk-byo

A standalone "your repo" example: a ~70-line support agent (`agent.ts`, Anthropic SDK + MCP client + a plain tool loop) tested by Faultline through the child-process contract. The agent is not the reference agent; Faultline only talks to it through `ANTHROPIC_BASE_URL`, `FAULTLINE_MCP_REFUNDDESK_URL` and the task on stdin.

```bash
pnpm install                                          # from the monorepo root
export ANTHROPIC_API_KEY=...                          # or put it in a .env next to the config

pnpm exec faultline test --k 1 --fuzz-budget 6        # suite + fuzz + shrink, prints the scorecard
pnpm exec faultline harden --k 2                      # writes crumple.policy.json only if the held-out gate accepts
pnpm exec faultline test                              # re-run: the corpus is replayed first, now under the policy
```

`crumple.policy.json` is absent until `harden` accepts a candidate. Minimal counterexamples are saved to `.faultline/corpus/` (commit them: they are your regression suite). Run history, traces and the replay cache live in `.faultline/runs` and `.faultline/cache` (git-ignored).
