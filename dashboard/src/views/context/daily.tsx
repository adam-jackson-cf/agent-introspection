import { useState, type ReactNode } from "react";
import { DailyChart, idleBridges } from "../../charts";
import type { Row, WindowMode } from "../../contracts";
import { Panel, Section } from "../../components";
import {
  fmtCount,
  fmtDecimal,
  fmtPct,
  maybe,
  num,
  windowBaselineLabels,
} from "../../format";
import {
  CTX_COLORS,
  displayedDiffPp,
  fmtRateAxisTick,
  fmtShortIsoDay,
  fmtSignedPp,
  fmtTokensPrecise,
  isRowCacheWritesObserved,
  niceRateCeiling,
} from "./model";

const CLIFF_SERIES = [
  {
    key: "cache_cliff_rate",
    label: "Cache cliff",
    color: CTX_COLORS.cliff,
  },
];

const UNCACHED_RATE_SERIES = [
  {
    key: "uncached_input_rate",
    label: "Uncached input",
    color: CTX_COLORS.uncachedRate,
  },
];

const INPUT_VOLUME_SERIES = [
  {
    key: "input_tokens",
    label: "Input tokens",
    color: CTX_COLORS.inputTotal,
  },
];

const UNCACHED_SPLIT_SERIES = [
  {
    key: "observed_writes",
    label: "Cache writes",
    color: CTX_COLORS.writes,
  },
  {
    key: "fresh_or_unsplit",
    label: "Fresh / unsplit uncached",
    color: CTX_COLORS.freshUncached,
  },
];

const UNCACHED_UNSPLIT_SERIES = [
  {
    key: "uncached_input",
    label: "Uncached input",
    color: CTX_COLORS.freshUncached,
  },
];

const COMPACTION_SERIES = [
  {
    key: "explicit_compactions",
    label: "Explicit compaction",
    color: CTX_COLORS.explicitCompaction,
  },
  {
    key: "inferred_compactions",
    label: "Inferred compaction",
    color: CTX_COLORS.inferredCompaction,
  },
];

function ratesGuide(priorPhrase: string): ReactNode {
  return (
    <ul className="popover-bullets">
      <li>
        <strong>Two independent tracks</strong> keep small cache-miss shifts
        legible alongside cache cliffs instead of crushing both against a 0–100%
        axis.
      </li>
      <li>
        <strong>Lower is better ↓</strong> on both tracks: uncached input rate
        is <code>100% − cache hit rate</code>, and exact cache hit % appears in
        the track summary and hover readout.
      </li>
      <li>
        <strong>Reference &amp; honesty marks:</strong> dotted lines mark the{" "}
        {priorPhrase}; hollow diamonds (◇) flag days with fewer than 20 root
        tasks; dashed grey segments bridge idle UTC days.
      </li>
    </ul>
  );
}

const VOLUME_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Synchronised cross-track hover:</strong> hover any UTC day on any
      chart to inspect cache rates, input tokens, uncached split, and
      compactions together.
    </li>
    <li>
      <strong>Uncached split:</strong> separates observed cache-creation writes
      (violet) from fresh or unsplit uncached tokens (blue); days without
      cache-write telemetry render as unsplit uncached.
    </li>
    <li>
      <strong>Stacked compactions:</strong> separates explicit harness
      compactions (rose) from inferred mid-session context drops (amber).
    </li>
  </ul>
);

type DailyContextRow = Row & {
  uncached_input_rate: number | null;
  uncached_input_rate_n: number;
  cache_cliff_rate_n: number;
  day_writes_observed: number;
  observed_writes: number;
  fresh_or_unsplit: number;
};

function buildDailyRows(
  daily: Row[],
  cacheWritesObserved: boolean,
  registryUnsupported: boolean,
): DailyContextRow[] {
  return daily.map((row) => {
    const tasks = num(row["tasks"]);
    const hitRate = maybe(row["cache_hit_rate"]);
    const dayObserved =
      cacheWritesObserved && isRowCacheWritesObserved(row, registryUnsupported);
    const uncached = Math.max(0, num(row["uncached_input"]));
    const writes = dayObserved
      ? Math.min(uncached, Math.max(0, num(row["cache_creation_input"])))
      : 0;
    return {
      ...row,
      uncached_input_rate: hitRate !== null ? Math.max(0, 100 - hitRate) : null,
      uncached_input_rate_n: tasks,
      cache_cliff_rate_n: tasks,
      day_writes_observed: dayObserved ? 1 : 0,
      observed_writes: writes,
      fresh_or_unsplit: dayObserved ? Math.max(0, uncached - writes) : uncached,
    };
  });
}

