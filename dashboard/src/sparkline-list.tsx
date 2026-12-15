import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { TrendState } from "./contracts";
import { HoverTip } from "./components";
import { fmtCount, fmtPct, fmtPp, ppDelta } from "./format";

export type SparkPoint = {
  day: string;
  rate: number;
  den: number;
  recent: boolean;
};

export type CalendarWindow = {
  startMs: number;
  splitMs: number;
  endMs: number;
};

export type SparkRow = {
  key: string;
  ariaLabel: string;
  label: ReactNode;
  subline?: string | undefined;
  themeTag?: string | undefined;
  meaning?: ReactNode | undefined;
  state: TrendState;
  stateColor: string;
  stateBadge: ReactNode;
  recentRate: number | null;
  priorRate: number | null;
  points: SparkPoint[];
  unit: string;
  baseLabel?: string | undefined;
  sampleLabel?: string | undefined;
  rateHoverNote?: ReactNode;
  trailing: ReactNode;
  copyPayload?: string | undefined;
  sortLabel?: string | undefined;
  sortState?: number | undefined;
  sortTrailing?: number | string | undefined;
};

const SVG_W = 1080;
const SVG_H = 222;
const PAD_L = 52;
const PAD_R = 96;
const PAD_T = 30;
const PAD_B = 36;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;
const PLOT_RIGHT = SVG_W - PAD_R;
const PLOT_BOT = SVG_H - PAD_B;
const DAY_MS = 86_400_000;
const SPARK_STEPS = [5, 10, 25, 50, 100] as const;
const RECENT_SERIES_COLOR = "var(--color-primary)";

function niceSparkMax(
  points: readonly SparkPoint[],
  priorRate: number | null,
  recentRate: number | null,
): number {
  const peak = Math.max(
    0,
    priorRate ?? 0,
    recentRate ?? 0,
    ...points.map((pt) => pt.rate),
  );
  return SPARK_STEPS.find((step) => step >= peak) ?? 100;
}

type PlottedPt = SparkPoint & { x: number; y: number; ms: number };

const dayMs = (isoDate: string): number => Date.parse(`${isoDate}T00:00:00Z`);
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const yForRate = (val: number, yMax: number): number =>
  PAD_T + PLOT_H - (Math.min(Math.max(val, 0), yMax) / yMax) * PLOT_H;

function layoutCalendarPoints(
  points: readonly SparkPoint[],
  yMax: number,
  cal: CalendarWindow,
): { plotted: PlottedPt[]; splitX: number } {
  const span = Math.max(DAY_MS, cal.endMs - cal.startMs);
  const xOfMs = (ms: number) =>
    PAD_L + clamp01((ms - cal.startMs) / span) * PLOT_W;
  const plotted = points.map((pt) => {
    const ms = dayMs(pt.day);
    return { ...pt, ms, x: xOfMs(ms), y: yForRate(pt.rate, yMax) };
  });
  return { plotted, splitX: xOfMs(cal.splitMs) };
}

function layoutIndexPoints(
  points: readonly SparkPoint[],
  yMax: number,
): { plotted: PlottedPt[]; splitX: number } {
  if (points.length === 0) {
    return { plotted: [], splitX: PAD_L + PLOT_W * 0.75 };
  }
  const n = points.length;
  const xOf = (idx: number) =>
    n === 1 ? PAD_L + PLOT_W * 0.85 : PAD_L + (idx / (n - 1)) * PLOT_W;
  const plotted = points.map((pt, idx) => ({
    ...pt,
    ms: dayMs(pt.day),
    x: xOf(idx),
    y: yForRate(pt.rate, yMax),
  }));
  const firstRecent = plotted.findIndex((pt) => pt.recent);
  const splitX =
    firstRecent <= 0
      ? PAD_L + PLOT_W * 0.75
      : (plotted[firstRecent - 1]!.x + plotted[firstRecent]!.x) / 2;
  return { plotted, splitX };
}

