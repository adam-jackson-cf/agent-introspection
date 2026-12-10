import { useState, type ReactNode } from "react";
import { DailyChart, idleBridges } from "../charts";
import type { Row } from "../contracts";
import { Panel, Section } from "../components";
import { fmtCount, fmtDecimal, fmtPct, maybe, num } from "../format";
import {
  fmtRateAxisTick,
  fmtShortIsoDay,
  fmtSignedPp,
  INSTR_COLORS,
  niceRateCeiling,
} from "./instruction-helpers";

const IGNORED_SERIES = [
  {
    key: "ignored_instruction_rate",
    label: "Ignored instructions",
    color: INSTR_COLORS.ignored,
  },
];

const MISSED_SERIES = [
  {
    key: "missed_context_rate",
    label: "Missed context",
    color: INSTR_COLORS.missed,
  },
];

const LOADS_SERIES = [
  {
    key: "instruction_load_calls",
    label: "Instruction loads",
    color: INSTR_COLORS.loads,
  },
];

const COMPACTION_SERIES = [
  {
    key: "explicit_compactions",
    label: "Explicit compaction",
    color: INSTR_COLORS.explicitCompaction,
  },
  {
    key: "inferred_compactions",
    label: "Inferred compaction",
    color: INSTR_COLORS.inferredCompaction,
  },
];

const COMPLIANCE_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Two independent tracks</strong> prevent low-frequency missed
      context from being flattened against higher ignored-instruction rates.
    </li>
    <li>
      <strong>Dotted reference line:</strong> marks the prior 42-day average so
      each day can be read against baseline. Lower is better on both tracks.
    </li>
    <li>
      <strong>Data honesty marks:</strong> hollow diamonds (◇) flag days with
      fewer than 20 labelled prompts; dashed grey segments bridge UTC days with
      zero labelled prompts.
    </li>
  </ul>
);

const VOLUME_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Synchronised hover:</strong> hovering any day highlights the same
      UTC date across compliance rates, instruction loads, and compactions.
    </li>
    <li>
      <strong>Stacked compactions:</strong> separates explicit harness
      compaction events from inferred mid-session context drops.
    </li>
    <li>
      <strong>Empty slots:</strong> blank columns indicate UTC calendar days
      with zero recorded loads or compactions rather than missing telemetry.
    </li>
  </ul>
);

function buildRateRows(daily: Row[]): Row[] {
  return daily.map((row) => {
    const den = num(row["corrected_next_den"]);
    return {
      ...row,
      ignored_instruction_rate_n: den,
      missed_context_rate_n: den,
    };
  });
}

function hasLowSampleDay(rows: Row[], minRateN: number): boolean {
  return rows.some((row) => {
    const den = num(row["corrected_next_den"]);
    return (
      den > 0 &&
      den < minRateN &&
      (maybe(row["ignored_instruction_rate"]) !== null ||
        maybe(row["missed_context_rate"]) !== null)
    );
  });
}

function hasRateGap(rows: Row[], expectedDays: number): boolean {
  if (rows.length === 0) return false;
  if (expectedDays > rows.length) return true;
  const pts = rows.map(
    (r, idx) => [idx, maybe(r["ignored_instruction_rate"])] as const,
  );
  return (
    idleBridges(pts).length > 0 ||
    rows.some((r) => maybe(r["ignored_instruction_rate"]) === null)
  );
}

