import type { Row } from "../contracts";
import { HoverTip } from "../components";
import { fmtPct, num } from "../format";

export type DeltaDirection = "higher" | "lower" | "neutral";
export type DeltaUnit = "pp" | "pct" | "per1k";

export type HeroDeltaProps = {
  current: number | null | undefined;
  prior: number | null | undefined;
  direction: DeltaDirection;
  unit?: DeltaUnit;
  windowLabel?: string;
  align?: "left" | "right";
};

function flatThreshold(unit: DeltaUnit): number {
  if (unit === "pct") return 1;
  if (unit === "per1k") return 0.05;
  return 0.05;
}

function formatDeltaAmount(delta: number, unit: DeltaUnit): string {
  const abs = Math.abs(delta);
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  if (unit === "pct") {
    if (abs >= 100) return `${sign}${Math.round(abs)}%`;
    return `${sign}${abs.toFixed(0)}%`;
  }
  if (unit === "per1k") {
    return `${sign}${abs >= 10 ? abs.toFixed(1) : abs.toFixed(2)}/1k`;
  }
  return `${sign}${abs.toFixed(1)} pp`;
}

const ZERO_LABELS: Record<DeltaUnit, string> = {
  pct: "0%",
  per1k: "0/1k",
  pp: "0.0 pp",
};

const DIR_NOTES: Record<DeltaDirection, string> = {
  higher: "Higher is better.",
  lower: "Lower is better.",
  neutral: "Neutral workload metric.",
};

const TONE_LABELS = {
  good: "improving",
  bad: "worsening",
  flat: "flat",
} as const;

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function computeDelta(current: number, prior: number, unit: DeltaUnit): number {
  if (unit !== "pct") return current - prior;
  if (prior > 0) return ((current - prior) / prior) * 100;
  return current > 0 ? 100 : 0;
}

function resolveDeltaTone(
  up: boolean,
  direction: DeltaDirection,
): "good" | "bad" | "flat" {
  if (direction === "neutral") return "flat";
  const good = direction === "higher" ? up : !up;
  return good ? "good" : "bad";
}

function resolveDeltaVisual(
  current: number | null | undefined,
  prior: number | null | undefined,
  direction: DeltaDirection,
  unit: DeltaUnit,
): {
  glyph: "▲" | "▼" | "—";
  amount: string;
  tone: "good" | "bad" | "flat";
  delta: number | null;
} {
  if (!isFiniteNumber(current) || !isFiniteNumber(prior)) {
    return { glyph: "—", amount: "", tone: "flat", delta: null };
  }
  const delta = computeDelta(current, prior, unit);
  if (Math.abs(delta) < flatThreshold(unit)) {
    return { glyph: "—", amount: ZERO_LABELS[unit], tone: "flat", delta: 0 };
  }
  const up = delta > 0;
  return {
    glyph: up ? "▲" : "▼",
    amount: formatDeltaAmount(delta, unit),
    tone: resolveDeltaTone(up, direction),
    delta,
  };
}

function formatEndpoint(value: number, unit: DeltaUnit): string {
  if (unit === "pp") return fmtPct(value);
  if (unit === "per1k") return `${value.toFixed(2)}/1k`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M/day`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K/day`;
  return `${value.toFixed(1)}/day`;
}

function buildDeltaTooltip(opts: {
  delta: number | null;
  current: number | null | undefined;
  prior: number | null | undefined;
  unit: DeltaUnit;
  amount: string;
  windowLabel: string;
  direction: DeltaDirection;
}): string {
  const dirNote = DIR_NOTES[opts.direction];
  if (
    opts.delta === null ||
    !isFiniteNumber(opts.current) ||
    !isFiniteNumber(opts.prior)
  ) {
    return `No prior baseline available for ${opts.windowLabel.toLowerCase()}. ${dirNote}`;
  }
  const cur = formatEndpoint(opts.current, opts.unit);
  const pri = formatEndpoint(opts.prior, opts.unit);
  return `${opts.windowLabel}: ${cur} vs. ${pri} (${opts.amount}). ${dirNote}`;
}