function buildFallbackSegments(
  priorRate: number | null,
  recentRate: number | null,
  yMax: number,
  splitX: number,
  stateColor: string,
) {
  return (
    <>
      {priorRate !== null && (
        <line
          x1={PAD_L}
          x2={splitX}
          y1={yForRate(priorRate, yMax)}
          y2={yForRate(priorRate, yMax)}
          className="spark-line-prior"
        />
      )}
      {recentRate !== null && (
        <>
          <line
            x1={splitX}
            x2={PLOT_RIGHT}
            y1={yForRate(recentRate, yMax)}
            y2={yForRate(recentRate, yMax)}
            stroke={stateColor}
            strokeWidth={2.2}
            strokeLinecap="round"
          />
          <circle
            cx={PLOT_RIGHT}
            cy={yForRate(recentRate, yMax)}
            r={3.5}
            fill={stateColor}
          />
        </>
      )}
    </>
  );
}

export function hasSparkCalendarGap(
  rows: readonly SparkRow[],
  hasCalendar: boolean,
): boolean {
  if (!hasCalendar) return false;
  return rows.some((row) => {
    for (let i = 1; i < row.points.length; i += 1) {
      const prevMs = dayMs(row.points[i - 1]!.day);
      const curMs = dayMs(row.points[i]!.day);
      if (
        Number.isFinite(prevMs) &&
        Number.isFinite(curMs) &&
        Math.round((curMs - prevMs) / DAY_MS) > 1
      ) {
        return true;
      }
    }
    return false;
  });
}

export function hasSparkLowSample(
  rows: readonly SparkRow[],
  minRateN: number,
): boolean {
  return rows.some((row) =>
    row.points.some((pt) => pt.rate > 0 && pt.den > 0 && pt.den < minRateN),
  );
}

const fmtShortCalDate = (ms: number): string =>
  new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

const fmtAxisPct = (val: number): string =>
  Number.isInteger(val) ? `${val}%` : `${val.toFixed(1)}%`;

function ExpandedRecentArea({ plotted }: { plotted: PlottedPt[] }) {
  const recentPts = plotted.filter((pt) => pt.recent);
  if (recentPts.length < 2) return null;
  const first = recentPts[0]!;
  const last = recentPts[recentPts.length - 1]!;
  const linePart = recentPts
    .map(
      (pt, idx) =>
        `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`,
    )
    .join(" ");
  const d = `${linePart} L${last.x.toFixed(1)},${PLOT_BOT} L${first.x.toFixed(1)},${PLOT_BOT} Z`;
  return (
    <path d={d} fill={RECENT_SERIES_COLOR} fillOpacity={0.09} stroke="none" />
  );
}

function ExpandedSegments({
  plotted,
  hasCalendar,
}: {
  plotted: PlottedPt[];
  hasCalendar: boolean;
}) {
  return plotted.slice(1).map((pt, idx) => {
    const prev = plotted[idx]!;
    const isGap =
      hasCalendar &&
      Number.isFinite(pt.ms) &&
      Number.isFinite(prev.ms) &&
      Math.round((pt.ms - prev.ms) / DAY_MS) > 1;
    const isRecentSeg = pt.recent;
    const stroke = isGap
      ? "var(--color-chart-idle-bridge)"
      : isRecentSeg
        ? RECENT_SERIES_COLOR
        : "var(--color-muted)";
    return (
      <line
        key={`${prev.day}-${pt.day}`}
        x1={prev.x}
        y1={prev.y}
        x2={pt.x}
        y2={pt.y}
        stroke={stroke}
        strokeWidth={isGap ? 1.25 : isRecentSeg ? 2.25 : 1.5}
        strokeDasharray={isGap ? "4 3" : undefined}
        strokeLinecap="round"
        opacity={isGap ? 0.78 : 1}
      />
    );
  });
}

function ExpandedPointMarks({
  plotted,
  minRateN,
}: {
  plotted: PlottedPt[];
  minRateN: number;
}) {
  const lastIdx = plotted.length - 1;
  return plotted.map((pt, idx) => {
    const isLowSpike = pt.rate > 0 && pt.den > 0 && pt.den < minRateN;
    const color = pt.recent ? RECENT_SERIES_COLOR : "var(--color-muted)";
    if (isLowSpike) {
      return (
        <polygon
          key={`low-${pt.day}`}
          points={`${pt.x},${pt.y - 4.2} ${pt.x + 4.2},${pt.y} ${pt.x},${pt.y + 4.2} ${pt.x - 4.2},${pt.y}`}
          fill="var(--color-surface)"
          stroke={color}
          strokeWidth={1.6}
        />
      );
    }
    return (
      <circle
        key={`pt-${pt.day}`}
        cx={pt.x}
        cy={pt.y}
        r={idx === lastIdx ? 4.1 : 2.3}
        fill={color}
        stroke={idx === lastIdx ? "var(--color-surface)" : undefined}
        strokeWidth={idx === lastIdx ? 1.5 : undefined}
      />
    );
  });
}

