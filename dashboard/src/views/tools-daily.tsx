import { useState, type ReactNode } from "react";
import { DailyChart, idleBridges } from "../charts";
import type { Row } from "../contracts";
import { Panel, Section, useView } from "../components";
import { fmtCount, fmtPct, maybe, num } from "../format";
import {
  buildToolsDailyRows,
  fmtRateAxis,
  fmtShortIsoDay,
  niceFineRateMax,
  niceScaleCeiling,
  signedPpText,
} from "./tools-helpers";

const TOOL_FAIL_SERIES = [
  {
    key: "failure_rate",
    label: "Explicit tool failure",
    color: "var(--color-theme-tools)",
  },
];

const ENV_FAIL_SERIES = [
  {
    key: "env_failure_rate",
    label: "Environment failure",
    color: "var(--color-cat-3)",
  },
];

const DAILY_CALLS_SERIES = [
  {
    key: "tool_calls",
    label: "Root tool calls",
    color: "var(--color-primary)",
  },
];

const DAILY_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Independent y-scales:</strong> explicit tool failure rate,
      environment failure rate, and root call volume sit on separate tracks with
      calibrated ceilings so low-rate environment spikes stay legible.
    </li>
    <li>
      <strong>Reference lines:</strong> dotted lines mark the prior 42-day
      average on rate tracks (lower is better ↓) and the selected-window daily
      average on root call volume.
    </li>
    <li>
      <strong>Data integrity cues:</strong> hollow diamonds (◇) flag days with
      fewer than 20 calls; dashed grey segments bridge idle calendar days.
    </li>
    <li>
      <strong>Synchronised hover:</strong> hover any day on any track to
      cross-inspect explicit tool failure rate, environment failure rate, and
      root call volume simultaneously in the live top-right readout.
    </li>
  </ul>
);

function hasLowSampleDay(rows: Row[], minRateN: number): boolean {
  return rows.some((row) => {
    const failVal = maybe(row["failure_rate"]);
    const failN = maybe(row["failure_rate_n"]);
    const envVal = maybe(row["env_failure_rate"]);
    const envN = maybe(row["env_failure_rate_n"]);
    return (
      (failVal !== null && failN !== null && failN > 0 && failN < minRateN) ||
      (envVal !== null && envN !== null && envN > 0 && envN < minRateN)
    );
  });
}

function hasIdleGap(rows: Row[]): boolean {
  if (rows.length < 3) return false;
  const failPts = rows.map(
    (row, idx) => [idx, maybe(row["failure_rate"])] as const,
  );
  const envPts = rows.map(
    (row, idx) => [idx, maybe(row["env_failure_rate"])] as const,
  );
  return idleBridges(failPts).length > 0 || idleBridges(envPts).length > 0;
}

function computeRateTrackSummary(
  rows: Row[],
  valKey: string,
  nKey: string,
): { avg: number; peakVal: number; peakDay: string } | null {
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

function renderRateStat(opts: {
  rows: Row[];
  valKey: string;
  nKey: string;
  prior: number | null;
}): ReactNode {
  const stats = computeRateTrackSummary(opts.rows, opts.valKey, opts.nKey);
  if (!stats) return null;
  const diff = opts.prior !== null ? stats.avg - opts.prior : null;
  const deltaClass =
    diff === null || Math.abs(diff) < 0.2
      ? "daily-stat-flat"
      : diff < 0
        ? "daily-stat-good"
        : "daily-stat-bad";
  return (
    <>
      <strong className="daily-stat-val">{fmtPct(stats.avg)}</strong>
      {diff !== null && (
        <span className={deltaClass}>{signedPpText(diff)} vs prior</span>
      )}
      {stats.peakDay && (
        <span className="daily-stat-peak">
          · Peak {fmtPct(stats.peakVal)} ({fmtShortIsoDay(stats.peakDay)})
        </span>
      )}
    </>
  );
}

function computeVolumeSummary(
  rows: Row[],
  key: string,
): {
  avg: number | null;
  maxVal: number;
  stat: ReactNode;
} {
  let total = 0;
  let peakVal = 0;
  let peakDay = "";
  for (const row of rows) {
    const val = Math.max(0, num(row[key]));
    total += val;
    if (val > peakVal) {
      peakVal = val;
      peakDay = String(row["day"] ?? "");
    }
  }
  if (rows.length === 0 || total <= 0) {
    return { avg: null, maxVal: 0, stat: null };
  }
  const avg = total / rows.length;
  return {
    avg,
    maxVal: peakVal,
    stat: (
      <>
        <strong className="daily-stat-val">{fmtCount(total)} total</strong>
        <span className="daily-stat-peak">
          · {fmtCount(Math.round(avg))}/day avg
          {peakDay
            ? ` · Peak ${fmtCount(peakVal)} (${fmtShortIsoDay(peakDay)})`
            : ""}
        </span>
      </>
    ),
  };
}

function SyncDayReadout({ row }: { row: Row }) {
  const totalCalls = num(row["tool_calls"]);
  const explicitCalls = num(row["failure_rate_n"]);
  const callsText =
    explicitCalls > 0 && explicitCalls !== totalCalls
      ? `${fmtCount(explicitCalls)} explicit / ${fmtCount(totalCalls)} root calls`
      : `${fmtCount(totalCalls)} root calls`;
  return (
    <>
      <strong>{fmtShortIsoDay(String(row["day"] ?? ""))}</strong> · {callsText}{" "}
      · {fmtPct(maybe(row["failure_rate"]))} tool fail (
      {fmtCount(num(row["failed_tool_calls"]))}) ·{" "}
      {fmtPct(maybe(row["env_failure_rate"]))} env fail (
      {fmtCount(num(row["env_failure_calls"]))})
    </>
  );
}

function DailySyncTopBar({
  rows,
  minRateN,
  hasBaseline,
  syncRow,
}: {
  rows: Row[];
  minRateN: number;
  hasBaseline: boolean;
  syncRow: Row | undefined;
}) {
  const showLow = hasLowSampleDay(rows, minRateN);
  const showGap = hasIdleGap(rows);
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        {hasBaseline && (
          <span>
            <i className="key-line dotted daily-key-ref" aria-hidden="true" />
            Prior 42d / daily avg
          </span>
        )}
        {showLow && (
          <span>
            <i className="key-hollow-diamond" aria-hidden="true" />
            Low sample (&lt; {minRateN} calls)
          </span>
        )}
        {showGap && (
          <span>
            <i className="key-line dashed daily-key-gap" aria-hidden="true" />
            Idle bridge
          </span>
        )}
      </div>
      <div className="pm-readout" aria-live="polite">
        {syncRow ? (
          <SyncDayReadout row={syncRow} />
        ) : (
          <span className="aa-drag-sub">
            Root calls · hover any day to cross-inspect rates and volume
          </span>
        )}
      </div>
    </div>
  );
}

