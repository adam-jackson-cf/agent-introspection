import { useState, type ReactNode } from "react";
import { DailyChart, idleBridges, type Series } from "../../charts";
import type { Harness, Row, WindowMode } from "../../contracts";
import { Panel, Section } from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtTokens,
  maybe,
  num,
  windowBaselineLabels,
} from "../../format";
import {
  fmtFinePct,
  fmtRateAxisTick,
  fmtShortIsoDay,
  fmtSignedPp,
  MODEL_COLORS,
  niceRateCeiling,
} from "./metrics";

const ROOT_ERROR_SERIES: Series[] = [
  {
    key: "errored_rate",
    label: "Root task error",
    color: MODEL_COLORS.rootError,
  },
];

const DELEGATED_ERROR_SERIES: Series[] = [
  {
    key: "delegated_error_rate",
    label: "Delegated task error",
    color: MODEL_COLORS.delegatedError,
  },
];

const STRUCTURAL_CLEAN_SERIES: Series[] = [
  {
    key: "structural_clean_rate",
    label: "Structural clean",
    color: MODEL_COLORS.structuralClean,
  },
];

const DAILY_TASK_SERIES: Series[] = [
  {
    key: "direct_tasks",
    label: "Direct root tasks",
    color: MODEL_COLORS.directTasks,
  },
  {
    key: "delegated_tasks",
    label: "Delegated root tasks",
    color: MODEL_COLORS.delegatedTasks,
  },
];

const DAILY_REASONING_SERIES: Series[] = [
  {
    key: "reasoning_tokens",
    label: "Reasoning tokens",
    color: MODEL_COLORS.reasoning,
  },
];

function ratesGuide(priorPhrase: string): ReactNode {
  return (
    <ul className="popover-bullets">
      <li>
        <strong>Three independent tracks</strong> keep low-frequency root and
        delegated error rates legible instead of flattening them against the
        0–100% structural clean scale.
      </li>
      <li>
        <strong>Polarity &amp; baselines:</strong> lower is better (↓) on error
        rates; higher is better (↑) on structural clean. Dotted reference lines
        mark the {priorPhrase} where tracked.
      </li>
      <li>
        <strong>Data honesty marks:</strong> hollow diamonds (◇) flag days below
        20 denominator tasks; dashed grey segments bridge UTC days with zero
        observations (such as days with zero delegated tasks).
      </li>
    </ul>
  );
}

const VOLUME_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Synchronised cross-inspection:</strong> hover any UTC date on any
      track to compare reliability rates directly against daily root/delegated
      task counts and reasoning tokens.
    </li>
    <li>
      <strong>Stacked task bars:</strong> separate direct root tasks (slate)
      from root tasks that delegated subagents (indigo) with a dotted daily
      average reference.
    </li>
    <li>
      <strong>Empty slots:</strong> blank columns indicate UTC days with zero
      recorded activity rather than missing telemetry.
    </li>
  </ul>
);

function buildDailyRows(daily: Row[]): Row[] {
  return daily.map((row) => {
    const tasks = Math.max(0, num(row["tasks"]));
    const delegated = Math.min(tasks, Math.max(0, num(row["delegated_tasks"])));
    return {
      ...row,
      direct_tasks: tasks - delegated,
      delegated_tasks: delegated,
      errored_rate_n: tasks,
      structural_clean_rate_n: num(row["structural_tasks"]),
      delegated_error_rate_n: delegated,
    };
  });
}

function hasAnyLowSample(rows: Row[], minRateN: number): boolean {
  return rows.some((row) => {
    const tasks = num(row["tasks"]);
    const delegated = num(row["delegated_tasks"]);
    return (
      (tasks > 0 && tasks < minRateN) ||
      (delegated > 0 &&
        delegated < minRateN &&
        maybe(row["delegated_error_rate"]) !== null)
    );
  });
}

