/**
 * Schema constants, loader/snapshot definitions, and schedule helpers.
 *
 * Parity port of constants and dataclasses from `src/agent_introspection/facts/schema.py`.
 */

import { DATABASE } from "./registry";

export { DATABASE };

export interface Loader {
  readonly name: string;
  readonly target: string;
  readonly select_file: string;
  readonly schedule: string;
  readonly window: string;
}

export interface Snapshot {
  readonly view: string;
  readonly order_by: string;
  readonly time_column: string;
  readonly views_file: string;
  readonly reads: string | readonly string[];
}

export function upstreamViews(snapshot: Snapshot): readonly string[] {
  if (!snapshot.reads || snapshot.reads.length === 0) {
    return [];
  }
  return typeof snapshot.reads === "string" ? [snapshot.reads] : snapshot.reads;
}

const RECORD_LOAD_WINDOW =
  "observed_timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 30 MINUTE)) * 1000000000";
const RECORD_SWEEP_WINDOW =
  "observed_timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 3 DAY)) * 1000000000";
const RECORD_BACKFILL_WINDOW =
  "observed_timestamp >= toUInt64(toUnixTimestamp64Nano(toDateTime64('{start}', 9, 'UTC')))" +
  " AND observed_timestamp < toUInt64(toUnixTimestamp64Nano(toDateTime64('{end}', 9, 'UTC')))";

export const MINUTE_SCHEDULE = "EVERY 1 MINUTE";

function refreshOffsetClause(minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 0) {
    throw new RangeError(
      `refresh offset minutes must be a non-negative integer, got ${minutes}`,
    );
  }
  // ClickHouse 25.5 serializes `OFFSET 0 <unit>` as an empty `OFFSET ` in
  // on-disk metadata, causing SYNTAX_ERROR (Code 62) on server restart.
  return minutes === 0 ? "" : ` OFFSET ${minutes} MINUTE`;
}

export function sweepSchedule(minute: number): string {
  return `EVERY 1 HOUR${refreshOffsetClause(minute)}`;
}

export const LOADERS: readonly Loader[] = [
  {
    name: "load_spans",
    target: "spans",
    select_file: "select_spans.sql",
    schedule: MINUTE_SCHEDULE,
    window:
      "timestamp > now() - INTERVAL 1 DAY" +
      " AND timestamp + toIntervalNanosecond(duration_nano) > now() - INTERVAL 30 MINUTE",
  },
  {
    name: "sweep_spans",
    target: "spans",
    select_file: "select_spans.sql",
    schedule: sweepSchedule(9),
    window:
      "timestamp > now() - INTERVAL 90 DAY" +
      " AND timestamp + toIntervalNanosecond(duration_nano) > now() - INTERVAL 3 DAY",
  },
  {
    name: "sweep_logs",
    target: "logs",
    select_file: "select_logs.sql",
    schedule: sweepSchedule(19),
    window:
      "timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 3 DAY)) * 1000000000",
  },
  {
    name: "load_logs",
    target: "logs",
    select_file: "select_logs.sql",
    schedule: MINUTE_SCHEDULE,
    window:
      "observed_timestamp" +
      " > toUInt64(toUnixTimestamp(now() - INTERVAL 30 MINUTE)) * 1000000000" +
      " AND timestamp > toUInt64(toUnixTimestamp(now() - INTERVAL 7 DAY)) * 1000000000",
  },
  {
    name: "sweep_hook_events",
    target: "hook_events",
    select_file: "select_hook_events.sql",
    schedule: sweepSchedule(29),
    window: RECORD_SWEEP_WINDOW,
  },
  {
    name: "load_hook_events",
    target: "hook_events",
    select_file: "select_hook_events.sql",
    schedule: MINUTE_SCHEDULE,
    window: RECORD_LOAD_WINDOW,
  },
  {
    name: "sweep_canonical_events",
    target: "canonical_events",
    select_file: "select_canonical_events.sql",
    schedule: sweepSchedule(39),
    window: RECORD_SWEEP_WINDOW,
  },
  {
    name: "load_canonical_events",
    target: "canonical_events",
    select_file: "select_canonical_events.sql",
    schedule: MINUTE_SCHEDULE,
    window: RECORD_LOAD_WINDOW,
  },
];

export const RETIRED_OBJECTS: readonly string[] = [
  "DROP VIEW IF EXISTS introspection.sweep_session_projects",
  "DROP VIEW IF EXISTS introspection.load_session_projects",
  "DROP VIEW IF EXISTS introspection.session_project",
  "DROP TABLE IF EXISTS introspection.session_projects",
  "DROP VIEW IF EXISTS introspection.refresh_task_labels",
  "DROP VIEW IF EXISTS introspection.refresh_task_labels_history",
  "DROP VIEW IF EXISTS introspection.refresh_task_labels_recent",
  "DROP VIEW IF EXISTS introspection.task_labels_snapshot",
  "DROP TABLE IF EXISTS introspection.task_labels_history",
  "DROP TABLE IF EXISTS introspection.task_labels_recent",
  "DROP VIEW IF EXISTS introspection.task_labels",
  "DROP VIEW IF EXISTS introspection.daily_anchor_trends_calendar",
  "DROP VIEW IF EXISTS introspection.daily_anchor_trends_active",
];

