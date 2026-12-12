import { useState, type ReactNode } from "react";
import {
  ChartScopeBadge,
  DailyChart,
  DEFAULT_CEILING_MIN_N,
  formatChartScope,
  idleBridges,
  stableRateCeiling,
} from "../../charts";
import type { Row } from "../../contracts";
import { Panel, Section, useView } from "../../components";
import {
  fmtCount,
  fmtPct,
  maybe,
  num,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import {
  buildToolsDailyRows,
  fmtRateAxis,
  fmtShortIsoDay,
  niceScaleCeiling,
  signedPpText,
} from "./model";

const TOOL_FAIL_SERIES = [
  {
    key: "failure_rate",
    label: "Explicit tool failure",
    color: "var(--color-theme-tools)",
    numKey: "failed_tool_calls",
    denKey: "failure_rate_n",
  },
];

const ENV_FAIL_SERIES = [
  {
    key: "env_failure_rate",
    label: "Environment failure",
    color: "var(--color-cat-3)",
    numKey: "env_failure_calls",
    denKey: "env_failure_rate_n",
  },
];

const DAILY_CALLS_SERIES = [
  {
    key: "tool_calls",
    label: "Root tool calls",
    color: "var(--color-primary)",
  },
];

function dailyGuide(baseline: WindowBaselineLabels): ReactNode {
  return (
    <ul className="popover-bullets">
      <li>
        <strong>Independent y-scales:</strong> explicit tool failure rate,
        environment failure call rate, and root call volume sit on separate
        tracks with calibrated ceilings so low-rate environment spikes stay
        legible.
      </li>
      <li>
        <strong>Reference lines:</strong> dotted lines mark the{" "}
        {baseline.priorPhrase} on rate tracks (lower is better ↓) and the
        selected-window daily average on root call volume.
      </li>
      <li>
        <strong>Data integrity cues:</strong> hollow diamonds (◇) flag days
        below the low-sample floor; buckets under 50 calls are excluded from
        Y-axis ceiling autoscaling, and dashed grey segments bridge idle
        calendar days.
      </li>
      <li>
        <strong>Synchronised hover:</strong> hover any day on any track to
        cross-inspect explicit tool failure rate, environment failure call rate,
        and root call volume simultaneously in the live top-right readout.
      </li>
    </ul>
  );
}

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

function updatePeak(
  current: { val: number; day: string },
  val: number,
  day: string,
  allowed: boolean,
): void {
  if (allowed && val > current.val) {
    current.val = val;
    current.day = day;
  }
}

function computeRateTrackSummary(
  rows: Row[],
  valKey: string,
  numKey: string,
  nKey: string,
  minRateN: number,
): {
  avg: number;
  numTotal: number;
  denTotal: number;
  peakVal: number;
  peakDay: string;
} | null {
  let weightedSum = 0;
  let numTotal = 0;
  let totalN = 0;
  const qualPeak = { val: -1, day: "" };
  const anyPeak = { val: -1, day: "" };
  for (const row of rows) {
    const val = maybe(row[valKey]);
    if (val === null) continue;
    const rawN = num(row[nKey]);
    const day = String(row["day"] ?? "");
    weightedSum += val * Math.max(1, rawN);
    numTotal += Math.max(0, num(row[numKey]));
    totalN += rawN;
    updatePeak(qualPeak, val, day, rawN >= minRateN);
    updatePeak(anyPeak, val, day, true);
  }
  if (totalN <= 0) return null;
  const peak = qualPeak.day ? qualPeak : anyPeak;
  return {
    avg: weightedSum / totalN,
    numTotal,
    denTotal: totalN,
    peakVal: peak.val,
    peakDay: peak.day,
  };
}

function renderRateStat(opts: {
  rows: Row[];
  valKey: string;
  numKey: string;
  nKey: string;
  prior: number | null;
  minRateN: number;
}): ReactNode {
  const stats = computeRateTrackSummary(
    opts.rows,
    opts.valKey,
    opts.numKey,
    opts.nKey,
    opts.minRateN,
  );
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
      <strong className="daily-stat-val">
        {fmtPct(stats.avg)} ({fmtCount(stats.numTotal)} /{" "}
        {fmtCount(stats.denTotal)})
      </strong>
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

function sumField(rows: Row[], key: string): number {
  let total = 0;
  for (const row of rows) total += Math.max(0, num(row[key]));
  return total;
}

function SyncDayReadout({ row }: { row: Row }) {
  const totalCalls = num(row["tool_calls"]);
  const explicitCalls = num(row["failure_rate_n"]);
  return (
    <span className="pm-readout-live">
      <strong>{fmtShortIsoDay(String(row["day"] ?? ""))}</strong>
      <span className="pm-sep">·</span>
      <span>
        Tool fail {fmtPct(maybe(row["failure_rate"]))} (
        {fmtCount(num(row["failed_tool_calls"]))} / {fmtCount(explicitCalls)})
      </span>
      <span className="pm-sep">·</span>
      <span>
        Env fail {fmtPct(maybe(row["env_failure_rate"]))} (
        {fmtCount(num(row["env_failure_calls"]))} / {fmtCount(explicitCalls)})
      </span>
      <span className="pm-sep">·</span>
      <span>{fmtCount(totalCalls)} root calls</span>
    </span>
  );
}

function DailySyncTopBar({
  rows,
  minRateN,
  hasBaseline,
  baseline,
  totalExplicit,
  totalCalls,
  syncRow,
}: {
  rows: Row[];
  minRateN: number;
  hasBaseline: boolean;
  baseline: WindowBaselineLabels;
  totalExplicit: number;
  totalCalls: number;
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
            {baseline.priorShort} / daily avg
          </span>
        )}
        {totalCalls > 0 && (
          <span>
            <i
              style={{ background: "var(--color-primary)" }}
              aria-hidden="true"
            />
            Daily tool-call volume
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
          <span className="pm-readout-hint">
            Scope: {formatChartScope(totalExplicit, "tool calls", totalCalls)} ·
            hover any day to inspect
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

export function ToolsDailySection({
  daily,
  trend,
  scopeTotals,
}: {
  daily: Row[];
  trend: Row | undefined;
  scopeTotals?: Row | undefined;
}) {
  const { minRateN, filters } = useView();
  const baseline = windowBaselineLabels(filters.window_mode);
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const rows = buildToolsDailyRows(daily);
  const scopeRow = scopeTotals ?? trend;
  const unfilteredCalls = maybe(scopeRow?.["unfiltered_tool_calls"]);
  const toolPrior = maybe(trend?.["prior_rate"]);
  const envPrior = maybe(trend?.["prior_env_failure_rate"]);
  const ceilingMinN = Math.max(DEFAULT_CEILING_MIN_N, minRateN);
  const toolMax = stableRateCeiling(rows, "failure_rate", "failure_rate_n", {
    minN: ceilingMinN,
    minCeiling: 5,
    extraValues: [toolPrior],
  });
  const envMax = stableRateCeiling(
    rows,
    "env_failure_rate",
    "env_failure_rate_n",
    { minN: ceilingMinN, minCeiling: 2, extraValues: [envPrior] },
  );
  const totalCalls = sumField(rows, "tool_calls");
  const totalExplicit = sumField(rows, "failure_rate_n");
  const callsScopePool = unfilteredCalls ?? totalCalls;
  const syncRow = syncDay
    ? rows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  const callsSummary = computeVolumeSummary(rows, "tool_calls");
  const callsMax = niceScaleCeiling(callsSummary.maxVal * 1.12, 10);

  return (
    <Section zone="series" dataQ="Q10" hideContributors>
      <Panel
        title="Daily failure trajectories"
        titleTip={`Explicit tool failure rate, environment failure call rate, and root tool call volume per calendar day with ${baseline.priorShort.toLowerCase()} baselines (UTC days).`}
        source="daily"
        signals={["tools.failure_rate", "tools.env_failures", "tools.calls"]}
        span={12}
        zone="series"
        dataQ="Q10"
        hideContributors
        headerAction={
          <ChartScopeBadge
            filteredTotal={totalExplicit}
            unfilteredTotal={callsScopePool}
            unit="tool calls"
          />
        }
        chartGuide={dailyGuide(baseline)}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Pool:</strong> clean interactive root tasks in the
              selected UTC range and scope filters.
            </li>
            <li>
              <strong>Explicit tool failure denominator:</strong> root tool
              calls with an explicit succeeded, failed, or aborted outcome
              (excluding policy-blocked calls).
            </li>
            <li>
              <strong>Environment failure call denominator:</strong>{" "}
              explicit-outcome root tool calls in the UTC day (excluding
              policy-blocked calls). Task-level rate is surfaced on the
              Environment failures highlight card to match Overview Environment
              failures.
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
            baseline={baseline}
            totalExplicit={totalExplicit}
            totalCalls={callsScopePool}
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
                numKey: "failed_tool_calls",
                nKey: "failure_rate_n",
                prior: toolPrior,
                minRateN,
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
              trackTitle={`Environment failure call rate (0–${envMax}%)`}
              trackStat={renderRateStat({
                rows,
                valKey: "env_failure_rate",
                numKey: "env_failure_calls",
                nKey: "env_failure_rate_n",
                prior: envPrior,
                minRateN,
              })}
              polarityHint="Lower is better ↓"
              baselineRef={priorRef(envPrior)}
            />
            <DailyChart
              rows={rows}
              series={DAILY_CALLS_SERIES}
              seriesKind="volume"
              height={88}
              max={callsMax}
              fixed
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              format={fmtCount}
              trackSwatch="var(--color-primary)"
              trackTitle="Daily denominator volume (root tool calls)"
              trackStat={callsSummary.stat}
              polarityHint="Volume context"
              baselineRef={avgRef(callsSummary.avg)}
            />
          </div>
        </div>
      </Panel>
    </Section>
  );
}
