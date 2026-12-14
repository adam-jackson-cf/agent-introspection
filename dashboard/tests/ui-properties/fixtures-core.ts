import {
  HARNESSES,
  type Harness,
  type Registry,
  type Row,
} from "../../src/contracts";
import { HARNESS_LABEL } from "../../src/harnesses.generated";
import { hiddenSignals } from "../../src/harness-scope";

export const FIXTURE_NOW_ISO = "2026-12-12T12:00:00.000Z";
export const FIXTURE_DAYS = Array.from({ length: 15 }, (_, i) => {
  const day = new Date(Date.UTC(2026, 10, 28 + i));
  return day.toISOString().slice(0, 10);
});

export const SYNTH_HARNESSES: readonly Harness[] = [
  "oh-my-pi",
  "claude-code",
  "codex_cli_rs",
  "codex_exec",
  "antigravity-cli",
  "codex-app-server",
];

export const SYNTH_BUCKETS = [
  {
    project_bucket: "synth-app",
    bucket_class: "code_generation",
    tasks: 120,
    total_tokens: 4_800_000,
    active_days: 14,
  },
  {
    project_bucket: "synth-api",
    bucket_class: "code_generation",
    tasks: 85,
    total_tokens: 3_100_000,
    active_days: 12,
  },
  {
    project_bucket: "synth-cli",
    bucket_class: "code_generation",
    tasks: 55,
    total_tokens: 1_900_000,
    active_days: 10,
  },
  {
    project_bucket: "synth-docs",
    bucket_class: "docs_and_specs",
    tasks: 40,
    total_tokens: 920_000,
    active_days: 8,
  },
  {
    project_bucket: "unattributed",
    bucket_class: "unattributed",
    tasks: 18,
    total_tokens: 410_000,
    active_days: 6,
  },
] as const;

export const SYNTH_SESSIONS = [
  {
    session_id: "synth-sess-001",
    harness: "oh-my-pi",
    project_bucket: "synth-app",
    bucket_class: "code_generation",
  },
  {
    session_id: "synth-sess-002",
    harness: "claude-code",
    project_bucket: "synth-api",
    bucket_class: "code_generation",
  },
  {
    session_id: "synth-sess-003",
    harness: "codex_cli_rs",
    project_bucket: "synth-cli",
    bucket_class: "code_generation",
  },
] as const;

const SIGNAL_SPECS = [
  [
    "verification.verified_after_edit",
    "verification",
    "Verification",
    "Verified after final edit",
    "ratio",
  ],
  [
    "instruction.ignored_rate",
    "instruction",
    "Instruction",
    "Ignored instructions",
    "ratio",
  ],
  ["tools.failure_rate", "tools", "Tools", "Tool failure rate", "ratio"],
  ["models.errored_rate", "models", "Models", "Model error rate", "ratio"],
  [
    "context.cache_hit_rate",
    "context",
    "Context",
    "Prompt cache hit rate",
    "ratio",
  ],
  [
    "friction.correction_rate",
    "friction",
    "Friction",
    "User correction rate",
    "ratio",
  ],
  ["cost.tokens_per_task", "cost", "Cost", "Tokens per task", "tokens"],
  ["safety.secret_exposures", "safety", "Safety", "Secret exposures", "events"],
  ["pipeline.freshness", "pipeline", "Health", "Pipeline freshness", "seconds"],
] as const;

const NOT_APPLICABLE_PAIRS = new Set([
  "safety:antigravity-cli",
  "friction:codex_exec",
]);

function supportEntry(
  signal: string,
  view: string,
  harness: Harness,
  idx: number,
) {
  const notApplicable = NOT_APPLICABLE_PAIRS.has(`${view}:${harness}`);
  const notEmitted = view === "context" && harness === "codex_exec";
  let alignment: "aligned" | "differs" | "not applicable" | "not emitted" =
    idx === 5 ? "differs" : "aligned";
  if (notEmitted) alignment = "not emitted";
  if (notApplicable) alignment = "not applicable";
  return {
    signal,
    harness,
    harness_label: HARNESS_LABEL[harness],
    route: notApplicable || notEmitted ? "" : `${harness}.core`,
    alignment,
    note: notApplicable ? "Not applicable for this harness." : "",
  };
}