function ExpandedGridAndAxes({
  yMax,
  splitX,
  calendarWindow,
  plotted,
  priorLabel,
  recentLabel,
}: {
  yMax: number;
  splitX: number;
  calendarWindow?: CalendarWindow | undefined;
  plotted: PlottedPt[];
  priorLabel: string;
  recentLabel: string;
}) {
  const ticks = [0, yMax / 2, yMax];
  const dateTicks = buildDateTicks(calendarWindow, plotted, splitX);
  return (
    <>
      {ticks.map((val) => {
        const y = yForRate(val, yMax);
        return (
          <g key={`y-${val}`}>
            <line
              x1={PAD_L}
              x2={PLOT_RIGHT}
              y1={y}
              y2={y}
              className={
                val === 0 ? "spark-chart-baseline" : "spark-chart-grid"
              }
            />
            <text
              x={PAD_L - 8}
              y={y + 3.5}
              textAnchor="end"
              className="spark-chart-axis-text"
            >
              {fmtAxisPct(val)}
            </text>
          </g>
        );
      })}
      <rect
        x={splitX}
        y={PAD_T}
        width={Math.max(0, PLOT_RIGHT - splitX)}
        height={PLOT_H}
        className="spark-recent-band"
      />
      <line
        x1={splitX}
        x2={splitX}
        y1={PAD_T}
        y2={PLOT_BOT}
        className="spark-split-line"
      />
      {splitX >= 130 && (
        <text
          x={splitX - 8}
          y={PAD_T - 7}
          textAnchor="end"
          className="spark-chart-band-label"
        >
          {priorLabel}
        </text>
      )}
      {splitX <= SVG_W - 130 && (
        <text
          x={Math.min(PLOT_RIGHT - 4, splitX + 8)}
          y={PAD_T - 7}
          textAnchor="start"
          className="spark-chart-band-label spark-chart-band-recent"
        >
          {recentLabel}
        </text>
      )}
      {dateTicks.map((t) => (
        <text
          key={t.key}
          x={t.x}
          y={SVG_H - 4}
          textAnchor={t.anchor}
          className={`spark-chart-axis-text${t.emphasis ? " spark-chart-axis-split" : ""}`}
        >
          {t.label}
        </text>
      ))}
    </>
  );
}

type DateTick = {
  key: string;
  x: number;
  label: string;
  anchor: "start" | "middle" | "end";
  emphasis?: boolean;
};

function buildDateTicks(
  cal: CalendarWindow | undefined,
  plotted: PlottedPt[],
  splitX: number,
): DateTick[] {
  if (cal) {
    const span = Math.max(DAY_MS, cal.endMs - cal.startMs);
    const xOfMs = (ms: number) =>
      PAD_L + clamp01((ms - cal.startMs) / span) * PLOT_W;
    const mid1 = cal.startMs + Math.round(span * 0.25);
    const mid2 = cal.startMs + Math.round(span * 0.5);
    const splitDateMs = cal.splitMs + DAY_MS / 2;
    return [
      {
        key: "start",
        x: PAD_L,
        label: fmtShortCalDate(cal.startMs),
        anchor: "start",
      },
      {
        key: "q1",
        x: xOfMs(mid1),
        label: fmtShortCalDate(mid1),
        anchor: "middle",
      },
      {
        key: "q2",
        x: xOfMs(mid2),
        label: fmtShortCalDate(mid2),
        anchor: "middle",
      },
      {
        key: "split",
        x: splitX,
        label: fmtShortCalDate(splitDateMs),
        anchor: "middle",
        emphasis: true,
      },
      {
        key: "end",
        x: PLOT_RIGHT,
        label: fmtShortCalDate(cal.endMs),
        anchor: "end",
      },
    ];
  }
  if (plotted.length === 0) return [];
  const first = plotted[0]!;
  const last = plotted[plotted.length - 1]!;
  if (plotted.length === 1) {
    return [
      { key: "only", x: first.x, label: first.day.slice(5), anchor: "middle" },
    ];
  }
  return [
    { key: "first", x: first.x, label: first.day.slice(5), anchor: "start" },
    { key: "last", x: last.x, label: last.day.slice(5), anchor: "end" },
  ];
}

