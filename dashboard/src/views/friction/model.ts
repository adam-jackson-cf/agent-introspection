import type { Filters, Row, TrendState } from "../../contracts";
import { toTrendState } from "../../contracts";
import {
  correctionKindLabel,
  fmtCount,
  fmtPct,
  fmtPp,
  frictionTargetLabel,
  handoffIntentLabel,
  harnessLabel,
  maybe,
  num,
  regimeLabel,
  taskTypeLabel,
} from "../../format";

const DAY_MS = 86_400_000;
const RATE_STEPS = [5, 10, 15, 20, 30, 50, 75, 100] as const;

export const FRICTION_COLORS = {
  assistantCorrection: "var(--color-theme-friction)",
  allCorrection: "var(--color-cat-2)",
  proactiveGap: "var(--color-cat-4)",
  interrupted: "var(--color-cat-5)",
  steered: "var(--color-cat-3)",
  walkAway: "var(--color-cat-4)",
  frustrated: "var(--color-text-2)",
  rework: "var(--color-cat-3)",
  shareBar: "var(--color-cat-2)",
  regimeBar: "var(--color-cat-2)",
} as const;

export const COMPACT_STATE_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

export const FRICTION_TARGET_META: Record<
  string,
  { color: string; desc: string }
> = {
  assistant: {
    color: "var(--color-theme-friction)",
    desc: "User correction or frustration aimed at the assistant's output, approach, or follow-through.",
  },
  environment_or_tooling: {
    color: "var(--color-cat-5)",
    desc: "Friction caused by local tooling, sandbox blocks, dependencies, or workspace issues rather than the assistant.",
  },
  external_or_user: {
    color: "var(--color-cat-4)",
    desc: "Friction caused by external services, upstream APIs, or user-side requirement changes.",
  },
  none: {
    color: "var(--color-axis)",
    desc: "Follow-up prompt attributed no friction target (routine continuation or non-friction follow-up).",
  },
};

export const CORRECTION_KIND_META: Record<
  string,
  { color: string; desc: string }
> = {
  incomplete: {
    color: "var(--color-cat-4)",
    desc: "Assistant finished early or missed part of the requested work.",
  },
  wrong_approach: {
    color: "var(--color-theme-friction)",
    desc: "Assistant chose an undesirable architecture, strategy, or implementation path.",
  },
  incorrect_result: {
    color: "var(--color-cat-6)",
    desc: "Output had bugs, wrong numbers, or failed to meet the stated criteria.",
  },
  ignored_instruction: {
    color: "var(--color-cat-3)",
    desc: "Assistant violated an explicit rule, skill step, or user constraint.",
  },
  missed_context: {
    color: "var(--color-cat-5)",
    desc: "Assistant overlooked relevant code, files, or facts already in the workspace.",
  },
  wrong_scope: {
    color: "var(--color-cat-2)",
    desc: "Assistant edited the wrong files, over-scoped changes, or drifted off task.",
  },
  passive_punt: {
    color: "var(--color-cat-8)",
    desc: "Assistant deferred or asked the user to finish work it could complete directly.",
  },
  hallucinated_claim: {
    color: "var(--color-cat-11)",
    desc: "Assistant asserted an unverified or false fact about code, tests, or tool output.",
  },
  unclassified_correction: {
    color: "var(--color-axis)",
    desc: "Correction flagged without a specific v2 kind.",
  },
};

export const HANDOFF_INTENT_META: Record<
  string,
  { color: string; desc: string }