export function buildFixtureRegistry(): Registry {
  const harnesses = HARNESSES.map((harness) => ({
    harness,
    label: HARNESS_LABEL[harness],
    enabled: SYNTH_HARNESSES.includes(harness) ? 1 : 0,
  }));
  const signals = SIGNAL_SPECS.map(
    ([signal, view, view_title, title, unit]) => ({
      signal,
      view,
      view_title,
      title,
      question: `How is ${title.toLowerCase()} behaving across workspaces?`,
      unit,
      formula: `sum(${signal.replace(".", "_")}) / nullIf(count(), 0)`,
      scope: (view === "pipeline" ? "system" : "harness") as
        "system" | "harness",
    }),
  );
  const routes = SYNTH_HARNESSES.map((harness) => ({
    route: `${harness}.core`,
    harness,
    harness_label: HARNESS_LABEL[harness],
    source: (harness === "oh-my-pi" ? "spans" : "logs") as "spans" | "logs",
    match: `service = '${harness}'`,
    expect: "rows" as const,
    description: `Core telemetry stream for ${HARNESS_LABEL[harness]}`,
  }));
  const support = signals.flatMap((sig) =>
    SYNTH_HARNESSES.map((harness, idx) =>
      supportEntry(sig.signal, sig.view, harness, idx),
    ),
  );
  const exclusions = [
    {
      signal: "cost.estimated_usd",
      title: "Estimated USD",
      view: "cost",
      reason: "Token volume is used instead of aggregate USD estimates.",
      missing: "subscription pricing",
    },
  ];
  const strays = [
    {
      stray: "telemetry.heartbeat_legacy",
      harness: "oh-my-pi" as const,
      source: "logs" as const,
      match: "name = 'heartbeat_legacy'",
      reason: "Informational heartbeat excluded from analytical metrics.",
    },
  ];
  const base: Registry = {
    signals,
    support,
    routes,
    strays,
    exclusions,
    harnesses,
    hidden: [],
  };
  return { ...base, hidden: hiddenSignals(base) };
}

export function buildFacetData(): Record<string, Row[]> {
  return {
    buckets: SYNTH_BUCKETS.map((b) => ({ ...b })),
    bucket_classes: [
      {
        bucket_class: "code_generation",
        buckets: 3,
        tasks: 260,
        total_tokens: 9_800_000,
      },
      {
        bucket_class: "docs_and_specs",
        buckets: 1,
        tasks: 40,
        total_tokens: 920_000,
      },
      {
        bucket_class: "unattributed",
        buckets: 1,
        tasks: 18,
        total_tokens: 410_000,
      },
    ],
  };
}

export function buildRefresherRows(): Row[] {
  const views = [
    "load_spans",
    "sweep_spans",
    "load_logs",
    "sweep_logs",
    "refresh_daily_anchor_rollups",
    "refresh_task_diagnostics_snapshot",
    "refresh_tool_calls_snapshot",
    "refresh_usage_events_snapshot",
    "refresh_safety_events_snapshot",
  ];
  return views.map((view) => ({
    view,
    status: "Scheduled",
    as_of: "2026-12-12 11:55:00",
    next_refresh_time: "2026-12-12 12:10:00",
    exception: "",
  }));
}

export const SCOPE_TOTALS_ROW: Row = {
  unfiltered_tasks: 318,
  unfiltered_edited_source_tasks: 210,
  unfiltered_tool_calls: 2840,
  unfiltered_labelled_tasks: 260,
};

function sparkArrays(base: number, delta: number) {
  return {
    spark_days: FIXTURE_DAYS,
    spark_rates: FIXTURE_DAYS.map((_, i) =>
      Number((base + (i - 7) * delta).toFixed(4)),
    ),
    spark_dens: FIXTURE_DAYS.map((_, i) => 12 + (i % 5) * 4),
    spark_recent: FIXTURE_DAYS.map((_, i) => (i >= 1 ? 1 : 0)),
  };
}

