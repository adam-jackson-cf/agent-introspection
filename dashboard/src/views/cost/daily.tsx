import { useState, type ReactNode } from "react";
import { DailyChart, idleBridges, type Series } from "../../charts";
import type { Row } from "../../contracts";
import { Panel, Section, useView } from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtTokens,
  maybe,
  num,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import {
  buildCostDailyRows,
  fmtRateAxis,
  fmtShortIsoDay,
  fmtSignedPp,
  niceRateCeiling,
  niceTokenCeiling,
} from "./model";

const DAILY_TOKEN_SERIES: Series[] = [
  { key: "root_tokens", label: "Root tokens", color: "var(--color-text-2)" },
  {
    key: "subagent_tokens",
    label: "Subagent tokens",
    color: "var(--color-theme-models)",
  },
];

const ERRORED_SHARE_SERIES: Series[] = [
  {
    key: "errored_token_share",
    label: "Errored token share",
    color: "var(--color-theme-cost)",
  },
];

const SUBAGENT_SHARE_SERIES: Series[] = [
  {
    key: "subagent_token_share",
    label: "Subagent token share",
    color: "var(--color-theme-models)",
  },
];

function dailySharesGuide(baseline: WindowBaselineLabels): ReactNode {
  return (
    <ul className="popover-bullets">
      <li>
        <strong>Two independent tracks:</strong> errored token share and
        subagent token share use separate calibrated y-scales so low
        errored-waste rates stay legible alongside high delegation spikes.
      </li>
      <li>
        <strong>Polarity &amp; baselines:</strong> dotted lines mark the fixed{" "}
        {baseline.priorPhrase}s. <strong>Lower is better ↓</strong> on errored
        token share; subagent share is neutral delegation mix.
      </li>
      <li>
        <strong>Data markers:</strong> hollow diamonds (◇) flag days with fewer
        than 20 root tasks; dashed grey segments bridge idle days.
      </li>
      <li>
        <strong>Synchronised hover:</strong> hover any UTC day on either panel
        to cross-inspect daily shares alongside root and subagent token volume.
      </li>
    </ul>
  );
}

const DAILY_VOLUME_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Stacked UTC calendar bars:</strong> each bar combines root tokens
      (slate) and delegated subagent tokens (indigo) for one UTC calendar day.
    </li>
    <li>
      <strong>Daily average reference:</strong> the dotted line marks average
      daily tokens across active days in the selected window; blank slots
      indicate idle days with zero recorded activity.
    </li>
  </ul>
);

function hasLowSampleDay(rows: Row[], minRateN: number): boolean {
  return rows.some((row) => {
    const tasks = num(row["tasks"]);
    return tasks > 0 && tasks < minRateN;
  });
}

function hasIdleGap(rows: Row[]): boolean {
  if (rows.length < 3) return false;
  const errPts = rows.map(
    (row, idx) => [idx, maybe(row["errored_token_share"])] as const,
  );
  const subPts = rows.map(
    (row, idx) => [idx, maybe(row["subagent_token_share"])] as const,
  );
  return idleBridges(errPts).length > 0 || idleBridges(subPts).length > 0;
}

function summarizeDailyTokens(rows: Row[]): {
  avg: number | null;
  maxVal: number;
  total: number;
  subTotal: number;
  tasksTotal: number;
  stat: ReactNode;
} {
  let total = 0;
  let subTotal = 0;
  let tasksTotal = 0;
  let peakVal = 0;
  let peakDay = "";
  for (const row of rows) {
    const val = Math.max(0, num(row["total_tokens"]));
    total += val;
    subTotal += Math.max(0, num(row["subagent_tokens"]));
    tasksTotal += Math.max(0, num(row["tasks"]));
    if (val > peakVal) {
      peakVal = val;
      peakDay = String(row["day"] ?? "");
    }
  }
  if (rows.length === 0 || total <= 0) {
    return {
      avg: null,
      maxVal: 0,
      total: 0,
      subTotal: 0,
      tasksTotal: 0,
      stat: null,
    };
  }
  const avg = total / rows.length;
  return {
    avg,
    maxVal: peakVal,
    total,
    subTotal,
    tasksTotal,
    stat: (
      <>
        <strong className="daily-stat-val">{fmtTokens(total)} total</strong>
        <span className="daily-stat-peak">
          · {fmtTokens(avg)}/day avg
          {peakDay
            ? ` · Peak ${fmtTokens(peakVal)} (${fmtShortIsoDay(peakDay)})`
            : ""}
        </span>
      </>
    ),
  };
}

