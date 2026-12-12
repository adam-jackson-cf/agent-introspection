import { useState, type ReactNode } from "react";
import {
  ChartScopeBadge,
  DailyChart,
  DEFAULT_CEILING_MIN_N,
  formatChartScope,
  idleBridges,
  stableRateCeiling,
} from "../../charts";
import type { Row, SignalSupport } from "../../contracts";
import { Panel, Section } from "../../components";
import {
  fmtCount,
  fmtDecimal,
  fmtPct,
  maybe,
  num,
  type WindowBaselineLabels,
} from "../../format";
import {
  assistantCorrectionDen,
  assistantCorrectionNum,
  fmtRateAxisTick,
  fmtShortIsoDay,
  fmtSignedPp,
  FRICTION_COLORS,
  niceCountCeiling,
} from "./model";

const ASSISTANT_SERIES = [
  {
    key: "assistant_correction_rate",
    label: "Assistant corrections",
    color: FRICTION_COLORS.assistantCorrection,
    numKey: "assistant_correction_rate_num",
    denKey: "assistant_correction_rate_n",
  },
];

const ALL_CORRECTION_SERIES = [
  {
    key: "correction_rate",
    label: "All-cause corrections",
    color: FRICTION_COLORS.allCorrection,
    numKey: "correction_rate_num",
    denKey: "correction_rate_n",
  },
];

const DENOM_PROMPTS_SERIES = [
  {
    key: "corrected_next_den",
    label: "Labelled follow-up prompts",
    color: "var(--color-muted)",
  },
];

const INTERRUPT_AND_STEER_SERIES = [
  {
    key: "interrupted_tasks",
    label: "Interrupted tasks",
    color: FRICTION_COLORS.interrupted,
  },
  {
    key: "steered_tasks",
    label: "Steered tasks",
    color: FRICTION_COLORS.steered,
  },
];

const INTERRUPT_ONLY_SERIES = [
  {
    key: "interrupted_tasks",
    label: "Interrupted tasks",
    color: FRICTION_COLORS.interrupted,
  },
];

const WALK_AWAY_SERIES = [
  {
    key: "ended_on_failed_tool_tasks",
    label: "Ended on failed tool",
    color: FRICTION_COLORS.walkAway,
  },
];

function ratesGuide(baseline: WindowBaselineLabels): ReactNode {
  return (
    <ul className="popover-bullets">
      <li>
        <strong>Assistant vs. all-cause:</strong> top track isolates corrections
        aimed at the assistant; bottom track includes environment and tooling
        corrections so infrastructure spikes stand out clearly.
      </li>
      <li>
        <strong>Dotted reference line:</strong> marks the {baseline.priorPhrase}{" "}
        for assistant corrections. Lower is better on both tracks.
      </li>
      <li>
        <strong>Data honesty marks:</strong> hollow diamonds (◇) flag UTC days
        below the low-sample floor; buckets under 50 labelled prompts are
        excluded from Y-axis ceiling autoscaling, and dashed grey segments
        bridge days with zero labelled prompts.
      </li>
      <li>
        <strong>Denominator strip:</strong> the compact bottom volume track pins
        daily labelled follow-up prompt counts beneath the correction rate
        tracks so every percentage reads against real sample size.
      </li>
    </ul>
  );
}

const SIGNALS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Synchronised hover:</strong> hovering any day highlights the same
      UTC date across correction rates, interrupts, steers, and silent
      walk-aways.
    </li>
    <li>
      <strong>Mid-turn signals vs. walk-aways:</strong> top track stacks user
      interrupts and mid-turn steers; bottom track counts tasks ending on a
      failed tool call. Lower is better on both tracks.
    </li>
    <li>
      <strong>Empty columns:</strong> blank calendar days indicate zero recorded
      friction events rather than missing telemetry.
    </li>
  </ul>
);

function buildRateRows(daily: Row[]): Row[] {
  return daily.map((row) => {
    const assistDen = assistantCorrectionDen(row);
    const allDen = num(row["corrected_next_den"]);
    return {
      ...row,
      assistant_correction_rate_num: assistantCorrectionNum(row),
      assistant_correction_rate_n: assistDen,
      correction_rate_num: num(row["corrected_next_tasks"]),
      correction_rate_n: allDen,
    };
  });
}