function hasLowSampleDay(rows: DailyContextRow[], minRateN: number): boolean {
  return rows.some((row) => {
    const tasks = num(row["tasks"]);
    return (
      tasks > 0 &&
      tasks < minRateN &&
      (maybe(row["cache_cliff_rate"]) !== null ||
        maybe(row["uncached_input_rate"]) !== null)
    );
  });
}

function hasRateGap(rows: DailyContextRow[], expectedDays: number): boolean {
  if (rows.length === 0) return false;
  if (expectedDays > rows.length) return true;
  const cliffPts = rows.map(
    (r, idx) => [idx, maybe(r["cache_cliff_rate"])] as const,
  );
  const missPts = rows.map(
    (r, idx) => [idx, maybe(r["uncached_input_rate"])] as const,
  );
  return idleBridges(cliffPts).length > 0 || idleBridges(missPts).length > 0;
}

function deltaToneClass(diff: number): string {
  if (Math.abs(diff) < 0.3) return "daily-stat-flat";
  return diff < 0 ? "daily-stat-good" : "daily-stat-bad";
}

type PeakStat = { val: number; day: string; low: boolean };

function findRatePeak(
  rows: DailyContextRow[],
  valKey: string,
  minRateN: number,
): PeakStat {
  let peak: PeakStat = { val: -1, day: "", low: false };
  for (const row of rows) {
    const val = maybe(row[valKey]);
    if (val === null || val <= peak.val) continue;
    const t = num(row["tasks"]);
    peak = { val, day: String(row["day"] ?? ""), low: t > 0 && t < minRateN };
  }
  return peak;
}

function summarizeCliffTrack(
  rows: DailyContextRow[],
  prior: number | null,
  minRateN: number,
): ReactNode {
  const numTotal = rows.reduce((s, r) => s + num(r["cache_cliff_tasks"]), 0);
  const denTotal = rows.reduce((s, r) => s + num(r["tasks"]), 0);
  if (denTotal <= 0) return null;
  const avg = (numTotal / denTotal) * 100;
  const diff = prior !== null ? displayedDiffPp(avg, prior) : null;
  const peak = findRatePeak(rows, "cache_cliff_rate", minRateN);
  return (
    <>
      <strong className="daily-stat-val">
        {fmtPct(avg)} ({fmtCount(numTotal)}/{fmtCount(denTotal)})
      </strong>
      {diff !== null && (
        <span className={deltaToneClass(diff)}>
          {fmtSignedPp(diff)} vs prior
        </span>
      )}
      {peak.val > 0 && peak.day ? (
        <span className="daily-stat-peak">
          · Peak {fmtPct(peak.val)}
          {peak.low ? " ◇" : ""} ({fmtShortIsoDay(peak.day)})
        </span>
      ) : (
        <span className="daily-stat-peak">· 0 cliffs in range</span>
      )}
    </>
  );
}

function summarizeUncachedTrack(
  rows: DailyContextRow[],
  priorHit: number | null,
  minRateN: number,
): ReactNode {
  const uncachedTotal = rows.reduce((s, r) => s + num(r["uncached_input"]), 0);
  const inputTotal = rows.reduce((s, r) => s + num(r["input_tokens"]), 0);
  if (inputTotal <= 0) return null;
  const avgUncached = (uncachedTotal / inputTotal) * 100;
  const avgHit = Math.max(0, 100 - avgUncached);
  const priorUncached = priorHit !== null ? Math.max(0, 100 - priorHit) : null;
  const diff =
    priorUncached !== null ? displayedDiffPp(avgUncached, priorUncached) : null;
  const peak = findRatePeak(rows, "uncached_input_rate", minRateN);
  return (
    <>
      <strong className="daily-stat-val">
        {fmtPct(avgUncached)} ({fmtPct(avgHit)} hit)
      </strong>
      {diff !== null && (
        <span className={deltaToneClass(diff)}>
          {fmtSignedPp(diff)} vs prior
        </span>
      )}
      {peak.val > 0 && peak.day && (
        <span className="daily-stat-peak">
          · Peak {fmtPct(peak.val)}
          {peak.low ? " ◇" : ""} ({fmtShortIsoDay(peak.day)})
        </span>
      )}
    </>
  );
}

