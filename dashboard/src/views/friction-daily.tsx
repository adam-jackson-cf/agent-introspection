import { useState, type ReactNode } from "react";
import { DailyChart, idleBridges } from "../charts";
import type { Row, SignalSupport } from "../contracts";
import { Panel, Section } from "../components";
import { fmtCount, fmtDecimal, fmtPct, maybe, num } from "../format";
import {
  assistantCorrectionDen,
  assistantCorrectionNum,
  fmtRateAxisTick,
  fmtShortIsoDay,
  fmtSignedPp,
  FRICTION_COLORS,
  niceCountCeiling,
  niceRateCeiling,
} from "./friction-helpers";

const ASSISTANT_SERIES = [
  {
    key: "assistant_correction_rate",
    label: "Assistant corrections",
    color: FRICTION_COLORS.assistantCorrection,
  },
];

const ALL_CORRECTION_SERIES = [
  {
    key: "correction_rate",
    label: "All-cause corrections",
    color: FRICTION_COLORS.allCorrection,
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

const RATES_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Assistant vs. all-cause:</strong> top track isolates corrections
      aimed at the assistant; bottom track includes environment and tooling
      corrections so infrastructure spikes stand out clearly.
    </li>
    <li>
      <strong>Dotted reference line:</strong> marks the prior 42-day assistant
      correction average. Lower is better on both tracks.
    </li>
    <li>
      <strong>Data honesty marks:</strong> hollow diamonds (◇) flag UTC days
      with fewer than 20 labelled follow-up prompts; dashed grey segments bridge
      days with zero labelled prompts.
    </li>
  </ul>
);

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
      assistant_correction_rate_n: assistDen,
      correction_rate_n: allDen,
    };
  });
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

function aggregateRateTrack(
  rows: Row[],
  valKey: string,
  getNum: (row: Row) => number,
  getDen: (row: Row) => number,
): {
  avg: number;
  numTotal: number;
  denTotal: number;
  peakVal: number;
  peakDay: string;
} | null {
  let numTotal = 0;
  let denTotal = 0;
  let peakVal = -1;
  let peakDay = "";
  for (const row of rows) {
    const val = maybe(row[valKey]);
    const den = getDen(row);
    if (val === null || den <= 0) continue;
    numTotal += getNum(row);
    denTotal += den;
    if (val > peakVal) {
      peakVal = val;
      peakDay = String(row["day"] ?? "");
    }
  }
  return denTotal > 0
    ? {
        avg: (numTotal / denTotal) * 100,
        numTotal,
        denTotal,
        peakVal,
        peakDay,
      }
    : null;
}

function deltaToneClass(diff: number): string {
  if (Math.abs(diff) < 1.0) return "daily-stat-flat";
  return diff < 0 ? "daily-stat-good" : "daily-stat-bad";
}

function computeRateSummary(
  rows: Row[],
  valKey: string,
  getNum: (row: Row) => number,
  getDen: (row: Row) => number,
  prior: number | null,
): ReactNode {
  const stats = aggregateRateTrack(rows, valKey, getNum, getDen);
  if (!stats) return null;
  const diff = prior !== null ? stats.avg - prior : null;
  return (
    <>
      <strong className="daily-stat-val">
        {fmtPct(stats.avg)} ({fmtCount(stats.numTotal)}/
        {fmtCount(stats.denTotal)})
      </strong>
      {diff !== null && (
        <span className={deltaToneClass(diff)}>
          {fmtSignedPp(diff)} vs prior
        </span>
      )}
      {stats.peakVal > 0 && stats.peakDay ? (
        <span className="daily-stat-peak">
          · Peak {fmtPct(stats.peakVal)} ({fmtShortIsoDay(stats.peakDay)})
        </span>
      ) : (
        <span className="daily-stat-peak">· 0 events in range</span>
      )}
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
}: {
  syncRow: Row | undefined;
  steerMissing: boolean;
}) {
  if (!syncRow) {
    return (
      <span className="aa-drag-sub">
        Hover any day to cross-inspect correction rates and friction signals
      </span>
    );
  }
  const dayLabel = fmtShortIsoDay(String(syncRow["day"] ?? ""));
  const syncDen = assistantCorrectionDen(syncRow);
  const syncAllDen = num(syncRow["corrected_next_den"]);
  if (syncDen <= 0 && syncAllDen <= 0) {
    return (
      <>
        <strong>{dayLabel}</strong> · No labelled prompts ·{" "}
        {fmtCount(num(syncRow["tasks"]))} tasks ·{" "}
        {fmtCount(num(syncRow["interrupted_tasks"]))} interrupts
        {!steerMissing && (
          <> · {fmtCount(num(syncRow["steered_tasks"]))} steers</>
        )}
      </>
    );
  }
  return (
    <>
      <strong>{dayLabel}</strong> ·{" "}
      {fmtPct(maybe(syncRow["assistant_correction_rate"]))} assistant (
      {fmtCount(assistantCorrectionNum(syncRow))}/{fmtCount(syncDen)}) ·{" "}
      {fmtPct(maybe(syncRow["correction_rate"]))} all-cause (
      {fmtCount(num(syncRow["corrected_next_tasks"]))}/{fmtCount(syncAllDen)}) ·{" "}
      {fmtCount(num(syncRow["frustrated_next_tasks"]))} frustrated
    </>
  );
}