function sumField(rows: Row[], key: string): number {
  let total = 0;
  for (const row of rows) total += Math.max(0, num(row[key]));
  return total;
}

function hasLowSampleDay(rows: Row[], minRateN: number): boolean {
  return rows.some((row) => {
    const assistDen = assistantCorrectionDen(row);
    const allDen = num(row["corrected_next_den"]);
    return (
      (assistDen > 0 &&
        assistDen < minRateN &&
        maybe(row["assistant_correction_rate"]) !== null) ||
      (allDen > 0 &&
        allDen < minRateN &&
        maybe(row["correction_rate"]) !== null)
    );
  });
}

function hasRateGap(rows: Row[], expectedDays: number): boolean {
  if (rows.length === 0) return false;
  if (expectedDays > rows.length) return true;
  const pts = rows.map(
    (r, idx) => [idx, maybe(r["assistant_correction_rate"])] as const,
  );
  return (
    idleBridges(pts).length > 0 ||
    rows.some((r) => maybe(r["assistant_correction_rate"]) === null)
  );
}

type PeakCandidate = { val: number; day: string };

function maxPoint(
  points: { val: number; day: string }[],
): PeakCandidate | null {
  let best: PeakCandidate | null = null;
  for (const pt of points) {
    if (!best || pt.val > best.val) best = { val: pt.val, day: pt.day };
  }
  return best;
}

function pickPeak(
  points: { val: number; den: number; day: string }[],
  minRateN: number,
): { peakVal: number; peakDay: string; peakLowSample: boolean } {
  const qual = maxPoint(points.filter((pt) => pt.den >= minRateN));
  const chosen = qual ?? maxPoint(points);
  return {
    peakVal: chosen?.val ?? -1,
    peakDay: chosen?.day ?? "",
    peakLowSample: qual === null,
  };
}

function aggregateRateTrack(opts: {
  rows: Row[];
  valKey: string;
  getNum: (row: Row) => number;
  getDen: (row: Row) => number;
  minRateN: number;
}): {
  avg: number;
  numTotal: number;
  denTotal: number;
  peakVal: number;
  peakDay: string;
  peakLowSample: boolean;
} | null {
  let numTotal = 0;
  let denTotal = 0;
  const points: { val: number; den: number; day: string }[] = [];
  for (const row of opts.rows) {
    const val = maybe(row[opts.valKey]);
    const den = opts.getDen(row);
    if (val === null || den <= 0) continue;
    numTotal += opts.getNum(row);
    denTotal += den;
    points.push({ val, den, day: String(row["day"] ?? "") });
  }
  if (denTotal <= 0) return null;
  return {
    avg: (numTotal / denTotal) * 100,
    numTotal,
    denTotal,
    ...pickPeak(points, opts.minRateN),
  };
}

function deltaToneClass(diff: number): string {
  if (Math.abs(diff) < 1.0) return "daily-stat-flat";
  return diff < 0 ? "daily-stat-good" : "daily-stat-bad";
}

function renderPriorTag(
  avg: number,
  prior: number | null,
  overlapsPrior: boolean,
  baseline: WindowBaselineLabels,
): ReactNode {
  if (prior === null) return null;
  if (overlapsPrior) {
    return (
      <span className="daily-stat-flat">
        · {baseline.priorShort} {fmtPct(prior)}
      </span>
    );
  }
  const diff = avg - prior;
  return (
    <span className={deltaToneClass(diff)}>{fmtSignedPp(diff)} vs prior</span>
  );
}

function computeRateSummary(opts: {
  rows: Row[];
  valKey: string;
  getNum: (row: Row) => number;
  getDen: (row: Row) => number;
  prior: number | null;
  minRateN: number;
  overlapsPrior: boolean;
  baseline: WindowBaselineLabels;
}): ReactNode {
  const stats = aggregateRateTrack(opts);
  if (!stats) return null;
  const lowSuffix = stats.peakLowSample ? `, ◇ < ${opts.minRateN}` : "";
  const hasPeak = stats.peakVal > 0 && stats.peakDay !== "";
  return (
    <>
      <strong className="daily-stat-val">
        {fmtPct(stats.avg)} ({fmtCount(stats.numTotal)}/
        {fmtCount(stats.denTotal)})
      </strong>
      {renderPriorTag(stats.avg, opts.prior, opts.overlapsPrior, opts.baseline)}
      <span className="daily-stat-peak">
        {hasPeak
          ? `· Peak ${fmtPct(stats.peakVal)} (${fmtShortIsoDay(stats.peakDay)}${lowSuffix})`
          : "· 0 events in range"}
      </span>
    </>
  );
}