function resolveRightLabelYs(
  priorY: number | null,
  recentY: number | null,
): { priorLabelY: number | null; recentLabelY: number | null } {
  const minY = PAD_T + 8;
  const maxY = PLOT_BOT - 1;
  const minGap = 12.5;
  const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
  let pY = priorY !== null ? clampY(priorY + 3) : null;
  let rY = recentY !== null ? clampY(recentY + 3) : null;
  if (pY !== null && rY !== null && Math.abs(pY - rY) < minGap) {
    if (rY <= pY) {
      rY = clampY(rY - minGap / 2);
      pY = rY + minGap;
      if (pY > maxY) {
        pY = maxY;
        rY = Math.max(minY, pY - minGap);
      }
    } else {
      pY = clampY(pY - minGap / 2);
      rY = pY + minGap;
      if (rY > maxY) {
        rY = maxY;
        pY = Math.max(minY, rY - minGap);
      }
    }
  }
  return { priorLabelY: pY, recentLabelY: rY };
}

const yForOptionalRate = (val: number | null, yMax: number): number | null =>
  val === null ? null : yForRate(val, yMax);

function ExpandedRightCallouts({
  row,
  yMax,
  splitX,
  lastPt,
}: {
  row: SparkRow;
  yMax: number;
  splitX: number;
  lastPt: PlottedPt | undefined;
}) {
  const priorY = yForOptionalRate(row.priorRate, yMax);
  const recentY = yForOptionalRate(row.recentRate, yMax);
  const { priorLabelY, recentLabelY } = resolveRightLabelYs(
    priorY,
    recentY ?? lastPt?.y ?? null,
  );
  return (
    <>
      {priorY !== null && (
        <>
          <line
            x1={PAD_L}
            x2={PLOT_RIGHT}
            y1={priorY}
            y2={priorY}
            className="spark-prior-ref"
          />
          <text
            x={PLOT_RIGHT + 10}
            y={priorLabelY ?? priorY}
            className="spark-chart-callout-prior"
          >
            Prior {fmtPct(row.priorRate)}
          </text>
        </>
      )}
      {recentY !== null && (
        <>
          <line
            x1={splitX}
            x2={PLOT_RIGHT}
            y1={recentY}
            y2={recentY}
            stroke={RECENT_SERIES_COLOR}
            strokeWidth={1.2}
            strokeDasharray="3 3"
            opacity={0.65}
          />
          <text
            x={PLOT_RIGHT + 10}
            y={recentLabelY ?? recentY}
            fill={RECENT_SERIES_COLOR}
            className="spark-chart-callout-now"
          >
            Now {fmtPct(row.recentRate)}
          </text>
        </>
      )}
    </>
  );
}

function nextSparkHoverIndex(
  key: string,
  cur: number | null,
  len: number,
): number | null | undefined {
  if (len === 0) return undefined;
  if (key === "Escape") return null;
  if (key === "ArrowRight")
    return cur === null ? 0 : Math.min(len - 1, cur + 1);
  if (key === "ArrowLeft") return cur === null ? len - 1 : Math.max(0, cur - 1);
  if (key === "Home") return 0;
  if (key === "End") return len - 1;
  return undefined;
}

function ExpandedChartReadout({
  activePt,
  unit,
  minRateN,
}: {
  activePt: PlottedPt | null;
  unit: string;
  minRateN: number;
}) {
  if (!activePt) {
    return (
      <span className="spark-chart-hint">
        Hover or use ←/→ keys to inspect daily points
      </span>
    );
  }
  const lowText =
    activePt.den > 0 && activePt.den < minRateN ? " ◇ low sample" : "";
  return (
    <>
      <strong>{activePt.day}</strong> · {fmtPct(activePt.rate)} (
      {fmtCount(activePt.den)} {unit}){lowText}
    </>
  );
}