export const BACKFILL_WINDOWS: Readonly<Record<string, string>> = {
  spans:
    "timestamp >= toDateTime64('{start}', 9, 'UTC')" +
    " AND timestamp < toDateTime64('{end}', 9, 'UTC')",
  logs:
    "timestamp >= toUInt64(toUnixTimestamp64Nano(toDateTime64('{start}', 9, 'UTC')))" +
    " AND timestamp < toUInt64(toUnixTimestamp64Nano(toDateTime64('{end}', 9, 'UTC')))",
  hook_events: RECORD_BACKFILL_WINDOW,
  canonical_events: RECORD_BACKFILL_WINDOW,
};

export const SELECT_FILES: Readonly<Record<string, string>> = {
  spans: "select_spans.sql",
  logs: "select_logs.sql",
  hook_events: "select_hook_events.sql",
  canonical_events: "select_canonical_events.sql",
};

export const SNAPSHOT_DAYS = 90;
const SNAPSHOT_BOUND = `ts >= now64(9) - INTERVAL ${SNAPSHOT_DAYS + 1} DAY`;
export const SNAPSHOT_FILTERS =
  `additional_table_filters = {'${DATABASE}.spans': '${SNAPSHOT_BOUND}', ` +
  `'${DATABASE}.logs': '${SNAPSHOT_BOUND}'}`;

export const REFRESH_MAX_MEMORY = 1536 * 1024 * 1024;
export const REFRESH_SPILL_BYTES = Math.trunc(REFRESH_MAX_MEMORY / 2);
export const REFRESH_SETTINGS =
  "max_threads = 2, " +
  `max_memory_usage = ${REFRESH_MAX_MEMORY}, ` +
  `max_bytes_before_external_group_by = ${REFRESH_SPILL_BYTES}, ` +
  `max_bytes_before_external_sort = ${REFRESH_SPILL_BYTES}, ` +
  "join_algorithm = 'grace_hash,hash', " +
  "max_block_size = 8192";

export const BACKFILL_WINDOW_MS = 6 * 60 * 60 * 1000;
export const LOAD_SETTINGS = `${REFRESH_SETTINGS}, max_insert_threads = 1`;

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
};
export const HISTORY_FIRST_OFFSET_MINUTES = 35;
export const HISTORY_OFFSET_STEP_MINUTES = 10;
export const REFRESH_RETRY_BACKOFF_MS = RECENT_PERIOD_MINUTES * 60_000;
export const HISTORY_RETRY_BACKOFF_MS = 80 * 60_000;
export const SWEEP_RETRY_BACKOFF_MS = 60 * 60_000;
export const LOADER_RETRY_INITIAL_BACKOFF_MS = 30_000;
export const LOADER_RETRY_MAX_BACKOFF_MS = 60_000;

export function refreshRetrySettings(
  retries: number,
  initialMs = REFRESH_RETRY_BACKOFF_MS,
  maxMs?: number,
): string {
  const effectiveMax = maxMs === undefined ? initialMs : maxMs;
  return (
    `refresh_retries = ${retries}, ` +
    `refresh_retry_initial_backoff_ms = ${initialMs}, ` +
    `refresh_retry_max_backoff_ms = ${effectiveMax}`
  );
}

export const LOADER_RETRY_SETTINGS = refreshRetrySettings(
  3,
  LOADER_RETRY_INITIAL_BACKOFF_MS,
  LOADER_RETRY_MAX_BACKOFF_MS,
);
export const SWEEP_RETRY_SETTINGS = refreshRetrySettings(
  1,
  SWEEP_RETRY_BACKOFF_MS,
);
export const RECENT_RETRY_SETTINGS = refreshRetrySettings(2);
export const HISTORY_RETRY_SETTINGS = refreshRetrySettings(
  3,
  HISTORY_RETRY_BACKOFF_MS,
);

export const HISTORY_END_DAYS = 6;
export const BOUNDARY_DAYS = 7;
export const RECENT_START_DAYS = 8;
export const RECENT_CONTEXT_DAYS = 1;

export function daysBeforeToday(days: number): string {
  return `toStartOfDay(now64(9), 'UTC') - INTERVAL ${days} DAY`;
}

const RECENT_BOUND =
  `ts >= ${daysBeforeToday(RECENT_START_DAYS + RECENT_CONTEXT_DAYS)}`.replaceAll(
    "'",
    "\\'",
  );
export const RECENT_FILTERS =
  `additional_table_filters = {'${DATABASE}.spans': '${RECENT_BOUND}', ` +
  `'${DATABASE}.logs': '${RECENT_BOUND}'}`;

export const VIEW_FILES = [
  "003_views.sql",
  "004_derived.sql",
  "004_safety.sql",
  "005_diagnostics.sql",
] as const;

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
  },
  {
    view: "tool_calls",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "003_views.sql",
    reads: "",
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
    view: "task_diagnostics",
    order_by: "(harness, start_ts)",
    time_column: "start_ts",
    views_file: "005_diagnostics.sql",
    reads: ["usage_events", "task_outcomes", "tool_calls", "model_calls"],
  },
  {
    view: "safety_events",
    order_by: "(harness, ts)",
    time_column: "ts",
    views_file: "004_safety.sql",
    reads: ["tool_calls", "user_signals"],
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

export const RULE_ID_TOKEN_PATTERN = "^[A-Za-z0-9_.:/-]{1,64}$";
export const READER_ROLE = "introspection_reader";
export const READER_USER = "introspection_reader";