> = {
  clarify_spec: {
    color: "var(--color-cat-2)",
    desc: "User supplied extra constraints, scope details, or acceptance criteria.",
  },
  new_task: {
    color: "var(--color-cat-1)",
    desc: "User moved on to a distinct next task within the same session.",
  },
  nudge_finish: {
    color: "var(--color-cat-4)",
    desc: "User prompted the assistant to complete remaining steps or verification.",
  },
  redirect_fix: {
    color: "var(--color-theme-friction)",
    desc: "User redirected the assistant to fix an error or change direction.",
  },
  answer_question: {
    color: "var(--color-cat-5)",
    desc: "User answered a clarifying question raised by the assistant.",
  },
  approve_continue: {
    color: "var(--color-cat-7)",
    desc: "User approved the proposed plan or step and told the assistant to proceed.",
  },
  abort_pivot: {
    color: "var(--color-cat-3)",
    desc: "User cancelled the current path and pivoted to a different approach.",
  },
};

export const TASK_TYPE_META: Record<string, { color: string; desc: string }> = {
  review: {
    color: "var(--color-cat-5)",
    desc: "Reviewing diffs, audits, or quality inspections.",
  },
  continue: {
    color: "var(--color-cat-1)",
    desc: "Multi-turn continuation prompts carrying ongoing work forward.",
  },
  ops: {
    color: "var(--color-cat-4)",
    desc: "Git, CI, scripts, environment setup, and operational tasks.",
  },
  feature: {
    color: "var(--color-cat-2)",
    desc: "Implementing new functionality, UI flows, or endpoints.",
  },
  bugfix: {
    color: "var(--color-theme-friction)",
    desc: "Diagnosing and repairing broken behaviour or failing checks.",
  },
  investigate: {
    color: "var(--color-cat-7)",
    desc: "Exploring codebases, telemetry, logs, or architecture.",
  },
  docs: {
    color: "var(--color-cat-3)",
    desc: "Writing or updating documentation, specs, and guides.",
  },
  refactor: {
    color: "var(--color-cat-8)",
    desc: "Restructuring existing code without changing external behaviour.",
  },
};

export const OUTCOME_DESC: Record<string, string> = {
  clean_accepted:
    "Next prompt or session close accepted the work with no correction or mid-turn friction.",
  unlabelled:
    "No follow-up prompt label was recorded (single-turn, final turn, or unlabelled run).",
  corrected:
    "Next user prompt corrected or redirected the assistant (100% follow-up corrected by definition).",
  corrected_frustrated:
    "Next user prompt corrected the assistant while expressing frustration (100% follow-up corrected by definition).",
  interrupted: "User aborted the turn mid-flight before completion.",
  steered: "User injected a mid-turn redirection message.",
  interrupted_or_steered: "User aborted or redirected the turn mid-flight.",
  ended_on_failed_tool:
    "Turn ended on a failing tool call without recovery (silent walk-away).",
  repeated_tool_failure: "Turn hit repeated failing tool calls.",
};

export function outcomeDesc(raw: string): string {
  return (
    OUTCOME_DESC[raw.trim()] ??
    "Terminal workflow outcome recorded at task end."
  );
}

export const REGIME_DESC: Record<string, string> = {
  high_context_or_cliff:
    "Long or high-context turn, or a turn experiencing a prompt-cache cliff.",
  clean_execution:
    "Completed without edit-mismatch loops, tool-error bursts, or verification thrash.",
  verification_thrash:
    "Repeated failed verification cycles before reaching a terminal state.",
  env_tool_friction:
    "Encountered sandbox, permission, missing dependency, or workspace tool blockers.",
  blind_edit: "Edited files without reading their contents first.",
  blind_unverified_edit:
    "Edited files without prior reads and without running post-edit verification.",
  unverified_edit:
    "Edited source files without running a post-edit verification check.",
  recovered_error:
    "Hit a tool or runtime failure mid-turn and recovered before finishing.",
  abandoned_red_verify:
    "Ended while the latest verification check was still failing.",
  verified_clean_edit:
    "Edited source files and passed fresh post-edit verification.",
  clarification_turn: "Turn spent clarifying requirements before execution.",
};

export const SPECIFICITY_META: Record<
  string,
  { label: string; color: string; desc: string }
