import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { Row, Scalar } from "./contracts";
import { fmtCount, HARNESS_LABEL, num } from "./format";

export type Series = {
  key: string;
  label: string;
  color: string;
  numKey?: string | undefined;
  denKey?: string | undefined;
};

export const DEFAULT_CEILING_MIN_N = 50;

const RATE_CEILING_STEPS = [
  1, 2, 2.5, 3, 4, 5, 10, 15, 20, 25, 30, 50, 75, 100,
] as const;

export function formatChartScope(
  filteredTotal: number,
  unit: string,
  unfilteredTotal?: number | null,
): string {
  const safeFiltered = Math.max(0, Math.round(filteredTotal));
  const safeUnfiltered =
    unfilteredTotal !== null && unfilteredTotal !== undefined
      ? Math.max(0, Math.round(unfilteredTotal))
      : null;
  if (safeUnfiltered !== null && safeUnfiltered > safeFiltered) {
    return `${fmtCount(safeFiltered)} of ${fmtCount(safeUnfiltered)} ${unit}`;
  }
  return `${fmtCount(safeFiltered)} ${unit}`;
}

export function ChartScopeBadge({
  filteredTotal,
  unit,
  unfilteredTotal,
  prefix = "Scope",
  className,
}: {
  filteredTotal: number;
  unit: string;
  unfilteredTotal?: number | null | undefined;
  prefix?: string | undefined;
  className?: string | undefined;
}) {
  const text = formatChartScope(filteredTotal, unit, unfilteredTotal);
  return (
    <span
      className={
        className ? `chart-scope-badge ${className}` : "chart-scope-badge"
      }
    >
      {prefix ? (
        <>
          <span className="chart-scope-prefix">{prefix}:</span>{" "}
        </>
      ) : null}
      <strong className="chart-scope-val">{text}</strong>
    </span>
  );
}

export type StableRateCeilingOptions = {
  minN?: number;
  minCeiling?: number;
  extraValues?: readonly (number | null | undefined)[];
};

function scanRateExtremes(
  rows: Row[],
  rateKey: string,
  denomKey: string,
  minN: number,
): number {
  let qualMax = 0;
  let hasQualifying = false;
  let fallbackMax = 0;
  for (const row of rows) {
    const val = cellValue(row, rateKey);
    if (val === null || !Number.isFinite(val)) continue;
    const den = cellValue(row, denomKey) ?? 0;
    if (den >= minN) {
      hasQualifying = true;
      qualMax = Math.max(qualMax, val);
    }
    fallbackMax = Math.max(fallbackMax, val);
  }
  return hasQualifying ? qualMax : fallbackMax;
}

function maxFiniteExtras(
  base: number,
  extraValues: readonly (number | null | undefined)[],
): number {
  let maxVal = base;
  for (const extra of extraValues) {
    if (typeof extra === "number" && Number.isFinite(extra))
      maxVal = Math.max(maxVal, extra);
  }
  return maxVal;
}

export function stableRateCeiling(
  rows: Row[],
  rateKey: string,
  denomKey: string,
  opts: StableRateCeilingOptions = {},
): number {
  const {
    minN = DEFAULT_CEILING_MIN_N,
    minCeiling = 5,
    extraValues = [],
  } = opts;
  const maxVal = maxFiniteExtras(
    scanRateExtremes(rows, rateKey, denomKey, minN),
    extraValues,
  );
  if (maxVal <= 0) return minCeiling;
  const padded = Math.max(minCeiling, maxVal * 1.12);
  return padded <= 100
    ? (RATE_CEILING_STEPS.find((step) => step >= padded) ?? 100)
    : niceMax(padded);
}

export const PanelContext = createContext<{
  label: string;
  harnessChips: boolean;
  hasKeyStrip?: boolean;
  reportSeries: (parts: boolean) => void;
}>({
  label: "",
  harnessChips: false,
  hasKeyStrip: false,
  reportSeries: () => undefined,
});
export const DayRangeContext = createContext<{
  start: string;
  end: string;
} | null>(null);
type Format = (value: number | null) => string;

const DEFAULT_HEIGHT = 220;
const PAD = { top: 10, right: 8, bottom: 22, left: 64 };

export function useWidth(
  ref: RefObject<HTMLElement | null>,
  reattach?: unknown,
): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(Math.floor(element.getBoundingClientRect().width));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry!.contentRect.width)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, reattach]);
  return width;
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((candidate) => candidate * power >= value)!;
  return step * power;
}

export function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="legend" aria-label="Legend">
      {series.map((entry) => (
        <li key={entry.key}>
          <i style={{ background: entry.color }} aria-hidden="true" />
          {entry.label}
        </li>
      ))}
    </ul>
  );
}

const DAY_MS = 86_400_000;

