import { connection } from "next/server";
import { getCampaign, getHardening } from "@/db/queries";
import { apiError } from "@/lib/api";
import { describeFault, worldName } from "@/lib/format";

export async function GET(req: Request, ctx: RouteContext<"/api/campaigns/[id]/export">) {
  await connection();
  const { id } = await ctx.params;
  const format = new URL(req.url).searchParams.get("format") ?? "report";
  if (!["policy", "report", "md"].includes(format)) return apiError(400, "invalid_request", "format must be policy, report or md");
  let data, h;
  try {
    [data, h] = await Promise.all([getCampaign(id), getHardening(id)]);
  } catch (e) {
    return apiError(500, "internal", e instanceof Error ? e.message : "query failed");
  }
  if (!data) return apiError(404, "not_found", "campaign not found");
  const short = id.slice(0, 8);
  const file = (body: string, name: string, type: string) =>
    new Response(body, { headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });

  if (format === "policy") {
    if (!h?.candidatePolicy) return apiError(404, "not_found", "this campaign has no hardened policy");
    const body = h.verdict === "accepted"
      ? h.candidatePolicy
      : { _faultline: `REJECTED candidate from hardening ${h.id}; not verified`, ...h.candidatePolicy };
    return file(JSON.stringify(body, null, 2) + "\n", h.verdict === "accepted" ? "crumple.policy.json" : `crumple.policy.rejected-${short}.json`, "application/json");
  }

  const { campaign: c, counterexamples: cxs } = data;
  if (format === "report") {
    const { trials, ...rest } = data;
    return file(JSON.stringify({ ...rest, trialCount: trials.length, hardening: h }, null, 2) + "\n", `faultline-report-${short}.json`, "application/json");
  }

  const L: string[] = [];
  L.push(`# Faultline report: ${c.label ?? `${worldName(c.world)} campaign ${short}`}`, "");
  L.push(`- Model: \`${c.model}\``, `- Status: ${c.status}`, `- Score: ${c.score ?? "n/a"}/100 (${c.stars ?? "-"} stars), ${c.valid === false ? "INVALID (control failed)" : "valid"}`);
  if (c.gitSha) L.push(`- Commit: \`${c.gitSha}\``);
  L.push(`- Campaign id: \`${c.id}\``, "");
  if (c.categoryScores) {
    L.push("## Categories", "", "| Category | Score |", "|---|---:|");
    for (const [k, v] of Object.entries(c.categoryScores)) L.push(`| ${k} | ${Math.round(v)} |`);
    L.push("");
  }
  L.push(`## Counterexamples (${cxs.length})`, "");
  if (!cxs.length) L.push("None found. Not proof of absence.", "");
  for (const x of cxs) {
    L.push(`### \`${x.invariantId}\` (${x.status})`, "", x.story ?? x.minimalSchedule.map(describeFault).join(", then "), "");
    L.push(`Shrunk ${x.originalSize} → ${x.minimalSchedule.length} faults, reproduces ${Math.round(x.reproRate * (x.reproRuns ?? 3))}/${x.reproRuns ?? 3}. Repro: \`npx faultline replay ${x.id}\``, "");
  }
  if (h) {
    L.push("## Hardening", "", `Verdict: **${h.verdict ?? h.status}**`);
    if (h.before && h.after) L.push(`Held-out score: ${h.before.scoreB} → ${h.after.scoreB}`);
    const last = h.iterations[h.iterations.length - 1];
    if (last) {
      L.push("", "### Patches", "");
      for (const p of last.patches) L.push(p.kind === "policy" ? `- \`${p.path}\` = \`${JSON.stringify(p.value)}\`: ${p.rationale}` : `- Prompt clause: "${p.text}": ${p.rationale}`);
      const clauses = last.patches.filter((p) => p.kind === "prompt_clause");
      if (clauses.length) {
        L.push("", "### Prompt clauses to add to your system prompt (Operational rules)", "");
        for (const p of clauses) if (p.kind === "prompt_clause") L.push(`- ${p.text}`);
      }
    }
    L.push("");
  }
  return file(L.join("\n"), `faultline-report-${short}.md`, "text/markdown; charset=utf-8");
}
