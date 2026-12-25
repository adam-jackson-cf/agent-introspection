import { type ThemeViewId, type ViewId } from "../../src/contracts";

export type SecondaryMetricSpec = {
  alias: string;
  numExpr: string;
  denExpr: string;
  trendGate?: true;
};

export type ThemeTrendSpec = {
  view: ViewId;
  themeId: string;
  themeLabel: string;
  metric: string;
  metricLabel: string;
  numExpr: string;
  denExpr: string;
  secondaries?: readonly SecondaryMetricSpec[];
};

export const EXPLICIT_OUTCOME_DEN =
  "sum(if(r.explicit_outcome_calls > 0 OR r.policy_blocked_calls > 0, r.explicit_outcome_calls, r.tool_calls))";
export const EXPLICIT_OUTCOME_DEN_F64 = `toFloat64(${EXPLICIT_OUTCOME_DEN})`;
export const INTERRUPT_OBSERVED_DEN =
  "sum(if(r.interrupt_observed_tasks > 0, r.interrupt_observed_tasks, if(r.interrupted_tasks > 0, r.tasks, toUInt64(0))))";
export const STEER_OBSERVED_DEN =
  "sum(if(r.steer_observed_tasks > 0, r.steer_observed_tasks, if(r.steered_tasks > 0, r.tasks, toUInt64(0))))";
export const LEGACY_ASSISTANT_CORRECTION_NUM =
  "sum(if(r.v2_labelled_tasks > 0, r.assistant_correction_next_tasks, r.corrected_next_tasks))";
export const ASSISTANT_CORRECTION_NUM_INT = `if(sum(r.v2_followup_labelled_tasks) > 0, sum(r.v2_assistant_correction_next_tasks), ${LEGACY_ASSISTANT_CORRECTION_NUM})`;
export const ASSISTANT_CORRECTION_DEN_INT =
  "if(sum(r.v2_followup_labelled_tasks) > 0, sum(r.v2_followup_labelled_tasks), sum(r.corrected_next_den))";
export const ASSISTANT_CORRECTION_NUM = `toFloat64(${ASSISTANT_CORRECTION_NUM_INT})`;
export const ASSISTANT_CORRECTION_DEN = `toFloat64(${ASSISTANT_CORRECTION_DEN_INT})`;