function continuousDays(
  rows: Row[],
  bounds: { start: string; end: string } | null,
): Row[] {
  if (rows.length === 0) return rows;
  const byDay = new Map(rows.map((row) => [String(row["day"]), row]));
  const days = [...byDay.keys()].toSorted();
  let first = Date.parse(`${days[0]}T00:00:00Z`);
  let last = Date.parse(`${days[days.length - 1]}T00:00:00Z`);
  if (bounds) {
    const start = Date.parse(bounds.start);
    const end = Date.parse(bounds.end);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      first = Math.min(first, Math.floor(start / DAY_MS) * DAY_MS);
      last = Math.max(last, Math.floor((end - 1) / DAY_MS) * DAY_MS);
    }
  }
  const out: Row[] = [];
  for (let day = first; day <= last; day += DAY_MS) {
    const key = new Date(day).toISOString().slice(0, 10);
    out.push(byDay.get(key) ?? { day: key });
  }
  return out;
}

function runs(
  points: (readonly [number, number | null])[],
): [number, number][][] {
  const result: [number, number][][] = [];
  let current: [number, number][] = [];
  for (const [index, amount] of points) {
    if (amount === null) {
      if (current.length) result.push(current);
      current = [];
    } else current.push([index, amount]);
  }
  if (current.length) result.push(current);
  return result;
}

export function idleBridges(
  points: (readonly [number, number | null])[],
): [[number, number], [number, number]][] {
  const segments = runs(points);
  const bridges: [[number, number], [number, number]][] = [];
  for (let i = 0; i < segments.length - 1; i += 1) {
    const left = segments[i]!;
    const right = segments[i + 1]!;
    bridges.push([left[left.length - 1]!, right[0]!]);
  }
  return bridges;
}

export function idleDayIndices(rows: Row[], series: Series[]): number[] {
  const idle: number[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    if (series.every((entry) => cellValue(row, entry.key) === null))
      idle.push(i);
  }
  return idle;
}

const cellValue = (row: Row, key: string) => {
  const raw = row[key];
  return raw === null || raw === undefined || Array.isArray(raw)
    ? null
    : Number(raw);
};

export type SeriesKind = "rate" | "volume";

type Axis = {
  max?: number | undefined;
  fixed?: boolean | undefined;
  height?: number | undefined;
  padRight?: number | undefined;
};

export type Markers = { minN: number };

type Plot = {
  width: number;
  height: number;
  padRight: number;
  top: number;
  band: number;
  barWidth: number;
  innerHeight: number;
  x: (index: number) => number;
  y: (amount: number) => number;
};

export function makePlot(
  rows: Row[],
  series: Series[],
  kind: "stack" | "line",
  axis: Axis,
  width: number,
): Plot {
  const totals = rows.map((row) =>
    kind === "stack"
      ? series.reduce((sum, entry) => sum + (cellValue(row, entry.key) ?? 0), 0)
      : Math.max(0, ...series.map((entry) => cellValue(row, entry.key) ?? 0)),
  );
  const dataMax = niceMax(Math.max(0, ...totals));
  const { max, fixed, height = DEFAULT_HEIGHT, padRight = PAD.right } = axis;
  const top =
    max === undefined ? dataMax : fixed ? max : Math.min(max, dataMax);
  const innerWidth = Math.max(0, width - PAD.left - padRight);
  const innerHeight = Math.max(1, height - PAD.top - PAD.bottom);
  const band = rows.length > 0 ? innerWidth / rows.length : 0;
  return {
    width,
    height,
    padRight,
    top,
    band,
    innerHeight,
    barWidth: Math.max(2, Math.min(24, band * 0.7)),
    x: (index) => PAD.left + band * index + band / 2,
    y: (amount) =>
      PAD.top + innerHeight - (Math.min(amount, top) / top) * innerHeight,
  };
}

const sampleOf = (row: Row, entry: Series) =>
  cellValue(row, entry.denKey ?? `${entry.key}_n`);

const numeratorOf = (row: Row, entry: Series) =>
  cellValue(row, entry.numKey ?? `${entry.key}_num`);

export function valueText(
  row: Row,
  entry: Series,
  format: Format,
  markers?: Markers,
): string {
  const value = cellValue(row, entry.key);
  const n = sampleOf(row, entry);
  const numVal = numeratorOf(row, entry);
  if (value === null) {
    if (!markers) return format(value);
    return n === 0 ? "No outcomes (n 0)" : "No data";
  }
  if (numVal !== null && n !== null) {
    return `${format(value)} (${numVal.toLocaleString("en")} / ${n.toLocaleString("en")})`;
  }
  if (!markers) return format(value);
  return n === null
    ? format(value)
    : `${format(value)} (n ${n.toLocaleString("en")})`;
}

function Gridlines({ plot, format }: { plot: Plot; format: Format }) {
  const fractions =
    format(plot.top * 0.5) === format(plot.top) ||
    format(plot.top * 0.5) === format(0)
      ? [0, 1]
      : [0, 0.5, 1];
  return fractions.map((fraction) => (
    <g key={fraction}>
      <line
        className={fraction === 0 ? "baseline" : "gridline"}
        x1={PAD.left}
        x2={plot.width - plot.padRight}
        y1={plot.y(plot.top * fraction)}
        y2={plot.y(plot.top * fraction)}
      />
      <text
        x={PAD.left - 6}
        y={plot.y(plot.top * fraction) + 3}
        textAnchor="end"
      >
        {format(plot.top * fraction)}
      </text>
    </g>
  ));
}