function aggregateRateTrack(
  rows: Row[],
  valKey: string,
  numKey: string,
): {
  avg: number;
  numTotal: number;
  denTotal: number;
  peakVal: number;
  peakDay: string;
} | null {
  let numTotal = 0;
  let denTotal = 0;
  let weighted = 0;
  let peakVal = -1;
  let peakDay = "";
  for (const row of rows) {
    const val = maybe(row[valKey]);
    if (val === null) continue;
    const w = Math.max(1, num(row["corrected_next_den"]));
    numTotal += num(row[numKey]);
    denTotal += num(row["corrected_next_den"]);
    weighted += val * w;
    if (val > peakVal) {
      peakVal = val;
      peakDay = String(row["day"] ?? "");
    }
  }
  return denTotal > 0
    ? {
        avg: weighted / denTotal,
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

function computeRateTrackSummary(
  rows: Row[],
  valKey: string,
  numKey: string,
  prior: number | null,
): ReactNode {
  const stats = aggregateRateTrack(rows, valKey, numKey);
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

function computeVolumeTrackSummary(
  rows: Row[],
  key: string,
): { avg: number | null; stat: ReactNode } {
  let total = 0;
  let peakVal = -1;
  let peakDay = "";
  for (const row of rows) {
    const val = Math.max(0, num(row[key]));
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

function ComplianceTopBar({
  rateRows,
  minRateN,
  expectedDays,
  hasBaseline,
  syncRow,
}: {
  rateRows: Row[];
  minRateN: number;
  expectedDays: number;
  hasBaseline: boolean;
  syncRow: Row | undefined;
}) {
  const showLow = hasLowSampleDay(rateRows, minRateN);
  const showGap = hasRateGap(rateRows, expectedDays);
  const syncDen = syncRow ? num(syncRow["corrected_next_den"]) : 0;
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
        {syncRow ? (
          syncDen > 0 ? (
            <>
              <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
              {fmtPct(maybe(syncRow["ignored_instruction_rate"]))} ignored (
              {fmtCount(num(syncRow["ignored_instruction_tasks"]))}/
              {fmtCount(syncDen)}) ·{" "}
              {fmtPct(maybe(syncRow["missed_context_rate"]))} missed (
              {fmtCount(num(syncRow["missed_context_tasks"]))}/
              {fmtCount(syncDen)}) ·{" "}
              {fmtCount(num(syncRow["instruction_load_calls"]))} loads
            </>
          ) : (
            <>
              <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·
              No labelled prompts ·{" "}
              {fmtCount(num(syncRow["instruction_load_calls"]))} loads ·{" "}
              {fmtCount(num(syncRow["total_compactions"]))} compactions
            </>
          )
        ) : (
          <span className="aa-drag-sub">
            Hover any day to cross-inspect compliance, loads, and compactions
          </span>
        )}
      </div>
    </div>
  );
}

function VolumeTopBar({ syncRow }: { syncRow: Row | undefined }) {
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: INSTR_COLORS.loads }} />
          Instruction loads
        </span>
        <span>
          <i style={{ background: INSTR_COLORS.explicitCompaction }} />
          Explicit compaction
        </span>
        <span>
          <i style={{ background: INSTR_COLORS.inferredCompaction }} />
          Inferred compaction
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
            {fmtCount(num(syncRow["instruction_load_calls"]))} loads (
            {fmtCount(num(syncRow["tasks"]))} tasks) ·{" "}
            {fmtCount(num(syncRow["total_compactions"]))} compactions (
            {fmtCount(num(syncRow["explicit_compactions"]))} explicit,{" "}
            {fmtCount(num(syncRow["inferred_compactions"]))} inferred)
          </>
        ) : (
          <span className="aa-drag-sub">
            Hover any day to inspect daily loads and compactions
          </span>
        )}
      </div>
    </div>
  );
}

function priorRef(
  value: number | null,
  requirePositive = false,
): { value: number; label: string } | undefined {
  if (value === null) return undefined;
  if (requirePositive && value <= 0) return undefined;
  return { value, label: `Prior ${fmtPct(value)}` };
}

function avgRef(
  avg: number | null,
  roundWhole: boolean,
): { value: number; label: string } | undefined {
  if (avg === null) return undefined;
  const text = roundWhole ? fmtCount(Math.round(avg)) : fmtDecimal(avg, 1);
  return { value: avg, label: `Avg ${text}/d` };
}

