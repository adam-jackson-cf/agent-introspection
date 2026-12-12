import type { Filters, Row, TrendState, WindowMode } from "../../contracts";
import {
  bucketClassLabel,
  fmtCount,
  fmtPct,
  fmtPp,
  fmtSeconds,
  fmtTokens,
  maybe,
  num,
  serviceTierLabel,
  windowBaselineLabels,
} from "../../format";

export type CostTab = "daily" | "breakdown" | "tail";
export type SortDir = "asc" | "desc";
export type TailTriggerFilter = "all" | "both" | "tokens" | "duration";

export const COST_TABS: readonly CostTab[] = ["daily", "breakdown", "tail"];

export const DAY_MS = 86_400_000;

export const COMPACT_STATE_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

export const BUCKET_SWATCHES = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
] as const;

export const CLASS_SWATCHES = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
] as const;

export const TIER_SWATCHES: Record<string, string> = {
  standard: "var(--color-cat-1)",
  priority: "var(--color-cat-4)",
  flex: "var(--color-cat-5)",
  fast: "var(--color-cat-3)",
  batch: "var(--color-cat-7)",
};

export type NeutralShift = {
  kind: "rising" | "falling" | "stable" | "low_history";
  label: string;
  tip: string;
};

export function classifySubagentShift(
  recent: number | null,
  prior: number | null,
  windowMode?: WindowMode | string,
): NeutralShift {
  const baseline = windowBaselineLabels(windowMode);
  if (recent === null || prior === null) {
    return {
      kind: "low_history",
      label: "Low history",
      tip: baseline.isActive
        ? "Not enough prior 42-active-day token history to compare subagent share."
        : "Not enough prior 42-day token history to compare subagent share.",
    };
  }
  const diff = recent - prior;
  const sign = diff > 0 ? "+" : "";
  const tip = `Subagent delegation share: ${fmtPct(recent)} ${baseline.recentShort.toLowerCase()} vs ${fmtPct(prior)} ${baseline.priorShort.toLowerCase()} (${sign}${fmtPp(diff)}). Neutral workload mix.`;
  if (Math.abs(diff) < 2.0) {
    return { kind: "stable", label: "Stable", tip };
  }
  return diff > 0
    ? { kind: "rising", label: "Rising", tip }
    : { kind: "falling", label: "Falling", tip };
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

export function fmtRateAxis(value: number | null): string {
  if (value === null) return "—";
  const digits = (value > 0 && value < 10) || !Number.isInteger(value) ? 1 : 0;
  return fmtPct(value, digits);
}

export function fmtSignedPp(diff: number): string {
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${sign}${Math.abs(diff).toFixed(1)} pp`;
}

export function priorDeltaText(
  recent: number | null,
  prior: number | null,
): string {
  if (prior === null) return "No prior baseline";
  if (recent === null) return fmtPct(prior);
  const diff = Number(recent.toFixed(1)) - Number(prior.toFixed(1));
  return `${fmtPct(prior)} (${fmtSignedPp(diff)})`;
}

export function trendWindowText(
  recent: number | null,
  prior: number | null,
): string {
  if (recent === null && prior === null) return "No prior baseline";
  if (prior === null) return `${fmtPct(recent)} (no prior)`;
  if (recent === null) return `— vs ${fmtPct(prior)}`;
  return `${fmtPct(recent)} vs ${fmtPct(prior)}`;
}

export function niceRateCeiling(values: number[], minCeiling: number): number {
  const peak = Math.max(0, ...values);
  const target = Math.max(minCeiling, peak * 1.15);
  const steps = [5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100];
  return steps.find((step) => step >= target) ?? 100;
}

export function niceTokenCeiling(maxValue: number): number {
  if (maxValue <= 0) return 100_000;
  const padded = maxValue * 1.12;
  const power = 10 ** Math.floor(Math.log10(padded));
  const step = [1, 2, 2.5, 5, 10].find((c) => c * power >= padded) ?? 10;
  return step * power;
}

export function nextSortState<K extends string>(
  current: { key: K; dir: SortDir },
  clicked: K,
  defaultDir: SortDir = "desc",
): { key: K; dir: SortDir } {
  if (current.key !== clicked) return { key: clicked, dir: defaultDir };
  return { key: clicked, dir: current.dir === "desc" ? "asc" : "desc" };
}

export function sortGlyph(active: boolean, dir: SortDir): string {
  if (!active) return "↕";
  return dir === "asc" ? "▲" : "▼";
}

export function ariaSortFor(
  active: boolean,
  dir: SortDir,
): "ascending" | "descending" | "none" {
  if (!active) return "none";
  return dir === "asc" ? "ascending" : "descending";
}

export function buildCostDailyRows(daily: Row[]): Row[] {
  return daily.map((row) => {
    const total = Math.max(0, num(row["total_tokens"]));
    const sub = Math.min(total, Math.max(0, num(row["subagent_tokens"])));
    const root =
      maybe(row["root_tokens"]) !== null
        ? Math.max(0, num(row["root_tokens"]))
        : Math.max(0, total - sub);
    const tasks = num(row["tasks"]);
    return {
      ...row,
      root_tokens: root,
      subagent_tokens: sub,
      subagent_token_share_n: tasks,
      errored_token_share_n: tasks,
    };
  });
}

export function formatRangeScope(daily: Row[], filters: Filters): string {
  if (daily.length > 0) {
    const first = String(daily[0]?.["day"] ?? "");
    const last = String(daily[daily.length - 1]?.["day"] ?? "");
    if (first && last) {
      return `${fmtShortIsoDay(first)}–${fmtShortIsoDay(last)} UTC (${daily.length}d)`;
    }
  }
  const start = filters.start.slice(0, 10);
  const end = filters.end.slice(0, 10);
  return `${start}..${end} UTC`;
}

export type BucketSpendItem = {
  key: string;
  bucket: string;
  bucketClass: string;
  bucketClassLabel: string;
  color: string;
  sliceKey: string;
  tasks: number;
  cleanTasks: number;
  activeDays: number;
  totalTokens: number;
  rootTokens: number;
  subagentTokens: number;
  erroredTokens: number;
  sharePct: number;
  subagentShare: number | null;
  tokensPerTask: number | null;
  tokensPerClean: number | null;
  lowCleanSample: boolean;
  totalRows: number;
};

export function buildBucketItems(
  rows: Row[],
  minRateN: number,
): BucketSpendItem[] {
  const sorted = rows.toSorted(
    (a, b) => num(b["total_tokens"]) - num(a["total_tokens"]),
  );
  const maxDirect = BUCKET_SWATCHES.length;
  const collapseTail = sorted.length > maxDirect + 1;
  return sorted.map((row, idx) => {
    const bucket = String(row["project_bucket"] ?? "").trim() || "Unknown";
    const total = Math.max(0, num(row["total_tokens"]));
    const sub = Math.min(total, Math.max(0, num(row["subagent_tokens"])));
    const errored = Math.max(0, num(row["errored_tokens"]));
    const cleanTasks = num(
      row["structural_clean_tasks"] ?? row["clean_interactive_tasks"],
    );
    const isOther = collapseTail && idx >= maxDirect;
    const color = isOther
      ? "var(--color-axis)"
      : BUCKET_SWATCHES[idx % BUCKET_SWATCHES.length]!;
    return {
      key: `${bucket}-${idx}`,
      bucket,
      bucketClass: String(row["bucket_class"] ?? ""),
      bucketClassLabel: bucketClassLabel(row["bucket_class"]),
      color,
      sliceKey: isOther ? "__other__" : bucket,
      tasks: num(row["tasks"]),
      cleanTasks,
      activeDays: num(row["active_days"]),
      totalTokens: total,
      rootTokens: Math.max(0, total - sub),
      subagentTokens: sub,
      erroredTokens: errored,
      sharePct: num(row["share_of_total_rate"]),
      subagentShare: maybe(row["subagent_token_share"]),
      tokensPerTask: maybe(row["tokens_per_task"]),
      tokensPerClean: maybe(row["tokens_per_clean_task"]),
      lowCleanSample: cleanTasks > 0 && cleanTasks < minRateN,
      totalRows: num(row["total_rows"] ?? sorted.length),
    };
  });
}

export type BucketDonutSlice = {
  key: string;
  label: string;
  color: string;
  tokens: number;
  sharePct: number;
  tasks: number;
  projectCount: number;
};

export function buildBucketDonutSlices(
  items: BucketSpendItem[],
): BucketDonutSlice[] {
  const totalServerRows = items[0]?.totalRows ?? items.length;
  const isCapped = totalServerRows > items.length;
  const direct = items.filter((item) => item.sliceKey !== "__other__");
  const tail = items.filter((item) => item.sliceKey === "__other__");
  const slices: BucketDonutSlice[] = direct
    .filter((item) => item.totalTokens > 0)
    .map((item) => ({
      key: item.sliceKey,
      label: item.bucket,
      color: item.color,
      tokens: item.totalTokens,
      sharePct: item.sharePct,
      tasks: item.tasks,
      projectCount: 1,
    }));
  if (tail.length > 0) {
    const tokens = tail.reduce((s, item) => s + item.totalTokens, 0);
    const sharePct = tail.reduce((s, item) => s + item.sharePct, 0);
    const tasks = tail.reduce((s, item) => s + item.tasks, 0);
    if (tokens > 0) {
      slices.push({
        key: "__other__",
        label: isCapped
          ? `Other (${tail.length} of top ${items.length})`
          : `Other (${tail.length} projects)`,
        color: "var(--color-axis)",
        tokens,
        sharePct,
        tasks,
        projectCount: tail.length,
      });
    }
  }
  return slices;
}

export function resolveBucketCapInfo(
  items: BucketSpendItem[],
  scopeTotalTokens: number | null,
): {
  isCapped: boolean;
  loadedCount: number;
  totalServerRows: number;
  loadedTokens: number;
  loadedSharePct: number;
} {
  const loadedCount = items.length;
  const totalServerRows = items[0]?.totalRows ?? loadedCount;
  const loadedTokens = items.reduce((s, item) => s + item.totalTokens, 0);
  const sumSharePct = items.reduce((s, item) => s + item.sharePct, 0);
  const tokensExceeded =
    loadedCount >= 30 &&
    scopeTotalTokens !== null &&
    scopeTotalTokens > loadedTokens * 1.001;
  const isCapped = totalServerRows > loadedCount || tokensExceeded;
  const computedShare =
    scopeTotalTokens !== null && scopeTotalTokens > 0
      ? Math.min(100, (loadedTokens / scopeTotalTokens) * 100)
      : Math.min(100, sumSharePct);
  return {
    isCapped,
    loadedCount,
    totalServerRows: Math.max(totalServerRows, loadedCount),
    loadedTokens,
    loadedSharePct: isCapped ? computedShare : 100,
  };
}

export type BucketPocketPair = {
  high: {
    bucket: string;
    value: number;
    tasks: number;
    tiedCount: number;
  } | null;
  low: {
    bucket: string;
    value: number;
    tasks: number;
    tiedCount: number;
  } | null;
};

export function findSubagentPockets(
  items: BucketSpendItem[],
  minRateN: number,
): BucketPocketPair {
  const eligible = items.filter(
    (item) => item.tasks >= minRateN && item.subagentShare !== null,
  );
  if (eligible.length < 2) return { high: null, low: null };
  const byHigh = eligible.toSorted(
    (a, b) =>
      (b.subagentShare ?? 0) - (a.subagentShare ?? 0) ||
      b.totalTokens - a.totalTokens,
  );
  const byLow = eligible.toSorted(
    (a, b) =>
      (a.subagentShare ?? 0) - (b.subagentShare ?? 0) ||
      b.totalTokens - a.totalTokens,
  );
  const top = byHigh[0]!;
  const bottom = byLow[0]!;
  const topVal = top.subagentShare ?? 0;
  const lowVal = bottom.subagentShare ?? 0;
  if (topVal <= 0) return { high: null, low: null };
  const highTied = eligible.filter(
    (e) => Math.abs((e.subagentShare ?? 0) - topVal) < 0.05,
  ).length;
  const lowTied = eligible.filter(
    (e) => Math.abs((e.subagentShare ?? 0) - lowVal) < 0.05,
  ).length;
  if (topVal <= lowVal) {
    return {
      high: {
        bucket: top.bucket,
        value: topVal,
        tasks: top.tasks,
        tiedCount: highTied,
      },
      low: null,
    };
  }
  return {
    high: {
      bucket: top.bucket,
      value: topVal,
      tasks: top.tasks,
      tiedCount: highTied,
    },
    low: {
      bucket: bottom.bucket,
      value: lowVal,
      tasks: bottom.tasks,
      tiedCount: lowTied,
    },
  };
}

export function findCleanEfficiencyPockets(
  items: BucketSpendItem[],
  minRateN: number,
): BucketPocketPair {
  const eligible = items.filter(
    (item) => item.cleanTasks >= minRateN && item.tokensPerClean !== null,
  );
  if (eligible.length < 2) return { high: null, low: null };
  const ranked = eligible.toSorted(
    (a, b) =>
      (a.tokensPerClean ?? 0) - (b.tokensPerClean ?? 0) ||
      b.cleanTasks - a.cleanTasks,
  );
  const low = ranked[0]!;
  const high = ranked[ranked.length - 1]!;
  if (low.bucket === high.bucket) return { high: null, low: null };
  return {
    low: {
      bucket: low.bucket,
      value: low.tokensPerClean ?? 0,
      tasks: low.cleanTasks,
      tiedCount: 1,
    },
    high: {
      bucket: high.bucket,
      value: high.tokensPerClean ?? 0,
      tasks: high.cleanTasks,
      tiedCount: 1,
    },
  };
}

export type ClassSpendItem = {
  key: string;
  rawClass: string;
  label: string;
  color: string;
  buckets: number;
  tasks: number;
  totalTokens: number;
  rootTokens: number;
  subagentTokens: number;
  erroredTokens: number;
  sharePct: number;
  subagentShare: number | null;
  tokensPerTask: number | null;
};

export function buildClassItems(rows: Row[]): ClassSpendItem[] {
  return rows.map((row, idx) => {
    const total = Math.max(0, num(row["total_tokens"]));
    const sub = Math.min(total, Math.max(0, num(row["subagent_tokens"])));
    const tasks = num(row["tasks"]);
    const rawClass = String(row["bucket_class"] ?? "");
    return {
      key: `${rawClass}-${idx}`,
      rawClass,
      label: bucketClassLabel(rawClass),
      color: CLASS_SWATCHES[idx % CLASS_SWATCHES.length]!,
      buckets: num(row["buckets"]),
      tasks,
      totalTokens: total,
      rootTokens: Math.max(0, total - sub),
      subagentTokens: sub,
      erroredTokens: Math.max(0, num(row["errored_tokens"])),
      sharePct: num(row["share_of_total_rate"]),
      subagentShare: maybe(row["subagent_token_share"]),
      tokensPerTask:
        maybe(row["tokens_per_task"]) ?? (tasks > 0 ? total / tasks : null),
    };
  });
}

export type TierSpendItem = {
  key: string;
  rawTier: string;
  label: string;
  color: string;
  tasks: number;
  totalTokens: number;
  sharePct: number;
  inputTokens: number;
  outputTokens: number;
  cachedInput: number;
  cacheHitRate: number | null;
  writes5m: number | null;
  writes1h: number | null;
};

export function buildTierItems(rows: Row[]): TierSpendItem[] {
  return rows.map((row, idx) => {
    const rawTier = String(row["service_tier"] ?? "standard").toLowerCase();
    const w5 = num(row["cache_creation_5m_tokens"]);
    const w1 = num(row["cache_creation_1h_tokens"]);
    const ttlUnreported = w5 === 0 && w1 === 0;
    return {
      key: `${rawTier}-${idx}`,
      rawTier,
      label: serviceTierLabel(rawTier),
      color:
        TIER_SWATCHES[rawTier] ?? CLASS_SWATCHES[idx % CLASS_SWATCHES.length]!,
      tasks: num(row["tasks"]),
      totalTokens: Math.max(0, num(row["total_tokens"])),
      sharePct: num(row["share_of_total_rate"]),
      inputTokens: Math.max(0, num(row["input_tokens"])),
      outputTokens: Math.max(0, num(row["output_tokens"])),
      cachedInput: Math.max(0, num(row["cached_input"])),
      cacheHitRate: maybe(row["cache_hit_rate"]),
      writes5m: ttlUnreported ? null : w5,
      writes1h: ttlUnreported ? null : w1,
    };
  });
}

export function rangeExceedsHorizon(
  filters: Filters,
  horizonDays: number,
): boolean {
  if (filters.range !== undefined) return filters.range > horizonDays;
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  return (
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    endMs - startMs > horizonDays * DAY_MS
  );
}

export function formatTailThresholds(tail: Row): {
  thresholdText: string;
  tokenLabel: string;
  durationLabel: string;
} {
  const tokens = maybe(tail["token_threshold"]);
  const duration = maybe(tail["duration_threshold_seconds"]);
  const tokenLabel =
    tokens === null ? "token threshold" : `${fmtTokens(tokens)} tokens`;
  const durationLabel =
    duration === null
      ? "duration threshold"
      : duration % 60 === 0
        ? `${duration / 60} min`
        : fmtSeconds(duration);
  return {
    tokenLabel,
    durationLabel,
    thresholdText: `At least ${tokenLabel} or ${durationLabel} duration`,
  };
}

function resolveTailSessionsText(args: {
  tail: Row;
  tailFailed: boolean;
  tailUnavailable: boolean;
  tailPartial: boolean;
  coveredStart: string;
}): string {
  if (args.tailFailed) return "Unavailable (session count query failed)";
  if (args.tailUnavailable) {
    return "Unavailable: selected range ends before the snapshot horizon";
  }
  const suffix =
    args.tailPartial && args.coveredStart
      ? ` (covers ${args.coveredStart} onward only)`
      : "";
  return `${fmtCount(num(args.tail["tail_sessions"]))} of ${fmtCount(num(args.tail["sessions"]))} sessions${suffix}`;
}

export function describeTailSummary(args: {
  tail: Row;
  tailFailed: boolean;
  thresholds: ReturnType<typeof formatTailThresholds>;
  snapshotBounded: boolean;
  horizonDays: number;
}) {
  const { tail, tailFailed, thresholds, snapshotBounded, horizonDays } = args;
  const tailUnavailable = num(tail["tail_unavailable"]) === 1;
  const tailPartial = num(tail["tail_partial"]) === 1;
  const coveredStart = String(tail["covered_start"] ?? "").slice(0, 10);
  const tailSessionsValue = resolveTailSessionsText({
    tail,
    tailFailed,
    tailUnavailable,
    tailPartial,
    coveredStart,
  });
  const shareScope =
    tailPartial || snapshotBounded
      ? `of snapshot-covered tokens (last ${horizonDays}d)`
      : "of selected tokens";
  const tailSharePct = maybe(tail["tail_token_share_rate"]);
  const tailShareValue =
    tailFailed || tailUnavailable
      ? "—"
      : `${fmtPct(tailSharePct)} ${shareScope}`;
  const tailEmpty = tailUnavailable
    ? "Tail sessions unavailable: selected range ends before the snapshot horizon."
    : `No long-tail sessions (${thresholds.thresholdText.toLowerCase()}) in the selected range.`;
  return {
    tailUnavailable,
    tailPartial,
    coveredStart,
    shareScope,
    tailSharePct,
    tailSessionsValue,
    tailShareValue,
    tailEmpty,
  };
}

export type TailSessionItem = {
  key: string;
  harness: string;
  sessionId: string;
  projectBucket: string;
  bucketClassLabel: string;
  model: string;
  tasks: number;
  durationSeconds: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheHitRate: number | null;
  isTokenTail: boolean;
  isDurationTail: boolean;
  trigger: "both" | "tokens" | "duration";
  triggerLabel: string;
  started: string;
  totalRows: number;
};

function resolveTailTrigger(
  isTokenTail: boolean,
  isDurationTail: boolean,
): { trigger: TailSessionItem["trigger"]; triggerLabel: string } {
  if (isTokenTail && isDurationTail) {
    return { trigger: "both", triggerLabel: "Tokens + time" };
  }
  if (isDurationTail) {
    return { trigger: "duration", triggerLabel: "Duration" };
  }
  return { trigger: "tokens", triggerLabel: "Tokens" };
}

function toTailSessionItem(
  row: Row,
  idx: number,
  fallbackTotal: number,
): TailSessionItem {
  const isTokenTail = num(row["is_token_tail"]) === 1;
  const isDurationTail = num(row["is_duration_tail"]) === 1;
  const { trigger, triggerLabel } = resolveTailTrigger(
    isTokenTail,
    isDurationTail,
  );
  const sessionId = String(row["session_id"] ?? "");
  return {
    key: `${sessionId || idx}-${idx}`,
    harness: String(row["harness"] ?? ""),
    sessionId,
    projectBucket: String(row["project_bucket"] ?? ""),
    bucketClassLabel: bucketClassLabel(row["bucket_class"]),
    model: String(row["model"] ?? ""),
    tasks: num(row["tasks"]),
    durationSeconds: num(row["duration_seconds"]),
    totalTokens: num(row["total_tokens"]),
    inputTokens: num(row["input_tokens"]),
    outputTokens: num(row["output_tokens"]),
    cacheHitRate: maybe(row["cache_hit_rate"]),
    isTokenTail,
    isDurationTail,
    trigger,
    triggerLabel,
    started: String(row["started"] ?? ""),
    totalRows: num(row["total_rows"] ?? fallbackTotal),
  };
}

export function buildTailSessionItems(rows: Row[]): TailSessionItem[] {
  return rows.map((row, idx) => toTailSessionItem(row, idx, rows.length));
}

export function rankSearchMatch(
  query: string,
  primary: string,
  secondary: readonly string[] = [],
): number {
  const needle = query.trim().toLowerCase();
  if (!needle) return 1;
  const head = primary.toLowerCase();
  if (head === needle) return 4;
  if (head.startsWith(needle)) return 3;
  if (head.includes(needle)) return 2;
  if (secondary.some((field) => field.toLowerCase().includes(needle))) return 1;
  return 0;
}
