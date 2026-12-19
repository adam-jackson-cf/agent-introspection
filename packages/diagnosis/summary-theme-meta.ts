/**
 * Portfolio theme metadata, field lists, and numerator/denominator pair extractors.
 *
 * Parity port of metadata and pair helpers in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import { type SqlRow, asInt, roundHalfEven } from "./sql";

export type PortfolioThemeMeta = readonly [string, string, string, boolean];

export const PORTFOLIO_THEME_META: readonly PortfolioThemeMeta[] = [
  ["TH-01", "abandoned_red_verify_rate", "tasks", false],
  ["TH-02", "ignored_instruction_rate", "tasks", false],
  ["TH-03", "tool_failure_rate", "calls", false],
  ["TH-04", "errored_task_rate", "tasks", false],
  ["TH-05", "cache_cliff_rate", "tasks", false],
  ["TH-06", "delegated_error_rate", "tasks", false],
  ["TH-07", "assistant_correction_rate", "tasks", false],
  ["TH-09", "errored_token_share", "tokens", true],
  ["TH-10", "gate_bypass_rate", "tasks", false],
  ["TH-11", "env_friction_rate", "tasks", false],
  ["TH-12", "unclassified_correction_rate", "tasks", false],
  ["TH-13", "safety_guard_rate", "calls", false],
];

export const THEME_TITLES: Readonly<Record<string, string>> = {
  "TH-01": "Verification & Testing Effectiveness",
  "TH-02": "Instruction, Skill & Rule Effectiveness",
  "TH-03": "Tooling, Command & MCP Reliability",
  "TH-04": "Model, Effort & Harness Reliability",
  "TH-05": "Context, Caching & Compaction Dynamics",
  "TH-06": "Multi-Agent Orchestration & Delegation",
  "TH-07": "User Interaction, Friction & Handoff",
  "TH-08": "Codebase Health & Structural Drift",
  "TH-09": "Cost, Spend & Billing Optimization",
  "TH-10": "Guardrails, Hooks & Pre-Commit ROI",
  "TH-11": "Environment, Sandbox & Infrastructure Friction",
  "TH-12": "Telemetry Integrity & Sidecar Judge ROI",
  "TH-13": "Session Safety & Data Exposure",
};

export const POCKET_MIN_DEN = 10;

export const ROLLUP_INT_FIELDS = [
  "tasks",
  "abandoned_red_verify_tasks",
  "ignored_instruction_tasks",
  "corrected_next_tasks",
  "corrected_next_den",
  "assistant_friction_next_tasks",
  "v2_labelled_tasks",
  "unclassified_correction_tasks",
  "v2_followup_labelled_tasks",
  "v2_assistant_correction_next_tasks",
  "tool_calls",
  "failed_tool_calls",
  "errored_tasks",
  "cache_cliff_tasks",
  "delegated_tasks",
  "delegated_errored_tasks",
  "input_tokens",
  "output_tokens",
  "subagent_tokens",
  "errored_tokens",
  "structural_clean_tokens",
  "verified_edit_tokens",
  "gate_bypasses",
  "gate_bypass_tasks",
  "policy_blocked_calls",
  "env_failure_tasks",
  "th13_affected_calls",
  "compromise_affected_calls",
  "compromise_secret_exposures",
  "compromise_sensitive_access",
] as const;

export const ROLLUP_FLOAT_FIELDS = [
  "cost_usd",
  "subagent_cost_usd",
  "errored_cost_usd",
] as const;

export type RollupTotals = Record<string, number>;

export function emptyRollupAcc(): RollupTotals {
  const acc: RollupTotals = {
    assistant_correction_next_tasks: 0.0,
    explicit_outcome_calls: 0.0,
  };
  for (const f of ROLLUP_INT_FIELDS) acc[f] = 0.0;
  for (const f of ROLLUP_FLOAT_FIELDS) acc[f] = 0.0;
  return acc;
}

export function rowAssistantCorrections(row: SqlRow): number {
  if (Math.max(0, asInt(row["v2_followup_labelled_tasks"])) > 0) {
    return Math.max(0, asInt(row["v2_assistant_correction_next_tasks"]));
  }
  const rawAc = row["assistant_correction_next_tasks"];
  const v2N = Math.max(0, asInt(row["v2_labelled_tasks"]));
  const corrN = Math.max(0, asInt(row["corrected_next_tasks"]));
  if (rawAc === null || rawAc === undefined) {
    return v2N > 0
      ? Math.max(0, asInt(row["assistant_friction_next_tasks"]))
      : corrN;
  }
  const acN = Math.max(0, asInt(rawAc));
  if (acN === 0 && v2N === 0 && corrN > 0) return corrN;
  return acN;
}

export function rowExplicitOutcomeCalls(row: SqlRow): number {
  const explicit = Math.max(0, asInt(row["explicit_outcome_calls"]));
  if (explicit > 0 || Math.max(0, asInt(row["policy_blocked_calls"])) > 0) {
    return explicit;
  }
  const toolCalls = Math.max(0, asInt(row["tool_calls"]));
  return toolCalls > 0 ? toolCalls : 0.0;
}

function numVal(d: RollupTotals, key: string): number {
  return d[key] ?? 0.0;
}

function th07Pair(d: RollupTotals): readonly [number, number, number] {
  const v2Den = numVal(d, "v2_followup_labelled_tasks");
  if (v2Den > 0.0) {
    return [
      numVal(d, "v2_assistant_correction_next_tasks"),
      v2Den,
      roundHalfEven(v2Den, 0),
    ];
  }
  const den = numVal(d, "corrected_next_den");
  return [
    numVal(d, "assistant_correction_next_tasks"),
    den,
    roundHalfEven(den, 0),
  ];
}

function th09Pair(d: RollupTotals): readonly [number, number, number] {
  const totTok = numVal(d, "input_tokens") + numVal(d, "output_tokens");
  const tasksN = roundHalfEven(numVal(d, "tasks"), 0);
  if (totTok > 0.0) return [numVal(d, "errored_tokens"), totTok, tasksN];
  return [numVal(d, "errored_cost_usd"), numVal(d, "cost_usd"), tasksN];
}

function th13Pair(
  d: RollupTotals,
  tasksN: number,
): readonly [number, number, number] {
  if (Object.hasOwn(d, "_th13_den")) {
    return [numVal(d, "_th13_num"), numVal(d, "_th13_den"), tasksN];
  }
  const th13Num =
    numVal(d, "_unified_th13") > 0.0
      ? numVal(d, "th13_affected_calls")
      : numVal(d, "gate_bypasses") + numVal(d, "compromise_affected_calls");
  return [th13Num, Math.max(numVal(d, "tool_calls"), th13Num), tasksN];
}

export function portfolioThemePair(
  d: RollupTotals,
  themeId: string,
): readonly [number, number, number] {
  const tasks = numVal(d, "tasks");
  const tasksN = roundHalfEven(tasks, 0);
  if (themeId === "TH-13") return th13Pair(d, tasksN);
  const corrDen = numVal(d, "corrected_next_den");
  const delTasks = numVal(d, "delegated_tasks");
  const corrTasks = numVal(d, "corrected_next_tasks");
  const pairs: Record<string, readonly [number, number, number]> = {
    "TH-01": [numVal(d, "abandoned_red_verify_tasks"), tasks, tasksN],
    "TH-02": [
      numVal(d, "ignored_instruction_tasks"),
      corrDen,
      roundHalfEven(corrDen, 0),
    ],
    "TH-03": [
      numVal(d, "failed_tool_calls"),
      numVal(d, "explicit_outcome_calls"),
      tasksN,
    ],
    "TH-04": [numVal(d, "errored_tasks"), tasks, tasksN],
    "TH-05": [numVal(d, "cache_cliff_tasks"), tasks, tasksN],
    "TH-06": [
      numVal(d, "delegated_errored_tasks"),
      delTasks,
      roundHalfEven(delTasks, 0),
    ],
    "TH-07": th07Pair(d),
    "TH-09": th09Pair(d),
    "TH-10": [numVal(d, "gate_bypass_tasks"), tasks, tasksN],
    "TH-11": [numVal(d, "env_failure_tasks"), tasks, tasksN],
    "TH-12": [
      numVal(d, "unclassified_correction_tasks"),
      corrTasks,
      roundHalfEven(corrTasks, 0),
    ],
  };
  const pair = pairs[themeId];
  if (pair === undefined) {
    throw new Error(`unknown portfolio theme_id: ${themeId}`);
  }
  return pair;
}