function DayLabels({ rows, plot }: { rows: Row[]; plot: Plot }) {
  const labelEvery = Math.max(
    1,
    Math.ceil(
      rows.length / Math.max(1, (plot.width - PAD.left - plot.padRight) / 70),
    ),
  );
  return rows.map((row, index) => {
    if (index % labelEvery !== 0) return null;
    const x = plot.x(index);
    const anchor = x > plot.width - 28 ? "end" : x < 28 ? "start" : "middle";
    return (
      <text
        key={`label-${String(row["day"])}`}
        x={x}
        y={plot.height - 6}
        textAnchor={anchor}
      >
        {String(row["day"]).slice(5)}
      </text>
    );
  });
}

function DayColumn(props: {
  row: Row;
  index: number;
  series: Series[];
  plot: Plot;
}) {
  const { row, index, series, plot } = props;
  let base = 0;
  const parts = series
    .map((entry) => ({ entry, amount: cellValue(row, entry.key) ?? 0 }))
    .filter((part) => part.amount > 0);
  return parts.map((part, partIndex) => {
    const y0 = plot.y(base);
    base += part.amount;
    const y1 = plot.y(base);
    const gap = partIndex < parts.length - 1 ? 2 : 0;
    const height = Math.max(0, y0 - y1 - gap);
    const left = plot.x(index) - plot.barWidth / 2;
    return (
      <rect
        key={`${index}-${part.entry.key}`}
        className="chart-bar"
        x={left}
        y={partIndex === parts.length - 1 ? y1 : y1 + gap}
        width={plot.barWidth}
        height={height}
        rx={partIndex === parts.length - 1 ? 2 : 0}
        fill={part.entry.color}
      />
    );
  });
}

export type BaselineRef = { value: number; label: string };

function diamondPoints(cx: number, cy: number, radius: number): string {
  return `${cx},${cy - radius} ${cx + radius},${cy} ${cx},${cy + radius} ${cx - radius},${cy}`;
}

function upTrianglePoints(cx: number, cy: number, radius: number): string {
  return `${cx},${cy - radius} ${cx + radius},${cy + radius} ${cx - radius},${cy + radius}`;
}

function ActivePoints(props: {
  entry: Series;
  rows: Row[];
  points: (readonly [number, number | null])[];
  plot: Plot;
  markers?: Markers | undefined;
  showAllDots: boolean;
}) {
  const { entry, rows, points, plot, markers, showAllDots } = props;
  const hasOffscale = points.some(
    ([, amount]) => amount !== null && amount > plot.top,
  );
  if (!markers && !showAllDots && !hasOffscale) return null;
  return points.map(([index, amount]) => {
    if (amount === null) return null;
    const cx = plot.x(index);
    if (amount > plot.top) {
      const cy = PAD.top + 3.5;
      return (
        <g key={`offscale-${index}`} className="point-offscale-group">
          <polygon
            className="point point-offscale"
            data-offscale="true"
            points={upTrianglePoints(cx, cy, 4.5)}
            fill="var(--color-surface)"
            stroke={entry.color}
            strokeWidth={1.6}
          >
            <title>{`Off-scale (${amount.toFixed(1)} > ceiling ${plot.top})`}</title>
          </polygon>
        </g>
      );
    }
    if (!markers && !showAllDots) return null;
    const n = markers ? sampleOf(rows[index]!, entry) : null;
    const thin = markers !== undefined && n !== null && n < markers.minN;
    const cy = plot.y(amount);
    if (thin) {
      return (
        <polygon
          key={`marker-${index}`}
          className="point point-low-sample"
          points={diamondPoints(cx, cy, 4.5)}
          fill="var(--color-surface)"
          stroke={entry.color}
        />
      );
    }
    return (
      <circle
        key={`marker-${index}`}
        className="point"
        cx={cx}
        cy={cy}
        r={markers ? 3.5 : 3}
        fill={entry.color}
        stroke={entry.color}
      />
    );
  });
}