function ExpandedPlotBody({
  row,
  plotted,
  splitX,
  yMax,
  hasCalendar,
  minRateN,
  activePt,
  onHover,
  onPin,
}: {
  row: SparkRow;
  plotted: PlottedPt[];
  splitX: number;
  yMax: number;
  hasCalendar: boolean;
  minRateN: number;
  activePt: PlottedPt | null;
  onHover: (idx: number) => void;
  onPin: (idx: number) => void;
}) {
  return (
    <>
      {plotted.length === 0 ? (
        buildFallbackSegments(
          row.priorRate,
          row.recentRate,
          yMax,
          splitX,
          RECENT_SERIES_COLOR,
        )
      ) : (
        <>
          <ExpandedRecentArea plotted={plotted} />
          <ExpandedSegments plotted={plotted} hasCalendar={hasCalendar} />
          <ExpandedPointMarks plotted={plotted} minRateN={minRateN} />
        </>
      )}
      {activePt && (
        <>
          <line
            x1={activePt.x}
            x2={activePt.x}
            y1={PAD_T}
            y2={PLOT_BOT}
            className="spark-hover-rule"
          />
          <circle
            cx={activePt.x}
            cy={activePt.y}
            r={5}
            fill={activePt.recent ? RECENT_SERIES_COLOR : "var(--color-text-2)"}
            stroke="var(--color-surface)"
            strokeWidth={2}
          />
        </>
      )}
      {plotted.map((pt, idx) => {
        const prevX = idx === 0 ? PAD_L : (plotted[idx - 1]!.x + pt.x) / 2;
        const nextX =
          idx === plotted.length - 1
            ? PLOT_RIGHT
            : (pt.x + plotted[idx + 1]!.x) / 2;
        return (
          <rect
            key={pt.day}
            className="hit"
            x={prevX}
            y={PAD_T}
            width={Math.max(4, nextX - prevX)}
            height={PLOT_H}
            fill="transparent"
            onMouseEnter={() => onHover(idx)}
            onClick={() => onPin(idx)}
          />
        );
      })}
    </>
  );
}

function ExpandedTrendChart({
  row,
  calendarWindow,
  minRateN,
  fixedYMax,
  windowLabels,
}: {
  row: SparkRow;
  calendarWindow?: CalendarWindow | undefined;
  minRateN: number;
  fixedYMax?: number | undefined;
  windowLabels: { prior: string; recent: string };
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);
  const yMax =
    fixedYMax ?? niceSparkMax(row.points, row.priorRate, row.recentRate);
  const { plotted, splitX } = calendarWindow
    ? layoutCalendarPoints(row.points, yMax, calendarWindow)
    : layoutIndexPoints(row.points, yMax);
  const shownIdx = hoverIdx ?? pinnedIdx;
  const activePt = shownIdx !== null ? (plotted[shownIdx] ?? null) : null;
  const lastPt = plotted.at(-1);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      setHoverIdx(null);
      setPinnedIdx(null);
      return;
    }
    const next = nextSparkHoverIndex(event.key, shownIdx, plotted.length);
    if (next === undefined) return;
    event.preventDefault();
    setPinnedIdx(next);
  };

  return (
    <div className="spark-chart-drawer">
      <div className="spark-chart-drawer-head">
        <span className="spark-chart-meta">
          Daily rate ({windowLabels.prior} vs {windowLabels.recent}) · scale 0–
          {yMax}% · lower is better
        </span>
        <span className="spark-chart-readout" role="status" aria-live="polite">
          <ExpandedChartReadout
            activePt={activePt}
            unit={row.unit}
            minRateN={minRateN}
          />
        </span>
      </div>
      <div
        className="spark-chart-canvas"
        tabIndex={plotted.length > 0 ? 0 : undefined}
        role="group"
        aria-label={`${row.ariaLabel} daily trend chart, recent ${fmtPct(row.recentRate)}, prior ${fmtPct(row.priorRate)}, scale 0 to ${yMax}%. Use left and right arrow keys to inspect daily points.`}
        onMouseLeave={() => setHoverIdx(null)}
        onKeyDown={handleKeyDown}
      >
        <svg
          className="spark-chart-svg"
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          aria-hidden="true"
        >
          <ExpandedGridAndAxes
            yMax={yMax}
            splitX={splitX}
            calendarWindow={calendarWindow}
            plotted={plotted}
            priorLabel={windowLabels.prior}
            recentLabel={windowLabels.recent}
          />
          <ExpandedRightCallouts
            row={row}
            yMax={yMax}
            splitX={splitX}
            lastPt={lastPt}
          />
          <ExpandedPlotBody
            row={row}
            plotted={plotted}
            splitX={splitX}
            yMax={yMax}
            hasCalendar={Boolean(calendarWindow)}
            minRateN={minRateN}
            activePt={activePt}
            onHover={setHoverIdx}
            onPin={(idx) => setPinnedIdx((prev) => (prev === idx ? null : idx))}
          />
        </svg>
      </div>
    </div>
  );
}

