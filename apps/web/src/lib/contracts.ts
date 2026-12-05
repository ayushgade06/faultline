// JSON shapes stored in jsonb columns that the engine does not (yet) type itself.
// The hardening/twin writers (backend builder) must write exactly these shapes; the UI
// renders them defensively (every field may be missing on partial/failed runs).
import type { ScenarioScore } from "@faultline/engine";

export interface DiagnosisItem {
  counterexampleId?: string;
  scenarioId?: string;
  rootCause: string;
  evidence?: { trialId: string; seq: number };
}

export type Patch =
  | { kind: "policy"; path: string; value: unknown; previous?: unknown; rationale: string; addresses: string[] }
  | { kind: "prompt_clause"; text: string; rationale: string; addresses: string[] };

export interface VerificationCell {
  /** counterexample id or scenario id */
  id: string;
  label?: string;
  passes: number;
  runs: number;
  /** baseline result for the same cell, when measured */
  baselinePasses?: number;
  baselineRuns?: number;
}

export interface HardeningIteration {
  n: number;
  diagnosis: DiagnosisItem[];
  patches: Patch[];
  dropped?: { patch: Patch; reason: string }[];
  verification?: {
    corpus: VerificationCell[];
    heldOut: VerificationCell[];
    control: VerificationCell[];
  };
  verdict?: "accepted" | "rejected";
  reasons?: string[];
}

/** before/after summary of a hardening run (held-out seed set B unless noted) */
export interface HardeningSummary {
  scoreB: number;
  counterexamplesFixed?: number;
  counterexamplesTotal?: number;
  regressions?: number;
  controlPassed?: boolean;
  scenarios?: ScenarioScore[];
}

export interface TwinToolConformance {
  tool: string;
  matched: number;
  total: number;
  mismatches?: { args: unknown; expected: unknown; actual: unknown }[];
}

export interface TwinConformance {
  threshold: number; // e.g. 0.9
  score: number; // 0..1 overall
  tools: TwinToolConformance[];
  repairIterations?: number;
}
