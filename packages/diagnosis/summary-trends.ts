/**
 * Bucket trend classification, highlights, and cost-drag computation for `diagnose summary`.
 *
 * Parity port of the trend/highlight/cost-drag helpers in `src/agent_introspection/diagnosis/summary.py`.
 */

import { MIN_RATE_N, type StopHookSideChannelResult } from "../core/stats";
import {
  type TrendDailyPoint,
  type TrendWindowMode,
  classifyTrendWithRegimes,
} from "../core/trends";
import { type MultivariateAlert } from "./drift-multivariate";
import { type FilterSpec, pct } from "./filters";
import {
  type SqlRow,
  asFloat,
  asInt,
  compareCodePoint,
  roundHalfEven,
} from "./sql";
import { shiftIsoDate, toUtcIsoDate } from "./summary-theme-pockets";
import {
  type SummaryBucketTrend,
  type SummaryCostDragRow,
  type SummaryOverview,
} from "./summary-types";

export const TREND_STATE_ORDER: Readonly<Record<string, number>> = {
  worsening_emerging: 0,
  episodic_spike: 1,
  persistent_flat: 2,
  improving_partial: 3,
  improving_resolved: 4,
  insufficient_history: 5,
};

export function resolveExplicitCalls(row: SqlRow): number {
  const explicit = asInt(row["explicit_outcome_calls"]);
  if (explicit > 0 || asInt(row["policy_blocked_calls"]) > 0) {
    return explicit;
  }
  return asInt(row["tool_calls"]);
}

export function bucketTrendKey(bucket: string, bucketClass: string): string {
  return `${bucket}\u0000${bucketClass}`;
}

interface BucketPointGroup {
  readonly bucket: string;
  readonly bclass: string;
  readonly points: TrendDailyPoint[];
}

function groupDailyBucketPoints(
  dailyRows: readonly SqlRow[],
): Map<string, BucketPointGroup> {
  const grouped = new Map<string, BucketPointGroup>();
  for (const row of dailyRows) {
    const bucket = String(row["project_bucket"] ?? "");
    const bclass = String(row["bucket_class"] ?? "");
    const day = String(row["day"] ?? "");
    if (!bucket || !day) continue;
    const key = bucketTrendKey(bucket, bclass);
    let group = grouped.get(key);
    if (group === undefined) {
      group = { bucket, bclass, points: [] };
      grouped.set(key, group);
    }
    group.points.push({
      date: day,
      tasks: asInt(row["tasks"]),
      numerator: asInt(row["failed_tool_calls"]),
      denominator: resolveExplicitCalls(row),
    });
  }
  return grouped;
}

export function computeBucketTrends(
  dailyRows: readonly SqlRow[],
  options: {
    readonly asOf?: string | Date | null | undefined;
    readonly windowMode?: TrendWindowMode | undefined;
  } = {},
): readonly [Map<string, SummaryBucketTrend>, SummaryBucketTrend[]] {
  const endIso = toUtcIsoDate(options.asOf);
  const windowMode: TrendWindowMode = options.windowMode ?? "calendar";
  const grouped = groupDailyBucketPoints(dailyRows);
  const byKey = new Map<string, SummaryBucketTrend>();
  const orderedList: SummaryBucketTrend[] = [];
  for (const [key, group] of grouped.entries()) {
    const gate = classifyTrendWithRegimes(group.points, {
      metricKind: "rate",
      lowerIsBetter: true,
      windowMode,
      asOf: endIso,
    });
    if (asInt(gate.total_tasks) <= 0) continue;
    const entry: SummaryBucketTrend = {
      project_bucket: group.bucket,
      bucket_class: group.bclass,
      trend_state: gate.trend_state,
      priority_route: gate.priority_route,
      active_days: gate.active_days,
      total_tasks: gate.total_tasks,
      recent_failure_rate: gate.recent_rate,
      prior_failure_rate: gate.prior_rate,
      rate_ratio: gate.rate_ratio,
    };
    byKey.set(key, entry);
    orderedList.push(entry);
  }
  orderedList.sort(
    (a, b) =>
      (TREND_STATE_ORDER[a.trend_state] ?? 99) -
        (TREND_STATE_ORDER[b.trend_state] ?? 99) ||
      b.total_tasks - a.total_tasks ||
      compareCodePoint(a.project_bucket, b.project_bucket),
  );
  return [byKey, orderedList];
}