function ExpandChevronSvg({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className={expanded ? "spark-expand-icon is-open" : "spark-expand-icon"}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 4L10 8L6 12" />
    </svg>
  );
}

function SparkLabelCell({
  row,
  expanded,
  onToggle,
}: {
  row: SparkRow;
  expanded: boolean;
  onToggle: () => void;
}) {
  const mainLabel = (
    <span className="comet-label-main">
      {row.label}
      {row.themeTag && <span className="comet-theme-tag">{row.themeTag}</span>}
    </span>
  );
  return (
    <span className="comet-col-label">
      <button
        type="button"
        className="spark-expand-btn"
        aria-expanded={expanded}
        aria-label={`Toggle trend chart for ${row.ariaLabel}`}
        title={expanded ? "Hide daily trend chart" : "Show daily trend chart"}
        onClick={onToggle}
      >
        <ExpandChevronSvg expanded={expanded} />
      </button>
      <span className="comet-label-stack">
        {row.meaning ? (
          <HoverTip align="left" tip={row.meaning}>
            {mainLabel}
          </HoverTip>
        ) : (
          mainLabel
        )}
      </span>
    </span>
  );
}

function formatRateDelta(
  recent: number | null,
  prior: number | null,
): { text: string; tone: "up" | "down" | "flat" } | null {
  const diff = ppDelta(recent, prior);
  if (diff === null) return null;
  if (Math.abs(diff) < 0.05) return { text: "0.0 pp", tone: "flat" };
  return {
    text: `${diff > 0 ? "+" : ""}${fmtPp(diff)}`,
    tone: diff > 0 ? "up" : "down",
  };
}

function SparkRateCell({ row }: { row: SparkRow }) {
  const hasNote = Boolean(row.rateHoverNote);
  const delta = formatRateDelta(row.recentRate, row.priorRate);
  const content = (
    <span
      className={hasNote ? "spark-rate-cell has-tip" : "spark-rate-cell"}
      tabIndex={hasNote ? 0 : undefined}
    >
      <span className="spark-rate-top">
        <span className="spark-rate-now">{fmtPct(row.recentRate)}</span>
        {delta && (
          <span className={`spark-delta spark-delta-${delta.tone}`}>
            {delta.text}
          </span>
        )}
      </span>
      <span className="spark-rate-sub">
        prior {fmtPct(row.priorRate)}
        {row.sampleLabel
          ? ` · ${row.sampleLabel}`
          : row.baseLabel
            ? ` · ${row.baseLabel}`
            : ""}
      </span>
    </span>
  );
  if (!row.rateHoverNote) return content;
  return (
    <HoverTip align="left" tip={row.rateHoverNote}>
      {content}
    </HoverTip>
  );
}

function SparkRowItem({
  row,
  expanded,
  onToggle,
  calendarWindow,
  minRateN,
  fixedYMax,
  windowLabels,
}: {
  row: SparkRow;
  expanded: boolean;
  onToggle: () => void;
  calendarWindow?: CalendarWindow | undefined;
  minRateN: number;
  fixedYMax?: number | undefined;
  windowLabels: { prior: string; recent: string };
}) {
  return (
    <div
      className={expanded ? "comet-row-wrap is-expanded" : "comet-row-wrap"}
      data-state={row.state}
      role="listitem"
    >
      <div className="spark-row" data-state={row.state}>
        <SparkLabelCell row={row} expanded={expanded} onToggle={onToggle} />
        <span className="comet-col-state">{row.stateBadge}</span>
        <span className="spark-col-metric">
          <SparkRateCell row={row} />
        </span>
        <span className="spark-col-trailing">{row.trailing}</span>
      </div>
      {expanded && (
        <ExpandedTrendChart
          row={row}
          calendarWindow={calendarWindow}
          minRateN={minRateN}
          fixedYMax={fixedYMax}
          windowLabels={windowLabels}
        />
      )}
    </div>
  );
}