function LineSeries(props: {
  entry: Series;
  rows: Row[];
  plot: Plot;
  hover: number | null;
  markers?: Markers | undefined;
  areaFill?: boolean | undefined;
}) {
  const { entry, rows, plot, hover, markers, areaFill } = props;
  const points = rows.map(
    (row, index) => [index, cellValue(row, entry.key)] as const,
  );
  const bridges = idleBridges(points);
  const segments = runs(points);
  const baseY = plot.y(0);
  return (
    <g>
      {areaFill &&
        segments.map((run) =>
          run.length > 1 ? (
            <polygon
              key={`area-${run[0]![0]}`}
              className="series-area"
              fill={entry.color}
              points={[
                `${plot.x(run[0]![0])},${baseY}`,
                ...run.map(
                  ([index, amount]) => `${plot.x(index)},${plot.y(amount)}`,
                ),
                `${plot.x(run[run.length - 1]![0])},${baseY}`,
              ].join(" ")}
            />
          ) : null,
        )}
      {bridges.map(([[x1, y1], [x2, y2]]) => (
        <line
          key={`bridge-${x1}-${x2}`}
          className="chart-idle-bridge"
          strokeDasharray="3 3"
          x1={plot.x(x1)}
          y1={plot.y(y1)}
          x2={plot.x(x2)}
          y2={plot.y(y2)}
        />
      ))}
      {segments.map((run) =>
        run.length === 1 && !markers && bridges.length === 0 ? (
          <circle
            key={run[0]![0]}
            className="point"
            cx={plot.x(run[0]![0])}
            cy={plot.y(run[0]![1])}
            r={4}
            fill={entry.color}
            stroke={entry.color}
          />
        ) : run.length > 1 ? (
          <polyline
            key={run[0]![0]}
            className="series-line"
            stroke={entry.color}
            points={run
              .map(([index, amount]) => `${plot.x(index)},${plot.y(amount)}`)
              .join(" ")}
          />
        ) : null,
      )}
      <ActivePoints
        entry={entry}
        rows={rows}
        points={points}
        plot={plot}
        markers={markers}
        showAllDots={bridges.length > 0}
      />
      {hover !== null && points[hover]?.[1] != null && (
        <circle
          className={markers ? "marker-ring" : "marker"}
          cx={plot.x(hover)}
          cy={plot.y(points[hover]![1]!)}
          r={markers ? 7 : 4}
          fill={markers ? "none" : entry.color}
          stroke={markers ? entry.color : undefined}
        />
      )}
    </g>
  );
}

function HitTargets(props: {
  rows: Row[];
  plot: Plot;
  setHover: (index: number | null) => void;
}) {
  const { rows, plot, setHover } = props;
  return rows.map((row, index) => (
    <rect
      key={`hit-${String(row["day"])}`}
      className="hit"
      x={PAD.left + plot.band * index}
      y={PAD.top}
      width={plot.band}
      height={plot.innerHeight}
      onMouseEnter={() => setHover(index)}
    />
  ));
}

function IdleTicks(props: { rows: Row[]; series: Series[]; plot: Plot }) {
  const { rows, series, plot } = props;
  const baselineY = plot.y(0);
  return idleDayIndices(rows, series).map((index) => (
    <line
      key={`idle-${index}`}
      className="chart-idle-tick"
      x1={plot.x(index)}
      x2={plot.x(index)}
      y1={baselineY}
      y2={baselineY + 4}
    />
  ));
}

function BaselineRefLine({
  refLine,
  plot,
}: {
  refLine?: BaselineRef | undefined;
  plot: Plot;
}) {
  if (!refLine || !Number.isFinite(refLine.value)) return null;
  const clamped = Math.max(0, Math.min(plot.top, refLine.value));
  const y = plot.y(clamped);
  const labelY = Math.max(
    PAD.top + 8,
    Math.min(plot.height - PAD.bottom - 2, y + 3),
  );
  return (
    <g className="chart-ref-group">
      <line
        className="chart-ref-line"
        x1={PAD.left}
        x2={plot.width - plot.padRight}
        y1={y}
        y2={y}
      />
      <text
        className="chart-ref-label"
        x={plot.width - plot.padRight + 6}
        y={labelY}
        textAnchor="start"
      >
        {refLine.label}
      </text>
    </g>
  );
}

function DailySvg(props: {
  rows: Row[];
  series: Series[];
  kind: "stack" | "line";
  format: Format;
  plot: Plot;
  shown: number | null;
  active: number | null;
  markers?: Markers | undefined;
  baselineRef?: BaselineRef | undefined;
  areaFill?: boolean | undefined;
  setHover: (index: number | null) => void;
}) {
  const {
    rows,
    series,
    kind,
    format,
    plot,
    shown,
    active,
    markers,
    baselineRef,
    areaFill,
    setHover,
  } = props;
  return (
    <svg
      width={plot.width}
      height={plot.height}
      aria-hidden="true"
      onMouseLeave={() => setHover(null)}
    >
      <Gridlines plot={plot} format={format} />
      <DayLabels rows={rows} plot={plot} />
      {kind === "line" && <IdleTicks rows={rows} series={series} plot={plot} />}
      {shown !== null && kind === "stack" && (
        <rect
          className="day-focus"
          x={PAD.left + plot.band * shown}
          y={PAD.top}
          width={plot.band}
          height={plot.innerHeight}
        />
      )}
      {kind === "stack"
        ? rows.map((row, index) => (
            <DayColumn
              key={index}
              row={row}
              index={index}
              series={series}
              plot={plot}
            />
          ))
        : series.map((entry) => (
            <LineSeries
              key={entry.key}
              entry={entry}
              rows={rows}
              plot={plot}
              hover={shown}
              markers={markers}
              areaFill={areaFill}
            />
          ))}
      <BaselineRefLine refLine={baselineRef} plot={plot} />
      {shown !== null && kind === "line" && (
        <line
          className="crosshair"
          x1={plot.x(shown)}
          x2={plot.x(shown)}
          y1={PAD.top}
          y2={PAD.top + plot.innerHeight}
        />
      )}
      {active !== null && (
        <rect
          className="day-focus"
          x={PAD.left + plot.band * active}
          y={PAD.top}
          width={plot.band}
          height={plot.innerHeight}
        />
      )}
      <HitTargets rows={rows} plot={plot} setHover={setHover} />
    </svg>
  );
}

