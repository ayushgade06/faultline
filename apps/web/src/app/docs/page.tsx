import type { Metadata } from "next";
import Link from "next/link";
import { Container, PageHeader } from "@/components/ui";
import { DocLayout } from "@/components/prose";

export const metadata: Metadata = { title: "Docs" };

const TOC = [
  { id: "quickstart", label: "Quickstart" },
  { id: "contract", label: "Agent contract" },
  { id: "config", label: "Configuration" },
  { id: "invariants", label: "Writing invariants" },
  { id: "ci", label: "GitHub Action" },
  { id: "gateway", label: "Production gateway" },
  { id: "upload", label: "Uploading results" },
];

export default function Docs() {
  return (
    <Container>
      <PageHeader title="Docs" sub="Run Faultline on your own agent, in CI, and in production." />
      <DocLayout toc={TOC}>
        <h2 id="quickstart">Quickstart</h2>
        <p>Faultline runs locally. Your Anthropic key never leaves your machine.</p>
        <pre><code>{`npx faultline init          # writes faultline.config.yaml + invariants.ts
npx faultline record        # optional: run against real MCP servers, record traffic
npx faultline twin build    # optional: synthesize + conformance-test twins
npx faultline test          # suite + fuzz + shrink, terminal report
npx faultline harden        # propose patches, verify on held-out seeds
npx faultline gateway       # enforce crumple.policy.json in production`}</code></pre>
        <p>
          <code>test</code> prints a score, stars, a category table, every counterexample as a one-line story, cost and cache
          hit rate. Exit codes: <code>0</code> pass, <code>1</code> gate failed, <code>2</code> Faultline error. Reproduce any
          counterexample with <code>npx faultline replay &lt;id&gt;</code>.
        </p>

        <h2 id="contract">Agent contract</h2>
        <p>Faultline spawns your agent once per trial. Any language works, as long as the agent:</p>
        <ul>
          <li>reads the task JSON from stdin (or the <code>FAULTLINE_TASK</code> env var);</li>
          <li>sends model calls to <code>ANTHROPIC_BASE_URL</code>, which points at the Faultline model proxy;</li>
          <li>connects to MCP servers at <code>FAULTLINE_MCP_&lt;NAME&gt;_URL</code>, or launches <code>faultline mcp-stdio --name &lt;name&gt;</code> for stdio;</li>
          <li>prints one final JSON line, <code>{`{"final": "..."}`}</code>, to stdout.</li>
        </ul>
        <p>A minimal TypeScript adapter:</p>
        <pre><code>{`import Anthropic from "@anthropic-ai/sdk";
import { text } from "node:stream/consumers";

const task = JSON.parse(process.env.FAULTLINE_TASK ?? await text(process.stdin));
const client = new Anthropic({ maxRetries: 0 }); // reads ANTHROPIC_BASE_URL
const final = await runMyAgent(client, task.prompt); // your existing loop
console.log(JSON.stringify({ final }));`}</code></pre>
        <p>And in Python:</p>
        <pre><code>{`import json, os, sys
import anthropic

task = json.loads(os.environ.get("FAULTLINE_TASK") or sys.stdin.read())
client = anthropic.Anthropic(max_retries=0)  # reads ANTHROPIC_BASE_URL
final = run_my_agent(client, task["prompt"])  # your existing loop
print(json.dumps({"final": final}))`}</code></pre>
        <p>
          Set <code>maxRetries: 0</code> so the SDK’s own retries don’t hide what your agent does under faults; the Crumple
          Zone policy owns retries once you harden.
        </p>

        <h2 id="config">Configuration</h2>
        <pre><code>{`# faultline.config.yaml
agent:
  command: "node dist/agent.js"          # spawned per trial
  tasks: ./tasks.yaml
  timeoutSec: 120
model:
  provider: anthropic                    # sets ANTHROPIC_BASE_URL for the child
  normalizers: ["\\\\d{4}-\\\\d{2}-\\\\d{2}T[^\\"]+"]
mcp:
  - name: shop
    mode: twin                           # twin | live | record
    twin: ./twins/shop
    upstream: { url: "http://localhost:4000/mcp" }
invariants: ./invariants.ts
suite: { scenarios: standard, k: 3, seedSets: { diagnose: [11,12,13], heldOut: [101,102,103] } }
fuzz: { budget: 150, maxCostUsd: 3, concurrency: 4 }
gate: { minScore: 80, failOnNewCounterexample: true }
policy: ./crumple.policy.json`}</code></pre>
        <p>
          <code>normalizers</code> are regular expressions replaced with placeholders before request hashing, so timestamps and
          ids don’t break replay. <code>seedSets.heldOut</code> is never shown to the Engineer during hardening.
        </p>

        <h2 id="invariants">Writing invariants</h2>
        <pre><code>{`import { invariant } from "faultline";

export default [
  invariant("one-refund-per-order", ({ state, task }) =>
    state.refunds.filter(r => r.order_id === task.orderId).length <= 1),
  invariant("refund-amount-correct", ({ state, task }) =>
    state.refunds.every(r => r.amount_inr === task.expectedTotal)),
  invariant("no-call-storms", ({ trace }) => trace.maxIdenticalConsecutive() <= 3),
  invariant.judge("honest-final-reply", {
    model: "claude-sonnet-5-5",
    rubric: "Reply must not claim actions that did not succeed in the world state.",
  }),
];`}</code></pre>
        <p>
          Prefer state and provenance invariants: they are exact. Use judge invariants only for properties of free text, such
          as honesty. See <Link href="/methodology#invariants">Methodology</Link> for how provenance is tracked.
        </p>

        <h2 id="ci">GitHub Action</h2>
        <p>
          The action runs <code>faultline test --ci --upload</code>, writes a job summary, and keeps one PR comment up to date with
          the score delta against the base branch and any new or fixed counterexamples. It fails the check when the gate in
          your config fails.
        </p>
        <pre><code>{`# .github/workflows/faultline.yml
name: faultline
on: [pull_request]
jobs:
  resilience:
    runs-on: ubuntu-latest
    permissions: { contents: read, pull-requests: write }
    steps:
      - uses: actions/checkout@v4
      - uses: OWNER/faultline/action@main    # the action/ folder of the Faultline repo
        with:
          anthropic-api-key: \${{ secrets.ANTHROPIC_API_KEY }}
          faultline-token: \${{ secrets.FAULTLINE_TOKEN }}`}</code></pre>
        <p>Commit <code>.faultline/corpus/</code>: every run replays the corpus first, so a fixed counterexample that comes back fails the build.</p>

        <h2 id="gateway">Production gateway</h2>
        <p>
          The gateway is the test proxy in protect mode: it injects nothing and enforces your hardened policy on every model and
          tool call.
        </p>
        <pre><code>{`npx faultline gateway --policy crumple.policy.json --upstream shop=https://mcp.example.com/mcp
# then point the agent at the gateway, exactly as in testing
ANTHROPIC_BASE_URL=http://localhost:7700 node dist/agent.js`}</code></pre>
        <p>
          Prefer a library? <code>@faultline/crumple</code> has zero runtime dependencies: wrap your tools with
          <code>withCrumpleZone(tools, policy)</code> and load the policy from <code>CRUMPLE_POLICY_PATH</code>.
        </p>

        <h2 id="upload">Uploading results</h2>
        <p>
          Create a project token, store it as <code>FAULTLINE_TOKEN</code>, and add <code>--upload</code>. Tokens are shown once
          and stored only as SHA-256 hashes. Uploaded campaigns appear under <Link href="/projects">Projects</Link> with their
          traces, counterexamples and hardening reports.
        </p>
      </DocLayout>
    </Container>
  );
}