export function InstructionDailyTab({
  daily,
  trend,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
}: {
  daily: Row[];
  trend: Row | undefined;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
}) {
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const rateRows = buildRateRows(daily);
  const priorIgnored = maybe(trend?.["prior_rate"]);
  const priorMissed = maybe(trend?.["prior_missed_context_rate"]);
  const ignoredMax = niceRateCeiling(
    [
      ...rateRows.map((r) => num(r["ignored_instruction_rate"])),
      ...(priorIgnored !== null ? [priorIgnored] : []),
    ],
    10,
  );
  const missedMax = niceRateCeiling(
    [
      ...rateRows.map((r) => num(r["missed_context_rate"])),
      ...(priorMissed !== null ? [priorMissed] : []),
    ],
    5,
  );
  const syncRow = syncDay
    ? rateRows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  const loadsSummary = computeVolumeTrackSummary(
    daily,
    "instruction_load_calls",
  );
  const compSummary = computeVolumeTrackSummary(daily, "total_compactions");
  const hasBaseline = priorIgnored !== null || priorMissed !== null;

  return (
    <Section zone="series" dataQ="Q7" hideContributors>
      <Panel
        title="Daily compliance rates"
        titleTip="Daily share of labelled follow-up prompts flagged for ignored instructions or missed context (UTC days). Lower is better."
        source="daily"
        signals={["instruction.ignored"]}
        span={12}
        zone="series"
        dataQ="Q7"
        hideContributors
        chartGuide={COMPLIANCE_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Selected UTC window:</strong> {rangeText}.
            </li>
            <li>
              <strong>Baseline comparator:</strong> {comparatorText}.
            </li>
            <li>
              <strong>Labelled denominator:</strong> compliance rates divide by
              root tasks with a Jev-labelled follow-up prompt; days with zero
              labelled prompts are bridged rather than plotted as zero.
            </li>
          </ul>
        }
      >
        <ComplianceTopBar
          rateRows={rateRows}
          minRateN={minRateN}
          expectedDays={expectedDays}
          hasBaseline={hasBaseline}
          syncRow={syncRow}
        />
        <div className="daily-track-stack instr-daily-tracks">
          <DailyChart
            rows={rateRows}
            series={IGNORED_SERIES}
            seriesKind="rate"
            height={145}
            max={ignoredMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={INSTR_COLORS.ignored}
            trackTitle={`Ignored instructions (0–${ignoredMax}%)`}
            trackStat={computeRateTrackSummary(
              rateRows,
              "ignored_instruction_rate",
              "ignored_instruction_tasks",
              priorIgnored,
            )}
            polarityHint="Lower is better ↓"
            baselineRef={priorRef(priorIgnored)}
          />
          <DailyChart
            rows={rateRows}
            series={MISSED_SERIES}
            seriesKind="rate"
            height={128}
            max={missedMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={INSTR_COLORS.missed}
            trackTitle={`Missed context (0–${missedMax}%)`}
            trackStat={computeRateTrackSummary(
              rateRows,
              "missed_context_rate",
              "missed_context_tasks",
              priorMissed,
            )}
            polarityHint="Lower is better ↓"
            baselineRef={priorRef(priorMissed, true)}
          />
        </div>
      </Panel>

      <Panel
        title="Daily loads and compactions"
        titleTip="Root-task instruction load volume and explicit vs. inferred context compactions (UTC days)."
        source="daily"
        signals={["instruction.loads"]}
        span={12}
        zone="series"
        dataQ="Q7"
        hideContributors
        chartGuide={VOLUME_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Root-task rollup scope:</strong> matches the root-task
              totals in the top highlight strip for {rangeText}.
            </li>
            <li>
              <strong>Compaction types:</strong> explicit compactions come from
              harness events; inferred compactions detect sharp prompt-size
              drops mid-session.
            </li>
          </ul>
        }
      >
        <VolumeTopBar syncRow={syncRow} />
        <div className="daily-track-stack instr-daily-tracks">
          <DailyChart
            rows={daily}
            series={LOADS_SERIES}
            seriesKind="volume"
            height={138}
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtCount}
            trackSwatch={INSTR_COLORS.loads}
            trackTitle="Daily root-task loads"
            trackStat={loadsSummary.stat}
            baselineRef={avgRef(loadsSummary.avg, true)}
          />
          <DailyChart
            rows={daily}
            series={COMPACTION_SERIES}
            seriesKind="volume"
            height={138}
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtCount}
            trackSwatch="linear-gradient(90deg, var(--color-text-2) 50%, var(--color-cat-4) 50%)"
            trackTitle="Daily root-task compactions (explicit + inferred)"
            trackStat={compSummary.stat}
            baselineRef={avgRef(compSummary.avg, false)}
          />
        </div>
      </Panel>
    </Section>
  );
}
