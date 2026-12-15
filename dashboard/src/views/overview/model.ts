import type { Filters, Row, TrendState } from "../../contracts";
import { toTrendState } from "../../contracts";
import type { ComparatorLabels } from "../../components";
import { compareNullableNumber, fmtCount, maybe } from "../../format";

const DAY_MS = 86_400_000;
const RATE_STEPS = [5, 10, 20, 30, 50, 75, 100] as const;

export const TREND_STATE_COLOR: Record<TrendState, string> = {
  improving_resolved: "var(--color-trend-improving-resolved)",
  improving_partial: "var(--color-trend-improving-partial)",
  persistent_flat: "var(--color-trend-persistent-flat)",
  worsening_emerging: "var(--color-trend-worsening-emerging)",
  episodic_spike: "var(--color-trend-episodic-spike)",
  insufficient_history: "var(--color-trend-insufficient-history)",
};

export const TREND_KEY_ORDER: readonly TrendState[] = [
  "worsening_emerging",
  "episodic_spike",
  "persistent_flat",
  "improving_partial",
  "improving_resolved",
  "insufficient_history",
];

export const COMPACT_TREND_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

export const OVERVIEW_KEY_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

export const THEME_COPY: Record<
  string,
  { name: string; subline: string; themeTag: string; meaning: string }
> = {
  "TH-01": {
    name: "Abandoned red checks",
    subline: "Stopped while checks were failing",
    themeTag: "Verification",
    meaning: "Tasks stopped while verification checks were still failing",
  },
  "TH-02": {
    name: "Ignored instructions",
    subline: "Missed an explicit rule or skill step",
    themeTag: "Instruction",
    meaning: "Prompts where the agent missed an explicit rule or skill step",
  },
  "TH-03": {
    name: "Tool failures",
    subline: "Explicit tool or command errors",
    themeTag: "Tools",
    meaning: "Explicit tool or command execution errors",
  },
  "TH-04": {
    name: "Errored tasks",
    subline: "Root tasks ending in model error",
    themeTag: "Models",
    meaning: "Root tasks ending in a model or provider error",
  },
  "TH-05": {
    name: "Cache cliffs",
    subline: "Sharp prompt-cache drop mid-session",
    themeTag: "Context",
    meaning: "Tasks hit by a sharp prompt-cache drop",
  },
  "TH-06": {
    name: "Delegated errors",
    subline: "Subagent tasks ending in an error",
    themeTag: "Models",
    meaning: "Delegated subagent tasks ending in an error",
  },
  "TH-07": {
    name: "Assistant corrections",
    subline: "User corrected agent on follow-up",
    themeTag: "Friction",
    meaning: "Follow-up prompts where the user corrected the agent",
  },
  "TH-09": {
    name: "Errored token share",
    subline: "Tokens burned on failed root tasks",
    themeTag: "Cost",
    meaning: "Share of tokens spent on tasks that ended in an error",
  },
  "TH-10": {
    name: "Gate bypasses",
    subline: "Used verification-skipping flags",
    themeTag: "Verification",
    meaning: "Tasks using verification-skipping flags",
  },
  "TH-11": {
    name: "Environment failures",
    subline: "Sandbox, permission, or host errors",
    themeTag: "Tools",
    meaning: "Tool calls failing due to sandbox, permission, or host errors",
  },
  "TH-12": {
    name: "Unclassified corrections",
    subline: "Corrections missing a reason label",
    themeTag: "Health",
    meaning: "Corrected tasks missing a classified correction reason",
  },
  "TH-13": {
    name: "Safety exposures & guardrails",
    subline: "Compromise secrets, sensitive access, policy blocks & bypasses",
    themeTag: "Safety",
    meaning:
      "Compromise-tier secret exposures, sensitive target touches, policy blocks, and quality-gate bypasses across tool calls",
  },
};

export function niceRateMax(values: number[], minCeiling: number): number {
  const maxVal = Math.max(0, ...values);
  return RATE_STEPS.find((step) => step >= minCeiling && step >= maxVal) ?? 100;
}

export function themeUrgencyRank(row: Row): number {
  const state = toTrendState(row["trend_state"]);
  const recent = maybe(row["recent_rate"]) ?? 0;
  if (state === "worsening_emerging") return 0;
  if (state === "episodic_spike") return 1;
  if (state === "persistent_flat" && recent > 0) return 2;
  if (state === "improving_partial") return 3;
  if (state === "improving_resolved") return 4;
  if (state === "persistent_flat") return 5;
  return 6;
}