export const THEME_TREND_SPECS: Record<ThemeViewId, ThemeTrendSpec> = {
  verification: {
    view: "verification",
    themeId: "TH-01",
    themeLabel: "Verification & Guardrails",
    metric: "abandoned_red_verify_rate",
    metricLabel: "Abandoned red verify rate",
    numExpr: "toFloat64(sum(r.abandoned_red_verify_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
    secondaries: [
      {
        alias: "verify_rate",
        numExpr: "toFloat64(sum(r.verified_tasks))",
        denExpr: "toFloat64(sum(r.edited_source_tasks))",
      },
      {
        alias: "gate_bypass_rate",
        numExpr: "toFloat64(sum(r.gate_bypass_tasks))",
        denExpr: "toFloat64(sum(r.tasks))",
      },
    ],
  },
  instruction: {
    view: "instruction",
    themeId: "TH-02",
    themeLabel: "Agent Instructions",
    metric: "ignored_instruction_rate",
    metricLabel: "Ignored instruction rate",
    numExpr: "toFloat64(sum(r.ignored_instruction_tasks))",
    denExpr: "toFloat64(sum(r.corrected_next_den))",
    secondaries: [
      {
        alias: "missed_context_rate",
        numExpr: "toFloat64(sum(r.missed_context_tasks))",
        denExpr: "toFloat64(sum(r.corrected_next_den))",
      },
    ],
  },
  tools: {
    view: "tools",
    themeId: "TH-03",
    themeLabel: "Tool Use & Environment",
    metric: "tool_failure_rate",
    metricLabel: "Tool failure rate",
    numExpr: "toFloat64(sum(r.failed_tool_calls))",
    denExpr: EXPLICIT_OUTCOME_DEN_F64,
    secondaries: [
      {
        alias: "env_failure_rate",
        numExpr: "toFloat64(sum(r.env_failure_calls))",
        denExpr: EXPLICIT_OUTCOME_DEN_F64,
      },
      {
        alias: "env_failure_task_rate",
        numExpr: "toFloat64(sum(r.env_failure_tasks))",
        denExpr: "toFloat64(sum(r.tasks))",
      },
    ],
  },
  models: {
    view: "models",
    themeId: "TH-04",
    themeLabel: "Model, Harness & Multi-Agent",
    metric: "errored_task_rate",
    metricLabel: "Errored task rate",
    numExpr: "toFloat64(sum(r.errored_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
    secondaries: [
      {
        alias: "delegated_error_rate",
        numExpr: "toFloat64(sum(r.delegated_errored_tasks))",
        denExpr: "toFloat64(sum(r.delegated_tasks))",
        trendGate: true,
      },
    ],
  },
  context: {
    view: "context",
    themeId: "TH-05",
    themeLabel: "Context, Memory & Caching",
    metric: "cache_cliff_rate",
    metricLabel: "Cache cliff rate",
    numExpr: "toFloat64(sum(r.cache_cliff_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
    secondaries: [
      {
        alias: "cache_hit_rate",
        numExpr: "toFloat64(sum(r.cached_input))",
        denExpr: "toFloat64(sum(r.input_tokens))",
      },
    ],
  },
  friction: {
    view: "friction",
    themeId: "TH-07",
    themeLabel: "User Friction & Handoff",
    metric: "assistant_correction_rate",
    metricLabel: "Assistant correction rate",
    numExpr: ASSISTANT_CORRECTION_NUM,
    denExpr: ASSISTANT_CORRECTION_DEN,
    secondaries: [
      {
        alias: "proactive_gap_rate",
        numExpr: "toFloat64(sum(r.proactive_gap_next_tasks))",
        denExpr: "toFloat64(sum(r.proactive_gap_next_den))",
      },
    ],
  },
  cost: {
    view: "cost",
    themeId: "TH-09",
    themeLabel: "Cost & Token Economics",
    metric: "errored_token_share",
    metricLabel: "Errored token share",
    numExpr: "toFloat64(sum(r.errored_tokens))",
    denExpr: "toFloat64(sum(r.input_tokens + r.output_tokens))",
    secondaries: [
      {
        alias: "subagent_token_share",
        numExpr: "toFloat64(sum(r.subagent_tokens))",
        denExpr: "toFloat64(sum(r.input_tokens + r.output_tokens))",
      },
    ],
  },
  safety: {
    view: "safety",
    themeId: "TH-13",
    themeLabel: "Session Safety",
    metric: "safety_guard_rate",
    metricLabel: "Secret candidate & sensitive-access rate",
    numExpr: "toFloat64(sum(r.gate_bypasses))",
    denExpr: "toFloat64(sum(r.tool_calls))",
    secondaries: [
      {
        alias: "gate_bypass_rate",
        numExpr: "toFloat64(sum(r.gate_bypass_tasks))",
        denExpr: "toFloat64(sum(r.tasks))",
      },
    ],
  },
};

export const OVERVIEW_THEME_HEALTH_SPECS: readonly ThemeTrendSpec[] = [
  {
    ...THEME_TREND_SPECS.verification,
    themeLabel: "Verification",
  },
  THEME_TREND_SPECS.instruction,
  {
    ...THEME_TREND_SPECS.tools,
    themeLabel: "Tool Use",
  },
  {
    ...THEME_TREND_SPECS.models,
    themeLabel: "Models & Harness",
  },
  THEME_TREND_SPECS.context,
  {
    view: "models",
    themeId: "TH-06",
    themeLabel: "Multi-Agent & Orchestration",
    metric: "delegated_error_rate",
    metricLabel: "Delegated error rate",
    numExpr: "toFloat64(sum(r.delegated_errored_tasks))",
    denExpr: "toFloat64(sum(r.delegated_tasks))",
  },
  THEME_TREND_SPECS.friction,
  {
    ...THEME_TREND_SPECS.cost,
    themeLabel: "Cost",
  },
  {
    view: "verification",
    themeId: "TH-10",
    themeLabel: "Guardrails & Hooks",
    metric: "gate_bypass_rate",
    metricLabel: "Gate bypass rate",
    numExpr: "toFloat64(sum(r.gate_bypass_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
  },
  {
    view: "tools",
    themeId: "TH-11",
    themeLabel: "Workspace & Environment",
    metric: "env_failure_rate",
    metricLabel: "Environment failure task rate",
    numExpr: "toFloat64(sum(r.env_failure_tasks))",
    denExpr: "toFloat64(sum(r.tasks))",
  },
  {
    view: "pipeline",
    themeId: "TH-12",
    themeLabel: "Telemetry Trust & Labelling",
    metric: "unclassified_correction_rate",
    metricLabel: "Unclassified correction rate",
    numExpr: "toFloat64(sum(r.unclassified_correction_tasks))",
    denExpr: "toFloat64(sum(r.corrected_next_tasks))",
  },
  THEME_TREND_SPECS.safety,
];

export const OVERVIEW_THEME_IDS: readonly string[] =
  OVERVIEW_THEME_HEALTH_SPECS.map((spec) => spec.themeId);