> = {
  "0": {
    label: "0 / 2 · Open-ended",
    color: "var(--color-cat-4)",
    desc: "Broad or underspecified prompt leaving scope and criteria open.",
  },
  "1": {
    label: "1 / 2 · Partial spec",
    color: "var(--color-cat-2)",
    desc: "Prompt names a goal with some constraints but leaves edge cases implicit.",
  },
  "2": {
    label: "2 / 2 · Concrete spec",
    color: "var(--color-cat-1)",
    desc: "Prompt states explicit targets, constraints, and acceptance criteria.",
  },
};

export const REWORK_META: Record<
  string,
  { label: string; color: string; meaning: string; desc: string }
> = {
  "0": {
    label: "0 / 2 · Minimal",
    color: "var(--color-cat-1)",
    meaning: "Minor tweak or clarification",
    desc: "Follow-up correction needed only a small wording or detail adjustment.",
  },
  "1": {
    label: "1 / 2 · Moderate",
    color: "var(--color-cat-4)",
    meaning: "Partial redo of step",
    desc: "Follow-up correction required reworking part of the implementation or logic.",
  },
  "2": {
    label: "2 / 2 · Major",
    color: "var(--color-theme-friction)",
    meaning: "Major rewrite or reset",
    desc: "Follow-up correction discarded or substantially rewrote the previous turn.",
  },
};

const FALLBACK_COLORS = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
] as const;

export function humanHarnessName(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (raw === "oh-my-pi" || raw === "omp") return "Oh-My-Pi";
  return harnessLabel(raw);
}

export function assistantCorrectionDen(row: Row): number {
  const explicit = maybe(row["assistant_correction_den"]);
  if (explicit !== null) return explicit;
  const v2 = maybe(row["v2_followup_labelled_tasks"]);
  if (v2 !== null && v2 > 0) return v2;
  return num(row["corrected_next_den"]);
}

export function assistantCorrectionNum(row: Row): number {
  const explicit = maybe(row["assistant_correction_next_tasks"]);
  if (explicit !== null) return explicit;
  return num(row["assistant_friction_next_tasks"]);
}

const COUNT_STEPS = [4, 6, 8, 10, 12, 16, 20, 30, 40, 50, 100] as const;

export function niceCountCeiling(values: number[], minCeiling = 4): number {
  const maxVal = Math.max(0, ...values);
  const found = COUNT_STEPS.find(
    (step) => step >= minCeiling && step >= maxVal,
  );
  if (found !== undefined) return found;
  const power = 10 ** Math.floor(Math.log10(Math.max(1, maxVal)));
  const mult = [1, 2, 5, 10].find((c) => c * power >= maxVal) ?? 10;
  return mult * power;
}

export function frictionTargetDisplayLabel(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (raw === "none") return "No explicit target";
  return frictionTargetLabel(raw);
}

export function niceRateCeiling(values: number[], minCeiling: number): number {
  const maxVal = Math.max(0, ...values);
  return (
    RATE_STEPS.find((step) => step >= minCeiling && step >= maxVal * 1.05) ??
    100
  );
}

export function fmtRateAxisTick(value: number | null): string {
  if (value === null) return "—";
  const digits = (value > 0 && value < 10) || !Number.isInteger(value) ? 1 : 0;
  return fmtPct(value, digits);
}