export function sortThemeHealthRows(rows: Row[]): Row[] {
  return rows.toSorted((a, b) => {
    const rankDiff = themeUrgencyRank(a) - themeUrgencyRank(b);
    if (rankDiff !== 0) return rankDiff;
    return compareNullableNumber(
      maybe(a["recent_rate"]),
      maybe(b["recent_rate"]),
      "desc",
    );
  });
}

export const BUCKET_PRIORITY_ORDER: Record<TrendState, number> = {
  worsening_emerging: 0,
  episodic_spike: 1,
  persistent_flat: 2,
  improving_partial: 3,
  improving_resolved: 4,
  insufficient_history: 5,
};

export function sortEligibleBuckets(rows: Row[]): Row[] {
  return rows
    .filter(
      (row) => toTrendState(row["trend_state"]) !== "insufficient_history",
    )
    .toSorted((a, b) => {
      const stateDiff =
        BUCKET_PRIORITY_ORDER[toTrendState(a["trend_state"])] -
        BUCKET_PRIORITY_ORDER[toTrendState(b["trend_state"])];
      if (stateDiff !== 0) return stateDiff;
      return compareNullableNumber(
        maybe(a["recent_failure_rate"]),
        maybe(b["recent_failure_rate"]),
        "desc",
      );
    });
}

export function presentTrendStates(rows: Row[]): TrendState[] {
  const seen = new Set(rows.map((row) => toTrendState(row["trend_state"])));
  return TREND_KEY_ORDER.filter((state) => seen.has(state));
}

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function comparatorWindowText(
  filters: Filters,
  labels: ComparatorLabels,
): string {
  if (labels.mode === "active") return labels.comparison;
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(endMs)) return labels.comparison;
  const refMs = Math.floor((endMs - 1000) / DAY_MS) * DAY_MS;
  const todayUtc = new Date().toISOString().slice(0, 10);
  const recentEndFull = isoDay(refMs);
  const partialNote = recentEndFull === todayUtc ? ", today partial" : "";
  const recentStart = isoDay(refMs - (labels.recentDays - 1) * DAY_MS);
  const priorStart = isoDay(
    refMs - (labels.recentDays + labels.priorDays - 1) * DAY_MS,
  );
  const priorEnd = isoDay(refMs - labels.recentDays * DAY_MS).slice(5);
  return `Trailing ${labels.recentDays} UTC dates (${recentStart}..${recentEndFull.slice(5)}${partialNote}) vs. prior ${labels.priorDays} UTC dates (${priorStart}..${priorEnd})`;
}

export function chartRangeText(filters: Filters): string {
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "—";
  const startDay = isoDay(startMs);
  const endDay = isoDay(Math.max(startMs, endMs - 1000));
  const todayUtc = new Date().toISOString().slice(0, 10);
  const partialNote = endDay === todayUtc ? " (today partial)" : "";
  return `${startDay}..${endDay} UTC${partialNote}`;
}

export function formatDenValue(value: number | null, unit: string): string {
  if (value === null) return "—";
  return `${fmtCount(value)} ${unit}`;
}

export function formatThemeFraction(
  numerator: number | null,
  denominator: number | null,
  unit: string,
): string {
  if (numerator === null || denominator === null) return "—";
  return `${fmtCount(numerator)} / ${fmtCount(denominator)} ${unit}`;
}

export function shortPocketUnit(unit: string): string {
  if (unit === "labelled prompts") return "prompts";
  if (unit === "explicit calls") return "calls";
  if (unit === "tool calls") return "calls";
  if (unit === "delegated tasks") return "deleg. tasks";
  if (unit === "corrected tasks") return "corr. tasks";
  return unit;
}

export function cliPromptForTheme(themeId: string, pocket?: Row): string {
  const worst = String(pocket?.["worst_bucket"] ?? "").trim();
  const base = `agent-introspection diagnose themes --theme ${themeId}`;
  return worst ? `${base} --bucket ${worst}` : base;
}

export type SparkPointData = {
  day: string;
  rate: number;
  den: number;
  recent: boolean;
};

const toSparkPoint = (
  dayRaw: unknown,
  rateRaw: unknown,
  denRaw: unknown,
  recentRaw: unknown,
): SparkPointData | null => {
  const day = String(dayRaw ?? "");
  const rate = maybe(rateRaw);
  if (!day || rate === null) return null;
  return {
    day,
    rate,
    den: Number(denRaw ?? 0),
    recent: Number(recentRaw ?? 0) === 1,
  };
};

