export interface Snapshot {
  readonly view: string;
  readonly order_by: string;
  readonly time_column: string;
  readonly views_file: string;
  readonly reads: string | readonly string[];
  readonly cache_deps?: readonly string[];
}

export function upstreamViews(snapshot: Snapshot): readonly string[] {
  if (!snapshot.reads || snapshot.reads.length === 0) {
    return [];
  }
  return typeof snapshot.reads === "string" ? [snapshot.reads] : snapshot.reads;
}

export function refreshOffsetClause(minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 0) {
    throw new RangeError(
      `refresh offset minutes must be a non-negative integer, got ${minutes}`,
    );
  }
  return minutes === 0 ? "" : ` OFFSET ${minutes} MINUTE`;
}

export const RECENT_PERIOD_MINUTES = 20;
export const RECENT_OFFSET_MINUTES: Readonly<Record<string, number>> = {
  usage_events: 1,
  task_outcomes: 2,
  task_diagnostics: 4,
  tool_calls: 6,
  user_signals: 7,
  model_calls: 8,
  model_call_attempts: 11,
  safety_events: 13,
  sidecar_judges: 14,
  hook_executions: 15,
  delegation_events: 16,
  instruction_events: 17,
};
export const HISTORY_FIRST_OFFSET_MINUTES = 35;
export const HISTORY_OFFSET_STEP_MINUTES = 10;

export const SNAPSHOTS: readonly Snapshot[] = [
  {
    view: "usage_events",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "003_views.sql",
    reads: "",
  },
  {
    view: "task_outcomes",
    order_by: "(harness, start_ts)",
    time_column: "start_ts",
    views_file: "003_views.sql",
    reads: "",
    cache_deps: ["refresh_session_buckets"],
  },
  {
    view: "tool_calls",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "003_views.sql",
    reads: "",
    cache_deps: ["refresh_session_buckets"],
  },
  {
    view: "user_signals",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "003_views.sql",
    reads: "",
  },
  {
    view: "model_calls",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "003_views.sql",
    reads: "",
  },
  {
    view: "model_call_attempts",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "003_views.sql",
    reads: "",
  },
  {
    view: "sidecar_judges",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "003_views.sql",
    reads: "",
  },
  {
    view: "hook_executions",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "004_derived.sql",
    reads: "",
    cache_deps: ["refresh_session_buckets"],
  },
  {
    view: "delegation_events",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "004_derived.sql",
    reads: "",
    cache_deps: ["refresh_session_buckets", "refresh_codex_spawn_sessions"],
  },
  {
    view: "task_diagnostics",
    order_by: "(harness, start_ts)",
    time_column: "start_ts",
    views_file: "005_diagnostics.sql",
    reads: ["usage_events", "task_outcomes", "tool_calls", "model_calls"],
    cache_deps: ["refresh_session_buckets"],
  },
  {
    view: "safety_events",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "004_safety.sql",
    reads: ["tool_calls", "user_signals"],
    cache_deps: ["refresh_session_buckets"],
  },
  {
    view: "instruction_events",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "005_instruction.sql",
    reads: ["tool_calls", "task_diagnostics"],
  },
];

export function historySchedule(snapshot: Snapshot): string {
  const index = SNAPSHOTS.findIndex((item) => item.view === snapshot.view);
  const offset =
    HISTORY_FIRST_OFFSET_MINUTES + HISTORY_OFFSET_STEP_MINUTES * index;
  return `EVERY 1 DAY${refreshOffsetClause(offset)}`;
}

export function recentSchedule(snapshot: Snapshot): string {
  const offset = RECENT_OFFSET_MINUTES[snapshot.view];
  if (offset === undefined) {
    throw new Error(`missing recent offset for snapshot: ${snapshot.view}`);
  }
  return `EVERY ${RECENT_PERIOD_MINUTES} MINUTE${refreshOffsetClause(offset)}`;
}

export function snapshotRefreshers(
  snapshot: Snapshot,
): readonly [string, string] {
  return [
    `refresh_${snapshot.view}_history`,
    `refresh_${snapshot.view}_recent`,
  ];
}