function compactWindowTag(windowLabel: string): string | null {
  const lower = windowLabel.toLowerCase();
  if (lower.includes("14 active")) return "14d active";
  if (lower.includes("14d")) return "14d vs 42d";
  if (lower.includes("second half")) return "2nd half";
  return null;
}

export function HeroDelta({
  current,
  prior,
  direction,
  unit = "pp",
  windowLabel = "Recent vs. prior baseline",
  align = "left",
}: HeroDeltaProps) {
  const { glyph, amount, tone, delta } = resolveDeltaVisual(
    current,
    prior,
    direction,
    unit,
  );
  const tip = buildDeltaTooltip({
    delta,
    current,
    prior,
    unit,
    amount,
    windowLabel,
    direction,
  });
  const winTag = amount ? compactWindowTag(windowLabel) : null;
  const ariaLabel = amount
    ? `Change ${amount} (${TONE_LABELS[tone]}${winTag ? `, ${winTag}` : ""})`
    : "No prior baseline";
  return (
    <HoverTip align={align} underline={false} tip={tip}>
      <span
        className={`hero-delta is-${tone}`}
        tabIndex={0}
        aria-label={ariaLabel}
      >
        <span className="hero-delta-glyph" aria-hidden="true">
          {glyph}
        </span>
        {amount && <span className="hero-delta-val">{amount}</span>}
        {winTag && <span className="hero-delta-win">({winTag})</span>}
      </span>
    </HoverTip>
  );
}

function hasDefinedDailyFields(rows: Row[], keys: readonly string[]): boolean {
  return rows.every((row) =>
    keys.every((k) => {
      const value = row[k];
      return value !== undefined && value !== null;
    }),
  );
}

export function splitDailyRateDelta(
  daily: Row[],
  numKeys: string | string[],
  denKey: string,
): { recent: number | null; prior: number | null } {
  const keys = Array.isArray(numKeys) ? numKeys : [numKeys];
  if (daily.length < 4 || !hasDefinedDailyFields(daily, [...keys, denKey])) {
    return { recent: null, prior: null };
  }
  const mid = Math.floor(daily.length / 2);
  const sumSlice = (slice: Row[]) => {
    let n = 0;
    let d = 0;
    for (const row of slice) {
      for (const k of keys) n += num(row[k]);
      d += num(row[denKey]);
    }
    return d > 0 ? (n / d) * 100 : null;
  };
  return {
    prior: sumSlice(daily.slice(0, mid)),
    recent: sumSlice(daily.slice(mid)),
  };
}

export function splitDailyVolumeDelta(
  daily: Row[],
  valueKeys: string | string[],
): { recent: number | null; prior: number | null } {
  const keys = Array.isArray(valueKeys) ? valueKeys : [valueKeys];
  if (daily.length < 4 || !hasDefinedDailyFields(daily, keys)) {
    return { recent: null, prior: null };
  }
  const mid = Math.floor(daily.length / 2);
  const avgSlice = (slice: Row[]) => {
    if (slice.length === 0) return null;
    let total = 0;
    for (const row of slice) {
      for (const k of keys) total += num(row[k]);
    }
    return total / slice.length;
  };
  return {
    prior: avgSlice(daily.slice(0, mid)),
    recent: avgSlice(daily.slice(mid)),
  };
}

export function safetyRatePair(
  summary: Row,
  recentKey: string,
  priorKey: string,
  scale: 100 | 1000 = 1000,
): { current: number | null; prior: number | null } {
  const recCalls = num(summary["recent_14d_tool_calls"]);
  const priCalls = num(summary["prior_42d_tool_calls"]);
  if (recCalls <= 0 || priCalls <= 0) {
    return { current: null, prior: null };
  }
  return {
    current: (scale * num(summary[recentKey])) / recCalls,
    prior: (scale * num(summary[priorKey])) / priCalls,
  };
}