const readout = (
  row: Row,
  series: Series[],
  format: Format,
  markers?: Markers,
) =>
  `${String(row["day"])}: ${series
    .map((entry) => `${entry.label} ${valueText(row, entry, format, markers)}`)
    .join(", ")}`;

function DayTooltip(props: {
  row: Row;
  index: number;
  series: Series[];
  format: Format;
  plot: Plot;
  markers?: Markers | undefined;
}) {
  const { row, index, series, format, plot, markers } = props;
  return (
    <div
      className="tooltip"
      style={{
        left: Math.min(
          Math.max(plot.x(index) - 80, 0),
          Math.max(0, plot.width - 170),
        ),
      }}
      aria-hidden="true"
    >
      <b>{String(row["day"])}</b>
      {series.map((entry) => (
        <span key={entry.key}>
          <i style={{ background: entry.color }} aria-hidden="true" />
          {entry.label}
          <em>{valueText(row, entry, format, markers)}</em>
        </span>
      ))}
    </div>
  );
}

export const DAY_KEYS: Record<
  string,
  (current: number | null, last: number) => number
> = {
  ArrowLeft: (current) => (current === null ? 0 : Math.max(0, current - 1)),
  ArrowRight: (current, last) =>
    current === null ? 0 : Math.min(last, current + 1),
  Home: () => 0,
  End: (_current, last) => last,
};

function useDayFocus(
  days: number,
  clearHover: () => void,
  onActiveChange?: (index: number | null) => void,
) {
  const [active, setActive] = useState<number | null>(null);
  const updateActive = (next: number | null) => {
    setActive(next);
    onActiveChange?.(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      updateActive(null);
      clearHover();
      return;
    }
    const move = DAY_KEYS[event.key];
    if (!move || days === 0) return;
    event.preventDefault();
    updateActive(move(active, days - 1));
  };
  return {
    active,
    handlers: {
      tabIndex: days > 0 ? 0 : undefined,
      onKeyDown,
      onFocus: () => {
        const next = active ?? 0;
        if (next !== active) updateActive(next);
      },
      onBlur: () => updateActive(null),
    },
  };
}

export const seriesAreHarnesses = (series: Series[]): boolean =>
  series.every((entry) => entry.key in HARNESS_LABEL);

export function useReportSeries(series: Series[]): void {
  const { reportSeries } = useContext(PanelContext);
  const parts = !seriesAreHarnesses(series);
  useEffect(() => {
    reportSeries(parts);
    return () => reportSeries(false);
  }, [parts, reportSeries]);
}

const chartNaming = (
  panel: { label: string; harnessChips: boolean },
  series: Series[],
) => ({
  name: panel.label || series.map((entry) => entry.label).join(", "),
  legend: !(panel.harnessChips && seriesAreHarnesses(series)),
});

const resolveChartKind = (
  seriesKind: SeriesKind | undefined,
  kind: "stack" | "line" | undefined,
): "stack" | "line" => {
  if (seriesKind === "volume") return "stack";
  if (seriesKind === "rate") return "line";
  return kind ?? "line";
};

const rowAt = (rows: Row[], index: number | null): Row | undefined =>
  index === null ? undefined : rows[index];

const hasLowNSample = (
  rows: Row[],
  series: Series[],
  markers: Markers | undefined,
): boolean =>
  markers !== undefined &&
  rows.some((row) =>
    series.some((entry) => {
      if (cellValue(row, entry.key) === null) return false;
      const n = sampleOf(row, entry);
      return n !== null && n < markers.minN;
    }),
  );

const shouldShowLegend = (
  hideLegend: boolean | undefined,
  hasKeyStrip: boolean | undefined,
  legend: boolean,
): boolean => {
  if (hideLegend !== undefined) return !hideLegend;
  return !hasKeyStrip && legend;
};

const shouldShowThinNote = (opts: {
  hideLegend: boolean | undefined;
  hasKeyStrip: boolean | undefined;
  resolvedKind: "stack" | "line";
  rows: Row[];
  series: Series[];
  markers: Markers | undefined;
}): boolean =>
  !opts.hideLegend &&
  !opts.hasKeyStrip &&
  opts.resolvedKind === "line" &&
  hasLowNSample(opts.rows, opts.series, opts.markers);