function computeWeightedShare(
  rows: Row[],
  numKey: string,
  rateKey: string,
): { avg: number; peakVal: number; peakDay: string } | null {
  let sumNum = 0;
  let sumDen = 0;
  let peakVal = -1;
  let peakDay = "";
  for (const row of rows) {
    const den = Math.max(0, num(row["total_tokens"]));
    const rate = maybe(row[rateKey]);
    if (den <= 0 || rate === null) continue;
    sumNum += Math.max(0, num(row[numKey]));
    sumDen += den;
    if (rate > peakVal) {
      peakVal = rate;
      peakDay = String(row["day"] ?? "");
    }
  }
  return sumDen > 0 ? { avg: (sumNum / sumDen) * 100, peakVal, peakDay } : null;
}

function renderShareStat(opts: {
  rows: Row[];
  numKey: string;
  rateKey: string;
  prior: number | null;
  directional: boolean;
}): ReactNode {
  const stats = computeWeightedShare(opts.rows, opts.numKey, opts.rateKey);
  if (!stats) return null;
  const diff = opts.prior !== null ? stats.avg - opts.prior : null;
  const deltaClass =
    !opts.directional || diff === null || Math.abs(diff) < 0.2
      ? "daily-stat-flat"
      : diff < 0
        ? "daily-stat-good"
        : "daily-stat-bad";
  return (
    <>
      <strong className="daily-stat-val">{fmtPct(stats.avg)}</strong>
      {diff !== null && (
        <span className={deltaClass}>{fmtSignedPp(diff)} vs prior</span>
      )}
      {stats.peakDay && stats.peakVal > 0 && (
        <span className="daily-stat-peak">
          · Peak {fmtPct(stats.peakVal)} ({fmtShortIsoDay(stats.peakDay)})
        </span>
      )}
    </>
  );
}

function SharesTopBar({
  rows,
  minRateN,
  hasBaseline,
  baseline,
  syncRow,
}: {
  rows: Row[];
  minRateN: number;
  hasBaseline: boolean;
  baseline: WindowBaselineLabels;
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
            {baseline.priorAvg}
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
      <div className="pm-readout" aria-live="polite">
        {syncRow ? (
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtCount(num(syncRow["tasks"]))} tasks ·{" "}
            {fmtPct(maybe(syncRow["errored_token_share"]))} errored ·{" "}
            {fmtPct(maybe(syncRow["subagent_token_share"]))} subagent ·{" "}
            {fmtTokens(num(syncRow["total_tokens"]))} tokens
          </>
        ) : (
          <span className="aa-drag-sub">
            Hover any day to cross-inspect shares and volume
          </span>
        )}
      </div>
    </div>
  );
}

function VolumeTopBar({
  summary,
  syncRow,
}: {
  summary: ReturnType<typeof summarizeDailyTokens>;
  syncRow: Row | undefined;
}) {
  const subPct =
    summary.total > 0 ? (summary.subTotal / summary.total) * 100 : 0;
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: "var(--color-text-2)" }} />
          Root tokens
        </span>
        <span>
          <i style={{ background: "var(--color-theme-models)" }} />
          Subagent tokens
        </span>
        {summary.avg !== null && (
          <span>
            <i className="key-line dotted daily-key-ref" aria-hidden="true" />
            Daily avg
          </span>
        )}
      </div>
      <div className="pm-readout" aria-live="polite">
        {syncRow ? (
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtCount(num(syncRow["tasks"]))} tasks ·{" "}
            {fmtTokens(num(syncRow["total_tokens"]))} total (
            {fmtTokens(num(syncRow["subagent_tokens"]))} subagent)
          </>
        ) : (
          <>
            <strong>{fmtCount(summary.tasksTotal)}</strong> tasks ·{" "}
            <strong>{fmtTokens(summary.total)}</strong> tokens (
            {fmtPct(subPct, 0)} subagent)
          </>
        )}
      </div>
    </div>
  );
}

const priorRef = (value: number | null) =>
  value !== null ? { value, label: `Prior ${fmtPct(value)}` } : undefined;

const avgTokensRef = (value: number | null) =>
  value !== null ? { value, label: `Avg ${fmtTokens(value)}/d` } : undefined;

