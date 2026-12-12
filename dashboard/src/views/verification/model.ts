import { idleBridges } from "../../charts";
import type {
  Filters,
  Harness,
  Row,
  TrendState,
  WindowMode,
} from "../../contracts";
import { toTrendState, VERIFY_DEPTHS } from "../../contracts";
import type { ComparatorLabels } from "../../components";
import { displayHarnessLabel } from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtPp,
  maybe,
  num,
  verifyDepthLabel,
  windowBaselineLabels,
} from "../../format";

const DAY_MS = 86_400_000;
const RATE_STEPS = [5, 10, 20, 30, 50, 75, 100] as const;

export type VerificationTab = "daily" | "depth" | "guardrails";

export const VERIFICATION_TABS: readonly VerificationTab[] = [
  "daily",
  "depth",
  "guardrails",
];

let rememberedVerificationTab: VerificationTab = "daily";

export function readInitialVerificationTab(
  override?: VerificationTab,
): VerificationTab {
  if (override) return override;
  if (typeof window === "undefined") return "daily";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "daily" || raw === "depth" || raw === "guardrails") {
    rememberedVerificationTab = raw;
    return raw;
  }
  return rememberedVerificationTab;
}

export function syncVerificationTabUrl(tab: VerificationTab): void {
  rememberedVerificationTab = tab;
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "daily") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export const COMPACT_STATE_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

export function niceRateMax(values: number[], minCeiling: number): number {
  const maxVal = Math.max(0, ...values);
  return RATE_STEPS.find((step) => step >= minCeiling && step >= maxVal) ?? 100;
}

export const fmtRateAxis = (value: number | null): string =>
  fmtPct(
    value,
    value !== null && ((value > 0 && value < 10) || !Number.isInteger(value))
      ? 1
      : 0,
  );

export const fmtShortIsoDay = (iso: string): string => {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
};

export const round1 = (value: number): number => Math.round(value * 10) / 10;

export function displayedDiffPp(recent: number, prior: number): number {
  return round1(round1(recent) - round1(prior));
}