function ThinMarkerNote({
  show,
  markers,
}: {
  show: boolean;
  markers?: Markers | undefined;
}) {
  if (!show || !markers) return null;
  return (
    <p className="chart-marker-note">
      <i className="key-hollow-diamond" aria-hidden="true" />
      <span>Hollow diamond: low sample (n &lt; {markers.minN})</span>
    </p>
  );
}

function ChartTrackHeader({
  title,
  swatch,
  stat,
  hint,
}: {
  title?: string | undefined;
  swatch?: string | undefined;
  stat?: ReactNode;
  hint?: string | undefined;
}) {
  if (!title && !hint && !stat) return null;
  return (
    <div className="chart-track-head">
      <div className="chart-track-left">
        {swatch && (
          <i
            className="chart-track-swatch"
            style={{ background: swatch }}
            aria-hidden="true"
          />
        )}
        <span className="chart-track-title">{title ?? ""}</span>
        {stat && <span className="chart-track-stat">{stat}</span>}
      </div>
      {hint && <span className="chart-track-hint">{hint}</span>}
    </div>
  );
}

const resolveSyncedIndex = (
  rows: Row[],
  localHover: number | null,
  active: number | null,
  syncDay: string | null | undefined,
): number | null => {
  if (localHover !== null) return localHover;
  if (active !== null) return active;
  if (!syncDay) return null;
  const idx = rows.findIndex((r) => String(r["day"] ?? "") === syncDay);
  return idx >= 0 ? idx : null;
};

const dayAtIndex = (rows: Row[], index: number | null): string | null => {
  if (index === null) return null;
  const day = String(rows[index]?.["day"] ?? "");
  return day || null;
};

const padRightFor = (baselineRef: BaselineRef | undefined): number =>
  baselineRef ? 98 : PAD.right;

const srReadout = (
  activeRow: Row | null | undefined,
  series: Series[],
  format: Format,
  markers?: Markers,
): string => (activeRow ? readout(activeRow, series, format, markers) : "");

const chartContainerClass = (kind: "stack" | "line", height: number): string =>
  kind === "stack" && height <= 96 ? "chart chart-volume-strip" : "chart";

