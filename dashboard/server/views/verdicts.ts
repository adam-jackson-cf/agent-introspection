import {
  toTrendState,
  type OverviewVerdict,
  type Row,
  type ThemeViewId,
  type TrendState,
  type VerdictTone,
  type ViewVerdict,
  type WindowMode,
} from "../../src/contracts";
import { numOrNull } from "../theme-pockets";
import { DEFAULT_PRIOR_DAYS, DEFAULT_RECENT_DAYS } from "../trend-classifier";
import { THEME_TREND_SPECS } from "./trend-specs";

export { applyTrendClassificationToViewData } from "./verdicts-classify";

const plural = (n: number, word: string): string =>
  n === 1 ? word : `${word}s`;

const windowLabelFor = (windowMode: WindowMode): string =>
  windowMode === "active" ? "14 active days vs. prior 42" : "14d vs. prior 42d";

type TrendCounts = Record<TrendState, number>;

function countTrends(trends: Row[]): {
  counts: TrendCounts;
  tasks: number;
  recentTasks: number;
  maxActiveDays: number;
} {
  const counts: TrendCounts = {
    improving_resolved: 0,
    improving_partial: 0,
    persistent_flat: 0,
    worsening_emerging: 0,
    episodic_spike: 0,
    insufficient_history: 0,
  };
  let tasks = 0;
  let recentTasks = 0;
  let maxActiveDays = 0;
  for (const row of trends) {
    counts[toTrendState(row["trend_state"])] += 1;
    tasks += Number(row["tasks"] ?? 0);
    recentTasks += Number(row["recent_tasks"] ?? 0);
    const active = Number(row["active_days"] ?? 0);
    if (active > maxActiveDays) maxActiveDays = active;
  }
  return { counts, tasks, recentTasks, maxActiveDays };
}

function verdictSummary(
  counts: TrendCounts,
  total: number,
  windowLabel: string,
): { tone: VerdictTone; headline: string } {
  const improving = counts.improving_resolved + counts.improving_partial;
  const classified = total - counts.insufficient_history;
  if (total === 0)
    return {
      tone: "insufficient",
      headline:
        "Insufficient history in the selected scope (0 buckets in daily rollups).",
    };
  if (classified === 0)
    return {
      tone: "insufficient",
      headline: `Insufficient history across ${total} ${plural(total, "bucket")} (<20 tasks or <14 active days in ${windowLabel}).`,
    };
  if (counts.worsening_emerging > 0)
    return {
      tone: "worsening",
      headline: `${counts.worsening_emerging} ${plural(counts.worsening_emerging, "bucket")} worsening (${windowLabel}); ${counts.episodic_spike} episodic, ${counts.persistent_flat} flat, ${improving} improving.`,
    };
  if (counts.episodic_spike > 0)
    return {
      tone: "episodic",
      headline: `${counts.episodic_spike} ${plural(counts.episodic_spike, "bucket")} showing an episodic spike (${windowLabel}); 0 worsening, ${counts.persistent_flat} flat, ${improving} improving.`,
    };
  if (improving > 0)
    return {
      tone: "improving",
      headline: `${improving} ${plural(improving, "bucket")} improving and ${counts.persistent_flat} flat (${windowLabel}); 0 worsening.`,
    };
  return {
    tone: "flat",
    headline: `All ${counts.persistent_flat} classified ${plural(counts.persistent_flat, "bucket")} stable (${windowLabel}); 0 worsening.`,
  };
}

const VERDICT_TONE_SEVERITY: Record<VerdictTone, number> = {
  worsening: 4,
  episodic: 3,
  improving: 2,
  flat: 1,
  insufficient: 0,
};

const pickCombinedTone = (a: VerdictTone, b: VerdictTone): VerdictTone =>
  VERDICT_TONE_SEVERITY[a] >= VERDICT_TONE_SEVERITY[b] ? a : b;

function attentionClause(counts: TrendCounts, noun: string): string | null {
  const parts: string[] = [];
  if (counts.worsening_emerging > 0)
    parts.push(
      `${counts.worsening_emerging} ${plural(counts.worsening_emerging, noun)} worsening`,
    );
  if (counts.episodic_spike > 0)
    parts.push(
      `${counts.episodic_spike} ${plural(counts.episodic_spike, noun)} spiking`,
    );
  return parts.length > 0 ? parts.join(" and ") : null;
}

function combinedOverviewHeadline(
  themeCounts: TrendCounts,
  bucketCounts: TrendCounts,
  tone: VerdictTone,
): string {
  const themeAlert = attentionClause(themeCounts, "quality measure");
  const bucketAlert = attentionClause(bucketCounts, "project");
  if (themeAlert && bucketAlert)
    return `${themeAlert[0]!.toUpperCase()}${themeAlert.slice(1)}, and ${bucketAlert} against the prior baseline.`;
  if (themeAlert)
    return `${themeAlert[0]!.toUpperCase()}${themeAlert.slice(1)} against the prior baseline; classified projects show no active regressions.`;
  if (bucketAlert)
    return `${bucketAlert[0]!.toUpperCase()}${bucketAlert.slice(1)} on tool failures; overall quality measures show no active regressions.`;
  if (tone === "improving")
    return "Quality measures are improving against the prior baseline with no active regressions.";
  if (tone === "flat")
    return "Quality measures and projects with enough history are stable against the prior baseline.";
  return "Insufficient history to classify longitudinal trends in the selected scope.";
}