function computeVolumeSummary(
  rows: Row[],
  valueOf: (row: Row) => number,
): { avg: number | null; stat: ReactNode } {
  let total = 0;
  let peakVal = -1;
  let peakDay = "";
  for (const row of rows) {
    const val = Math.max(0, valueOf(row));
    total += val;
    if (val > peakVal) {
      peakVal = val;
      peakDay = String(row["day"] ?? "");
    }
  }
  if (rows.length === 0 || total === 0) return { avg: null, stat: null };
  const avg = total / rows.length;
  const avgText = avg >= 10 ? fmtCount(Math.round(avg)) : fmtDecimal(avg, 1);
  return {
    avg,
    stat: (
      <>
        <strong className="daily-stat-val">
          {avgText}/day avg ({rows.length}d)
        </strong>
        {peakDay && (
          <span className="daily-stat-peak">
            · Peak {fmtCount(peakVal)} ({fmtShortIsoDay(peakDay)})
          </span>
        )}
      </>
    ),
  };
}

function RatesReadout({
  syncRow,
  steerMissing,
  totalLabelled,
  totalTasks,
}: {
  syncRow: Row | undefined;
  steerMissing: boolean;
  totalLabelled: number;
  totalTasks: number;
}) {
  if (!syncRow) {
    return (
      <span className="pm-readout-hint">
        Scope: {formatChartScope(totalLabelled, "labelled tasks", totalTasks)} ·
        hover any day to inspect
      </span>
    );
  }
  const dayLabel = fmtShortIsoDay(String(syncRow["day"] ?? ""));
  const syncDen = assistantCorrectionDen(syncRow);
  const syncAllDen = num(syncRow["corrected_next_den"]);
  if (syncDen <= 0 && syncAllDen <= 0) {
    return (
      <span className="pm-readout-live">
        <strong>{dayLabel}</strong>
        <span className="pm-sep">·</span>
        <span>No labelled prompts</span>
        <span className="pm-sep">·</span>
        <span>{fmtCount(num(syncRow["tasks"]))} tasks</span>
        <span className="pm-sep">·</span>
        <span>{fmtCount(num(syncRow["interrupted_tasks"]))} interrupts</span>
        {!steerMissing && (
          <>
            <span className="pm-sep">·</span>
            <span>{fmtCount(num(syncRow["steered_tasks"]))} steers</span>
          </>
        )}
      </span>
    );
  }
  return (
    <span className="pm-readout-live">
      <strong>{dayLabel}</strong>
      <span className="pm-sep">·</span>
      <span>
        Assistant {fmtPct(maybe(syncRow["assistant_correction_rate"]))} (
        {fmtCount(assistantCorrectionNum(syncRow))} / {fmtCount(syncDen)})
      </span>
      <span className="pm-sep">·</span>
      <span>
        All-cause {fmtPct(maybe(syncRow["correction_rate"]))} (
        {fmtCount(num(syncRow["corrected_next_tasks"]))} /{" "}
        {fmtCount(syncAllDen)})
      </span>
      <span className="pm-sep">·</span>
      <span>
        {fmtCount(num(syncRow["frustrated_next_tasks"]))} frustrated (
        {fmtCount(num(syncRow["tasks"]))} tasks)
      </span>
    </span>
  );
}

