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
import { HARNESS_LABEL, num } from "./format";

export type Series = { key: string; label: string; color: string };

export const PanelContext = createContext<{
  label: string;
  harnessChips: boolean;
  reportSeries: (parts: boolean) => void;
}>({ label: "", harnessChips: false, reportSeries: () => undefined });
export const DayRangeContext = createContext<{
  start: string;
  end: string;
} | null>(null);
type Format = (value: number | null) => string;

const DEFAULT_HEIGHT = 220;
const PAD = { top: 10, right: 8, bottom: 22, left: 64 };

export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(Math.floor(element.getBoundingClientRect().width));
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry!.contentRect.width)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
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
};

export type Markers = { minN: number };

type Plot = {
  width: number;
  height: number;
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
  const { max, fixed, height = DEFAULT_HEIGHT } = axis;
  const top =
    max === undefined ? dataMax : fixed ? max : Math.min(max, dataMax);
  const innerWidth = Math.max(0, width - PAD.left - PAD.right);
  const innerHeight = Math.max(1, height - PAD.top - PAD.bottom);
  const band = rows.length > 0 ? innerWidth / rows.length : 0;
  return {
    width,
    height,
    top,
    band,
    innerHeight,
    barWidth: Math.max(2, Math.min(24, band * 0.7)),
    x: (index) => PAD.left + band * index + band / 2,
    y: (amount) =>
      PAD.top + innerHeight - (Math.min(amount, top) / top) * innerHeight,
  };
}

const sampleOf = (row: Row, key: string) => cellValue(row, `${key}_n`);

export function valueText(
  row: Row,
  entry: Series,
  format: Format,
  markers?: Markers,
): string {
  const value = cellValue(row, entry.key);
  if (!markers) return format(value);
  const n = sampleOf(row, entry.key);
  if (value === null) return n === 0 ? "No outcomes (n 0)" : "No data";
  return n === null
    ? format(value)
    : `${format(value)} (n ${n.toLocaleString("en")})`;
}