function hasAnyRateGap(rows: Row[], expectedDays: number): boolean {
  if (rows.length === 0) return false;
  if (expectedDays > rows.length) return true;
  const delPts = rows.map(
    (r, idx) => [idx, maybe(r["delegated_error_rate"])] as const,
  );
  return (
    idleBridges(delPts).length > 0 ||
    rows.some((r) => maybe(r["delegated_error_rate"]) === null)
  );
}

function aggregateRate(
  rows: Row[],
  valKey: string,
  numKey: string,
  denKey: string,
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
    if (val === null) continue;
    const den = num(row[denKey]);
    if (den <= 0) continue;
    numTotal += num(row[numKey]);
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

function deltaToneClass(diff: number, higherIsBetter: boolean): string {
  if (Math.abs(diff) < 0.25) return "daily-stat-flat";
  const good = higherIsBetter ? diff > 0 : diff < 0;
  return good ? "daily-stat-good" : "daily-stat-bad";
}

function renderRateStat(opts: {
  rows: Row[];
  valKey: string;
  numKey: string;
  denKey: string;
  prior: number | null;
  higherIsBetter: boolean;
  extraNote?: string;
}): ReactNode {
  const stats = aggregateRate(opts.rows, opts.valKey, opts.numKey, opts.denKey);
  if (!stats) return null;
  const diff = opts.prior !== null ? stats.avg - opts.prior : null;
  return (
    <>
      <strong className="daily-stat-val">
        {fmtFinePct(stats.avg)} ({fmtCount(stats.numTotal)}/
        {fmtCount(stats.denTotal)})
      </strong>
      {diff !== null && (
        <span className={deltaToneClass(diff, opts.higherIsBetter)}>
          {fmtSignedPp(diff)} vs prior
        </span>
      )}
      {stats.peakVal > 0 && stats.peakDay ? (
        <span className="daily-stat-peak">
          · Peak {fmtFinePct(stats.peakVal)} ({fmtShortIsoDay(stats.peakDay)})
        </span>
      ) : (
        <span className="daily-stat-peak">· 0 events in range</span>
      )}
      {opts.extraNote && (
        <span className="daily-stat-peak">· {opts.extraNote}</span>
      )}
    </>
  );
}

function renderVolumeStat(
  rows: Row[],
  key: string,
  fmt: (v: number) => string,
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
  return {
    avg,
    stat: (
      <>
        <strong className="daily-stat-val">{fmt(total)} total</strong>
        <span className="daily-stat-peak">
          · {fmt(avg)}/day avg
          {peakDay
            ? ` · Peak ${fmt(peakVal)} (${fmtShortIsoDay(peakDay)})`
            : ""}
        </span>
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
  structuralUnscored,
  syncRow,
}: {
  rows: Row[];
  minRateN: number;
  expectedDays: number;
  hasBaseline: boolean;
  priorAvgLabel: string;
  structuralUnscored: boolean;
  syncRow: Row | undefined;
}) {
  const showLow = hasAnyLowSample(rows, minRateN);
  const showGap = hasAnyRateGap(rows, expectedDays);
  const delTasks = syncRow ? num(syncRow["delegated_tasks"]) : 0;
  return (
    <div className="pm-top-bar">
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
            Idle / zero-delegation bridge
          </span>
        )}
      </div>
      <div className="pm-readout" aria-live="polite">
        {syncRow ? (
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtPct(maybe(syncRow["errored_rate"]))} root err (
            {fmtCount(num(syncRow["errored_tasks"]))}/
            {fmtCount(num(syncRow["tasks"]))}) ·{" "}
            {delTasks > 0
              ? `${fmtPct(maybe(syncRow["delegated_error_rate"]))} del. err (${fmtCount(num(syncRow["delegated_errored_tasks"]))}/${fmtCount(delTasks)})`
              : "0 delegated"}{" "}
            ·{" "}
            {structuralUnscored
              ? "Unscored (headless)"
              : `${fmtPct(maybe(syncRow["structural_clean_rate"]))} clean`}
          </>
        ) : (
          <span className="aa-drag-sub">
            Hover any day to cross-inspect error rates, hygiene, and volume
          </span>
        )}
      </div>
    </div>
  );
}