function summarizeVolumeTrack(
  rows: Row[],
  key: string,
  formatVal: (v: number) => string,
  roundAvgWhole = false,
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
  if (rows.length === 0 || total <= 0) return { avg: null, stat: null };
  const avg = total / rows.length;
  const avgLabel = roundAvgWhole
    ? avg >= 10
      ? formatVal(Math.round(avg))
      : fmtDecimal(avg, 1)
    : formatVal(avg);
  return {
    avg,
    stat: (
      <>
        <strong className="daily-stat-val">
          {avgLabel}/day avg ({rows.length}d)
        </strong>
        {peakDay && (
          <span className="daily-stat-peak">
            · Peak {formatVal(peakVal)} ({fmtShortIsoDay(peakDay)})
          </span>
        )}
      </>
    ),
  };
}

function RatesTopBar({
  rows,
  minRateN,
  expectedDays,
  hasBaseline,
  priorAvgLabel,
  syncRow,
}: {
  rows: DailyContextRow[];
  minRateN: number;
  expectedDays: number;
  hasBaseline: boolean;
  priorAvgLabel: string;
  syncRow: DailyContextRow | undefined;
}) {
  const showLow = hasLowSampleDay(rows, minRateN);
  const showGap = hasRateGap(rows, expectedDays);
  return (
    <div className="pm-top-bar ctx-top-bar">
      <div className="aa-dot-legend">
        {hasBaseline && (
          <span>
            <i className="key-line dotted daily-key-ref" aria-hidden="true" />
            {priorAvgLabel}
          </span>
        )}
        {showLow && (
          <span>
            <i className="key-hollow-diamond" aria-hidden="true" />
            Low sample (&lt; {minRateN} tasks)
          </span>
        )}
        {showGap && (
          <span>
            <i className="key-line dashed daily-key-gap" aria-hidden="true" />
            Idle bridge
          </span>
        )}
      </div>
      <div className="pm-readout ctx-readout-line" aria-live="polite">
        {syncRow ? (
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtCount(num(syncRow["tasks"]))} tasks ·{" "}
            {fmtPct(maybe(syncRow["cache_cliff_rate"]))} cliff (
            {fmtCount(num(syncRow["cache_cliff_tasks"]))}/
            {fmtCount(num(syncRow["tasks"]))}) ·{" "}
            {fmtPct(maybe(syncRow["cache_hit_rate"]))} hit (
            {fmtPct(maybe(syncRow["uncached_input_rate"]))} uncached)
          </>
        ) : (
          <span className="aa-drag-sub">
            Hover any day to cross-inspect cache rates, tokens, and compactions
          </span>
        )}
      </div>
    </div>
  );
}