export function extractSparkPoints(row: Row): SparkPointData[] {
  const days = row["spark_days"];
  const rates = row["spark_rates"];
  if (!Array.isArray(days) || !Array.isArray(rates)) return [];
  const dens = Array.isArray(row["spark_dens"]) ? row["spark_dens"] : [];
  const recents = Array.isArray(row["spark_recent"]) ? row["spark_recent"] : [];
  return days
    .map((d, idx) => toSparkPoint(d, rates[idx], dens[idx], recents[idx]))
    .filter((pt): pt is SparkPointData => pt !== null);
}

export function buildDailyRateRows(daily: Row[]): Row[] {
  return daily.map((row) => {
    const rawExplicit = row["explicit_outcome_calls"];
    const explicitCalls = rawExplicit == null ? null : Number(rawExplicit);
    const totalCalls = Number(row["tool_calls"] ?? 0);
    const hasAssistantRate = row["assistant_correction_rate"] !== undefined;
    const assistantDen = Number(
      row["assistant_correction_den"] ?? row["corrected_next_den"] ?? 0,
    );
    return {
      ...row,
      failure_rate_n: explicitCalls ?? totalCalls,
      verify_rate_n: Number(row["edited_source_tasks"] ?? 0),
      assistant_correction_rate: hasAssistantRate
        ? row["assistant_correction_rate"]
        : row["correction_rate"],
      assistant_correction_rate_n: assistantDen,
      correction_rate_n: Number(row["corrected_next_den"] ?? 0),
    };
  });
}

export function expectedDayCount(filters: Filters): number {
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return 0;
  }
  const firstDay = Math.floor(startMs / DAY_MS);
  const lastDay = Math.floor((endMs - 1000) / DAY_MS);
  return Math.max(0, lastDay - firstDay + 1);
}

export function hasDailyLowSample(rows: Row[], minRateN: number): boolean {
  const checks: readonly [string, string][] = [
    ["failure_rate", "failure_rate_n"],
    ["verify_rate", "verify_rate_n"],
    ["assistant_correction_rate", "assistant_correction_rate_n"],
  ];
  return rows.some((row) =>
    checks.some(([valKey, nKey]) => {
      const val = maybe(row[valKey]);
      const n = maybe(row[nKey]);
      return val !== null && n !== null && n > 0 && n < minRateN;
    }),
  );
}

export function hasDailySeriesGap(rows: Row[], expectedDays: number): boolean {
  if (rows.length === 0) return false;
  if (expectedDays > rows.length) return true;
  const keys = [
    "failure_rate",
    "verify_rate",
    "assistant_correction_rate",
  ] as const;
  return keys.some((key) => rows.some((row) => maybe(row[key]) === null));
}

export function hasDailyIdleSlot(rows: Row[], expectedDays: number): boolean {
  if (rows.length === 0) return false;
  if (expectedDays > rows.length) return true;
  return rows.some(
    (row) =>
      Number(row["tasks"] ?? 0) <= 0 && Number(row["total_tokens"] ?? 0) <= 0,
  );
}

export function hasDailyOffscale(
  rows: Row[],
  tracks: readonly { key: string; max: number }[],
): boolean {
  return rows.some((row) =>
    tracks.some(({ key, max }) => {
      const val = maybe(row[key]);
      return val !== null && val > max;
    }),
  );
}

export function friendlyOverviewError(messages: readonly string[]): string {
  const joined = messages.join(" ").toLowerCase();
  if (
    joined.includes("memory limit") ||
    joined.includes("code: 241") ||
    joined.includes("overcommit")
  ) {
    return "The query exceeded memory limits for this scope. Try a shorter range or broader filter and retry.";
  }
  if (joined.includes("timed out") || joined.includes("timeout")) {
    return "The query timed out for this range. Try a shorter range or retry.";
  }
  return "This summary could not be loaded right now. Try a shorter range or retry.";
}

export function comparatorCalendarWindow(
  filters: Filters,
  labels: ComparatorLabels,
): { startMs: number; splitMs: number; endMs: number } | undefined {
  if (labels.mode === "active") return undefined;
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(endMs)) return undefined;
  const refDayMs = Math.floor((endMs - 1000) / DAY_MS) * DAY_MS;
  const totalDays = labels.recentDays + labels.priorDays;
  return {
    startMs: refDayMs - (totalDays - 1) * DAY_MS,
    splitMs: refDayMs - (labels.recentDays - 0.5) * DAY_MS,
    endMs: refDayMs,
  };
}