function Gridlines({ plot, format }: { plot: Plot; format: Format }) {
  return [0, 0.5, 1].map((fraction) => (
    <g key={fraction}>
      <line
        className={fraction === 0 ? "baseline" : "gridline"}
        x1={PAD.left}
        x2={plot.width - PAD.right}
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
      rows.length / Math.max(1, (plot.width - PAD.left - PAD.right) / 70),
    ),
  );
  return rows.map((row, index) =>
    index % labelEvery === 0 ? (
      <text
        key={`label-${String(row["day"])}`}
        x={plot.x(index)}
        y={plot.height - 6}
        textAnchor="middle"
      >
        {String(row["day"]).slice(5)}
      </text>
    ) : null,
  );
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

function ActivePoints(props: {
  entry: Series;
  rows: Row[];
  points: (readonly [number, number | null])[];
  plot: Plot;
  markers?: Markers | undefined;
  showAllDots: boolean;
}) {
  const { entry, rows, points, plot, markers, showAllDots } = props;
  if (!markers && !showAllDots) return null;
  return points.map(([index, amount]) => {
    if (amount === null) return null;
    const n = markers ? sampleOf(rows[index]!, entry.key) : null;
    const thin = markers !== undefined && n !== null && n < markers.minN;
    return (
      <circle
        key={`marker-${index}`}
        className="point"
        cx={plot.x(index)}
        cy={plot.y(amount)}
        r={markers ? 4 : 3}
        fill={thin ? "var(--color-surface)" : entry.color}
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
}) {
  const { entry, rows, plot, hover, markers } = props;
  const points = rows.map(
    (row, index) => [index, cellValue(row, entry.key)] as const,
  );
  const bridges = idleBridges(points);
  const segments = runs(points);
  return (
    <g>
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

function DailySvg(props: {
  rows: Row[];
  series: Series[];
  kind: "stack" | "line";
  format: Format;
  plot: Plot;
  shown: number | null;
  active: number | null;
  markers?: Markers | undefined;
  setHover: (index: number | null) => void;
}) {
  const { rows, series, kind, format, plot, shown, active, markers, setHover } =
    props;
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
            />
          ))}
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

function useDayFocus(days: number, clearHover: () => void) {
  const [active, setActive] = useState<number | null>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      setActive(null);
      clearHover();
      return;
    }
    const move = DAY_KEYS[event.key];
    if (!move || days === 0) return;
    event.preventDefault();
    setActive(move(active, days - 1));
  };
  return {
    active,
    handlers: {
      tabIndex: days > 0 ? 0 : undefined,
      onKeyDown,
      onFocus: () => setActive((current) => current ?? 0),
      onBlur: () => setActive(null),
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
}) {
  const ref = useRef<HTMLDivElement>(null);
  const measuredWidth = useWidth(ref);
  const width = fixedWidth ?? measuredWidth;
  const panel = useContext(PanelContext);
  const [hover, setHover] = useState<number | null>(null);
  const rows = continuousDays(sparse, useContext(DayRangeContext));
  const resolvedKind = resolveChartKind(seriesKind, kind);
  const { active, handlers } = useDayFocus(rows.length, () => setHover(null));
  const plot = makePlot(
    rows,
    series,
    resolvedKind,
    { max, fixed, height },
    width,
  );
  const shown = hover ?? active;
  const shownRow = rowAt(rows, shown);
  const activeRow = rowAt(rows, active);
  const { name, legend } = chartNaming(panel, series);
  useReportSeries(series);
  if (rows.length === 0)
    return (
      <div className="chart">
        <p className="empty">No rows for the selected range.</p>
      </div>
    );
  return (
    <div
      className="chart"
      ref={ref}
      role="group"
      aria-label={`${name} daily chart`}
      {...handlers}
    >
      {legend && <Legend series={series} />}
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
          setHover={setHover}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {activeRow ? readout(activeRow, series, format, markers) : ""}
      </p>
      {shownRow && (
        <DayTooltip
          row={shownRow}
          index={shown!}
          series={series}
          format={format}
          plot={plot}
          markers={markers}
        />
      )}
    </div>
  );
}

export type BarItem = {
  key: string;
  label: ReactNode;
  value: number | null;
  color: string;
  detail?: ReactNode;
};

export function BarList({
  items,
  format,
  max,
}: {
  items: BarItem[];
  format: Format;
  max?: number;
}) {
  const top = max ?? Math.max(0, ...items.map((item) => item.value ?? 0));
  return (
    <ul className="bar-list">
      {items.map((item) => (
        <li key={item.key}>
          <span className="bar-label">{item.label}</span>
          <span className="bar-track">
            {item.value !== null && top > 0 && (
              <span
                className="bar"
                style={{
                  width: `${Math.max(0.5, (100 * item.value) / top)}%`,
                  background: item.color,
                }}
              />
            )}
            <span className="bar-value">
              {item.value === null ? "No value" : format(item.value)}
            </span>
          </span>
          {item.detail && <span className="bar-detail">{item.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

export type Column = {
  key: string;
  label: string;
  numeric?: boolean;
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

export function sortRows(rows: Row[], sort: Sort | null): Row[] {
  if (!sort) return rows;
  const sign = sort.descending ? -1 : 1;
  const sorted = rows
    .filter((row) => !pinned(row))
    .toSorted((a, b) => {
      const x = a[sort.key];
      const y = b[sort.key];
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
      aria-sort={
        active ? (sort.descending ? "descending" : "ascending") : undefined
      }
    >
      <button type="button" className="sort" onClick={toggle}>
        {column.label}
        <span className="sort-mark" aria-hidden="true">
          {active ? (sort.descending ? "▼" : "▲") : "↕"}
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
                  >
                    {column.label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {sortRows(rows, sort).map((row, index) => (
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
