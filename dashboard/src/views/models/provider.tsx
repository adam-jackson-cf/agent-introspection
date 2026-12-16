import { useState } from "react";
import type { Harness, Row } from "../../contracts";
import {
  displayHarnessLabel,
  HoverTip,
  Panel,
  Section,
  SnapshotHorizonNote,
  useView,
} from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  fmtSeconds,
  maybe,
  num,
  orDash,
  plural,
  shortTime,
} from "../../format";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  ariaSortFor,
  errorRateDigits,
  fmtAttemptKind,
  fmtErrorClass,
  fmtExactCount,
  fmtRetryModel,
  fmtThroughput,
  fmtThroughputBare,
  layoutScatterLabels,
  medianOf,
  MODEL_COLORS,
  nextSort,
  niceLinearCeiling,
  niceRateCeiling,
  sortGlyph,
  type ScatterInput,
  type SortDir,
} from "./metrics";

type LatencySortKey =
  "model" | "ttftP50" | "outputRate" | "errorRate" | "calls";
export type IncidentTab = "retries" | "errors";
type RetrySortKey =
  "harness" | "model" | "kind" | "events" | "p50" | "lastSeen";
type ErrorSortKey = "harness" | "model" | "errorClass" | "n" | "lastSeen";

const SCATTER_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Crosshair:</strong> plots models with both measured
      TTFT and ≥ 5 timed calls.{" "}
      <strong>Top-right = fastest start &amp; highest throughput</strong> (TTFT
      decreases rightward; output tok/s increases upward).
    </li>
    <li>
      <strong>Dashed crosshairs:</strong> mark active-filter medians across
      plotted models; bubble radius scales with call volume.
    </li>
    <li>
      <strong>Error encoding:</strong> solid emerald circles have zero failed
      calls; an amber outer ring flags low-frequency errors (&lt; 1% of rated
      calls); solid crimson marks ≥ 1% error rate.
    </li>
  </ul>
);

const LATENCY_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>TTFT P50 / P95:</strong> filled bar shows median time to first
      token; vertical tick (|) marks the 95th percentile (lower is better ↓).
      Both values print beside the track; extreme P95 tails above the axis cap
      clamp with ▸.
    </li>
    <li>
      <strong>Output rate &amp; call errors:</strong> weighted mean output
      throughput requires ≥ 5 timed calls (higher is better ↑); call error rate
      divides failed calls by non-cancelled rated calls (lower is better ↓).
    </li>
    <li>
      <strong>Expand any row (▸)</strong> to inspect end-to-end latency
      (P50/P95), median &amp; 10th-percentile end-to-end output rates, post-TTFT
      generation speed, disconnects, and model mismatches.
    </li>
  </ul>
);

const INCIDENTS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Switch views:</strong> toggle between{" "}
      <strong>Retry attempts</strong> (harness/model-level retries across all
      projects) and <strong>Failed calls</strong> (call-level error classes
      matching active session filters).
    </li>
    <li>
      <strong>Click any header</strong> to sort by harness, model, event count,
      wait duration, or last seen timestamp.
    </li>
  </ul>
);

type LatencyItem = {
  key: string;
  model: string;
  calls: number;
  ratedCalls: number;
  cancelledCalls: number;
  failed: number | null;
  errorRate: number | null;
  disconnects: number;
  mismatches: number;
  ttftP50: number | null;
  ttftP95: number | null;
  p50: number | null;
  p95: number | null;
  enoughCalls: number;
  enoughRateCalls: number;
  enoughGenCalls: number;
  outputRate: number | null;
  outputRateP50: number | null;
  outputRateP10: number | null;
  tpsP50: number | null;
};

export function toLatencyItems(rows: Row[]): LatencyItem[] {
  return rows.map((row, idx) => {
    const model = orDash(row["model"]);
    const calls = num(row["calls"]);
    const ratedCalls = num(row["rated_calls"]);
    const enoughCalls = num(row["enough_calls"]);
    const enoughRateCalls = num(row["enough_rate_calls"]);
    const enoughGenCalls = num(row["enough_gen_calls"]);
    return {
      key: `${model}-${idx}`,
      model,
      calls,
      ratedCalls,
      cancelledCalls: Math.max(0, calls - ratedCalls),
      failed: maybe(row["failed"]),
      errorRate: ratedCalls > 0 ? maybe(row["error_rate"]) : null,
      disconnects: num(row["disconnects"]),
      mismatches: num(row["mismatched_response_model"]),
      ttftP50: maybe(row["ttft_p50"]),
      ttftP95: maybe(row["ttft_p95"]),
      p50: maybe(row["p50"]),
      p95: maybe(row["p95"]),
      enoughCalls,
      enoughRateCalls,
      enoughGenCalls,
      outputRate: enoughCalls === 1 ? maybe(row["output_rate"]) : null,
      outputRateP50:
        enoughRateCalls === 1 ? maybe(row["output_rate_p50"]) : null,
      outputRateP10:
        enoughRateCalls === 1 ? maybe(row["output_rate_p10"]) : null,
      tpsP50: enoughGenCalls === 1 ? maybe(row["tps_p50"]) : null,
    };
  });
}

