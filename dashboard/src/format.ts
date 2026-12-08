import {
  isHarness,
  TREND_STATE_LABELS,
  type BehavioralRegime,
  type BucketClass,
  type CorrectionKind,
  type ErrorCategory,
  type FrictionTarget,
  type HandoffIntent,
  type OutcomeState,
  type Row,
  type TrendState,
  type VerifyDepth,
  type WindowMode,
} from "./contracts";
import { HARNESSES, HARNESS_LABEL, type Harness } from "./harnesses.generated";
import { HARNESS_TOKENS, PART_TOKENS } from "./tokens";

export { HARNESS_LABEL, isHarness, TREND_STATE_LABELS };

export const HARNESS_COLOR = Object.fromEntries(
  HARNESSES.map((harness, index) => [harness, HARNESS_TOKENS[index]]),
) as Record<Harness, string>;
export const SERIES = [...PART_TOKENS];

export const EFFORT_ORDER = [
  "low",
  "medium",
  "high",
  "xhigh",
  "mixed",
  "unset",
] as const;

export const VERIFICATION_KINDS = [
  "unit_test",
  "integration_test",
  "e2e_test",
  "integration_e2e",
  "smoke",
  "full_gate_suite",
  "build",
  "lint_format",
  "typecheck",
  "ci_remote",
] as const;
export const VERIFICATION_LABEL: Record<string, string> = {
  unit_test: "Unit tests",
  integration_test: "Integration tests",
  e2e_test: "End-to-end tests",
  integration_e2e: "Integration and end-to-end",
  smoke: "Smoke tests",
  full_gate_suite: "Full gate suite",
  build: "Build",
  lint_format: "Lint and format",
  typecheck: "Type check",
  ci_remote: "Remote CI",
};

export const harnessLabel = (value: unknown) =>
  isHarness(value) ? HARNESS_LABEL[value] : String(value);

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const whole = new Intl.NumberFormat("en");

export const num = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
export const maybe = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const allRow = (rows: Row[] | undefined, key = "harness"): Row =>
  (rows ?? []).find((row) => row[key] === "") ?? {};

export const fmtCount = (value: number | null) =>
  value === null
    ? "—"
    : Math.abs(value) >= 10_000
      ? compact.format(value)
      : whole.format(Math.round(value));
export const fmtPct = (value: number | null, digits = 1) =>
  value === null ? "—" : `${value.toFixed(digits)}%`;
export const fmtDecimal = (value: number | null, digits = 2): string =>
  value === null ? "—" : value.toFixed(digits);
export const fmtFlag = (value: unknown): string => {
  const parsed = maybe(value);
  if (parsed === null) return "—";
  return parsed === 1 ? "Yes" : "No";
};
export const fmtProbabilityFlag = (value: unknown, threshold = 0.5): string => {
  const parsed = maybe(value);
  if (parsed === null) return "—";
  return parsed >= threshold ? `Yes (${Math.round(parsed * 100)}%)` : "No";
};
export const fmtSeconds = (value: number | null) => {
  if (value === null) return "—";
  if (value >= 3597) return `${(value / 3600).toFixed(1)} h`;
  if (value >= 59.5) return `${(value / 60).toFixed(1)} min`;
  return `${value.toFixed(value >= 9.95 ? 0 : 1)} s`;
};

export const sentenceCase = (raw: string): string => {
  const spaced = raw.replaceAll("_", " ").trim();
  if (spaced === "") return "—";
  return spaced[0]!.toUpperCase() + spaced.slice(1).toLowerCase();
};

export const lookupLabel = (
  map: Record<string, string>,
  value: unknown,
  emptyFallback = "—",
): string => {
  const key = String(value ?? "").trim();
  if (key === "") return emptyFallback;
  return map[key] ?? sentenceCase(key);
};

export const TREND_STATE_MARKS: Record<TrendState, string> = {
  improving_resolved: "✓",
  improving_partial: "↓",
  persistent_flat: "→",
  worsening_emerging: "↑",
  episodic_spike: "▲",
  insufficient_history: "○",
};

export const BUCKET_CLASS_LABELS: Record<BucketClass, string> = {
  code_repo: "Code repository",
  config_tooling: "Config and tooling",
  docs_planning: "Docs and planning",
  eval_sandbox: "Evaluation sandbox",
  scratch_tmp: "Scratch and temp",
  automated_bot: "Automated bot",
  personal_chat: "Personal chat",
  system_memory: "System memory",
  unattributed: "Unattributed",
};
export const bucketClassLabel = (value: unknown): string =>
  lookupLabel(BUCKET_CLASS_LABELS, value);