function priorRef(value: number | null) {
  return value !== null
    ? { value, label: `Prior ${fmtPct(value)}` }
    : undefined;
}

function avgRef(value: number | null) {
  return value !== null
    ? { value, label: `Avg ${fmtCount(Math.round(value))}/d` }
    : undefined;
}

function seriesCeiling(
  rows: Row[],
  key: string,
  prior: number | null,
  min: number,
) {
  return niceFineRateMax(
    [...rows.map((r) => num(r[key])), ...(prior !== null ? [prior] : [])],
    min,
  );
}

export function ToolsDailySection({
  daily,
  trend,
}: {
  daily: Row[];
  trend: Row | undefined;
}) {
  const { minRateN } = useView();
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const rows = buildToolsDailyRows(daily);
  const toolPrior = maybe(trend?.["prior_rate"]);
  const envPrior = maybe(trend?.["prior_env_failure_rate"]);
  const toolMax = seriesCeiling(rows, "failure_rate", toolPrior, 5);
  const envMax = seriesCeiling(rows, "env_failure_rate", envPrior, 2);
  const syncRow = syncDay
    ? rows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  const callsSummary = computeVolumeSummary(rows, "tool_calls");
  const callsMax = niceScaleCeiling(callsSummary.maxVal * 1.12, 10);

  return (
    <Section zone="series" dataQ="Q10" hideContributors>
      <Panel
        title="Daily failure trajectories"
        titleTip="Explicit tool failure rate, environment failure rate, and root tool call volume per calendar day with prior 42-day baselines (UTC days)."
        source="daily"
        signals={["tools.failure_rate", "tools.env_failures", "tools.calls"]}
        span={12}
        zone="series"
        dataQ="Q10"
        hideContributors
        chartGuide={DAILY_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Pool:</strong> clean interactive root tasks in the
              selected UTC range and scope filters.
            </li>
            <li>
              <strong>Explicit tool failure denominator:</strong> root tool
              calls with an explicit succeeded, failed, or aborted outcome.
            </li>
            <li>
              <strong>Environment failure denominator:</strong> all root tool
              calls in the UTC day.
            </li>
          </ul>
        }
      >
        <div className="tools-daily-panel">
          <DailySyncTopBar
            rows={rows}
            minRateN={minRateN}
            hasBaseline={
              toolPrior !== null ||
              envPrior !== null ||
              callsSummary.avg !== null
            }
            syncRow={syncRow}
          />
          <div className="daily-track-stack">
            <DailyChart
              rows={rows}
              series={TOOL_FAIL_SERIES}
              seriesKind="rate"
              height={148}
              max={toolMax}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              markers={{ minN: minRateN }}
              format={fmtRateAxis}
              trackSwatch="var(--color-theme-tools)"
              trackTitle={`Explicit tool failure rate (0–${toolMax}%)`}
              trackStat={renderRateStat({
                rows,
                valKey: "failure_rate",
                nKey: "failure_rate_n",
                prior: toolPrior,
              })}
              polarityHint="Lower is better ↓"
              baselineRef={priorRef(toolPrior)}
            />
            <DailyChart
              rows={rows}
              series={ENV_FAIL_SERIES}
              seriesKind="rate"
              height={142}
              max={envMax}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              markers={{ minN: minRateN }}
              format={fmtRateAxis}
              trackSwatch="var(--color-cat-3)"
              trackTitle={`Environment failure rate (0–${envMax}%)`}
              trackStat={renderRateStat({
                rows,
                valKey: "env_failure_rate",
                nKey: "env_failure_rate_n",
                prior: envPrior,
              })}
              polarityHint="Lower is better ↓"
              baselineRef={priorRef(envPrior)}
            />
            <DailyChart
              rows={rows}
              series={DAILY_CALLS_SERIES}
              seriesKind="volume"
              height={138}
              max={callsMax}
              fixed
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              format={fmtCount}
              trackSwatch="var(--color-primary)"
              trackTitle="Daily root tool calls"
              trackStat={callsSummary.stat}
              baselineRef={avgRef(callsSummary.avg)}
            />
          </div>
        </div>
      </Panel>
    </Section>
  );
}