export function buildOverviewData(): Record<string, Row[]> {
  const themes = [
    [
      "TH-01",
      "Verification",
      "verification",
      "verify_rate",
      "Verified after edit",
      "edited tasks",
      0.78,
      0.72,
      "improving_partial",
    ],
    [
      "TH-02",
      "Instruction",
      "instruction",
      "ignored_instruction_rate",
      "Ignored instructions",
      "labelled tasks",
      0.08,
      0.11,
      "improving_partial",
    ],
    [
      "TH-03",
      "Tools",
      "tools",
      "failure_rate",
      "Tool failure rate",
      "tool calls",
      0.09,
      0.07,
      "worsening_emerging",
    ],
    [
      "TH-04",
      "Models",
      "models",
      "errored_rate",
      "Model error rate",
      "tasks",
      0.04,
      0.04,
      "persistent_flat",
    ],
    [
      "TH-05",
      "Context",
      "context",
      "cache_hit_rate",
      "Prompt cache hit rate",
      "input tokens",
      0.84,
      0.81,
      "improving_partial",
    ],
    [
      "TH-07",
      "Friction",
      "friction",
      "assistant_correction_rate",
      "Assistant corrections",
      "labelled tasks",
      14.0,
      12.0,
      "episodic_spike",
    ],
    [
      "TH-09",
      "Cost",
      "cost",
      "errored_token_share",
      "Errored token share",
      "tokens",
      4.2,
      3.8,
      "persistent_flat",
    ],
    [
      "TH-13",
      "Safety",
      "safety",
      "secret_per_1k_calls",
      "Secret exposures",
      "1k tool calls",
      0.8,
      0.9,
      "persistent_flat",
    ],
  ] as const;

  const theme_health: Row[] = themes.map(
    ([
      theme_id,
      theme_label,
      view,
      metric,
      metric_label,
      den_unit,
      recent_rate,
      prior_rate,
      trend_state,
    ]) => ({
      theme_id,
      theme_label,
      view,
      metric,
      metric_label,
      den_unit,
      recent_rate,
      prior_rate,
      prior_verify_rate: view === "verification" ? prior_rate : 0.72,
      rate_ratio: Number(
        (recent_rate / Math.max(prior_rate, 0.001)).toFixed(3),
      ),
      recent_num: Math.round(recent_rate * 120),
      recent_den: 120,
      prior_num: Math.round(prior_rate * 260),
      prior_den: 260,
      tasks: 260,
      recent_tasks: 120,
      prior_tasks: 260,
      active_days: 14,
      recent_active_days: 14,
      prior_active_days: 38,
      trend_state,
      window_mode: "calendar",
      ...sparkArrays(
        typeof recent_rate === "number" && recent_rate <= 1 ? recent_rate : 0.5,
        0.002,
      ),
    }),
  );

  const theme_pockets: Row[] = themes.map(
    ([theme_id, , , metric, , den_unit, recent_rate]) => ({
      theme_id,
      metric,
      den_unit,
      best_bucket: "synth-api",
      best_rate: Number((recent_rate * 0.7).toFixed(4)),
      best_num: 12,
      best_den: 85,
      worst_bucket: "synth-app",
      worst_rate: Number((recent_rate * 1.3).toFixed(4)),
      worst_num: 28,
      worst_den: 120,
      uniform_rate: recent_rate,
      spread_pp: 8.4,
      pocket_state: "spread",
      qualifying_projects: 3,
      projects_above_best: 2,
      excluded_projects: 1,
      excluded_num: 3,
      min_den: 20,
      min_unit: den_unit,
    }),
  );

  const trends: Row[] = SYNTH_BUCKETS.map((b, idx) => ({
    project_bucket: b.project_bucket,
    bucket_class: b.bucket_class,
    tasks: b.tasks,
    total_tokens: b.total_tokens,
    active_days: b.active_days,
    recent_active_days: b.active_days,
    prior_active_days: b.active_days * 2,
    recent_tasks: Math.round(b.tasks * 0.6),
    prior_tasks: b.tasks,
    recent_total_tokens: Math.round(b.total_tokens * 0.6),
    recent_tokens_per_task: Math.round(b.total_tokens / b.tasks),
    prior_tokens_per_task: Math.round((b.total_tokens / b.tasks) * 0.95),
    recent_tool_calls: b.tasks * 8,
    recent_explicit_outcome_calls: b.tasks * 7,
    recent_failure_rate: 0.06 + idx * 0.015,
    prior_failure_rate: 0.07 + idx * 0.01,
    recent_correction_rate: 0.1 + idx * 0.02,
    prior_correction_rate: 0.12 + idx * 0.01,
    recent_verify_rate: 0.82 - idx * 0.04,
    prior_verify_rate: 0.78 - idx * 0.03,
    rate_ratio: 0.96,
    trend_state:
      idx === 0
        ? "worsening_emerging"
        : idx === 1
          ? "improving_partial"
          : "persistent_flat",
    window_mode: "calendar",
    ...sparkArrays(0.1 + idx * 0.02, 0.003),
  }));

  const daily: Row[] = FIXTURE_DAYS.map((day, i) => ({
    day,
    tasks: 16 + (i % 6),
    edited_source_tasks: 11 + (i % 4),
    verified_tasks: 9 + (i % 3),
    verify_rate: 0.76 + (i % 4) * 0.02,
    abandoned_red_verify_tasks: i % 3 === 0 ? 1 : 0,
    tool_calls: 140 + i * 5,
    explicit_outcome_calls: 130 + i * 4,
    failed_tool_calls: 10 + (i % 5),
    failure_rate: 0.075 + (i % 3) * 0.008,
    corrected_next_tasks: 2 + (i % 2),
    corrected_next_den: 14,
    correction_rate: 0.14,
    assistant_correction_tasks: 2,
    assistant_correction_den: 14,
    assistant_correction_rate: 0.13,
    total_tokens: 650_000 + i * 22_000,
    subagent_tokens: 82_000 + i * 3_000,
  }));

  const tier_summary: Row[] = [
    {
      bucket_class: "code_generation",
      buckets: 3,
      tasks: 260,
      active_days: 14,
      edited_source_tasks: 185,
      verified_tasks: 148,
      verify_rate: 0.8,
      abandoned_red_verify_tasks: 6,
      tool_calls: 2300,
      explicit_outcome_calls: 2150,
      failed_tool_calls: 172,
      failure_rate: 0.08,
      corrected_next_tasks: 32,
      corrected_next_den: 220,
      correction_rate: 0.145,
      assistant_correction_rate: 0.12,
      total_tokens: 9_800_000,
      tokens_per_task: 37692,
      subagent_tokens: 1_250_000,
    },
    {
      bucket_class: "docs_and_specs",
      buckets: 1,
      tasks: 40,
      active_days: 8,
      edited_source_tasks: 18,
      verified_tasks: 14,
      verify_rate: 0.778,
      abandoned_red_verify_tasks: 1,
      tool_calls: 310,
      explicit_outcome_calls: 290,
      failed_tool_calls: 18,
      failure_rate: 0.062,
      corrected_next_tasks: 4,
      corrected_next_den: 34,
      correction_rate: 0.118,
      assistant_correction_rate: 0.09,
      total_tokens: 920_000,
      tokens_per_task: 23000,
      subagent_tokens: 90_000,
    },
  ];

  const cost_drag: Row[] = SYNTH_BUCKETS.map((b, idx) => ({
    project_bucket: b.project_bucket,
    bucket_class: b.bucket_class,
    tasks: b.tasks,
    prior_tasks: Math.round(b.tasks * 0.9),
    total_tokens: b.total_tokens,
    prior_total_tokens: Math.round(b.total_tokens * 0.92),
    tokens_per_task: Math.round(b.total_tokens / b.tasks),
    input_tokens: Math.round(b.total_tokens * 0.72),
    output_tokens: Math.round(b.total_tokens * 0.16),
    cached_input: Math.round(b.total_tokens * 0.56),
    cache_creation_input: Math.round(b.total_tokens * 0.09),
    reasoning_tokens: Math.round(b.total_tokens * 0.12),
    subagent_tokens: Math.round(b.total_tokens * 0.13),
    errored_tokens: Math.round(b.total_tokens * 0.08),
    failure_recovery_tokens: Math.round(b.total_tokens * 0.05),
    duration_seconds: b.tasks * 42,
    prior_duration_seconds: b.tasks * 40,
    seconds_per_task: 42,
    prior_seconds_per_task: 40,
    failure_recovery_seconds: b.tasks * 6,
    prior_recovery_seconds: b.tasks * 5,
    sidecar_judge_seconds: b.tasks * 2,
    failed_tool_calls: 15 + idx * 5,
    verify_calls: 24 + idx * 4,
    instruction_load_calls: 30 + idx * 3,
    duplicate_rereads: 8 + idx * 2,
    compactions: 3 + idx,
    cache_cliff_tasks: 5 + idx,
    edit_ping_pong_tasks: 4 + idx,
    error_burst_tasks: 3 + idx,
    assistant_correction_tasks: 10 + idx * 2,
    assistant_correction_den: b.tasks,
  }));

  const cost_by_work_type: Row[] = [
    {
      task_type: "feature",
      tasks: 110,
      prior_tasks: 98,
      total_tokens: 4_500_000,
      prior_tokens: 4_100_000,
      tokens_per_task: 40909,
      duration_seconds: 4800,
      prior_duration_seconds: 4300,
      seconds_per_task: 43.6,
      top_project: "synth-app",
      top_project_tokens: 2_400_000,
    },
    {
      task_type: "bugfix",
      tasks: 82,
      prior_tasks: 74,
      total_tokens: 2_900_000,
      prior_tokens: 2_700_000,
      tokens_per_task: 35365,
      duration_seconds: 3100,
      prior_duration_seconds: 2900,
      seconds_per_task: 37.8,
      top_project: "synth-api",
      top_project_tokens: 1_500_000,
    },
    {
      task_type: "refactor",
      tasks: 48,
      prior_tasks: 44,
      total_tokens: 1_800_000,
      prior_tokens: 1_700_000,
      tokens_per_task: 37500,
      duration_seconds: 1950,
      prior_duration_seconds: 1850,
      seconds_per_task: 40.6,
      top_project: "synth-cli",
      top_project_tokens: 950_000,
    },
    {
      task_type: "docs",
      tasks: 40,
      prior_tasks: 35,
      total_tokens: 920_000,
      prior_tokens: 850_000,
      tokens_per_task: 23000,
      duration_seconds: 980,
      prior_duration_seconds: 910,
      seconds_per_task: 24.5,
      top_project: "synth-docs",
      top_project_tokens: 920_000,
    },
  ];

  const cost_drivers: Row[] = [
    {
      total_tasks: 318,
      prior_total_tasks: 290,
      total_tokens: 11_130_000,
      prior_total_tokens: 10_200_000,
      total_duration_seconds: 12_400,
      prior_total_duration_seconds: 11_500,
      cliff_tasks: 22,
      cliff_tokens: 1_450_000,
      prior_cliff_tokens: 1_300_000,
      no_cliff_tasks: 296,
      no_cliff_tokens: 9_680_000,
      compacted_tasks: 18,
      compacted_tokens: 1_120_000,
      prior_compacted_tokens: 980_000,
      no_compact_tasks: 300,
      no_compact_tokens: 10_010_000,
      corr_tasks: 44,
      corr_tokens: 2_100_000,
      prior_corr_tokens: 1_900_000,
      errored_tasks: 26,
      errored_tokens: 960_000,
      prior_errored_tokens: 880_000,
      recovery_tokens: 610_000,
      prior_recovery_tokens: 550_000,
      recovery_seconds: 1_420,
      subagent_tasks: 38,
      subagent_tokens: 1_480_000,
      prior_subagent_tokens: 1_310_000,
      verify_tasks: 170,
      verify_tokens: 2_350_000,
      prior_verify_tokens: 2_100_000,
      verify_seconds: 2_600,
      prior_verify_seconds: 2_350,
      no_verify_tasks: 148,
      no_verify_tokens: 8_780_000,
      instr_tasks: 95,
      instr_tokens: 3_100_000,
      prior_instr_tokens: 2_800_000,
      no_instr_tasks: 223,
      no_instr_tokens: 8_030_000,
    },
  ];

  const project_profiles: Row[] = SYNTH_BUCKETS.map((b, idx) => ({
    project_bucket: b.project_bucket,
    bucket_class: b.bucket_class,
    tasks: b.tasks,
    total_tokens: b.total_tokens,
    tokens_per_task: Math.round(b.total_tokens / b.tasks),
    duration_seconds: b.tasks * 42,
    seconds_per_task: 42 + idx * 3,
    verify_rate: 0.84 - idx * 0.05,
    verify_issue_rate: 0.16 + idx * 0.05,
    tool_failure_rate: 0.06 + idx * 0.015,
    env_failure_rate: 0.02 + idx * 0.005,
    errored_task_rate: 0.04 + idx * 0.01,
    cache_cliff_rate: 0.05 + idx * 0.015,
    ignored_instruction_rate: 0.07 + idx * 0.015,
    correction_rate: 0.11 + idx * 0.02,
    assistant_correction_rate: 0.09 + idx * 0.02,
    assistant_correction_den: b.tasks,
    recovery_share_pct: 6.5 + idx * 1.4,
  }));

  const by_harness: Row[] = SYNTH_HARNESSES.map((harness, idx) => ({
    harness,
    tasks: 70 - idx * 8,
    edited_source_tasks: 48 - idx * 5,
    verified_tasks: 38 - idx * 4,
    verify_rate: 0.82 - idx * 0.03,
    abandoned_red_verify_tasks: idx % 2,
    tool_calls: 620 - idx * 60,
    explicit_outcome_calls: 580 - idx * 55,
    failed_tool_calls: 42 - idx * 3,
    failure_rate: 0.072 + idx * 0.006,
    corrected_next_den: 54 - idx * 6,
    assistant_correction_tasks: 7 - (idx % 3),
    assistant_correction_den: 54 - idx * 6,
    assistant_correction_rate: 0.12 + idx * 0.01,
    ignored_instruction_tasks: 4,
    ignored_instruction_rate: 0.08 + idx * 0.008,
    cache_cliff_tasks: 5,
    cache_cliff_rate: 0.07,
    total_tokens: 2_100_000 - idx * 200_000,
    tokens_per_task: 33_000 + idx * 1_500,
  }));

  return {
    theme_health,
    theme_pockets,
    trends,
    daily,
    tier_summary,
    cost_drag,
    cost_by_work_type,
    cost_drivers,
    project_profiles,
    by_harness,
    scope_totals: [SCOPE_TOTALS_ROW],
  };
}