export const VERIFY_DEPTH_LABELS: Record<VerifyDepth, string> = {
  V_GREEN_FULL_GATE: "Full gate green",
  V_GREEN_UNIT: "Unit tests green",
  V_GREEN_TYPECHECK: "Type check green",
  V_LINT_ONLY: "Lint only",
  V_CI_REMOTE: "Remote CI",
  V_RED: "Failed verification",
  V_STALE: "Stale verification",
  V_NONE: "No verification",
};
export const verifyDepthLabel = (value: unknown): string =>
  lookupLabel(VERIFY_DEPTH_LABELS, value);

export const WINDOW_MODE_LABELS: Record<WindowMode, string> = {
  calendar: "Calendar days",
  active: "Active days",
};
export const windowModeLabel = (value: unknown): string =>
  lookupLabel(WINDOW_MODE_LABELS, value);

export const ERROR_CATEGORY_LABELS: Record<ErrorCategory, string> = {
  test_or_lint: "Test or lint",
  build_compile: "Build or compile",
  edit_mismatch: "Edit mismatch",
  permission_sandbox: "Permission or sandbox",
  env_missing: "Missing environment",
  path_not_found: "Path not found",
  timeout_oom: "Timeout or OOM",
  mcp_or_web: "MCP or web",
  runtime_or_syntax: "Runtime or syntax",
  cli_usage: "CLI usage",
  other_error: "Other error",
};
export const errorCategoryLabel = (value: unknown): string =>
  lookupLabel(ERROR_CATEGORY_LABELS, value);

export const EFFORT_LABELS: Record<(typeof EFFORT_ORDER)[number], string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  mixed: "Mixed",
  unset: "Default",
};
export const effortLabel = (value: unknown): string =>
  lookupLabel(EFFORT_LABELS, value, "Default");

export const SERVICE_TIER_LABELS: Record<string, string> = {
  standard: "Standard",
  priority: "Priority",
  flex: "Flex",
  fast: "Fast",
  batch: "Batch",
};
export const serviceTierLabel = (value: unknown): string =>
  lookupLabel(SERVICE_TIER_LABELS, value, "Standard");

export const REGIME_LABELS: Record<BehavioralRegime, string> = {
  abandoned_red_verify: "Abandoned red verify",
  verification_thrash: "Verification thrash",
  blind_unverified_edit: "Blind unverified edit",
  unverified_edit: "Unverified edit",
  blind_edit: "Blind edit",
  env_tool_friction: "Environment and tool friction",
  clarification_turn: "Clarification turn",
  high_context_or_cliff: "High context or cache cliff",
  verified_clean_edit: "Verified clean edit",
  clean_execution: "Clean execution",
  recovered_error: "Recovered error",
};
export const regimeLabel = (value: unknown): string =>
  lookupLabel(REGIME_LABELS, value);

export const OUTCOME_LABELS: Record<OutcomeState, string> = {
  corrected_frustrated: "Corrected (frustrated)",
  corrected: "Corrected",
  interrupted: "Interrupted",
  errored: "Errored",
  abandoned_red_verify: "Abandoned red verify",
  ended_on_failed_tool: "Ended on failed tool",
  steered: "Steered",
  frustrated: "Frustrated",
  continued: "Continued",
  censored: "Censored",
  clean_accepted: "Clean accepted",
  accepted: "Accepted",
};
export const outcomeLabel = (value: unknown): string =>
  lookupLabel(OUTCOME_LABELS, value);

export const FRICTION_TARGET_LABELS: Record<FrictionTarget, string> = {
  assistant: "Assistant",
  environment_or_tooling: "Environment or tooling",
  external_or_user: "External or user",
  none: "None",
};
export const frictionTargetLabel = (value: unknown): string =>
  lookupLabel(FRICTION_TARGET_LABELS, value);