function SortHeadCell<K extends string>({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
}: {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
}) {
  const active = sort.key === colKey;
  const cls = ["models-sort-btn", numeric ? "num" : "", active ? "active" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={numeric ? "models-col-head-num" : undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <HeaderWithTip label={label} align={numeric ? "right" : "left"}>
        <button type="button" className={cls} onClick={onClick}>
          {label}
          <span className="models-sort-glyph" aria-hidden="true">
            {sortGlyph(active, sort.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </div>
  );
}

const SCATTER_W = 860;
const SCATTER_H = 332;
const SCATTER_PAD = { top: 34, right: 34, bottom: 44, left: 66 };
const SCATTER_INNER_TOP_INSET = 20;
const SCATTER_INNER_BOTTOM_INSET = 34;

function bubbleRadius(calls: number, maxCalls: number): number {
  if (maxCalls <= 0 || calls <= 0) return 6;
  const ratio = Math.sqrt(calls / maxCalls);
  return 5.5 + ratio * 10.5;
}

function scatterDotStyle(item: LatencyItem, minRateN: number) {
  const hasFailures = (item.failed ?? 0) > 0;
  const highError = (item.errorRate ?? 0) >= 1;
  const lowErrorRing = hasFailures && !highError;
  const lowSample = item.ratedCalls < minRateN;
  const fillColor = highError
    ? "var(--color-trend-worsening-emerging)"
    : "var(--color-primary)";
  const strokeColor = lowErrorRing
    ? "var(--color-trend-episodic-spike)"
    : fillColor;
  return {
    lowErrorRing,
    fill: lowSample ? "var(--color-surface)" : fillColor,
    fillOpacity: lowSample ? 1 : 0.85,
    stroke: strokeColor,
    strokeWidth: lowSample ? 2 : 1.5,
  };
}

function ScatterDotNode({
  item,
  cx,
  cy,
  r,
  isSelected,
  minRateN,
  lbl,
  onHover,
  onToggle,
}: {
  item: LatencyItem;
  cx: number;
  cy: number;
  r: number;
  isSelected: boolean;
  minRateN: number;
  lbl: ReturnType<typeof layoutScatterLabels>[number] | undefined;
  onHover: (model: string | null) => void;
  onToggle: () => void;
}) {
  const style = scatterDotStyle(item, minRateN);

  return (
    <g
      className="pm-dot-group"
      tabIndex={0}
      role="button"
      aria-label={`${item.model}: ${fmtSeconds(item.ttftP50)} median TTFT, ${Math.round(item.outputRate!)} tok/s, ${fmtCount(item.calls)} calls`}
      onMouseEnter={() => onHover(item.model)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(item.model)}
      onBlur={() => onHover(null)}
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
    >
      {isSelected && (
        <circle
          cx={cx}
          cy={cy}
          r={r + 5}
          fill="none"
          stroke="var(--color-text)"
          strokeWidth={1.5}
          strokeDasharray="3 2"
        />
      )}
      {style.lowErrorRing && (
        <circle
          cx={cx}
          cy={cy}
          r={r + 2.5}
          fill="none"
          stroke="var(--color-trend-episodic-spike)"
          strokeWidth={2}
        />
      )}
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill={style.fill}
        fillOpacity={style.fillOpacity}
        stroke={style.stroke}
        strokeWidth={style.strokeWidth}
      />
      {lbl && (
        <>
          {lbl.needsLeader && (
            <line
              className="pm-dot-leader"
              x1={cx}
              y1={cy}
              x2={lbl.leaderX}
              y2={lbl.leaderY}
            />
          )}
          <text
            className={isSelected ? "pm-dot-label is-active" : "pm-dot-label"}
            x={lbl.x}
            y={lbl.y}
            textAnchor={lbl.anchor}
          >
            {lbl.label}
          </text>
        </>
      )}
    </g>
  );
}

function ScatterLegend({
  hasLowErrorRing,
  hasHighError,
  hasLowSample,
  minRateN,
}: {
  hasLowErrorRing: boolean;
  hasHighError: boolean;
  hasLowSample: boolean;
  minRateN: number;
}) {
  return (
    <div className="aa-dot-legend">
      <span>
        <i
          className="models-scatter-legend-dot"
          style={{ background: "var(--color-primary)" }}
        />
        Zero call errors
      </span>
      {hasLowErrorRing && (
        <span>
          <i className="models-scatter-ring-dot" aria-hidden="true" />
          &lt; 1% call errors
        </span>
      )}
      {hasHighError && (
        <span>
          <i
            className="models-scatter-legend-dot"
            style={{ background: "var(--color-trend-worsening-emerging)" }}
          />
          ≥ 1% call errors
        </span>
      )}
      {hasLowSample && (
        <span>
          <i className="models-scatter-legend-dot pm-legend-hollow" />
          Low sample (&lt; {minRateN} rated)
        </span>
      )}
      <span>
        <i className="models-scatter-legend-dot pm-legend-size-dot" />
        Size = calls
      </span>
    </div>
  );
}

function LatencyScatterPanel({
  items,
  minRateN,
  activeModel,
  onSelectModel,
}: {
  items: LatencyItem[];
  minRateN: number;
  activeModel: string | null;
  onSelectModel: (model: string | null) => void;
}) {
  const [hoverModel, setHoverModel] = useState<string | null>(null);
  const plotted = items.filter(
    (item) => item.ttftP50 !== null && item.outputRate !== null,
  );
  const omitted = items.filter(
    (item) => item.ttftP50 === null || item.outputRate === null,
  );

  if (plotted.length < 2) {
    return null;
  }

  const maxTtft = niceLinearCeiling(
    plotted.map((item) => item.ttftP50!),
    2,
  );
  const tpsVals = plotted.map((item) => item.outputRate!);
  const medTps = medianOf(tpsVals) ?? 60;
  const rawMaxTps = niceLinearCeiling(tpsVals, 60);
  const robustCap = Math.max(200, niceLinearCeiling([medTps * 3], 100));
  const maxTps = Math.min(rawMaxTps, robustCap);
  const medTtft = medianOf(plotted.map((item) => item.ttftP50!)) ?? maxTtft / 2;
  const maxCalls = Math.max(1, ...plotted.map((item) => item.calls));

  const plotW = SCATTER_W - SCATTER_PAD.left - SCATTER_PAD.right;
  const plotH = SCATTER_H - SCATTER_PAD.top - SCATTER_PAD.bottom;
  const innerTop = SCATTER_PAD.top + SCATTER_INNER_TOP_INSET;
  const innerBottom =
    SCATTER_H - SCATTER_PAD.bottom - SCATTER_INNER_BOTTOM_INSET;
  const innerH = innerBottom - innerTop;
  const xOf = (ttft: number) =>
    SCATTER_PAD.left + ((maxTtft - Math.min(maxTtft, ttft)) / maxTtft) * plotW;
  const yOf = (tps: number) =>
    innerTop + ((maxTps - Math.min(maxTps, tps)) / maxTps) * innerH;

  const medX = xOf(medTtft);
  const medY = yOf(medTps);

  const scatterInputs: ScatterInput[] = plotted.map((item) => ({
    id: item.model,
    label: item.model,
    x: xOf(item.ttftP50!),
    y: yOf(item.outputRate!),
    r: bubbleRadius(item.calls, maxCalls),
  }));

  const hardObstacles = [
    {
      x1: SCATTER_PAD.left,
      y1: SCATTER_H - SCATTER_PAD.bottom - 24,
      x2: SCATTER_PAD.left + 175,
      y2: SCATTER_H - SCATTER_PAD.bottom,
    },
  ];
  const crosshairAvoid = [
    {
      x1: medX - 8,
      y1: SCATTER_PAD.top,
      x2: medX + 8,
      y2: SCATTER_H - SCATTER_PAD.bottom,
    },
    {
      x1: SCATTER_PAD.left,
      y1: medY - 8,
      x2: SCATTER_W - SCATTER_PAD.right,
      y2: medY + 8,
    },
  ];

  const labels = layoutScatterLabels(
    scatterInputs,
    {
      x1: SCATTER_PAD.left + 4,
      y1: SCATTER_PAD.top + 4,
      x2: SCATTER_W - SCATTER_PAD.right - 4,
      y2: SCATTER_H - SCATTER_PAD.bottom - 24,
    },
    hardObstacles,
    crosshairAvoid,
  );
  const labelById = new Map(labels.map((l) => [l.id, l]));

  const inspected =
    plotted.find((i) => i.model === (hoverModel ?? activeModel)) ?? plotted[0]!;
  const hasLowErrorRing = plotted.some(
    (i) => (i.failed ?? 0) > 0 && (i.errorRate ?? 0) < 1,
  );
  const hasHighError = plotted.some((i) => (i.errorRate ?? 0) >= 1);
  const hasLowSample = plotted.some((i) => i.ratedCalls < minRateN);

  return (
    <Panel
      title="Responsiveness vs. throughput map"
      titleTip="4-quadrant provider map positioning models by median time to first token (faster right →) against output generation throughput (faster up ↑)."
      source="provider_latency"
      signals={["provider.ttft", "provider.throughput", "provider.calls"]}
      span={12}
      zone="breakdown"
      dataQ="Q14"
      hideContributors
      chartGuide={SCATTER_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Plotted models:</strong> {fmtCount(plotted.length)} of{" "}
            {fmtCount(items.length)} models with measured TTFT and ≥ 5 timed
            calls.
          </li>
          <li>
            <strong>Click any bubble</strong> to highlight and expand its full
            call-level breakdown row below.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote
        dataset="provider_latency"
        subject="Responsiveness & throughput map"
      />
      <div className="pm-scatter-wrap">
        <div className="pm-top-bar">
          <ScatterLegend
            hasLowErrorRing={hasLowErrorRing}
            hasHighError={hasHighError}
            hasLowSample={hasLowSample}
            minRateN={minRateN}
          />
          <div className="pm-readout" aria-live="polite">
            <strong>{inspected.model}</strong> · {fmtCount(inspected.calls)}{" "}
            calls · {fmtSeconds(inspected.ttftP50)} TTFT (
            {fmtSeconds(inspected.ttftP95)} P95) ·{" "}
            {Math.round(inspected.outputRate!)} tok/s ·{" "}
            {fmtCount(inspected.failed ?? 0)} errors
          </div>
        </div>

        <div className="pm-svg-frame">
          <div className="models-scatter-head">
            <span>
              Active-filter models with measured TTFT &amp; ≥ 5 timed calls
            </span>
            <span>Top-right = fast start &amp; high throughput</span>
          </div>
          <svg
            className="pm-scatter-svg"
            viewBox={`0 0 ${SCATTER_W} ${SCATTER_H}`}
            role="img"
            aria-label="Provider responsiveness vs throughput quadrant map"
          >
            <rect
              className="pm-quad-good"
              x={medX}
              y={SCATTER_PAD.top}
              width={Math.max(0, SCATTER_W - SCATTER_PAD.right - medX)}
              height={Math.max(0, medY - SCATTER_PAD.top)}
            />
            <rect
              className="pm-quad-watch"
              x={SCATTER_PAD.left}
              y={medY}
              width={Math.max(0, medX - SCATTER_PAD.left)}
              height={Math.max(0, SCATTER_H - SCATTER_PAD.bottom - medY)}
            />
            <rect
              x={SCATTER_PAD.left}
              y={SCATTER_PAD.top}
              width={plotW}
              height={plotH}
              fill="none"
              stroke="var(--color-rule)"
              strokeWidth={1}
            />
            <line
              className="pm-crosshair"
              x1={medX}
              y1={SCATTER_PAD.top}
              x2={medX}
              y2={SCATTER_H - SCATTER_PAD.bottom}
            />
            <line
              className="pm-crosshair"
              x1={SCATTER_PAD.left}
              y1={medY}
              x2={SCATTER_W - SCATTER_PAD.right}
              y2={medY}
            />
            <text
              className="pm-quad-label pm-quad-label-good"
              x={SCATTER_W - SCATTER_PAD.right}
              y={SCATTER_PAD.top - 10}
              textAnchor="end"
            >
              Fast &amp; responsive
            </text>
            <text
              className="pm-quad-label pm-quad-label-watch"
              x={SCATTER_PAD.left + 8}
              y={SCATTER_H - SCATTER_PAD.bottom - 7}
              textAnchor="start"
            >
              Slow start &amp; lower rate
            </text>

            <text
              className="pm-axis-tick"
              x={SCATTER_PAD.left - 8}
              y={innerTop + 4}
              textAnchor="end"
            >
              {Math.round(maxTps)}
            </text>
            <text
              className="pm-axis-tick pm-axis-med"
              x={SCATTER_PAD.left - 8}
              y={medY + 4}
              textAnchor="end"
            >
              {Math.round(medTps)}
            </text>
            <text
              className="pm-axis-tick"
              x={SCATTER_PAD.left - 8}
              y={innerBottom + 4}
              textAnchor="end"
            >
              0
            </text>
            <text
              className="pm-axis-title"
              x={16}
              y={SCATTER_PAD.top + plotH / 2}
              textAnchor="middle"
              transform={`rotate(-90 16 ${SCATTER_PAD.top + plotH / 2})`}
            >
              Output tok/s (faster up ↑)
            </text>

            <text
              className="pm-axis-tick"
              x={SCATTER_PAD.left}
              y={SCATTER_H - SCATTER_PAD.bottom + 16}
              textAnchor="start"
            >
              {fmtSeconds(maxTtft)}
            </text>
            <text
              className="pm-axis-tick pm-axis-med"
              x={medX}
              y={SCATTER_H - SCATTER_PAD.bottom + 16}
              textAnchor="middle"
            >
              Med {fmtSeconds(medTtft)}
            </text>
            <text
              className="pm-axis-tick"
              x={SCATTER_W - SCATTER_PAD.right}
              y={SCATTER_H - SCATTER_PAD.bottom + 16}
              textAnchor="end"
            >
              0 s
            </text>
            <text
              className="pm-axis-title"
              x={SCATTER_PAD.left + plotW / 2}
              y={SCATTER_H - 8}
              textAnchor="middle"
            >
              Median time to first token — TTFT (faster right →)
            </text>

            {plotted.map((item) => (
              <ScatterDotNode
                key={item.key}
                item={item}
                cx={xOf(item.ttftP50!)}
                cy={yOf(item.outputRate!)}
                r={bubbleRadius(item.calls, maxCalls)}
                isSelected={
                  hoverModel === item.model || activeModel === item.model
                }
                minRateN={minRateN}
                lbl={labelById.get(item.model)}
                onHover={setHoverModel}
                onToggle={() =>
                  onSelectModel(activeModel === item.model ? null : item.model)
                }
              />
            ))}
          </svg>
        </div>

        {omitted.length > 0 && (
          <div className="models-panel-foot">
            <span>
              {plural(omitted.length, "model")} omitted from map (unmeasured
              TTFT or &lt; 5 timed calls:{" "}
              {omitted.map((m) => m.model).join(", ")}) — all{" "}
              {fmtCount(items.length)} shown in the breakdown below.
            </span>
          </div>
        )}
      </div>
    </Panel>
  );
}

const LATENCY_COMPARATORS: Record<
  LatencySortKey,
  (a: LatencyItem, b: LatencyItem, dir: SortDir) => number
> = {
  model: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.model.localeCompare(b.model),
  ttftP50: (a, b, dir) => compareNullableNumber(a.ttftP50, b.ttftP50, dir),
  outputRate: (a, b, dir) =>
    compareNullableNumber(a.outputRate, b.outputRate, dir),
  errorRate: (a, b, dir) =>
    compareNullableNumber(a.errorRate, b.errorRate, dir),
  calls: (a, b, dir) => compareNullableNumber(a.calls, b.calls, dir),
};

export function sortLatencyItems(
  items: LatencyItem[],
  sort: { key: LatencySortKey; dir: SortDir },
): LatencyItem[] {
  const cmp = LATENCY_COMPARATORS[sort.key];
  return items.toSorted((a, b) => cmp(a, b, sort.dir));
}

const fmtDrawerRate = (val: number | null, ok: number): string =>
  ok === 1 && val !== null ? `${fmtThroughputBare(val, ok)} tok/s` : "—";

function LatencyDrawer({ item }: { item: LatencyItem }) {
  return (
    <div className="models-row-drawer">
      <dl className="models-drawer-dl models-drawer-dl-grid">
        <div className="models-drawer-item">
          <dt>End-to-end P50</dt>
          <dd>{fmtSeconds(item.p50)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>End-to-end P95</dt>
          <dd>{fmtSeconds(item.p95)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>
            <HoverTip
              align="left"
              underline
              tip="Per-call median (P50) output tokens / total call duration across calls emitting ≥ 50 output tokens; differs slightly from the weighted mean Output rate in the row above."
            >
              <span tabIndex={0}>Median rate (P50)</span>
            </HoverTip>
          </dt>
          <dd>{fmtDrawerRate(item.outputRateP50, item.enoughRateCalls)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>
            <HoverTip
              align="left"
              underline
              tip="10th-percentile (slowest tail) end-to-end throughput across calls emitting ≥ 50 output tokens."
            >
              <span tabIndex={0}>Tail rate (P10)</span>
            </HoverTip>
          </dt>
          <dd>{fmtDrawerRate(item.outputRateP10, item.enoughRateCalls)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>
            <HoverTip
              align="left"
              underline
              tip="Median token generation speed after the first token arrives: output tokens / (duration − TTFT), excluding initial prompt-processing wait."
            >
              <span tabIndex={0}>Post-TTFT gen P50</span>
            </HoverTip>
          </dt>
          <dd>{fmtDrawerRate(item.tpsP50, item.enoughGenCalls)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>
            <HoverTip
              align="left"
              underline
              tip="Non-cancelled calls used as the error-rate denominator vs. total calls recorded."
            >
              <span tabIndex={0}>Rated / total calls</span>
            </HoverTip>
          </dt>
          <dd>
            {fmtExactCount(item.ratedCalls)} / {fmtExactCount(item.calls)}
            {item.cancelledCalls > 0
              ? ` (${fmtExactCount(item.cancelledCalls)} cancelled)`
              : ""}
          </dd>
        </div>
        <div className="models-drawer-item">
          <dt>Disconnects</dt>
          <dd>{fmtCount(item.disconnects)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>
            <HoverTip
              align="right"
              underline
              tip="Calls where the provider response reported a different model ID than requested."
            >
              <span tabIndex={0}>Model mismatches</span>
            </HoverTip>
          </dt>
          <dd>{fmtCount(item.mismatches)}</dd>
        </div>
      </dl>
    </div>
  );
}

const barPct = (val: number | null, max: number): number =>
  val !== null && max > 0 ? Math.min(100, (val / max) * 100) : 0;

function TtftBarCell({
  item,
  maxTtft,
}: {
  item: LatencyItem;
  maxTtft: number;
}) {
  const ttftPct = barPct(item.ttftP50, maxTtft);
  const p95Pct = item.ttftP95 !== null ? barPct(item.ttftP95, maxTtft) : null;
  const p95Capped = item.ttftP95 !== null && item.ttftP95 > maxTtft;
  const valText =
    item.ttftP95 !== null
      ? `${fmtSeconds(item.ttftP50)} / ${fmtSeconds(item.ttftP95)}`
      : fmtSeconds(item.ttftP50);

  return (
    <div
      className="models-bar-host"
      role="cell"
      aria-label={item.ttftP50 === null ? "TTFT unmeasured" : undefined}
    >
      {item.ttftP50 !== null && (
        <HoverTip
          align="center"
          tip={`Median TTFT: ${fmtSeconds(item.ttftP50)} · 95th pct TTFT: ${fmtSeconds(item.ttftP95)} (lower is better ↓).`}
        >
          <div className="models-bar-cell">
            <div className="models-bar-track" aria-hidden="true">
              <span
                className="models-bar-fill"
                style={{ width: `${ttftPct}%`, background: MODEL_COLORS.ttft }}
              />
              {p95Pct !== null && (
                <span
                  className="models-bar-tick"
                  style={{ left: `${p95Pct}%` }}
                />
              )}
            </div>
            <span className="models-bar-val models-bar-val-wide">
              {valText}
              {p95Capped && (
                <span
                  className="models-cap-mark"
                  aria-label="P95 exceeds bar scale"
                >
                  ▸
                </span>
              )}
            </span>
          </div>
        </HoverTip>
      )}
    </div>
  );
}

function ThroughputBarCell({
  item,
  maxTps,
}: {
  item: LatencyItem;
  maxTps: number;
}) {
  const capped = item.outputRate !== null && item.outputRate > maxTps;
  return (
    <div
      className="models-bar-host"
      role="cell"
      aria-label={
        item.outputRate === null
          ? "Throughput unmeasured (< 5 timed calls)"
          : undefined
      }
    >
      {item.outputRate !== null && (
        <HoverTip
          align="center"
          tip={`Weighted mean output throughput: ${fmtThroughput(item.outputRate, item.enoughCalls)} across timed calls (higher is better ↑).`}
        >
          <div className="models-bar-cell">
            <div className="models-bar-track" aria-hidden="true">
              <span
                className="models-bar-fill"
                style={{
                  width: `${barPct(item.outputRate, maxTps)}%`,
                  background: MODEL_COLORS.throughput,
                }}
              />
            </div>
            <span className="models-bar-val models-bar-val-tps">
              {fmtThroughput(item.outputRate, item.enoughCalls)}
              {capped && (
                <span
                  className="models-cap-mark"
                  aria-label="exceeds bar scale"
                >
                  ▸
                </span>
              )}
            </span>
          </div>
        </HoverTip>
      )}
    </div>
  );
}

function callErrorTip(
  item: LatencyItem,
  lowRated: boolean,
  minRateN: number,
): string {
  if (item.ratedCalls === 0) {
    return `Unavailable — all ${plural(item.calls, "call")} cancelled (0 rated calls).`;
  }
  const cancelNote =
    item.cancelledCalls > 0
      ? ` (${fmtExactCount(item.cancelledCalls)} cancelled excluded from rate)`
      : "";
  const lowNote = lowRated ? ` — low sample (< ${minRateN} rated)` : "";
  return `${fmtExactCount(item.failed ?? 0)} failed of ${fmtExactCount(item.ratedCalls)} rated calls${cancelNote}${lowNote}.`;
}

function callErrorLabel(item: LatencyItem): string {
  if (item.errorRate === null) return "Unavailable (n=0)";
  return fmtPct(item.errorRate, errorRateDigits(item.errorRate));
}

function CallErrorBarCell({
  item,
  maxErr,
  minRateN,
}: {
  item: LatencyItem;
  maxErr: number;
  minRateN: number;
}) {
  const lowRated = item.ratedCalls > 0 && item.ratedCalls < minRateN;
  const capped = (item.errorRate ?? 0) > maxErr;
  const fillCls = lowRated
    ? "models-bar-fill models-bar-fill-muted"
    : "models-bar-fill";
  const valCls = lowRated
    ? "models-bar-val models-bar-val-muted"
    : "models-bar-val";

  return (
    <div
      className="models-bar-host"
      role="cell"
      aria-label={
        item.ratedCalls === 0
          ? `Unavailable (n=0): ${item.calls} cancelled calls`
          : undefined
      }
    >
      <HoverTip align="right" tip={callErrorTip(item, lowRated, minRateN)}>
        {item.errorRate !== null ? (
          <div className="models-bar-cell">
            <div className="models-bar-track" aria-hidden="true">
              <span
                className={fillCls}
                style={{
                  width: `${barPct(item.errorRate, maxErr)}%`,
                  background: MODEL_COLORS.callError,
                }}
              />
            </div>
            <span className={valCls}>
              {callErrorLabel(item)}
              {capped && (
                <span
                  className="models-cap-mark"
                  aria-label="exceeds bar scale"
                >
                  ▸
                </span>
              )}
            </span>
          </div>
        ) : (
          <span className="models-unrated-note" tabIndex={0}>
            Unavailable (n=0)
          </span>
        )}
      </HoverTip>
    </div>
  );
}

function LatencyRow({
  item,
  maxTtft,
  maxTps,
  maxErr,
  minRateN,
  expanded,
  onToggle,
}: {
  item: LatencyItem;
  maxTtft: number;
  maxTps: number;
  maxErr: number;
  minRateN: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const lowRated = item.ratedCalls > 0 && item.ratedCalls < minRateN;
  return (
    <div
      className={expanded ? "models-row-wrap is-expanded" : "models-row-wrap"}
      role="rowgroup"
    >
      <div className="models-list-row models-latency-row" role="row">
        <div className="models-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} latency details for ${item.model}`}
            onClick={onToggle}
          >
            <ExpandChevron open={expanded} />
          </button>
          <span className="models-entity-primary" title={item.model}>
            {item.model}
          </span>
        </div>
        <TtftBarCell item={item} maxTtft={maxTtft} />
        <ThroughputBarCell item={item} maxTps={maxTps} />
        <CallErrorBarCell item={item} maxErr={maxErr} minRateN={minRateN} />
        <div className="models-num-cell" role="cell">
          {lowRated && (
            <span className="models-low-diamond" aria-label="low sample" />
          )}
          {fmtCount(item.calls)}
        </div>
      </div>
      {expanded && <LatencyDrawer item={item} />}
    </div>
  );
}

function LatencyLegend({
  maxTtft,
  maxTps,
  maxErr,
  hasLow,
  hasCapped,
  minRateN,
}: {
  maxTtft: number;
  maxTps: number;
  maxErr: number;
  hasLow: boolean;
  hasCapped: boolean;
  minRateN: number;
}) {
  return (
    <div className="aa-dot-legend">
      <span>
        <i style={{ background: MODEL_COLORS.ttft }} />
        Median TTFT (0–{fmtSeconds(maxTtft)}, lower ↓)
      </span>
      <span>
        <i className="models-legend-tick" aria-hidden="true" />
        95th pct TTFT
      </span>
      <span>
        <i style={{ background: MODEL_COLORS.throughput }} />
        <HoverTip
          align="center"
          underline
          tip="Weighted mean output tokens / total duration across timed calls (≥ 5 timed calls required). Expand any row for per-call median and post-TTFT generation speeds."
        >
          <span tabIndex={0}>
            Mean output (0–{Math.round(maxTps)} tok/s, higher ↑)
          </span>
        </HoverTip>
      </span>
      <span>
        <i style={{ background: MODEL_COLORS.callError }} />
        <HoverTip
          align="center"
          underline
          tip="Failed calls divided by rated (non-cancelled) calls. User-cancelled requests are excluded from the denominator."
        >
          <span tabIndex={0}>Call error (0–{maxErr}% of rated, lower ↓)</span>
        </HoverTip>
      </span>
      {hasLow && (
        <span>
          <i className="key-hollow-diamond" aria-hidden="true" />
          <i className="models-legend-muted" aria-hidden="true" />
          <HoverTip
            align="right"
            underline
            tip={`Models with fewer than ${minRateN} rated (non-cancelled) calls.`}
          >
            <span tabIndex={0}>Low sample (&lt; {minRateN} rated)</span>
          </HoverTip>
        </span>
      )}
      {hasCapped && <span>▸ Exceeds scale cap</span>}
    </div>
  );
}

function LatencyComparisonPanel({
  items,
  minRateN,
  expandedModel,
  onToggleModel,
}: {
  items: LatencyItem[];
  minRateN: number;
  expandedModel: string | null;
  onToggleModel: (model: string | null) => void;
}) {
  const [sort, setSort] = useState<{ key: LatencySortKey; dir: SortDir }>({
    key: "calls",
    dir: "desc",
  });

  const sorted = sortLatencyItems(items, sort);
  const qualifying = items.filter((i) => i.ratedCalls >= minRateN);
  const errSource = qualifying.length > 0 ? qualifying : items;
  // Calibrate TTFT ceiling to typical P95 (capped at 10s) so P50 bars stay legible
  const maxTtft = niceLinearCeiling(
    items.map((i) => Math.max(i.ttftP50 ?? 0, Math.min(i.ttftP95 ?? 0, 10))),
    5,
  );
  const measuredTps = items
    .map((i) => i.outputRate)
    .filter((v): v is number => v !== null && v > 0);
  const medTableTps = medianOf(measuredTps) ?? 100;
  const rawTableTps = niceLinearCeiling(measuredTps, 100);
  const maxTps = Math.min(
    rawTableTps,
    Math.max(200, niceLinearCeiling([medTableTps * 3], 100)),
  );
  const maxErr = niceRateCeiling(
    errSource.map((i) => i.errorRate ?? 0),
    5,
  );
  const hasLow = items.some((i) => i.ratedCalls > 0 && i.ratedCalls < minRateN);
  const hasCapped = items.some(
    (i) =>
      (i.ttftP95 !== null && i.ttftP95 > maxTtft) ||
      (i.outputRate !== null && i.outputRate > maxTps) ||
      (i.errorRate !== null && i.errorRate > maxErr),
  );

  return (
    <Panel
      title="Call-level latency, throughput & errors"
      titleTip="Per-model time to first token (TTFT P50 / P95), weighted output throughput, and non-cancelled call error rate across selected harnesses."
      source="provider_latency"
      signals={[
        "provider.latency",
        "provider.ttft",
        "provider.throughput",
        "provider.calls",
        "provider.error_rate",
        "provider.model_conformance",
      ]}
      span={12}
      zone="breakdown"
      dataQ="Q14"
      hideContributors
      chartGuide={LATENCY_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Error rate denominator:</strong> divides failed calls by
            non-cancelled <strong>rated calls</strong>, which can be slightly
            lower than total <strong>Calls</strong> when requests are cancelled.
          </li>
          <li>
            <strong>Minimum timed calls:</strong> output throughput requires ≥ 5
            timed calls; blank cells indicate unmeasured TTFT or insufficient
            timed calls.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote
        dataset="provider_latency"
        subject="Call-level latency, throughput & errors"
      />
      {sorted.length === 0 ? (
        <p className="empty">No provider latency rows in the selected range.</p>
      ) : (
        <>
          <LatencyLegend
            maxTtft={maxTtft}
            maxTps={maxTps}
            maxErr={maxErr}
            hasLow={hasLow}
            hasCapped={hasCapped}
            minRateN={minRateN}
          />

          <div
            className="models-list"
            role="table"
            aria-label="Provider latency and throughput by model"
          >
            <div className="models-list-head models-latency-head" role="row">
              <SortHeadCell
                label="Model"
                colKey="model"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "model", "asc"))}
              />
              <SortHeadCell
                label="TTFT P50 / P95"
                colKey="ttftP50"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "ttftP50", "asc"))}
              />
              <SortHeadCell
                label="Output rate"
                colKey="outputRate"
                sort={sort}
                onClick={() =>
                  setSort((s) => nextSort(s, "outputRate", "desc"))
                }
              />
              <SortHeadCell
                label="Call errors"
                colKey="errorRate"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "errorRate", "desc"))}
              />
              <SortHeadCell
                label="Calls"
                colKey="calls"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "calls", "desc"))}
              />
            </div>
            {sorted.map((item) => (
              <LatencyRow
                key={item.key}
                item={item}
                maxTtft={maxTtft}
                maxTps={maxTps}
                maxErr={maxErr}
                minRateN={minRateN}
                expanded={expandedModel === item.model}
                onToggle={() =>
                  onToggleModel(
                    expandedModel === item.model ? null : item.model,
                  )
                }
              />
            ))}
          </div>

          <div className="models-panel-foot">
            <span>
              {plural(sorted.length, "model")} in scope. Blank TTFT = not
              emitted; blank output rate = fewer than 5 timed calls (omitted
              from scatter map above). Rated calls exclude cancelled requests.
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

type RetryRow = {
  key: string;
  harnessName: string;
  modelText: string;
  modelUnattributed: boolean;
  kindLabel: string;
  events: number;
  p50: number | null;
  p95: number | null;
  lastSeenRaw: string;
  lastSeenText: string;
};

type ErrorRow = {
  key: string;
  harnessName: string;
  model: string;
  errorClass: string;
  n: number;
  lastSeenRaw: string;
  lastSeenText: string;
};

export function toRetryRows(rows: Row[]): RetryRow[] {
  return rows.map((row, idx) => {
    const rawH = String(row["harness"] ?? "");
    const model = fmtRetryModel(row["model"]);
    const rawSeen = String(row["last_seen"] ?? "");
    return {
      key: `${rawH}-${model.text}-${String(row["kind"] ?? "")}-${idx}`,
      harnessName: rawH ? displayHarnessLabel(rawH as Harness) : "—",
      modelText: model.text,
      modelUnattributed: model.unattributed,
      kindLabel: fmtAttemptKind(row["kind"]),
      events: num(row["events"]),
      p50: maybe(row["p50_seconds"]),
      p95: maybe(row["p95_seconds"]),
      lastSeenRaw: rawSeen,
      lastSeenText: shortTime(rawSeen),
    };
  });
}

function toErrorRows(rows: Row[]): ErrorRow[] {
  return rows.map((row, idx) => {
    const rawH = String(row["harness"] ?? "");
    const rawSeen = String(row["last_seen"] ?? "");
    return {
      key: `${rawH}-${String(row["model"] ?? "")}-${String(row["error_class"] ?? "")}-${idx}`,
      harnessName: rawH ? displayHarnessLabel(rawH as Harness) : "—",
      model: orDash(row["model"]),
      errorClass: fmtErrorClass(row["error_class"]),
      n: num(row["n"]),
      lastSeenRaw: rawSeen,
      lastSeenText: shortTime(rawSeen),
    };
  });
}

const RETRY_COMPARATORS: Record<
  RetrySortKey,
  (a: RetryRow, b: RetryRow, dir: SortDir) => number
> = {
  harness: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.harnessName.localeCompare(b.harnessName),
  model: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.modelText.localeCompare(b.modelText),
  kind: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.kindLabel.localeCompare(b.kindLabel),
  events: (a, b, dir) => compareNullableNumber(a.events, b.events, dir),
  p50: (a, b, dir) => compareNullableNumber(a.p50, b.p50, dir),
  lastSeen: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.lastSeenRaw.localeCompare(b.lastSeenRaw),
};

export function sortRetries(
  items: RetryRow[],
  sort: { key: RetrySortKey; dir: SortDir },
): RetryRow[] {
  const cmp = RETRY_COMPARATORS[sort.key];
  return items.toSorted((a, b) => cmp(a, b, sort.dir));
}

const ERROR_COMPARATORS: Record<
  ErrorSortKey,
  (a: ErrorRow, b: ErrorRow, dir: SortDir) => number
> = {
  harness: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.harnessName.localeCompare(b.harnessName),
  model: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.model.localeCompare(b.model),
  errorClass: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.errorClass.localeCompare(b.errorClass),
  n: (a, b, dir) => compareNullableNumber(a.n, b.n, dir),
  lastSeen: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.lastSeenRaw.localeCompare(b.lastSeenRaw),
};

function sortErrors(
  items: ErrorRow[],
  sort: { key: ErrorSortKey; dir: SortDir },
): ErrorRow[] {
  const cmp = ERROR_COMPARATORS[sort.key];
  return items.toSorted((a, b) => cmp(a, b, sort.dir));
}

function RetriesTable({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState<{ key: RetrySortKey; dir: SortDir }>({
    key: "events",
    dir: "desc",
  });
  const items = sortRetries(toRetryRows(rows), sort);
  if (items.length === 0) {
    return <p className="empty">Zero recorded retry attempts in scope.</p>;
  }
  const scaleMax = niceLinearCeiling(
    items.map((r) => r.events),
    10,
  );
  return (
    <>
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: MODEL_COLORS.retries }} />
          Retry events (0–{fmtCount(scaleMax)} events, lower ↓)
        </span>
        <span>
          <i style={{ background: "var(--color-raised)" }} />
          Unfilled track = scale max
        </span>
      </div>
      <div
        className="models-list"
        role="table"
        aria-label="Provider retry attempts"
      >
        <div className="models-list-head models-retries-head" role="row">
          <SortHeadCell
            label="Harness"
            colKey="harness"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "harness", "asc"))}
          />
          <SortHeadCell
            label="Model"
            colKey="model"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "model", "asc"))}
          />
          <SortHeadCell
            label="Attempt kind"
            colKey="kind"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "kind", "asc"))}
          />
          <SortHeadCell
            label="Events"
            colKey="events"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "events", "desc"))}
          />
          <SortHeadCell
            label="Wait P50 / P95"
            colKey="p50"
            sort={sort}
            numeric
            onClick={() => setSort((s) => nextSort(s, "p50", "desc"))}
          />
          <SortHeadCell
            label="Last seen (UTC)"
            colKey="lastSeen"
            sort={sort}
            numeric
            onClick={() => setSort((s) => nextSort(s, "lastSeen", "desc"))}
          />
        </div>
        {items.map((item) => (
          <div
            key={item.key}
            className="models-list-row models-retries-row"
            role="row"
          >
            <div className="models-text-cell" role="cell">
              {item.harnessName}
            </div>
            <div
              className={
                item.modelUnattributed
                  ? "models-text-cell models-text-muted"
                  : "models-mono-cell"
              }
              role="cell"
              title={
                item.modelUnattributed
                  ? "Harness emitted this retry event without a model identifier"
                  : item.modelText
              }
            >
              {item.modelText}
            </div>
            <div className="models-text-cell" role="cell">
              {item.kindLabel}
            </div>
            <div className="models-bar-cell" role="cell">
              <div className="models-bar-track" aria-hidden="true">
                <span
                  className="models-bar-fill"
                  style={{
                    width: `${barPct(item.events, scaleMax)}%`,
                    background: MODEL_COLORS.retries,
                  }}
                />
              </div>
              <span className="models-bar-val">{fmtCount(item.events)}</span>
            </div>
            <div className="models-num-cell" role="cell">
              {item.p50 !== null
                ? `${fmtSeconds(item.p50)} / ${fmtSeconds(item.p95)}`
                : ""}
            </div>
            <div className="models-num-cell" role="cell">
              {item.lastSeenText}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function ErrorsTable({
  rows,
  skippedHistorical,
}: {
  rows: Row[];
  skippedHistorical: boolean;
}) {
  const [sort, setSort] = useState<{ key: ErrorSortKey; dir: SortDir }>({
    key: "n",
    dir: "desc",
  });
  const items = sortErrors(toErrorRows(rows), sort);
  if (items.length === 0) {
    if (skippedHistorical) {
      return (
        <p className="empty">
          Unavailable (&gt;90d) — call-level error classes are only available
          inside the live diagnostic horizon.
        </p>
      );
    }
    return <p className="empty">Zero failed model calls in scope.</p>;
  }
  const scaleMax = niceLinearCeiling(
    items.map((r) => r.n),
    5,
  );
  return (
    <>
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: MODEL_COLORS.callError }} />
          Failed calls (0–{fmtCount(scaleMax)} calls, lower ↓)
        </span>
        <span>
          <i style={{ background: "var(--color-raised)" }} />
          Unfilled track = scale max
        </span>
      </div>
      <div
        className="models-list"
        role="table"
        aria-label="Provider failed calls"
      >
        <div className="models-list-head models-errors-head" role="row">
          <SortHeadCell
            label="Harness"
            colKey="harness"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "harness", "asc"))}
          />
          <SortHeadCell
            label="Model"
            colKey="model"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "model", "asc"))}
          />
          <SortHeadCell
            label="Error class"
            colKey="errorClass"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "errorClass", "asc"))}
          />
          <SortHeadCell
            label="Failed calls"
            colKey="n"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "n", "desc"))}
          />
          <SortHeadCell
            label="Last seen (UTC)"
            colKey="lastSeen"
            sort={sort}
            numeric
            onClick={() => setSort((s) => nextSort(s, "lastSeen", "desc"))}
          />
        </div>
        {items.map((item) => (
          <div
            key={item.key}
            className="models-list-row models-errors-row"
            role="row"
          >
            <div className="models-text-cell" role="cell">
              {item.harnessName}
            </div>
            <div className="models-mono-cell" role="cell" title={item.model}>
              {item.model}
            </div>
            <div className="models-text-cell" role="cell">
              {item.errorClass}
            </div>
            <div className="models-bar-cell" role="cell">
              <div className="models-bar-track" aria-hidden="true">
                <span
                  className="models-bar-fill"
                  style={{
                    width: `${barPct(item.n, scaleMax)}%`,
                    background: MODEL_COLORS.callError,
                  }}
                />
              </div>
              <span className="models-bar-val">{fmtCount(item.n)}</span>
            </div>
            <div className="models-num-cell" role="cell">
              {item.lastSeenText}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function incidentsFootNote(opts: {
  subTab: IncidentTab;
  retryEvents: number;
  retryGroups: number;
  failedCalls: number;
  errorGroups: number;
  errorsSkippedHistorical: boolean;
}): string {
  if (opts.subTab === "retries") {
    return `${plural(opts.retryEvents, "retry event")} across ${plural(opts.retryGroups, "group")}. All projects (not bucket-filtered); scoped by time range and harness. Blank wait = duration not emitted.`;
  }
  if (opts.errorsSkippedHistorical && opts.errorGroups === 0) {
    return "Failed call error classes skipped beyond the 90-day live diagnostic horizon.";
  }
  return `${plural(opts.failedCalls, "failed call")} across ${plural(opts.errorGroups, "error group")} matching active session and bucket filters.`;
}

function ProviderIncidentsPanel({
  providerRetries,
  providerErrors,
  initialSubTab = "retries",
}: {
  providerRetries: Row[];
  providerErrors: Row[];
  initialSubTab?: IncidentTab | undefined;
}) {
  const { datasetStatus } = useView();
  const [subTab, setSubTab] = useState<IncidentTab>(initialSubTab);
  const retryEvents = providerRetries.reduce((s, r) => s + num(r["events"]), 0);
  const failedCalls = providerErrors.reduce((s, r) => s + num(r["n"]), 0);
  const errorsSkippedHistorical =
    datasetStatus?.["provider_errors"] === "skipped_historical";

  return (
    <Panel
      title="Provider retries & failed calls"
      titleTip="Recorded model call retry attempts (all projects, scoped by time range and harness) and failed call error classes (session-scoped)."
      source={subTab === "retries" ? "provider_retries" : "provider_errors"}
      signals={
        subTab === "retries" ? ["provider.retries"] : ["provider.error_rate"]
      }
      span={12}
      zone="breakdown"
      dataQ="Q14"
      hideContributors
      chartGuide={INCIDENTS_GUIDE}
      headerAction={
        <div
          className="models-seg"
          role="group"
          aria-label="Provider incident view"
        >
          <button
            type="button"
            className={
              subTab === "retries" ? "models-seg-btn active" : "models-seg-btn"
            }
            data-label="Retry attempts"
            aria-pressed={subTab === "retries"}
            onClick={() => setSubTab("retries")}
          >
            Retry attempts
          </button>
          <button
            type="button"
            className={
              subTab === "errors" ? "models-seg-btn active" : "models-seg-btn"
            }
            data-label="Failed calls"
            aria-pressed={subTab === "errors"}
            onClick={() => setSubTab("errors")}
          >
            Failed calls
          </button>
        </div>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Retry scope:</strong> retry attempts are logged at the
            harness and model level across all projects in the selected UTC
            range (project bucket filters do not apply).
          </li>
          <li>
            <strong>Failed call scope:</strong> failed model calls match the
            active session, harness, and project bucket filters.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote
        dataset={subTab === "retries" ? "provider_retries" : "provider_errors"}
        subject={
          subTab === "retries"
            ? "Provider retry attempts"
            : "Failed call error classes"
        }
      />
      {subTab === "retries" ? (
        <RetriesTable rows={providerRetries} />
      ) : (
        <ErrorsTable
          rows={providerErrors}
          skippedHistorical={errorsSkippedHistorical}
        />
      )}
      <div className="models-panel-foot">
        <span>
          {incidentsFootNote({
            subTab,
            retryEvents,
            retryGroups: providerRetries.length,
            failedCalls,
            errorGroups: providerErrors.length,
            errorsSkippedHistorical,
          })}
        </span>
      </div>
    </Panel>
  );
}

export function ModelsProviderTab({
  providerLatency,
  providerRetries,
  providerErrors,
  minRateN,
  initialIncidentTab,
  initialExpandedModel = null,
}: {
  providerLatency: Row[];
  providerRetries: Row[];
  providerErrors: Row[];
  minRateN: number;
  initialIncidentTab?: IncidentTab | undefined;
  initialExpandedModel?: string | null | undefined;
}) {
  const [expandedModel, setExpandedModel] = useState<string | null>(
    initialExpandedModel,
  );
  const items = toLatencyItems(providerLatency);

  return (
    <Section zone="breakdown" dataQ="Q14" hideContributors>
      <LatencyScatterPanel
        items={items}
        minRateN={minRateN}
        activeModel={expandedModel}
        onSelectModel={setExpandedModel}
      />
      <LatencyComparisonPanel
        items={items}
        minRateN={minRateN}
        expandedModel={expandedModel}
        onToggleModel={setExpandedModel}
      />
      <ProviderIncidentsPanel
        providerRetries={providerRetries}
        providerErrors={providerErrors}
        initialSubTab={initialIncidentTab}
      />
    </Section>
  );
}