export function priorDeltaText(
  recent: number | null,
  prior: number | null,
): string {
  if (recent === null || prior === null) return fmtPct(prior);
  const diff = displayedDiffPp(recent, prior);
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${fmtPct(prior)} (${sign}${Math.abs(diff).toFixed(1)} pp)`;
}

export function fmtSignedPp(diff: number): string {
  const rounded = round1(diff);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "−" : "";
  return `${sign}${fmtPp(Math.abs(rounded))}`;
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

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function shortRangeLabel(filters: Filters): string {
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "—";
  const s = isoDay(startMs).slice(5);
  const e = isoDay(Math.max(startMs, endMs - 1000)).slice(5);
  return `${s}..${e} UTC`;
}

export function comparatorWindowDetail(
  filters: Filters,
  labels: ComparatorLabels,
): string {
  if (labels.mode === "active") return labels.comparison;
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(endMs)) return labels.comparison;
  const refMs = Math.floor((endMs - 1000) / DAY_MS) * DAY_MS;
  const recentStart = isoDay(refMs - (labels.recentDays - 1) * DAY_MS);
  const recentEnd = isoDay(refMs).slice(5);
  const priorStart = isoDay(
    refMs - (labels.recentDays + labels.priorDays - 1) * DAY_MS,
  );
  const priorEnd = isoDay(refMs - labels.recentDays * DAY_MS).slice(5);
  return `Trailing ${labels.recentDays}d (${recentStart}..${recentEnd}) vs. prior ${labels.priorDays}d (${priorStart}..${priorEnd})`;
}

export type HarnessPocket = {
  harness: Harness;
  label: string;
  rate: number;
  numerator: number;
  denominator: number;
};

export type HarnessPocketPair = {
  best: HarnessPocket | null;
  worst: HarnessPocket | null;
  qualifying: number;
};

export function pickHarnessPockets(opts: {
  kpiRows: Row[];
  rateKey: string;
  numKey: string;
  denKey: string;
  minDen: number;
  higherIsBetter: boolean;
}): HarnessPocketPair {
  const entries: HarnessPocket[] = [];
  for (const row of opts.kpiRows) {
    const rawHarness = String(row["harness"] ?? "");
    if (!rawHarness) continue;
    const den = num(row[opts.denKey]);
    const rate = maybe(row[opts.rateKey]);
    if (den < opts.minDen || rate === null) continue;
    entries.push({
      harness: rawHarness as Harness,
      label: displayHarnessLabel(rawHarness as Harness),
      rate,
      numerator: num(row[opts.numKey]),
      denominator: den,
    });
  }
  if (entries.length === 0) return { best: null, worst: null, qualifying: 0 };
  const sorted = entries.toSorted((a, b) => {
    const diff = opts.higherIsBetter ? b.rate - a.rate : a.rate - b.rate;
    if (Math.abs(diff) > 0.05) return diff;
    return b.denominator - a.denominator;
  });
  const best = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const hasSpread =
    sorted.length >= 2 && Math.abs(best.rate - last.rate) > 0.05;
  return {
    best,
    worst: hasSpread ? last : null,
    qualifying: sorted.length,
  };
}

export type SimpleShiftBadge = {
  tone: "positive" | "negative" | "stable" | "info";
  label: string;
  tip: string;
};

export function classifySecondaryShift(opts: {
  recent: number | null;
  prior: number | null;
  higherIsBetter: boolean;
  metricName: string;
  windowMode?: WindowMode | string | undefined;
}): SimpleShiftBadge {
  const dirText = opts.higherIsBetter
    ? "Higher is better ↑."
    : "Lower is better ↓.";
  const wl = windowBaselineLabels(opts.windowMode);
  if (opts.prior === null) {
    const baselineDesc = wl.isActive
      ? "prior 42-active-day baseline"
      : "prior 42-day baseline";
    return {
      tone: "stable",
      label: "No prior",
      tip: `${opts.metricName}: ${dirText} No ${baselineDesc} available.`,
    };
  }
  if (opts.recent === null) {
    return {
      tone: "stable",
      label: "No recent",
      tip: `${opts.metricName}: ${dirText} No observations in ${wl.recentShort.toLowerCase()} (${wl.priorShort} baseline: ${fmtPct(opts.prior)}).`,
    };
  }
  const diff = displayedDiffPp(opts.recent, opts.prior);
  const tip = `${wl.recentShort} (${fmtPct(opts.recent)}) vs. ${wl.priorShort.toLowerCase()} (${fmtPct(opts.prior)}, ${fmtSignedPp(diff)}). ${dirText}`;
  if (Math.abs(diff) < 2.0) {
    return { tone: "stable", label: "Stable", tip };
  }
  const improved = opts.higherIsBetter ? diff > 0 : diff < 0;
  return improved
    ? { tone: "positive", label: "Improving", tip }
    : { tone: "negative", label: "Worsening", tip };
}

export type TierMeta = {
  depth: string;
  label: string;
  color: string;
  desc: string;
};

export const VERIFY_TIER_META: Record<string, Omit<TierMeta, "depth">> = {
  V_GREEN_FULL_GATE: {
    label: verifyDepthLabel("V_GREEN_FULL_GATE"),
    color: "var(--color-cat-1)",
    desc: "Full test, lint, and type-check quality gate passed after the final source edit.",
  },
  V_GREEN_UNIT: {
    label: verifyDepthLabel("V_GREEN_UNIT"),
    color: "var(--color-cat-2)",
    desc: "Unit or integration tests passed after the final source edit.",
  },
  V_GREEN_TYPECHECK: {
    label: verifyDepthLabel("V_GREEN_TYPECHECK"),
    color: "var(--color-cat-5)",
    desc: "Static type check or compiler build passed after the final source edit.",
  },
  V_LINT_ONLY: {
    label: verifyDepthLabel("V_LINT_ONLY"),
    color: "var(--color-cat-7)",
    desc: "Only lint or formatting checks ran after the final edit (no test or type-check run).",
  },
  V_CI_REMOTE: {
    label: verifyDepthLabel("V_CI_REMOTE"),
    color: "var(--color-cat-8)",
    desc: "Verification relied on remote CI checks rather than local test execution.",
  },
  V_STALE: {
    label: verifyDepthLabel("V_STALE"),
    color: "var(--color-cat-4)",
    desc: "Checks passed earlier, but source files were edited again afterward without re-running.",
  },
  V_RED: {
    label: verifyDepthLabel("V_RED"),
    color: "var(--color-cat-6)",
    desc: "Final verification command failed and was not re-run to green before finishing.",
  },
  V_NONE: {
    label: verifyDepthLabel("V_NONE"),
    color: "var(--color-axis)",
    desc: "Source code was edited with no recorded verification command in the task.",
  },
};

export type DepthTierRow = {
  depth: string;
  label: string;
  color: string;
  desc: string;
  tasks: number;
  sharePct: number;
  correctedRate: number | null;
  correctedN: number;
  correctedDen: number;
  abandonedRed: number;
};

export function buildDepthTierRows(rows: Row[]): {
  tiers: DepthTierRow[];
  totalEdited: number;
} {
  const byDepth = new Map(
    rows.map((row) => [String(row["verify_depth"] ?? ""), row]),
  );
  const totalEdited = rows.reduce(
    (sum, row) => sum + num(row["edited_source_tasks"]),
    0,
  );
  const tiers: DepthTierRow[] = VERIFY_DEPTHS.map((depth) => {
    const row = byDepth.get(depth);
    const meta = VERIFY_TIER_META[depth] ?? {
      label: verifyDepthLabel(depth),
      color: "var(--color-muted)",
      desc: "Verification tier reached after the final source edit.",
    };
    const tasks = row ? num(row["edited_source_tasks"]) : 0;
    const sharePct =
      row && maybe(row["share_rate"]) !== null
        ? maybe(row["share_rate"])!
        : totalEdited > 0
          ? (tasks / totalEdited) * 100
          : 0;
    return {
      depth,
      ...meta,
      tasks,
      sharePct,
      correctedRate: row ? maybe(row["corrected_rate"]) : null,
      correctedN: row ? num(row["corrected_n"]) : 0,
      correctedDen: row ? num(row["corrected_den"]) : 0,
      abandonedRed: row ? num(row["abandoned_red_verify"]) : 0,
    };
  });
  return { tiers, totalEdited };
}

export type DailyRateStat = {
  avg: number;
  peakVal: number;
  peakDay: string;
};

export function computeDailyRateStat(
  rows: Row[],
  valKey: string,
  nKey: string,
): DailyRateStat | null {
  let weightedSum = 0;
  let totalN = 0;
  let peakVal = -1;
  let peakDay = "";
  for (const row of rows) {
    const val = maybe(row[valKey]);
    if (val === null) continue;
    const weight = Math.max(1, num(row[nKey]));
    weightedSum += val * weight;
    totalN += weight;
    if (val > peakVal) {
      peakVal = val;
      peakDay = String(row["day"] ?? "");
    }
  }
  return totalN > 0 ? { avg: weightedSum / totalN, peakVal, peakDay } : null;
}

export function computeDailyVolumeStat(
  rows: Row[],
  keys: readonly string[],
): { total: number; avg: number; peakVal: number; peakDay: string } | null {
  let total = 0;
  let peakVal = -1;
  let peakDay = "";
  for (const row of rows) {
    let daySum = 0;
    for (const key of keys) {
      daySum += Math.max(0, num(row[key]));
    }
    total += daySum;
    if (daySum > peakVal) {
      peakVal = daySum;
      peakDay = String(row["day"] ?? "");
    }
  }
  if (rows.length === 0 || total <= 0) return null;
  return { total, avg: total / rows.length, peakVal, peakDay };
}

export function hasDailyLowSample(rows: Row[], minRateN: number): boolean {
  const checks: readonly [string, string][] = [
    ["verify_rate", "verify_rate_n"],
    ["vcs_diff_rate", "vcs_diff_rate_n"],
    ["abandoned_red_rate", "abandoned_red_rate_n"],
  ];
  return rows.some((row) =>
    checks.some(([valKey, nKey]) => {
      const val = maybe(row[valKey]);
      const n = maybe(row[nKey]);
      return val !== null && n !== null && n > 0 && n < minRateN;
    }),
  );
}

export function hasDailyGap(rows: Row[]): boolean {
  if (rows.length < 2) return false;
  const keys = ["verify_rate", "vcs_diff_rate", "abandoned_red_rate"] as const;
  const dayMs = rows
    .map((r) => Date.parse(`${String(r["day"] ?? "")}T00:00:00Z`))
    .filter((ms) => Number.isFinite(ms))
    .toSorted((a, b) => a - b);
  for (let i = 1; i < dayMs.length; i += 1) {
    if (dayMs[i]! - dayMs[i - 1]! > DAY_MS) return true;
  }
  return keys.some((key) => {
    const pts = rows.map((row, idx) => [idx, maybe(row[key])] as const);
    return idleBridges(pts).length > 0;
  });
}

export function resolveTrendState(trend: Row | undefined): TrendState {
  return toTrendState(trend?.["trend_state"]);
}

export function formatRatioBase(
  n: number,
  total: number,
  unit: string,
): string {
  return `${fmtCount(n)} / ${fmtCount(total)} ${unit}`;
}