type SparkSortKey = "label" | "state" | "rate" | "trailing";
type SparkSortDir = "asc" | "desc";

const STATE_URGENCY_RANK: Record<TrendState, number> = {
  worsening_emerging: 0,
  episodic_spike: 1,
  persistent_flat: 2,
  improving_partial: 3,
  improving_resolved: 4,
  insufficient_history: 5,
};

const compareSparkLabel = (a: SparkRow, b: SparkRow): number =>
  (a.sortLabel ?? a.ariaLabel)
    .toLowerCase()
    .localeCompare((b.sortLabel ?? b.ariaLabel).toLowerCase());

const compareSparkState = (a: SparkRow, b: SparkRow): number => {
  const sa = a.sortState ?? STATE_URGENCY_RANK[a.state];
  const sb = b.sortState ?? STATE_URGENCY_RANK[b.state];
  if (sa !== sb) return sa - sb;
  return (b.recentRate ?? -1) - (a.recentRate ?? -1);
};

const compareSparkTrailing = (a: SparkRow, b: SparkRow): number => {
  const ta = a.sortTrailing ?? "";
  const tb = b.sortTrailing ?? "";
  if (typeof ta === "number" && typeof tb === "number") return ta - tb;
  return String(ta).localeCompare(String(tb));
};

const SPARK_COMPARATORS: Record<
  SparkSortKey,
  (a: SparkRow, b: SparkRow) => number
> = {
  label: compareSparkLabel,
  state: compareSparkState,
  rate: (a, b) => (a.recentRate ?? -1) - (b.recentRate ?? -1),
  trailing: compareSparkTrailing,
};

function compareSparkRows(
  a: SparkRow,
  b: SparkRow,
  sortKey: SparkSortKey,
  sortDir: SparkSortDir,
): number {
  const factor = sortDir === "asc" ? 1 : -1;
  return SPARK_COMPARATORS[sortKey](a, b) * factor;
}

type SparkSortState = {
  key: SparkSortKey;
  dir: SparkSortDir;
  custom: boolean;
};

const DEFAULT_SPARK_SORT: SparkSortState = {
  key: "state",
  dir: "asc",
  custom: false,
};

const defaultDirForCol = (col: SparkSortKey): SparkSortDir =>
  col === "rate" || col === "trailing" ? "desc" : "asc";

function nextSparkSortState(
  prev: SparkSortState,
  col: SparkSortKey,
): SparkSortState {
  if (!prev.custom && col === "state") {
    return { key: "state", dir: "desc", custom: true };
  }
  if (prev.custom && prev.key === col) {
    const startDir = defaultDirForCol(col);
    if (prev.dir !== startDir) return DEFAULT_SPARK_SORT;
    return { key: col, dir: prev.dir === "asc" ? "desc" : "asc", custom: true };
  }
  return { key: col, dir: defaultDirForCol(col), custom: true };
}

function SortHeaderButton({
  label,
  hint,
  colKey,
  activeKey,
  dir,
  onSort,
}: {
  label: string;
  hint?: string | undefined;
  colKey: SparkSortKey;
  activeKey: SparkSortKey;
  dir: SparkSortDir;
  onSort: (key: SparkSortKey) => void;
}) {
  const isActive = activeKey === colKey;
  const arrow = isActive ? (dir === "asc" ? "↑" : "↓") : "↕";
  const dirLabel = isActive
    ? dir === "asc"
      ? " (sorted ascending)"
      : " (sorted descending)"
    : "";
  return (
    <button
      type="button"
      className={isActive ? "spark-sort-btn active" : "spark-sort-btn"}
      aria-label={`Sort by ${label}${hint ? ` (${hint})` : ""}${dirLabel}`}
      aria-pressed={isActive}
      onClick={() => onSort(colKey)}
    >
      <span>{label}</span>
      <span className="spark-sort-mark" aria-hidden="true">
        {arrow}
      </span>
    </button>
  );
}