function RatesTopBar({
  rateRows,
  minRateN,
  expectedDays,
  hasBaseline,
  syncRow,
  steerMissing,
}: {
  rateRows: Row[];
  minRateN: number;
  expectedDays: number;
  hasBaseline: boolean;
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
            Prior 42d avg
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
        <RatesReadout syncRow={syncRow} steerMissing={steerMissing} />
      </div>
    </div>
  );
}

function SignalsTopBar({
  syncRow,
  steerMissing,
}: {
  syncRow: Row | undefined;
  steerMissing: boolean;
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
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtCount(num(syncRow["interrupted_tasks"]))} interrupts
            {!steerMissing && (
              <> · {fmtCount(num(syncRow["steered_tasks"]))} steers</>
            )}{" "}
            · {fmtCount(num(syncRow["ended_on_failed_tool_tasks"]))} walk-aways
            · {fmtCount(num(syncRow["tasks"]))} tasks
          </>
        ) : (
          <span className="aa-drag-sub">
            {steerMissing
              ? "Hover any day to inspect daily interrupts and walk-aways"
              : "Hover any day to inspect daily interrupts, steers, and walk-aways"}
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

export function FrictionDailyTab({
  daily,
  trend,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  steerMissing,
}: {
  daily: Row[];
  trend: Row | undefined;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  steerMissing: SignalSupport[] | null;
}) {
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const rateRows = buildRateRows(daily);
  const priorAssist = maybe(trend?.["prior_rate"]);
  const assistMax = niceRateCeiling(
    [
      ...rateRows.map((r) => num(r["assistant_correction_rate"])),
      ...(priorAssist !== null ? [priorAssist] : []),
    ],
    20,
  );
  const allCorrMax = niceRateCeiling(
    rateRows.map((r) => num(r["correction_rate"])),
    20,
  );
  const syncRow = syncDay
    ? rateRows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;

  const isSteerMissing = steerMissing !== null;
  const midTurnTotals = daily.map(
    (row) =>
      num(row["interrupted_tasks"]) +
      (isSteerMissing ? 0 : num(row["steered_tasks"])),
  );
  const midTurnMax = niceCountCeiling(midTurnTotals, 4);
  const walkAwayMax = niceCountCeiling(
    daily.map((row) => num(row["ended_on_failed_tool_tasks"])),
    4,
  );
  const midTurnSummary = computeVolumeSummary(
    daily,
    (row) =>
      num(row["interrupted_tasks"]) +
      (isSteerMissing ? 0 : num(row["steered_tasks"])),
  );
  const walkAwaySummary = computeVolumeSummary(daily, (row) =>
    num(row["ended_on_failed_tool_tasks"]),
  );
  const steerNotes = steerMissing
    ? [...new Set(steerMissing.map((entry) => entry.note).filter(Boolean))]
    : [];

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
        chartGuide={RATES_GUIDE}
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
            trackStat={computeRateSummary(
              rateRows,
              "assistant_correction_rate",
              assistantCorrectionNum,
              assistantCorrectionDen,
              priorAssist,
            )}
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
            trackStat={computeRateSummary(
              rateRows,
              "correction_rate",
              (r) => num(r["corrected_next_tasks"]),
              (r) => num(r["corrected_next_den"]),
              null,
            )}
            polarityHint="Lower is better ↓"
          />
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
        {isSteerMissing && (
          <div className="fric-inline-na" role="status">
            <strong>Mid-task steers: Not applicable</strong>
            <span>
              {steerNotes.join(" · ") ||
                "Selected harness does not emit mid-task steer signals."}
            </span>
          </div>
        )}
        <SignalsTopBar syncRow={syncRow} steerMissing={isSteerMissing} />
        <div className="daily-track-stack fric-daily-tracks">
          <DailyChart
            rows={daily}
            series={
              isSteerMissing
                ? INTERRUPT_ONLY_SERIES
                : INTERRUPT_AND_STEER_SERIES
            }
            seriesKind="volume"
            height={132}
            max={midTurnMax}
            fixed
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtCount}
            trackSwatch={
              isSteerMissing
                ? FRICTION_COLORS.interrupted
                : "linear-gradient(90deg, var(--color-cat-5) 0 44%, transparent 44% 56%, var(--color-cat-3) 56% 100%)"
            }
            trackTitle={
              isSteerMissing ? "Daily interrupts" : "Daily interrupts & steers"
            }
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