function RatesTopBar({
  rateRows,
  minRateN,
  expectedDays,
  hasBaseline,
  baseline,
  totalLabelled,
  totalTasks,
  syncRow,
  steerMissing,
}: {
  rateRows: Row[];
  minRateN: number;
  expectedDays: number;
  hasBaseline: boolean;
  baseline: WindowBaselineLabels;
  totalLabelled: number;
  totalTasks: number;
  syncRow: Row | undefined;
  steerMissing: boolean;
}) {
  const showLow = hasLowSampleDay(rateRows, minRateN);
  const showGap = hasRateGap(rateRows, expectedDays);
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        {hasBaseline && (
          <span>
            <i className="key-line dotted daily-key-ref" aria-hidden="true" />
            {baseline.priorAvg}
          </span>
        )}
        {totalLabelled > 0 && (
          <span>
            <i
              style={{ background: "var(--color-muted)" }}
              aria-hidden="true"
            />
            Daily labelled volume
          </span>
        )}
        {showLow && (
          <span>
            <i className="key-hollow-diamond" aria-hidden="true" />
            Low sample (&lt; {minRateN} prompts)
          </span>
        )}
        {showGap && (
          <span>
            <i className="key-line dashed daily-key-gap" aria-hidden="true" />
            No labelled prompts
          </span>
        )}
      </div>
      <div className="pm-readout" aria-live="polite">
        <RatesReadout
          syncRow={syncRow}
          steerMissing={steerMissing}
          totalLabelled={totalLabelled}
          totalTasks={totalTasks}
        />
      </div>
    </div>
  );
}

function SignalsTopBar({
  syncRow,
  steerMissing,
  totalTasks,
  unfilteredTasks,
}: {
  syncRow: Row | undefined;
  steerMissing: boolean;
  totalTasks: number;
  unfilteredTasks: number | null;
}) {
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: FRICTION_COLORS.interrupted }} />
          Interrupted
        </span>
        {!steerMissing && (
          <span>
            <i style={{ background: FRICTION_COLORS.steered }} />
            Steered
          </span>
        )}
        <span>
          <i style={{ background: FRICTION_COLORS.walkAway }} />
          Silent walk-aways (ended on failed tool)
        </span>
        <span>
          <i className="key-line dotted daily-key-ref" aria-hidden="true" />
          Daily avg
        </span>
      </div>
      <div className="pm-readout" aria-live="polite">
        {syncRow ? (
          <span className="pm-readout-live">
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong>
            <span className="pm-sep">·</span>
            <span>
              {fmtCount(num(syncRow["interrupted_tasks"]))} interrupts
            </span>
            {!steerMissing && (
              <>
                <span className="pm-sep">·</span>
                <span>{fmtCount(num(syncRow["steered_tasks"]))} steers</span>
              </>
            )}
            <span className="pm-sep">·</span>
            <span>
              {fmtCount(num(syncRow["ended_on_failed_tool_tasks"]))} walk-aways
            </span>
            <span className="pm-sep">·</span>
            <span>{fmtCount(num(syncRow["tasks"]))} tasks</span>
          </span>
        ) : (
          <span className="pm-readout-hint">
            Scope: {formatChartScope(totalTasks, "root tasks", unfilteredTasks)}{" "}
            ·{" "}
            {steerMissing
              ? "hover any day to inspect interrupts and walk-aways"
              : "hover any day to inspect interrupts, steers, and walk-aways"}
          </span>
        )}
      </div>
    </div>
  );
}

function priorRef(
  value: number | null,
): { value: number; label: string } | undefined {
  if (value === null) return undefined;
  return { value, label: `Prior ${fmtPct(value)}` };
}

function avgRef(
  avg: number | null,
): { value: number; label: string } | undefined {
  if (avg === null) return undefined;
  const text = avg >= 10 ? fmtCount(Math.round(avg)) : fmtDecimal(avg, 1);
  return { value: avg, label: `Avg ${text}/d` };
}

function midTurnCountForRow(row: Row, isSteerMissing: boolean): number {
  return (
    num(row["interrupted_tasks"]) +
    (isSteerMissing ? 0 : num(row["steered_tasks"]))
  );
}

function uniqueSteerNotes(steerMissing: SignalSupport[] | null): string[] {
  if (!steerMissing) return [];
  return [...new Set(steerMissing.map((entry) => entry.note).filter(Boolean))];
}

function resolveFrictionScope(
  scopeTotals: Row | undefined,
  trend: Row | undefined,
  totalTasks: number,
): { unfilteredTasks: number | null; labelledScopePool: number } {
  const row = scopeTotals ?? trend;
  const unfilteredTasks = maybe(row?.["unfiltered_tasks"]);
  const unfilteredLabelled = maybe(row?.["unfiltered_labelled_tasks"]);
  return {
    unfilteredTasks,
    labelledScopePool: unfilteredLabelled ?? totalTasks,
  };
}