function SparkListHead({
  labelHeader,
  trendHeader,
  trendTip,
  trailingHeader,
  trailingSortHint,
  stateTip,
  sort,
  onSort,
}: {
  labelHeader: string;
  trendHeader: string;
  trendTip?: ReactNode;
  trailingHeader: string;
  trailingSortHint?: string | undefined;
  stateTip?: ReactNode;
  sort: SparkSortState;
  onSort: (col: SparkSortKey) => void;
}) {
  const stateButton = (
    <SortHeaderButton
      label="State"
      hint="urgency"
      colKey="state"
      activeKey={sort.key}
      dir={sort.dir}
      onSort={onSort}
    />
  );
  const trendButton = (
    <SortHeaderButton
      label={trendHeader}
      hint="recent rate"
      colKey="rate"
      activeKey={sort.key}
      dir={sort.dir}
      onSort={onSort}
    />
  );
  return (
    <div className="spark-head">
      <span>
        <SortHeaderButton
          label={labelHeader}
          colKey="label"
          activeKey={sort.key}
          dir={sort.dir}
          onSort={onSort}
        />
      </span>
      <span className="comet-head-state">
        {stateTip ? (
          <HoverTip align="left" dismissOnClick tip={stateTip}>
            {stateButton}
          </HoverTip>
        ) : (
          stateButton
        )}
      </span>
      <span className="spark-head-trend">
        {trendTip ? (
          <HoverTip align="left" dismissOnClick underline tip={trendTip}>
            {trendButton}
          </HoverTip>
        ) : (
          trendButton
        )}
      </span>
      <span>
        <SortHeaderButton
          label={trailingHeader}
          hint={trailingSortHint}
          colKey="trailing"
          activeKey={sort.key}
          dir={sort.dir}
          onSort={onSort}
        />
      </span>
    </div>
  );
}

const toggleKeyInSet = (prev: Set<string>, key: string): Set<string> => {
  const next = new Set(prev);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
};

export function TrendSparklineList({
  labelHeader,
  trendHeader,
  trendTip,
  trailingHeader,
  trailingSortHint,
  windowLabels = { prior: "Prior 42d", recent: "Last 14d" },
  calendarWindow,
  minRateN = 20,
  sharedYScale = false,
  stateTip,
  rows,
  empty = "No rows in the selected scope.",
}: {
  labelHeader: string;
  trendHeader: string;
  trendTip?: ReactNode;
  trailingHeader: string;
  trailingSortHint?: string | undefined;
  windowLabels?: { prior: string; recent: string };
  calendarWindow?: CalendarWindow | undefined;
  minRateN?: number;
  sharedYScale?: boolean;
  stateTip?: ReactNode;
  rows: SparkRow[];
  empty?: string;
}) {
  const [sort, setSort] = useState<SparkSortState>(DEFAULT_SPARK_SORT);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
    () => new Set(),
  );
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  const fixedYMax = sharedYScale
    ? Math.max(
        ...rows.map((r) => niceSparkMax(r.points, r.priorRate, r.recentRate)),
      )
    : undefined;
  const handleSort = (col: SparkSortKey) =>
    setSort((prev) => nextSparkSortState(prev, col));
  const ordered = sort.custom
    ? rows.toSorted((a, b) => compareSparkRows(a, b, sort.key, sort.dir))
    : rows;
  return (
    <div className="comet-list" role="list">
      <SparkListHead
        labelHeader={labelHeader}
        trendHeader={trendHeader}
        trendTip={trendTip}
        trailingHeader={trailingHeader}
        trailingSortHint={trailingSortHint}
        stateTip={stateTip}
        sort={sort}
        onSort={handleSort}
      />
      {ordered.map((row) => (
        <SparkRowItem
          key={row.key}
          row={row}
          expanded={expandedKeys.has(row.key)}
          onToggle={() =>
            setExpandedKeys((prev) => toggleKeyInSet(prev, row.key))
          }
          calendarWindow={calendarWindow}
          minRateN={minRateN}
          fixedYMax={fixedYMax}
          windowLabels={windowLabels}
        />
      ))}
    </div>
  );
}