export function CostDailySection({
  daily,
  trend,
}: {
  daily: Row[];
  trend: Row | undefined;
}) {
  const { minRateN, filters } = useView();
  const baseline = windowBaselineLabels(filters.window_mode);
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const rows = buildCostDailyRows(daily);
  const errPrior = maybe(trend?.["prior_rate"]);
  const subPrior = maybe(trend?.["prior_subagent_token_share"]);
  const tokenSummary = summarizeDailyTokens(rows);
  const tokenMax = niceTokenCeiling(tokenSummary.maxVal);
  const errMax = niceRateCeiling(
    [
      ...rows.map((r) => num(r["errored_token_share"])),
      ...(errPrior !== null ? [errPrior] : []),
    ],
    10,
  );
  const subMax = niceRateCeiling(
    [
      ...rows.map((r) => num(r["subagent_token_share"])),
      ...(subPrior !== null ? [subPrior] : []),
    ],
    25,
  );
  const syncRow = syncDay
    ? rows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;

  return (
    <Section zone="series" dataQ="Q22" hideContributors>
      <Panel
        id="cost-daily-shares"
        title="Daily token shares"
        titleTip={`Errored token share (lower is better) and subagent delegation share per day with ${baseline.priorShort.toLowerCase()} baselines (UTC days).`}
        source="daily"
        signals={["cost.trace_spend", "cost.errored_spend"]}
        span={12}
        zone="series"
        dataQ="Q22"
        hideContributors
        chartGuide={dailySharesGuide(baseline)}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Errored token share:</strong> tokens on root tasks ending
              in a model error divided by total daily tokens (lower is better).
            </li>
            <li>
              <strong>Subagent token share:</strong> delegated subagent tokens
              divided by total daily tokens (neutral workload mix).
            </li>
            <li>
              <strong>Low-sample marker:</strong> hollow diamonds (◇) flag days
              with fewer than {minRateN} root tasks.
            </li>
          </ul>
        }
      >
        <div className="cost-daily-panel">
          <SharesTopBar
            rows={rows}
            minRateN={minRateN}
            hasBaseline={errPrior !== null || subPrior !== null}
            baseline={baseline}
            syncRow={syncRow}
          />
          <div className="daily-track-stack">
            <DailyChart
              rows={rows}
              series={ERRORED_SHARE_SERIES}
              seriesKind="rate"
              height={148}
              max={errMax}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              markers={{ minN: minRateN }}
              format={fmtRateAxis}
              trackSwatch="var(--color-theme-cost)"
              trackTitle={`Errored token share (0–${errMax}%)`}
              trackStat={renderShareStat({
                rows,
                numKey: "errored_tokens",
                rateKey: "errored_token_share",
                prior: errPrior,
                directional: true,
              })}
              polarityHint="Lower is better ↓"
              baselineRef={priorRef(errPrior)}
            />
            <DailyChart
              rows={rows}
              series={SUBAGENT_SHARE_SERIES}
              seriesKind="rate"
              height={148}
              max={subMax}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              markers={{ minN: minRateN }}
              format={fmtRateAxis}
              trackSwatch="var(--color-theme-models)"
              trackTitle={`Subagent token share (0–${subMax}%)`}
              trackStat={renderShareStat({
                rows,
                numKey: "subagent_tokens",
                rateKey: "subagent_token_share",
                prior: subPrior,
                directional: false,
              })}
              baselineRef={priorRef(subPrior)}
            />
          </div>
        </div>
      </Panel>

      <Panel
        title="Daily token volume"
        titleTip="Stacked root and delegated subagent tokens (input + output) per calendar day with selected-window daily average (UTC days)."
        source="daily"
        signals={["cost.trace_spend"]}
        span={12}
        zone="series"
        dataQ="Q22"
        hideContributors
        chartGuide={DAILY_VOLUME_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Token basis:</strong> total tokens equal input tokens
              (including cached reads and cache writes) plus output tokens.
            </li>
            <li>
              <strong>Idle days:</strong> blank calendar bar slots indicate days
              with zero recorded tasks or tokens.
            </li>
          </ul>
        }
      >
        <div className="cost-daily-panel">
          <VolumeTopBar summary={tokenSummary} syncRow={syncRow} />
          <div className="daily-track-stack">
            <DailyChart
              rows={rows}
              series={DAILY_TOKEN_SERIES}
              seriesKind="volume"
              height={148}
              max={tokenMax}
              fixed
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              format={fmtTokens}
              trackSwatch="var(--color-text-2)"
              trackTitle="Daily token volume (root + subagent)"
              trackStat={tokenSummary.stat}
              baselineRef={avgTokensRef(tokenSummary.avg)}
            />
          </div>
        </div>
      </Panel>
    </Section>
  );
}