function fmtPyFloat(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

function pushOverviewHighlights(
  highlights: string[],
  overview: SummaryOverview,
): void {
  const unverified = overview.unverified_edit_pct;
  if (
    overview.edited_source_tasks >= MIN_RATE_N &&
    unverified !== null &&
    unverified >= 25.0
  ) {
    highlights.push(
      `Unverified source edits account for ${fmtPyFloat(unverified)}% of edited tasks ` +
        `(n=${overview.edited_source_tasks})`,
    );
  }
  const toolFail = overview.tool_failure_rate_pct;
  if (
    overview.tool_calls >= MIN_RATE_N &&
    toolFail !== null &&
    toolFail >= 15.0
  ) {
    highlights.push(
      `Tool failures affect ${fmtPyFloat(toolFail)}% of tool calls (n=${overview.tool_calls})`,
    );
  }
  const recoveryShare = overview.failure_recovery_share_pct;
  if (
    overview.tasks >= MIN_RATE_N &&
    recoveryShare !== null &&
    recoveryShare >= 15.0
  ) {
    highlights.push(
      `Failure recovery consumes ${fmtPyFloat(recoveryShare)}% of task wall time ` +
        `(${fmtPyFloat(overview.failure_recovery_s)}s across n=${overview.tasks})`,
    );
  }
}

export function summaryHighlights(
  overview: SummaryOverview,
  bucketTrends: readonly SummaryBucketTrend[],
  driftAlerts: readonly MultivariateAlert[],
  stopHookSideChannel: StopHookSideChannelResult,
): string[] {
  const highlights: string[] = [];
  pushOverviewHighlights(highlights, overview);
  for (const item of bucketTrends) {
    if (
      item.trend_state === "worsening_emerging" ||
      item.trend_state === "episodic_spike"
    ) {
      highlights.push(
        `Bucket ${item.project_bucket} (${item.bucket_class}): ` +
          `${item.trend_state} (route=${item.priority_route}, n=${item.total_tasks})`,
      );
    }
  }
  for (const alert of driftAlerts.slice(0, 5)) {
    const features = alert.dominant_features.slice(0, 3).join(", ");
    highlights.push(
      `PCA Q + MEWMA drift on ${alert.model} (${alert.harness})` +
        (features ? ` driven by ${features}` : ""),
    );
  }
  if (stopHookSideChannel.may_confound_model_latency) {
    highlights.push(
      "Stop-hook side-channel latency shifted upward and may confound model latency",
    );
  }
  return highlights;
}

export function summaryCostDrag(
  dailyRows: readonly SqlRow[],
  spec: FilterSpec,
  asOf?: string | Date | null,
): SummaryCostDragRow[] {
  const endIso = toUtcIsoDate(asOf);
  const startIso = shiftIsoDate(endIso, -(Math.max(1, spec.days) - 1));
  const byBucket = new Map<string, Record<string, number>>();
  for (const row of dailyRows) {
    const day = (row["day"] ? String(row["day"]) : "").slice(0, 10);
    const bname = row["project_bucket"] ? String(row["project_bucket"]) : "";
    if (!(day.length === 10 && day >= startIso && day <= endIso && bname)) {
      continue;
    }
    let acc = byBucket.get(bname);
    if (acc === undefined) {
      acc = {
        tasks: 0,
        total_tokens: 0,
        errored_tokens: 0,
        subagent_tokens: 0,
        failure_recovery_tokens: 0,
        duration_seconds: 0,
        failure_recovery_seconds: 0,
      };
      byBucket.set(bname, acc);
    }
    acc["tasks"]! += asInt(row["tasks"]);
    acc["total_tokens"]! +=
      asInt(row["input_tokens"]) + asInt(row["output_tokens"]);
    acc["errored_tokens"]! += asInt(row["errored_tokens"]);
    acc["subagent_tokens"]! += asInt(row["subagent_tokens"]);
    acc["failure_recovery_tokens"]! += asFloat(row["failure_recovery_tokens"]);
    acc["duration_seconds"]! += asFloat(row["duration_seconds"]);
    acc["failure_recovery_seconds"]! += asFloat(
      row["failure_recovery_seconds"],
    );
  }
  return Array.from(byBucket.entries())
    .sort(
      (a, b) =>
        b[1]["total_tokens"]! - a[1]["total_tokens"]! ||
        compareCodePoint(a[0], b[0]),
    )
    .slice(0, 25)
    .map(([bname, acc]) => ({
      project_bucket: bname,
      tasks: roundHalfEven(acc["tasks"]!, 0),
      total_tokens: roundHalfEven(acc["total_tokens"]!, 0),
      errored_tokens: roundHalfEven(acc["errored_tokens"]!, 0),
      errored_token_share_pct: pct(
        acc["errored_tokens"]!,
        acc["total_tokens"]!,
      ),
      subagent_tokens: roundHalfEven(acc["subagent_tokens"]!, 0),
      subagent_token_share_pct: pct(
        acc["subagent_tokens"]!,
        acc["total_tokens"]!,
      ),
      recovery_tokens: roundHalfEven(acc["failure_recovery_tokens"]!, 0),
      recovery_time_share_pct: pct(
        acc["failure_recovery_seconds"]!,
        acc["duration_seconds"]!,
      ),
    }));
}