function themeSummaryForVerdict(
  themeHealth: Row[],
): { tone: VerdictTone; counts: TrendCounts } | null {
  if (themeHealth.length === 0) return null;
  const { counts } = countTrends(themeHealth);
  const improving = counts.improving_resolved + counts.improving_partial;
  const classified = themeHealth.length - counts.insufficient_history;
  let tone: VerdictTone = "insufficient";
  if (counts.worsening_emerging > 0) tone = "worsening";
  else if (counts.episodic_spike > 0) tone = "episodic";
  else if (improving > 0) tone = "improving";
  else if (classified > 0) tone = "flat";
  return { tone, counts };
}

const comparatorUnitFor = (
  windowMode: WindowMode,
): "calendar_days" | "active_days" =>
  windowMode === "active" ? "active_days" : "calendar_days";

export function buildOverviewVerdict(
  trends: Row[],
  _daily: Row[],
  windowMode: WindowMode,
  themeHealth: Row[] = [],
): OverviewVerdict {
  const { counts, tasks, recentTasks, maxActiveDays } = countTrends(trends);
  const themeActiveDays = countTrends(themeHealth).maxActiveDays;
  const comparatorActiveDays =
    themeActiveDays > 0 ? themeActiveDays : maxActiveDays;
  const windowLabel = windowLabelFor(windowMode);
  const bucketVerdict = verdictSummary(counts, trends.length, windowLabel);
  const themeVerdict = themeSummaryForVerdict(themeHealth);
  const tone = themeVerdict
    ? pickCombinedTone(themeVerdict.tone, bucketVerdict.tone)
    : bucketVerdict.tone;
  const headline = themeVerdict
    ? combinedOverviewHeadline(themeVerdict.counts, counts, tone)
    : bucketVerdict.headline;
  return {
    tone,
    window_mode: windowMode,
    headline,
    buckets_total: trends.length,
    ...counts,
    tasks,
    recent_tasks: recentTasks,
    active_days: comparatorActiveDays,
    comparator_active_days: comparatorActiveDays,
    comparator_recent_days: DEFAULT_RECENT_DAYS,
    comparator_prior_days: DEFAULT_PRIOR_DAYS,
    comparator_unit: comparatorUnitFor(windowMode),
  };
}

const STATE_TONE: Record<TrendState, VerdictTone> = {
  worsening_emerging: "worsening",
  episodic_spike: "episodic",
  improving_resolved: "improving",
  improving_partial: "improving",
  persistent_flat: "flat",
  insufficient_history: "insufficient",
};

const fmtVerdictPct = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(1)}%`;

const THEME_STATE_PHRASE: Record<
  Exclude<TrendState, "insufficient_history">,
  string
> = {
  worsening_emerging: "is worsening",
  episodic_spike: "shows an episodic spike",
  improving_resolved: "is improving (resolved)",
  improving_partial: "is partially improving",
  persistent_flat: "is stable",
};

export function buildThemeVerdict(
  view: ThemeViewId,
  trendRows: Row[],
  _dailyRows: Row[],
  windowMode: WindowMode,
): ViewVerdict {
  const spec = THEME_TREND_SPECS[view];
  const row = trendRows[0];
  const windowLabel = windowLabelFor(windowMode);
  const comparatorUnit = comparatorUnitFor(windowMode);
  if (!row) {
    return {
      tone: "insufficient",
      window_mode: windowMode,
      trend_state: "insufficient_history",
      metric: spec.metric,
      metric_label: spec.metricLabel,
      recent_rate: null,
      prior_rate: null,
      rate_ratio: null,
      headline: `Insufficient history for ${spec.metricLabel} (0 active days in ${windowLabel}).`,
      tasks: 0,
      recent_tasks: 0,
      active_days: 0,
      comparator_active_days: 0,
      comparator_recent_days: DEFAULT_RECENT_DAYS,
      comparator_prior_days: DEFAULT_PRIOR_DAYS,
      comparator_unit: comparatorUnit,
    };
  }
  const state = toTrendState(row["trend_state"]);
  const tasks = Number(row["tasks"] ?? 0);
  const recentTasks = Number(row["recent_tasks"] ?? 0);
  const comparatorActiveDays = Number(row["active_days"] ?? 0);
  const recentRate = numOrNull(row["recent_rate"]);
  const priorRate = numOrNull(row["prior_rate"]);
  const rateRatio = numOrNull(row["rate_ratio"]);
  const headline =
    state === "insufficient_history"
      ? `Insufficient history for ${spec.metricLabel} (${tasks} ${plural(tasks, "task")} across ${comparatorActiveDays} active ${plural(comparatorActiveDays, "day")}; requires >=20 tasks and >=14 active days in ${windowLabel}).`
      : `${spec.metricLabel} ${THEME_STATE_PHRASE[state]} (${fmtVerdictPct(recentRate)} vs. ${fmtVerdictPct(priorRate)} prior in ${windowLabel}).`;
  return {
    tone: STATE_TONE[state],
    window_mode: windowMode,
    trend_state: state,
    metric: spec.metric,
    metric_label: spec.metricLabel,
    recent_rate: recentRate,
    prior_rate: priorRate,
    rate_ratio: rateRatio,
    headline,
    tasks,
    recent_tasks: recentTasks,
    active_days: comparatorActiveDays,
    comparator_active_days: comparatorActiveDays,
    comparator_recent_days: DEFAULT_RECENT_DAYS,
    comparator_prior_days: DEFAULT_PRIOR_DAYS,
    comparator_unit: comparatorUnit,
  };
}