export function DailyChart({
  rows: sparse,
  series,
  kind,
  seriesKind,
  height = DEFAULT_HEIGHT,
  width: fixedWidth,
  format,
  max,
  fixed,
  markers,
  baselineRef,
  trackTitle,
  trackSwatch,
  trackStat,
  polarityHint,
  areaFill,
  syncDay,
  onHoverDay,
  hideLegend,
}: {
  rows: Row[];
  series: Series[];
  kind?: "stack" | "line";
  seriesKind?: SeriesKind;
  height?: number;
  width?: number;
  format: Format;
  max?: number;
  fixed?: boolean;
  markers?: Markers;
  baselineRef?: BaselineRef | undefined;
  trackTitle?: string | undefined;
  trackSwatch?: string | undefined;
  trackStat?: ReactNode;
  polarityHint?: string | undefined;
  areaFill?: boolean;
  syncDay?: string | null | undefined;
  onHoverDay?: ((day: string | null) => void) | undefined;
  hideLegend?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rows = continuousDays(sparse, useContext(DayRangeContext));
  const measuredWidth = useWidth(ref, rows.length > 0);
  const width = fixedWidth ?? measuredWidth;
  const panel = useContext(PanelContext);
  const [hover, setHover] = useState<number | null>(null);
  const emitDay = (index: number | null) =>
    onHoverDay?.(dayAtIndex(rows, index));
  const handleHover = (index: number | null) => {
    setHover(index);
    emitDay(index);
  };
  const resolvedKind = resolveChartKind(seriesKind, kind);
  const { active, handlers } = useDayFocus(
    rows.length,
    () => handleHover(null),
    emitDay,
  );
  const plot = makePlot(
    rows,
    series,
    resolvedKind,
    { max, fixed, height, padRight: padRightFor(baselineRef) },
    width,
  );
  const shown = resolveSyncedIndex(rows, hover, active, syncDay);
  const localShown = hover ?? active;
  const tooltipRow = rowAt(rows, localShown);
  const activeRow = rowAt(rows, active);
  const { name, legend } = chartNaming(panel, series);
  const showLegend = shouldShowLegend(hideLegend, panel.hasKeyStrip, legend);
  const showThinNote = shouldShowThinNote({
    hideLegend,
    hasKeyStrip: panel.hasKeyStrip,
    resolvedKind,
    rows,
    series,
    markers,
  });
  useReportSeries(series);
  if (rows.length === 0)
    return (
      <div className="chart" ref={ref}>
        <p className="empty">No rows for the selected range.</p>
      </div>
    );
  return (
    <div
      className={chartContainerClass(resolvedKind, height)}
      data-series-kind={seriesKind ?? resolvedKind}
      ref={ref}
      role="group"
      aria-label={`${name} daily chart`}
      {...handlers}
    >
      <ChartTrackHeader
        title={trackTitle}
        swatch={trackSwatch}
        stat={trackStat}
        hint={polarityHint}
      />
      {showLegend && <Legend series={series} />}
      {width > 0 && (
        <DailySvg
          rows={rows}
          series={series}
          kind={resolvedKind}
          format={format}
          plot={plot}
          shown={shown}
          active={active}
          markers={markers}
          baselineRef={baselineRef}
          areaFill={areaFill}
          setHover={handleHover}
        />
      )}
      <ThinMarkerNote show={showThinNote} markers={markers} />
      <p className="sr-only" aria-live="polite">
        {srReadout(activeRow, series, format, markers)}
      </p>
      {tooltipRow && (
        <DayTooltip
          row={tooltipRow}
          index={localShown!}
          series={series}
          format={format}
          plot={plot}
          markers={markers}
        />
      )}
    </div>
  );
}

export type Column = {
  key: string;
  label: string;
  title?: string;
  numeric?: boolean;
  sortValue?: (row: Row) => Scalar | undefined;
  render?: (row: Row) => ReactNode;
};

const cell = (value: Scalar | Scalar[] | undefined): ReactNode =>
  value === null || value === undefined
    ? "—"
    : Array.isArray(value)
      ? value.join(", ")
      : typeof value === "number"
        ? new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(
            value,
          )
        : String(value);

export type Sort = { key: string; descending: boolean };

const numeric = (value: Scalar | Scalar[] | undefined): number | null => {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function compareCells(
  a: Scalar | Scalar[] | undefined,
  b: Scalar | Scalar[] | undefined,
): number {
  const left = numeric(a);
  const right = numeric(b);
  if (left !== null && right !== null) return left - right;
  return String(cell(a)).localeCompare(String(cell(b)), "en", {
    numeric: true,
  });
}

const isBlank = (value: Scalar | Scalar[] | undefined) =>
  value === null || value === undefined;

const pinned = (row: Row) => row["harness"] === "";

export function sortRows(
  rows: Row[],
  sort: Sort | null,
  columns?: readonly Column[],
): Row[] {
  if (!sort) return rows;
  const sign = sort.descending ? -1 : 1;
  const valueOf = columns?.find((c) => c.key === sort.key)?.sortValue;
  const sorted = rows
    .filter((row) => !pinned(row))
    .toSorted((a, b) => {
      const x = valueOf ? valueOf(a) : a[sort.key];
      const y = valueOf ? valueOf(b) : b[sort.key];
      if (isBlank(x) || isBlank(y))
        return Number(isBlank(x)) - Number(isBlank(y));
      return sign * compareCells(x, y);
    });
  let next = 0;
  return rows.map((row) => (pinned(row) ? row : sorted[next++]!));
}

function SortHeader({
  column,
  sort,
  onSort,
}: {
  column: Column;
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
}) {
  const active = sort?.key === column.key;
  const firstDescending = Boolean(column.numeric);
  const toggle = () =>
    onSort(
      !active
        ? { key: column.key, descending: firstDescending }
        : sort.descending === firstDescending
          ? { key: column.key, descending: !firstDescending }
          : null,
    );
  return (
    <th
      scope="col"
      className={column.numeric ? "num" : undefined}
      title={column.title}
      aria-sort={
        active ? (sort.descending ? "descending" : "ascending") : "none"
      }
    >
      <button type="button" className="sort" onClick={toggle}>
        {column.label}
        <span
          className={active ? "sort-mark" : "sort-mark sort-mark-idle"}
          aria-hidden="true"
        >
          {active ? (sort.descending ? "▼" : "▲") : "⇅"}
        </span>
      </button>
    </th>
  );
}

export function DataTable({
  columns,
  rows,
  empty = "No rows for the selected range.",
  total = num(rows[0]?.["total_rows"]),
  label,
}: {
  columns: Column[];
  rows: Row[];
  empty?: string;
  total?: number;
  label?: string;
}) {
  const panel = useContext(PanelContext);
  const [sort, setSort] = useState<Sort | null>(null);
  const name = label ?? panel.label;
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  const sortable = (column: Column) =>
    rows.length > 1 && rows.some((row) => !isBlank(row[column.key]));
  return (
    <>
      {total > rows.length && (
        <p className="table-count">
          Showing {rows.length.toLocaleString("en")} of{" "}
          {total.toLocaleString("en")}
        </p>
      )}
      <div
        className="table-wrap"
        tabIndex={0}
        role={name ? "region" : undefined}
        aria-label={name || undefined}
      >
        <table>
          <thead>
            <tr>
              {columns.map((column) =>
                sortable(column) ? (
                  <SortHeader
                    key={column.key}
                    column={column}
                    sort={sort}
                    onSort={setSort}
                  />
                ) : (
                  <th
                    key={column.key}
                    scope="col"
                    className={column.numeric ? "num" : undefined}
                    title={column.title}
                  >
                    {column.label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {sortRows(rows, sort, columns).map((row, index) => (
              <tr key={index}>
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={column.numeric ? "num" : undefined}
                  >
                    {column.render ? column.render(row) : cell(row[column.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function TableView({
  columns,
  rows,
}: {
  columns: Column[];
  rows: Row[];
}) {
  return (
    <details className="table-view">
      <summary>View as table</summary>
      <DataTable columns={columns} rows={rows} />
    </details>
  );
}

export type BarSeriesItem = {
  value: number | null;
  max: number;
  color: string;
  tick?: number | null;
  label?: string;
  title?: string;
};

export type TrackedBarRow = {
  key: string;
  label: ReactNode;
  ariaLabel?: string | undefined;
  stateMark?: ReactNode;
  bars: BarSeriesItem[];
  columns?: ReactNode[];
  detail?: { label: string; value: ReactNode }[];
};

const clampPct = (value: number, max: number): number =>
  Math.max(0, Math.min(100, (value / (max > 0 ? max : 1)) * 100));

function TrackedBarCell({ bar }: { bar: BarSeriesItem }) {
  if (bar.value === null) {
    return (
      <span className="bar-col-track bar-col-unmeasured" title={bar.title}>
        <span className="bar-unmeasured">{bar.label ?? "—"}</span>
      </span>
    );
  }
  const safeMax = bar.max > 0 ? bar.max : 1;
  const fillPct = Math.max(0, Math.min(100, (bar.value / safeMax) * 100));
  const isPositive = bar.value > 0;
  const tickPct =
    bar.tick === null || bar.tick === undefined
      ? null
      : clampPct(bar.tick, safeMax);
  return (
    <span className="bar-col-track" title={bar.title}>
      <span className="bar-track" aria-hidden="true">
        <span
          className="bar-fill"
          data-nonzero={isPositive ? "true" : undefined}
          style={{
            width: `${fillPct}%`,
            background: bar.color,
          }}
        />
        {tickPct !== null && (
          <span
            className="bar-tick"
            style={{ left: `${tickPct.toFixed(1)}%` }}
          />
        )}
      </span>
      {bar.label && <span className="bar-inline-val">{bar.label}</span>}
    </span>
  );
}

function barListColumns(
  barCount: number,
  metaCount: number,
  hasStateMark: boolean,
): string {
  const labelCol = hasStateMark
    ? barCount === 1 && metaCount <= 1
      ? "minmax(260px, 390px)"
      : "minmax(190px, 270px)"
    : "minmax(150px, 235px)";
  const columns = [labelCol];
  if (barCount > 0) columns.push(`repeat(${barCount}, minmax(160px, 1fr))`);
  if (metaCount > 0) columns.push(`repeat(${metaCount}, minmax(95px, 145px))`);
  return columns.join(" ");
}

export function TrackedBarList({
  labelHeader,
  barHeaders,
  columnHeaders = [],
  rows,
  empty = "No rows for the selected range.",
}: {
  labelHeader: string;
  barHeaders: string[];
  columnHeaders?: string[];
  rows: TrackedBarRow[];
  empty?: string;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  const hasStateMark = rows.some((row) => Boolean(row.stateMark));
  const gridStyle = {
    gridTemplateColumns: barListColumns(
      barHeaders.length,
      columnHeaders.length,
      hasStateMark,
    ),
  };
  return (
    <div className="bar-list" role="list">
      <div className="bar-list-head" style={gridStyle} aria-hidden="true">
        <span className="bar-col-label">{labelHeader}</span>
        {barHeaders.map((header) => (
          <span key={header} className="bar-col-track">
            {header}
          </span>
        ))}
        {columnHeaders.map((header) => (
          <span key={header} className="bar-col-meta">
            {header}
          </span>
        ))}
      </div>
      {rows.map((row) => {
        const hasDetail = Boolean(row.detail && row.detail.length > 0);
        const isOpen = expanded === row.key;
        return (
          <div key={row.key} className="bar-row-wrap" role="listitem">
            <div className="bar-row" style={gridStyle}>
              <span className="bar-col-label">
                {row.stateMark && (
                  <span className="bar-state-mark">{row.stateMark}</span>
                )}
                <span className="bar-label-text">{row.label}</span>
                {hasDetail && (
                  <button
                    type="button"
                    className="bar-detail-toggle"
                    aria-expanded={isOpen}
                    aria-label={`Toggle details for ${row.ariaLabel ?? (typeof row.label === "string" ? row.label : row.key)}`}
                    onClick={() => setExpanded(isOpen ? null : row.key)}
                  >
                    {isOpen ? "▾" : "▸"}
                  </button>
                )}
              </span>
              {row.bars.map((bar, index) => (
                <TrackedBarCell key={index} bar={bar} />
              ))}
              {(row.columns ?? []).map((col, idx) => (
                <span key={idx} className="bar-col-meta">
                  {col}
                </span>
              ))}
            </div>
            {hasDetail && isOpen && (
              <dl className="bar-detail-drawer">
                {row.detail!.map((entry) => (
                  <div key={entry.label} className="bar-detail-item">
                    <dt>{entry.label}</dt>
                    <dd>{entry.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        );
      })}
    </div>
  );
}