export function fmtShortIsoDay(iso: string): string {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function fmtSignedPp(diff: number): string {
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${sign}${fmtPp(Math.abs(diff))}`;
}

export function fmtPriorWithDelta(
  recent: number | null,
  prior: number | null,
): string {
  if (prior === null) return "—";
  if (recent === null) return fmtPct(prior);
  return `${fmtPct(prior)} (${fmtSignedPp(recent - prior)})`;
}

export function expectedDaysInRange(filters: Filters): number {
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return 0;
  }
  const first = Math.floor(startMs / DAY_MS);
  const last = Math.floor((endMs - 1000) / DAY_MS);
  return Math.max(0, last - first + 1);
}

export function formatRatioText(row: Row | undefined): string {
  const ratio = maybe(row?.["rate_ratio"]);
  return ratio === null ? "—" : `${ratio.toFixed(2)}×`;
}

export function resolveFrictionTrendState(trend: Row | undefined): TrendState {
  return toTrendState(trend?.["trend_state"]);
}

export type HarnessPocket = {
  harness: string;
  label: string;
  rate: number;
  num: number;
  den: number;
};

function toHarnessPocket(row: Row, floor: number): HarnessPocket | null {
  const harness = String(row["harness"] ?? "").trim();
  if (!harness) return null;
  const den = assistantCorrectionDen(row);
  const rate = maybe(row["assistant_correction_rate"]);
  if (den < floor || rate === null) return null;
  return {
    harness,
    label: humanHarnessName(harness),
    rate,
    num: assistantCorrectionNum(row),
    den,
  };
}

export function pickHarnessCorrectionPockets(
  kpiRows: Row[],
  minPrompts = 20,
): {
  best: HarnessPocket | null;
  worst: HarnessPocket | null;
  qualifying: number;
  lowSampleFallback: boolean;
} {
  let qualified = kpiRows
    .map((row) => toHarnessPocket(row, minPrompts))
    .filter((entry): entry is HarnessPocket => entry !== null);
  let lowSampleFallback = false;
  if (qualified.length === 0 && minPrompts > 10) {
    qualified = kpiRows
      .map((row) => toHarnessPocket(row, 10))
      .filter((entry): entry is HarnessPocket => entry !== null);
    lowSampleFallback = qualified.length > 0;
  }
  if (qualified.length === 0) {
    return { best: null, worst: null, qualifying: 0, lowSampleFallback: false };
  }
  const byBest = qualified.toSorted((a, b) => a.rate - b.rate || b.den - a.den);
  const byWorst = qualified.toSorted(
    (a, b) => b.rate - a.rate || b.den - a.den,
  );
  const best = byBest[0]!;
  const worstCandidate = byWorst[0]!;
  const worst =
    qualified.length > 1 && worstCandidate.rate > best.rate
      ? worstCandidate
      : null;
  return { best, worst, qualifying: qualified.length, lowSampleFallback };
}

export function pickPeakSignalDay(
  daily: Row[],
  includeSteers: boolean,
): { day: string; total: number; interrupts: number; steers: number } | null {
  let peak: {
    day: string;
    total: number;
    interrupts: number;
    steers: number;
  } | null = null;
  for (const row of daily) {
    const day = String(row["day"] ?? "");
    const interrupts = num(row["interrupted_tasks"]);
    const steers = includeSteers ? num(row["steered_tasks"]) : 0;
    const total = interrupts + steers;
    if (day && total > (peak?.total ?? 0)) {
      peak = { day, total, interrupts, steers };
    }
  }
  return peak;
}

export type TargetSlice = {
  key: string;
  label: string;
  desc: string;
  color: string;
  tasks: number;
  sharePct: number;
  correctedN: number;
  frustratedN: number;
};

export function buildTargetSlices(
  rows: Row[],
  scope: "all" | "friction_only",
): { slices: TargetSlice[]; totalTasks: number; allTasksTotal: number } {
  const allTasksTotal = rows.reduce((s, r) => s + num(r["tasks"]), 0);
  const filtered =
    scope === "friction_only"
      ? rows.filter((r) => String(r["friction_target"] ?? "") !== "none")
      : rows;
  const totalTasks = filtered.reduce((s, r) => s + num(r["tasks"]), 0);
  const slices: TargetSlice[] = filtered
    .map((row, idx) => {
      const key = String(row["friction_target"] ?? "").trim();
      const tasks = num(row["tasks"]);
      const meta = FRICTION_TARGET_META[key];
      const serverShare = maybe(row["share_rate"]);
      const sharePct =
        scope === "all" && serverShare !== null
          ? serverShare
          : totalTasks > 0
            ? (tasks / totalTasks) * 100
            : 0;
      return {
        key: key || `target-${idx}`,
        label: frictionTargetDisplayLabel(key),
        desc:
          meta?.desc ??
          "Follow-up prompt friction attribution category from Jev v2.",
        color: meta?.color ?? FALLBACK_COLORS[idx % FALLBACK_COLORS.length]!,
        tasks,
        sharePct,
        correctedN: num(row["corrected_n"]),
        frustratedN: num(row["frustrated_n"]),
      };
    })
    .filter((s) => s.tasks > 0)
    .toSorted((a, b) => {
      if (a.key === "none" && b.key !== "none") return 1;
      if (b.key === "none" && a.key !== "none") return -1;
      return b.tasks - a.tasks;
    });
  return { slices, totalTasks, allTasksTotal };
}

export function correctionKindMeta(kind: string, idx = 0) {
  const meta = CORRECTION_KIND_META[kind];
  return {
    label: correctionKindLabel(kind),
    color: meta?.color ?? FALLBACK_COLORS[idx % FALLBACK_COLORS.length]!,
    desc:
      meta?.desc ??
      "Follow-up correction classification describing why the user redirected the assistant.",
  };
}

const fallbackColor = (idx: number): string =>
  FALLBACK_COLORS[idx % FALLBACK_COLORS.length]!;

const scoreFallbackLabel = (rawValue: string): string =>
  rawValue ? `${rawValue} / 2` : "—";

const DIM_META_RESOLVERS: Record<
  "handoff_intent" | "task_type" | "prompt_specificity" | "rework_severity",
  (
    rawValue: string,
    idx: number,
  ) => { label: string; color: string; desc: string; meaning?: string }
> = {
  handoff_intent: (rawValue, idx) => {
    const meta = HANDOFF_INTENT_META[rawValue];
    return {
      label: handoffIntentLabel(rawValue),
      color: meta?.color ?? fallbackColor(idx),
      desc: meta?.desc ?? "Classified follow-up prompt handoff intent.",
    };
  },
  task_type: (rawValue, idx) => {
    const meta = TASK_TYPE_META[rawValue];
    return {
      label: taskTypeLabel(rawValue),
      color: meta?.color ?? fallbackColor(idx),
      desc: meta?.desc ?? "Classified prompt task type.",
    };
  },
  prompt_specificity: (rawValue, idx) => {
    const meta = SPECIFICITY_META[rawValue];
    return {
      label: meta?.label ?? scoreFallbackLabel(rawValue),
      color: meta?.color ?? fallbackColor(idx),
      desc:
        meta?.desc ??
        "Prompt specificity score (0 = open-ended, 2 = concrete spec).",
    };
  },
  rework_severity: (rawValue, idx) => {
    const meta = REWORK_META[rawValue];
    return {
      label: meta?.label ?? scoreFallbackLabel(rawValue),
      color: meta?.color ?? fallbackColor(idx),
      desc:
        meta?.desc ??
        "Rework severity score on corrected tasks (0 = minimal, 2 = major).",
      meaning: meta?.meaning ?? "",
    };
  },
};

export function handoffDimensionMeta(
  dimension:
    | "handoff_intent"
    | "task_type"
    | "prompt_specificity"
    | "rework_severity",
  rawValue: string,
  idx: number,
): { label: string; color: string; desc: string; meaning?: string } {
  return DIM_META_RESOLVERS[dimension](rawValue, idx);
}

export function regimeDesc(regime: string): string {
  return (
    REGIME_DESC[regime] ??
    `${regimeLabel(regime)}: deterministic workflow regime observed across the task's tool and verification sequence.`
  );
}

export function rankSearchMatch(
  query: string,
  primary: string,
  secondary: string,
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  if (p === q) return 3;
  if (p.startsWith(q)) return 2;
  if (p.includes(q)) return 1.5;
  if (s.includes(q)) return 1;
  return -1;
}

export function fmtCountRatio(n: number, den: number): string {
  if (den <= 0) return fmtCount(n);
  return `${fmtCount(n)} / ${fmtCount(den)}`;
}