function VolumeTopBar({
  rows,
  syncRow,
}: {
  rows: Row[];
  syncRow: Row | undefined;
}) {
  const totalTasks = rows.reduce((s, r) => s + num(r["tasks"]), 0);
  const totalDelegated = rows.reduce(
    (s, r) => s + num(r["delegated_tasks"]),
    0,
  );
  const totalReasoning = rows.reduce(
    (s, r) => s + num(r["reasoning_tokens"]),
    0,
  );
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: MODEL_COLORS.directTasks }} />
          Direct root tasks
        </span>
        <span>
          <i style={{ background: MODEL_COLORS.delegatedTasks }} />
          Delegated tasks
        </span>
        <span>
          <i style={{ background: MODEL_COLORS.reasoning }} />
          Reasoning tokens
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
            {fmtCount(num(syncRow["tasks"]))} tasks (
            {fmtCount(num(syncRow["delegated_tasks"]))} delegated) ·{" "}
            {fmtTokens(num(syncRow["reasoning_tokens"]))} reasoning
          </>
        ) : (
          <>
            <strong>{fmtCount(totalTasks)}</strong> tasks (
            {fmtCount(totalDelegated)} delegated) ·{" "}
            <strong>{fmtTokens(totalReasoning)}</strong> reasoning tokens
          </>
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

export function ModelsDailyTab({
  daily,
  trend,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  windowMode,
  activeHarness,
}: {
  daily: Row[];
  trend: Row | undefined;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  windowMode: WindowMode;
  activeHarness: Harness | "";
}) {
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const baseline = windowBaselineLabels(windowMode);
  const structuralUnscored = activeHarness === "codex_exec";
  const rows = buildDailyRows(daily);
  const priorRoot = maybe(trend?.["prior_rate"]);
  const priorDel = maybe(trend?.["prior_delegated_error_rate"]);

  const rootMax = niceRateCeiling(
    [
      ...rows.map((r) => num(r["errored_rate"])),
      ...(priorRoot !== null ? [priorRoot] : []),
    ],
    5,
  );
  const delMax = niceRateCeiling(
    [
      ...rows.map((r) => num(r["delegated_error_rate"])),
      ...(priorDel !== null ? [priorDel] : []),
    ],
    5,
  );

  const syncRow = syncDay
    ? rows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;

  const taskSummary = renderVolumeStat(rows, "tasks", (v) =>
    fmtCount(Math.round(v)),
  );
  const reasoningSummary = renderVolumeStat(
    rows,
    "reasoning_tokens",
    fmtTokens,
  );
  const hasBaseline = priorRoot !== null || priorDel !== null;

  return (
    <Section zone="series" dataQ="Q13" hideContributors>
      <Panel
        id="models-daily-reliability"
        title="Daily reliability rates"
        titleTip="Daily root task error rate, delegated task error rate, and structural clean share (UTC days)."
        source="daily"
        signals={["task.count", "models.delegation"]}
        span={12}
        zone="series"
        dataQ="Q13"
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
              <strong>Structural clean scope:</strong> measures interactive
              provenance &amp; timing hygiene; headless Codex exec tasks lower
              the aggregate rate on heavy batch days.
            </li>
          </ul>
        }
      >
        <RatesTopBar
          rows={rows}
          minRateN={minRateN}
          expectedDays={expectedDays}
          hasBaseline={hasBaseline}
          priorAvgLabel={baseline.priorAvg}
          structuralUnscored={structuralUnscored}
          syncRow={syncRow}
        />
        <div className="daily-track-stack models-daily-tracks">
          <DailyChart
            rows={rows}
            series={ROOT_ERROR_SERIES}
            seriesKind="rate"
            height={148}
            max={rootMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={MODEL_COLORS.rootError}
            trackTitle={`Root task error (0–${rootMax}%)`}
            trackStat={renderRateStat({
              rows,
              valKey: "errored_rate",
              numKey: "errored_tasks",
              denKey: "tasks",
              prior: priorRoot,
              higherIsBetter: false,
            })}
            polarityHint="Lower is better ↓"
            baselineRef={priorRef(priorRoot)}
          />
          <DailyChart
            rows={rows}
            series={DELEGATED_ERROR_SERIES}
            seriesKind="rate"
            height={148}
            max={delMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxisTick}
            trackSwatch={MODEL_COLORS.delegatedError}
            trackTitle={`Delegated task error (0–${delMax}%)`}
            trackStat={renderRateStat({
              rows,
              valKey: "delegated_error_rate",
              numKey: "delegated_errored_tasks",
              denKey: "delegated_tasks",
              prior: priorDel,
              higherIsBetter: false,
            })}
            polarityHint="Lower is better ↓"
            baselineRef={priorRef(priorDel)}
          />
          {structuralUnscored ? (
            <div className="models-empty-state" role="status">
              <div className="models-empty-copy">
                <strong>Structural clean share — Unscored (headless)</strong>
                <span>
                  Non-interactive Codex exec runs are not scored for interactive
                  structural hygiene (not plotted as 0.0%).
                </span>
              </div>
            </div>
          ) : (
            <DailyChart
              rows={rows}
              series={STRUCTURAL_CLEAN_SERIES}
              seriesKind="rate"
              height={148}
              max={100}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              markers={{ minN: minRateN }}
              format={(v) => fmtPct(v, 0)}
              trackSwatch={MODEL_COLORS.structuralClean}
              trackTitle="Structural clean share (0–100%)"
              trackStat={renderRateStat({
                rows,
                valKey: "structural_clean_rate",
                numKey: "structural_clean_tasks",
                denKey: "structural_tasks",
                prior: null,
                higherIsBetter: true,
                extraNote: baseline.noPrior,
              })}
              polarityHint="Higher is better ↑"
            />
          )}
        </div>
      </Panel>

      <Panel
        title="Daily task volume & reasoning"
        titleTip="Synchronised daily root task volume (direct vs. delegated) and reasoning token volume (UTC days)."
        source="daily"
        signals={["task.count", "effort.reasoning_tokens"]}
        span={12}
        zone="series"
        dataQ="Q13"
        hideContributors
        chartGuide={VOLUME_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Root-task rollup scope:</strong> matches the root-task
              totals in the top highlight strip for {rangeText}.
            </li>
            <li>
              <strong>Reasoning tokens:</strong> tracks explicit reasoning token
              emission reported by reasoning-capable models (harnesses that do
              not report separate reasoning tokens contribute zero).
            </li>
          </ul>
        }
      >
        <VolumeTopBar rows={rows} syncRow={syncRow} />
        <div className="daily-track-stack models-daily-tracks">
          <DailyChart
            rows={rows}
            series={DAILY_TASK_SERIES}
            seriesKind="volume"
            height={148}
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtCount}
            trackSwatch="linear-gradient(90deg, var(--color-text-2) 50%, var(--color-theme-models) 50%)"
            trackTitle="Daily root tasks (direct + delegated)"
            trackStat={taskSummary.stat}
            baselineRef={
              taskSummary.avg !== null
                ? {
                    value: taskSummary.avg,
                    label: `Avg ${fmtCount(Math.round(taskSummary.avg))}/d`,
                  }
                : undefined
            }
          />
          <DailyChart
            rows={rows}
            series={DAILY_REASONING_SERIES}
            seriesKind="volume"
            height={148}
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtTokens}
            trackSwatch={MODEL_COLORS.reasoning}
            trackTitle="Daily reasoning tokens"
            trackStat={reasoningSummary.stat}
            baselineRef={
              reasoningSummary.avg !== null
                ? {
                    value: reasoningSummary.avg,
                    label: `Avg ${fmtTokens(reasoningSummary.avg)}/d`,
                  }
                : undefined
            }
          />
        </div>
      </Panel>
    </Section>
  );
}