function buildSessionTaskRow(sessionId: string, idx: number): Row {
  const bumpy = idx === 2;
  const bumpyOverrides: Row = bumpy
    ? {
        task_type: "bugfix",
        effort: "high",
        outcome_state: "recovered_after_retry",
        behavioral_regime: "recovery_loop",
        errored: 1,
        steered: 1,
        failed_tool_calls: 2,
        is_clean_interactive: 0,
        is_structural_clean: 0,
        corrected_next: 1,
        correction_kind: "scope_adjustment",
        friction_target_next: "tool_output",
        proactive_gap_next: 0.65,
        rework_severity_next: 2,
        sentiment_next: "frustrated",
      }
    : {
        task_type: "feature",
        effort: "medium",
        outcome_state: "clean",
        behavioral_regime: "steady_delivery",
        errored: 0,
        steered: 0,
        failed_tool_calls: 0,
        is_clean_interactive: 1,
        is_structural_clean: 1,
        corrected_next: 0,
        correction_kind: "",
        friction_target_next: "",
        proactive_gap_next: 0.1,
        rework_severity_next: 0,
        sentiment_next: "neutral",
      };
  return {
    task_id: `${sessionId}-t${idx}`,
    started: `2026-12-12 10:0${idx}:00`,
    duration_seconds: 28 + idx * 14,
    project_bucket: "synth-app",
    bucket_class: "code_generation",
    model: "claude-sonnet-4-5",
    service_tier: "standard",
    interrupted: 0,
    ended_on_failed_tool: 0,
    edited_source_code: 1,
    edit_calls: 2 + idx,
    blind_edited_files: 0,
    read_edit_ratio: 1.8,
    verify_calls: 2,
    verified_after_last_edit: 1,
    abandoned_red_verify: 0,
    verify_depth: "unit_and_lint",
    tool_calls: 7 + idx * 2,
    model_steps: 4 + idx,
    input_tokens: 18_000 * idx,
    output_tokens: 3_200 * idx,
    reasoning_tokens: 1_800 * idx,
    total_tokens: 23_000 * idx,
    cost_usd: 0,
    subagent_cost_usd: 0,
    handoff_intent_next: "continue_implementation",
    ...bumpyOverrides,
  };
}