export const CORRECTION_KIND_LABELS: Record<CorrectionKind, string> = {
  incorrect_result: "Incorrect result",
  wrong_approach: "Wrong approach",
  incomplete: "Incomplete",
  ignored_instruction: "Ignored instruction",
  missed_context: "Missed context",
  wrong_scope: "Wrong scope",
  passive_punt: "Passive punt",
  hallucinated_claim: "Hallucinated claim",
  unclassified_correction: "Unclassified correction",
};
export const correctionKindLabel = (value: unknown): string =>
  lookupLabel(CORRECTION_KIND_LABELS, value);

export const HANDOFF_INTENT_LABELS: Record<HandoffIntent, string> = {
  approve_continue: "Approve and continue",
  clarify_spec: "Clarify specification",
  redirect_fix: "Redirect or fix",
  nudge_finish: "Nudge to finish",
  new_task: "New task",
  answer_question: "Answer question",
  abort_pivot: "Abort or pivot",
};
export const handoffIntentLabel = (value: unknown): string =>
  lookupLabel(HANDOFF_INTENT_LABELS, value);

export const TASK_TYPE_LABELS: Record<string, string> = {
  bugfix: "Bug fix",
  feature: "Feature",
  refactor: "Refactor",
  investigate: "Investigate",
  review: "Review",
  ops: "Operations",
  docs: "Documentation",
  continue: "Continue",
};
export const taskTypeLabel = (value: unknown): string =>
  lookupLabel(TASK_TYPE_LABELS, value);

export const JEV_JUDGMENT_LABELS: Record<string, string> = {
  task_type: "Task type",
  sentiment: "Sentiment",
  correction: "Correction",
  correction_kind: "Correction kind",
  proactive_gap: "Proactive gap",
  handoff_any_fits: "Handoff fits",
  handoff_intent: "Handoff intent",
  prompt_specificity: "Prompt specificity",
  complexity: "Complexity",
  rework_severity: "Rework severity",
  friction_target: "Friction target",
};
export const jevJudgmentLabel = (value: unknown): string =>
  lookupLabel(JEV_JUDGMENT_LABELS, value);

export const JEV_PRIMITIVE_LABELS: Record<"choice" | "noul" | "score", string> =
  {
    choice: "Choice",
    noul: "Binary (noul)",
    score: "Score",
  };
export const jevPrimitiveLabel = (value: unknown): string =>
  lookupLabel(JEV_PRIMITIVE_LABELS, value);

export const RECOMBINATION_CHECK_LABELS: Record<string, string> = {
  usage: "Usage events",
  diagnostics: "Task diagnostics",
  rollups: "Daily anchor rollups",
  tools: "Tool calls",
  provider: "Model calls",
};
export const recombinationCheckLabel = (value: unknown): string =>
  lookupLabel(RECOMBINATION_CHECK_LABELS, value);

export const SANITIZATION_SOURCE_LABELS: Record<string, string> = {
  spans: "Spans",
  logs: "Logs",
  hook_events: "Hook events",
  signoz_hook_logs: "SigNoz hook logs",
};
export const sanitizationSourceLabel = (value: unknown): string =>
  lookupLabel(SANITIZATION_SOURCE_LABELS, value);

export const LOAD_KIND_LABELS: Record<string, string> = {
  skill: "Skill activation",
  plugin: "Plugin load",
  hook_context: "Hook context",
  skill_doc: "SKILL.md read",
  agents_doc: "AGENTS.md read",
  claude_doc: "CLAUDE.md read",
};
export const loadKindLabel = (value: unknown): string =>
  lookupLabel(LOAD_KIND_LABELS, value);

export const humanLabel = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (raw === "") return "—";
  const splitCamel = raw.replace(/([a-z])([A-Z])/g, "$1 $2");
  return sentenceCase(splitCamel.replaceAll("-", " "));
};

export const fmtMs = (value: number | null): string => {
  if (value === null) return "—";
  if (value >= 1000) return fmtSeconds(value / 1000);
  return `${Math.round(value)} ms`;
};

export const formatHarnesses = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (raw === "") return "—";
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => harnessLabel(entry))
    .join(", ");
};

const usdWhole = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const fmtUsd = (value: number | null): string => {
  if (value === null) return "—";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `$${value.toFixed(4)}`;
  return usdWhole.format(value);
};

export const fmtRatio = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(2)}×`;

export const orDash = (value: unknown): string => String(value ?? "") || "—";

export const shortTime = (value: unknown) =>
  typeof value === "string" ? value.slice(0, 16).replace("T", " ") : "—";

export const plain = (text: string): string => text.replaceAll("`", "");