function VolumeTopBar({
  rows,
  syncRow,
  cacheWritesObserved,
}: {
  rows: DailyContextRow[];
  syncRow: DailyContextRow | undefined;
  cacheWritesObserved: boolean;
}) {
  const totalInput = rows.reduce((s, r) => s + num(r["input_tokens"]), 0);
  const totalUncached = rows.reduce((s, r) => s + num(r["uncached_input"]), 0);
  const totalComp = rows.reduce((s, r) => s + num(r["total_compactions"]), 0);
  return (
    <div className="pm-top-bar ctx-top-bar">
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: CTX_COLORS.inputTotal }} />
          Input
        </span>
        {cacheWritesObserved && (
          <span>
            <i style={{ background: CTX_COLORS.writes }} />
            Writes
          </span>
        )}
        <span>
          <i style={{ background: CTX_COLORS.freshUncached }} />
          {cacheWritesObserved ? "Fresh" : "Uncached"}
        </span>
        <span>
          <i style={{ background: CTX_COLORS.explicitCompaction }} />
          Explicit
        </span>
        <span>
          <i style={{ background: CTX_COLORS.inferredCompaction }} />
          Inferred
        </span>
        <span>
          <i className="key-line dotted daily-key-ref" aria-hidden="true" />
          Avg
        </span>
      </div>
      <div className="pm-readout ctx-readout-line" aria-live="polite">
        {syncRow ? (
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtTokensPrecise(num(syncRow["input_tokens"]))} input ·{" "}
            {fmtTokensPrecise(num(syncRow["uncached_input"]))} uncached{" "}
            {syncRow.day_writes_observed === 1
              ? `(${fmtTokensPrecise(syncRow.observed_writes)} writes)`
              : "(unsplit)"}{" "}
            · {fmtCount(num(syncRow["total_compactions"]))} compactions (
            {fmtCount(num(syncRow["explicit_compactions"]))} explicit,{" "}
            {fmtCount(num(syncRow["inferred_compactions"]))} inferred)
          </>
        ) : (
          <span className="aa-drag-sub">
            {fmtTokensPrecise(totalInput)} input ·{" "}
            {fmtTokensPrecise(totalUncached)} uncached · {fmtCount(totalComp)}{" "}
            compactions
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

function avgTokenRef(
  avg: number | null,
): { value: number; label: string } | undefined {
  if (avg === null) return undefined;
  return { value: avg, label: `Avg ${fmtTokensPrecise(avg)}/d` };
}

function avgCountRef(
  avg: number | null,
): { value: number; label: string } | undefined {
  if (avg === null) return undefined;
  const text = avg >= 10 ? fmtCount(Math.round(avg)) : fmtDecimal(avg, 1);
  return { value: avg, label: `Avg ${text}/d` };
}

function writeTelemetryNote(
  cacheWritesObserved: boolean,
  unmeasuredSplitDays: number,
  totalDays: number,
): string {
  if (!cacheWritesObserved) {
    return "Cache-creation tokens are not emitted for the selected harness; uncached bars show total uncached input (write split unmeasured).";
  }
  if (unmeasuredSplitDays > 0) {
    return `${fmtCount(unmeasuredSplitDays)} of ${fmtCount(totalDays)} UTC days had zero cache-write observations (uncached split unmeasured on those days).`;
  }
  return "All active UTC days in scope recorded cache-creation telemetry.";
}

function DailyVolumePanel({
  rows,
  cacheWritesObserved,
  rangeText,
  caveats,
  syncDay,
  syncRow,
  setSyncDay,
}: {
  rows: DailyContextRow[];
  cacheWritesObserved: boolean;
  rangeText: string;
  caveats: string[];
  syncDay: string | null;
  syncRow: DailyContextRow | undefined;
  setSyncDay: (day: string | null) => void;
}) {
  const inputSummary = summarizeVolumeTrack(
    rows,
    "input_tokens",
    fmtTokensPrecise,
  );
  const uncachedSummary = summarizeVolumeTrack(
    rows,
    "uncached_input",
    fmtTokensPrecise,
  );
  const compSummary = summarizeVolumeTrack(
    rows,
    "total_compactions",
    fmtCount,
    true,
  );
  const unmeasuredSplitDays = cacheWritesObserved
    ? rows.filter((r) => r.day_writes_observed === 0).length
    : rows.length;
  const splitNote = writeTelemetryNote(
    cacheWritesObserved,
    unmeasuredSplitDays,
    rows.length,
  );

  return (
    <Panel
      id="context-daily-volume"
      title="Daily token volume and compactions"
      titleTip="Daily root-task prompt input tokens, uncached token split (cache writes vs. fresh/unsplit), and explicit vs. inferred compactions (UTC days)."
      source="daily"
      signals={[]}
      span={12}
      zone="series"
      dataQ="Q16"
      hideContributors
      chartGuide={VOLUME_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Root-task rollup scope:</strong> matches the root-task
            totals in the top highlight strip for {rangeText}.
          </li>
          <li>
            <strong>Write telemetry honesty:</strong> {splitNote}
          </li>
          {caveats.map((note) => (
            <li key={note}>
              <strong>Coverage caveat:</strong> {note}
            </li>
          ))}
        </ul>
      }
    >
      <VolumeTopBar
        rows={rows}
        syncRow={syncRow}
        cacheWritesObserved={cacheWritesObserved}
      />
      <div className="daily-track-stack ctx-daily-tracks">
        <DailyChart
          rows={rows}
          series={INPUT_VOLUME_SERIES}
          seriesKind="volume"
          height={148}
          hideLegend
          syncDay={syncDay}
          onHoverDay={setSyncDay}
          format={fmtTokensPrecise}
          trackSwatch={CTX_COLORS.inputTotal}
          trackTitle="Daily root-task input tokens"
          trackStat={inputSummary.stat}
          baselineRef={avgTokenRef(inputSummary.avg)}
        />
        <DailyChart
          rows={rows}
          series={
            cacheWritesObserved
              ? UNCACHED_SPLIT_SERIES
              : UNCACHED_UNSPLIT_SERIES
          }
          seriesKind="volume"
          height={148}
          hideLegend
          syncDay={syncDay}
          onHoverDay={setSyncDay}
          format={fmtTokensPrecise}
          trackSwatch={
            cacheWritesObserved
              ? "linear-gradient(90deg, var(--color-cat-3) 0 46%, var(--color-surface) 46% 54%, var(--color-cat-2) 54% 100%)"
              : CTX_COLORS.freshUncached
          }
          trackTitle={
            cacheWritesObserved
              ? "Daily uncached tokens (writes + fresh/unsplit)"
              : "Daily uncached input (write split unmeasured)"
          }
          trackStat={uncachedSummary.stat}
          polarityHint="Lower is better ↓"
          baselineRef={avgTokenRef(uncachedSummary.avg)}
        />
        <DailyChart
          rows={rows}
          series={COMPACTION_SERIES}
          seriesKind="volume"
          height={148}
          hideLegend
          syncDay={syncDay}
          onHoverDay={setSyncDay}
          format={fmtCount}
          trackSwatch="linear-gradient(90deg, var(--color-cat-6) 0 46%, var(--color-surface) 46% 54%, var(--color-cat-4) 54% 100%)"
          trackTitle="Daily root-task compactions (explicit + inferred)"
          trackStat={compSummary.stat}
          polarityHint="Lower is better ↓"
          baselineRef={avgCountRef(compSummary.avg)}
        />
      </div>
      {rows.length > 0 && (
        <div className="ctx-panel-foot">
          <span>{splitNote}</span>
        </div>
      )}
    </Panel>
  );
}

export function ContextDailyTab({
  daily,
  trend,
  cacheWritesObserved,
  registryUnsupported,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  windowMode,
  caveats,
}: {
  daily: Row[];
  trend: Row | undefined;
  cacheWritesObserved: boolean;
  registryUnsupported: boolean;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  windowMode: WindowMode;
  caveats: string[];
}) {
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const baseline = windowBaselineLabels(windowMode);
  const rows = buildDailyRows(daily, cacheWritesObserved, registryUnsupported);
  const priorCliff = maybe(trend?.["prior_rate"]);
  const priorHit = maybe(trend?.["prior_cache_hit_rate"]);
  const priorUncached = priorHit !== null ? Math.max(0, 100 - priorHit) : null;

  const cliffMax = niceRateCeiling(
    [
      ...rows.map((r) => num(r["cache_cliff_rate"])),
      ...(priorCliff !== null ? [priorCliff] : []),
    ],
    15,
  );
  const uncachedMax = niceRateCeiling(
    [
      ...rows.map((r) => num(r["uncached_input_rate"])),
      ...(priorUncached !== null ? [priorUncached] : []),
    ],
    10,
  );

  const syncRow = syncDay
    ? rows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  const hasBaseline = priorCliff !== null || priorUncached !== null;

  return (
    <Section zone="series" dataQ="Q16" hideContributors>
      <Panel
        id="context-daily-cache"
        title="Daily cache efficiency rates"
        titleTip="Daily cache cliff incidence and uncached input rate (100% − cache hit rate) across root tasks (UTC days). Lower is better on both tracks."
        source="daily"
        signals={[]}
        span={12}
        zone="series"
        dataQ="Q16"
        hideContributors
        chartGuide={ratesGuide(baseline.priorPhrase)}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Selected UTC window:</strong> {rangeText}.
            </li>
            <li>
              <strong>Baseline comparator:</strong> {comparatorText}.
            </li>
            <li>
              <strong>Denominators:</strong> cache cliff rate divides by daily
              root tasks; uncached input rate is{" "}
              <code>100% − (cached input / total input tokens)</code>.
            </li>
            {caveats.map((note) => (
              <li key={note}>
                <strong>Coverage caveat:</strong> {note}
              </li>
            ))}
          </ul>
        }
      >
        <RatesTopBar
          rows={rows}
          minRateN={minRateN}
          expectedDays={expectedDays}
          hasBaseline={hasBaseline}
          priorAvgLabel={baseline.priorAvg}
          syncRow={syncRow}
        />
        <div className="daily-track-stack ctx-daily-tracks">
          <DailyChart
            rows={rows}
            series={CLIFF_SERIES}
            seriesKind="rate"
            height={148}
            max={cliffMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={CTX_COLORS.cliff}
            trackTitle={`Cache cliff rate (0–${cliffMax}%)`}
            trackStat={summarizeCliffTrack(rows, priorCliff, minRateN)}
            polarityHint="Lower is better ↓"
            baselineRef={priorRef(priorCliff)}
          />
          <DailyChart
            rows={rows}
            series={UNCACHED_RATE_SERIES}
            seriesKind="rate"
            height={148}
            max={uncachedMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={CTX_COLORS.uncachedRate}
            trackTitle={`Uncached input rate (0–${uncachedMax}%)`}
            trackStat={summarizeUncachedTrack(rows, priorHit, minRateN)}
            polarityHint="Lower is better ↓"
            baselineRef={priorRef(priorUncached)}
          />
        </div>
      </Panel>

      <DailyVolumePanel
        rows={rows}
        cacheWritesObserved={cacheWritesObserved}
        rangeText={rangeText}
        caveats={caveats}
        syncDay={syncDay}
        syncRow={syncRow}
        setSyncDay={setSyncDay}
      />
    </Section>
  );
}