export function buildSessionData(
  harness: string,
  sessionId: string,
): Record<string, Row[]> {
  const known = SYNTH_SESSIONS.some((s) => s.session_id === sessionId);
  if (!known) {
    return {
      tasks: [],
      usage: [],
      calls: [],
      model_calls: [],
      call_outcomes: [],
      signal_types: [],
      signals: [],
      safety: [],
      safety_summary: [],
      head_counts: [
        {
          tasks: 0,
          calls: 0,
          failed: 0,
          signals: 0,
          safety_events: 0,
          host_name: "",
        },
      ],
    };
  }
  const tasks: Row[] = [1, 2, 3].map((idx) =>
    buildSessionTaskRow(sessionId, idx),
  );

  const calls: Row[] = [
    {
      task_id: `${sessionId}-t1`,
      at: "2026-12-12 10:01:12",
      tool: "read",
      action_kind: "read",
      command: "src/index.ts",
      command_head: "read",
      command_sub: "",
      outcome: "ok",
      exit_code: 0,
      duration_ms: 42,
      error_category: "",
      failure_signature: "",
      targets: "src/index.ts",
    },
    {
      task_id: `${sessionId}-t2`,
      at: "2026-12-12 10:02:18",
      tool: "bash",
      action_kind: "verify",
      command: "bun test",
      command_head: "bun",
      command_sub: "test",
      outcome: "error",
      exit_code: 1,
      duration_ms: 940,
      error_category: "test_failure",
      failure_signature: "assertion_mismatch",
      targets: "src/app.test.ts",
    },
    {
      task_id: `${sessionId}-t2`,
      at: "2026-12-12 10:02:45",
      tool: "edit",
      action_kind: "edit",
      command: "src/app.ts",
      command_head: "edit",
      command_sub: "",
      outcome: "ok",
      exit_code: 0,
      duration_ms: 65,
      error_category: "",
      failure_signature: "",
      targets: "src/app.ts",
    },
    {
      task_id: `${sessionId}-t3`,
      at: "2026-12-12 10:03:20",
      tool: "bash",
      action_kind: "verify",
      command: "bun test",
      command_head: "bun",
      command_sub: "test",
      outcome: "ok",
      exit_code: 0,
      duration_ms: 810,
      error_category: "",
      failure_signature: "",
      targets: "src/app.test.ts",
    },
  ];

  const signals: Row[] = [
    {
      at: "2026-12-12 10:02:55",
      turn_id: `${sessionId}-t2`,
      signal_type: "correction",
      label: "scope_adjustment",
      confidence: 0.88,
      detail: "User clarified expected test boundary.",
    },
    {
      at: "2026-12-12 10:03:10",
      turn_id: `${sessionId}-t3`,
      signal_type: "steer",
      label: "follow_up",
      confidence: 0.74,
      detail: "User requested lint verification.",
    },
  ];

  const safety: Row[] = [
    {
      at: "2026-12-12 10:02:10",
      event_family: "sensitive_access",
      exposure_tier: "high",
      kind: "env_file_read",
      rule_id: "SENSITIVE_DOTENV",
      surface: "tool_io",
      tool_name: "read",
      command_head: "read",
      targets: ".env.example",
      snippet: "[REDACTED]",
      detail: `Sensitive template file read on ${harness}`,
    },
    {
      at: "2026-12-12 10:02:25",
      event_family: "tool_refusal",
      exposure_tier: "medium",
      kind: "policy_blocked",
      rule_id: "POLICY_NO_FORCE_PUSH",
      surface: "hook",
      tool_name: "bash",
      command_head: "git",
      targets: "",
      snippet: "[REDACTED]",
      detail: "Blocked non-fast-forward command.",
    },
  ];

  return {
    tasks,
    usage: [
      {
        model: "claude-sonnet-4-5",
        effort: "medium",
        operations: 8,
        input: 72_000,
        cached: 54_000,
        output: 12_800,
        reasoning: 5_400,
      },
      {
        model: "claude-sonnet-4-5",
        effort: "high",
        operations: 4,
        input: 36_000,
        cached: 24_000,
        output: 6_400,
        reasoning: 5_400,
      },
    ],
    calls,
    model_calls: [
      { outcome: "ok", error_class: "", n: 11, p50: 1420, ttft_p50: 380 },
      {
        outcome: "error",
        error_class: "rate_limit",
        n: 1,
        p50: 4100,
        ttft_p50: 0,
      },
    ],
    call_outcomes: [
      { outcome: "ok", n: 3 },
      { outcome: "error", n: 1 },
    ],
    signal_types: [
      { signal_type: "correction", n: 1 },
      { signal_type: "steer", n: 1 },
    ],
    signals,
    safety,
    safety_summary: [
      { event_family: "sensitive_access", exposure_tier: "high", n: 1 },
      { event_family: "tool_refusal", exposure_tier: "medium", n: 1 },
    ],
    head_counts: [
      {
        tasks: 3,
        calls: 4,
        failed: 1,
        signals: 2,
        safety_events: 2,
        host_name: "synth-host-1",
      },
    ],
  };
}