function SteerMissingNotice({
  steerMissing,
}: {
  steerMissing: SignalSupport[] | null;
}) {
  if (!steerMissing) return null;
  const steerNotes = uniqueSteerNotes(steerMissing);
  return (
    <div className="fric-inline-na" role="status">
      <strong>Mid-task steers: Not applicable</strong>
      <span>
        {steerNotes.join(" · ") ||
          "Selected harness does not emit mid-task steer signals."}
      </span>
    </div>
  );
}

function midTurnTrackConfig(isSteerMissing: boolean) {
  return {
    series: isSteerMissing ? INTERRUPT_ONLY_SERIES : INTERRUPT_AND_STEER_SERIES,
    swatch: isSteerMissing
      ? FRICTION_COLORS.interrupted
      : "linear-gradient(90deg, var(--color-cat-5) 0 44%, transparent 44% 56%, var(--color-cat-3) 56% 100%)",
    title: isSteerMissing ? "Daily interrupts" : "Daily interrupts & steers",
  };
}

export function FrictionDailyTab({
  daily,
  trend,
  scopeTotals,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  baseline,
  steerMissing,
}: {
  daily: Row[];
  trend: Row | undefined;
  scopeTotals?: Row | undefined;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  baseline: WindowBaselineLabels;
  steerMissing: SignalSupport[] | null;
}) {
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const rateRows = buildRateRows(daily);
  const priorAssist = maybe(trend?.["prior_rate"]);
  const ceilingMinN = Math.max(DEFAULT_CEILING_MIN_N, minRateN);
  const assistMax = stableRateCeiling(
    rateRows,
    "assistant_correction_rate",
    "assistant_correction_rate_n",
    { minN: ceilingMinN, minCeiling: 20, extraValues: [priorAssist] },
  );
  const allCorrMax = stableRateCeiling(
    rateRows,
    "correction_rate",
    "correction_rate_n",
    { minN: ceilingMinN, minCeiling: 20 },
  );
  const totalLabelled = sumField(rateRows, "corrected_next_den");
  const totalTasks = sumField(daily, "tasks");
  const { unfilteredTasks, labelledScopePool } = resolveFrictionScope(
    scopeTotals,
    trend,
    totalTasks,
  );
  const denSummary = computeVolumeSummary(rateRows, (row) =>
    num(row["corrected_next_den"]),
  );
  const syncRow = syncDay
    ? rateRows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;

  const isSteerMissing = steerMissing !== null;
  const midTurnOf = (row: Row) => midTurnCountForRow(row, isSteerMissing);
  const midTurnMax = niceCountCeiling(daily.map(midTurnOf), 4);
  const walkAwayMax = niceCountCeiling(
    daily.map((row) => num(row["ended_on_failed_tool_tasks"])),
    4,
  );
  const midTurnSummary = computeVolumeSummary(daily, midTurnOf);
  const walkAwaySummary = computeVolumeSummary(daily, (row) =>
    num(row["ended_on_failed_tool_tasks"]),
  );
  const midTurnCfg = midTurnTrackConfig(isSteerMissing);

  return (
    <Section zone="series" dataQ="Q19" hideContributors>
      <Panel
        title="Daily correction rates"
        titleTip="Daily share of labelled follow-up prompts targeting the assistant vs. all causes (UTC days). Lower is better."
        source="daily"
        signals={["intent.corrected", "intent.friction_target"]}
        span={12}
        zone="series"
        dataQ="Q19"
        hideContributors
        headerAction={
          <ChartScopeBadge
            filteredTotal={totalLabelled}
            unfilteredTotal={labelledScopePool}
            unit="labelled tasks"
          />
        }
        chartGuide={ratesGuide(baseline)}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Window:</strong> {rangeText} · Baseline: {comparatorText}.
            </li>
            <li>
              <strong>Assistant corrections:</strong> explicit Assistant + No
              explicit target (excludes env/tooling).
            </li>
            <li>
              <strong>Rates:</strong> daily labelled prompts; unlabelled UTC
              days bridge with dashed lines.
            </li>
          </ul>
        }
      >
        <RatesTopBar
          rateRows={rateRows}
          minRateN={minRateN}
          expectedDays={expectedDays}
          hasBaseline={priorAssist !== null}
          baseline={baseline}
          totalLabelled={totalLabelled}
          totalTasks={labelledScopePool}
          syncRow={syncRow}
          steerMissing={isSteerMissing}
        />
        <div className="daily-track-stack fric-daily-tracks">
          <DailyChart
            rows={rateRows}
            series={ASSISTANT_SERIES}
            seriesKind="rate"
            height={118}
            max={assistMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={FRICTION_COLORS.assistantCorrection}
            trackTitle={`Assistant corrections (0–${assistMax}%)`}
            trackStat={computeRateSummary({
              rows: rateRows,
              valKey: "assistant_correction_rate",
              getNum: assistantCorrectionNum,
              getDen: assistantCorrectionDen,
              prior: priorAssist,
              minRateN,
              overlapsPrior: expectedDays > 15,
              baseline,
            })}
            polarityHint="Lower is better ↓"
            baselineRef={priorRef(priorAssist)}
          />
          <DailyChart
            rows={rateRows}
            series={ALL_CORRECTION_SERIES}
            seriesKind="rate"
            height={110}
            max={allCorrMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={FRICTION_COLORS.allCorrection}
            trackTitle={`All-cause corrections (0–${allCorrMax}%)`}
            trackStat={computeRateSummary({
              rows: rateRows,
              valKey: "correction_rate",
              getNum: (r) => num(r["corrected_next_tasks"]),
              getDen: (r) => num(r["corrected_next_den"]),
              prior: null,
              minRateN,
              overlapsPrior: expectedDays > 15,
              baseline,
            })}
            polarityHint="Lower is better ↓"
          />
          {totalLabelled > 0 && (
            <DailyChart
              rows={rateRows}
              series={DENOM_PROMPTS_SERIES}
              seriesKind="volume"
              height={88}
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              format={fmtCount}
              trackSwatch="var(--color-muted)"
              trackTitle="Daily denominator volume (labelled follow-up prompts)"
              trackStat={
                <>
                  <strong className="daily-stat-val">
                    {formatChartScope(
                      totalLabelled,
                      "labelled tasks",
                      labelledScopePool,
                    )}
                  </strong>
                  {denSummary.stat && (
                    <span className="daily-stat-peak">· {denSummary.stat}</span>
                  )}
                </>
              }
              polarityHint="Volume context"
              baselineRef={avgRef(denSummary.avg)}
            />
          )}
        </div>
      </Panel>

      <Panel
        title="Daily friction signals"
        titleTip="Daily counts of explicit user interrupts, mid-turn steers, and silent walk-aways ending on a failed tool call (UTC days). Lower is better."
        source="daily"
        signals={["friction.interrupt", "friction.steer"]}
        span={12}
        zone="series"
        dataQ="Q19"
        hideContributors
        headerAction={
          <ChartScopeBadge
            filteredTotal={totalTasks}
            unfilteredTotal={unfilteredTasks}
            unit="root tasks"
          />
        }
        chartGuide={SIGNALS_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Root-task rollup scope:</strong> matches the root-task
              totals in the top highlight strip for {rangeText}.
            </li>
            <li>
              <strong>Signal definitions:</strong> interrupts mark user-aborted
              turns; steers mark mid-turn redirections; walk-aways mark tasks
              whose final tool call failed.
            </li>
          </ul>
        }
      >
        <SteerMissingNotice steerMissing={steerMissing} />
        <SignalsTopBar
          syncRow={syncRow}
          steerMissing={isSteerMissing}
          totalTasks={totalTasks}
          unfilteredTasks={unfilteredTasks}
        />
        <div className="daily-track-stack fric-daily-tracks">
          <DailyChart
            rows={daily}
            series={midTurnCfg.series}
            seriesKind="volume"
            height={132}
            max={midTurnMax}
            fixed
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtCount}
            trackSwatch={midTurnCfg.swatch}
            trackTitle={midTurnCfg.title}
            trackStat={midTurnSummary.stat}
            polarityHint="Lower is better ↓"
            baselineRef={avgRef(midTurnSummary.avg)}
          />
          <DailyChart
            rows={daily}
            series={WALK_AWAY_SERIES}
            seriesKind="volume"
            height={124}
            max={walkAwayMax}
            fixed
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtCount}
            trackSwatch={FRICTION_COLORS.walkAway}
            trackTitle="Daily silent walk-aways (ended on failed tool)"
            trackStat={walkAwaySummary.stat}
            polarityHint="Lower is better ↓"
            baselineRef={avgRef(walkAwaySummary.avg)}
          />
        </div>
      </Panel>
    </Section>
  );
}
