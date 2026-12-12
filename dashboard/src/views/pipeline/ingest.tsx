import { useState } from "react";
import { DailyChart, type Series } from "../../charts";
import type { Row } from "../../contracts";
import { Panel, Section } from "../../components";
import { fmtCount, num } from "../../format";
import { OTHER_TOKEN } from "../../tokens";
import {
  dailyByHarness,
  dailyRowKey,
  displayHarnessName,
  fmtShortIsoDay,
  harnessOrderRank,
  rowsOf,
  summarizeDailyIngest,
  type PipelineData,
} from "./model";

/* Perceptually distinct categorical palette across 6 harnesses (zero look-alike purples, zero status green/red, G14) */
const INGEST_PALETTE = [
  "var(--color-cat-5)",
  "var(--color-cat-8)",
  "var(--color-cat-4)",
  "var(--color-cat-7)",
  "var(--color-cat-10)",
  "var(--color-cat-3)",
] as const;

const INGEST_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Stacked daily bars (UTC days):</strong> total telemetry rows
      (spans + logs + hooks) loaded per UTC day, coloured by harness in
      consistent registry order.
    </li>
    <li>
      <strong>Daily average line:</strong> dotted horizontal reference marks the
      mean daily row volume across active UTC days in the selected window.
    </li>
    <li>
      <strong>Hover any day</strong> to inspect that day&apos;s total rows and
      leading harness in the top-right readout.
    </li>
  </ul>
);

function colorForSeries(key: string): string {
  const rank = harnessOrderRank(key);
  if (rank < INGEST_PALETTE.length) return INGEST_PALETTE[rank]!;
  return OTHER_TOKEN;
}

function buildIngestModel(rawRows: Row[]) {
  const byDay = dailyByHarness(rawRows);
  const dailyRows = [...byDay.values()].toSorted((a, b) =>
    String(a["day"]).localeCompare(String(b["day"])),
  );
  const keysSet = new Set<string>();
  for (const row of rawRows) {
    if (num(row["n"]) > 0) keysSet.add(dailyRowKey(row));
  }
  const orderedKeys = [...keysSet].toSorted(
    (a, b) => harnessOrderRank(a) - harnessOrderRank(b) || a.localeCompare(b),
  );
  const series: Series[] = orderedKeys.map((key) => ({
    key,
    label: displayHarnessName(key),
    color: colorForSeries(key),
  }));
  return { dailyRows, series };
}

function topHarnessForDay(row: Row, series: Series[]): string {
  let bestLabel = "";
  let bestVal = 0;
  for (const entry of series) {
    const val = num(row[entry.key]);
    if (val > bestVal) {
      bestVal = val;
      bestLabel = entry.label;
    }
  }
  return bestLabel ? ` · Top: ${bestLabel} (${fmtCount(bestVal)})` : "";
}

function DailyIngestReadout({
  syncRow,
  series,
  summary,
}: {
  syncRow: Row | undefined;
  series: Series[];
  summary: ReturnType<typeof summarizeDailyIngest>;
}) {
  if (syncRow) {
    const syncTotal = series.reduce((sum, s) => sum + num(syncRow[s.key]), 0);
    return (
      <>
        <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
        {fmtCount(syncTotal)} rows
        {topHarnessForDay(syncRow, series)}
      </>
    );
  }
  const avgText =
    summary.avgPerDay !== null
      ? ` · ${fmtCount(Math.round(summary.avgPerDay))}/d avg`
      : "";
  return (
    <>
      <strong>{fmtCount(summary.totalRows)}</strong> rows · {summary.activeDays}{" "}
      active UTC days{avgText}
    </>
  );
}

export function PipelineIngestTab({ data }: { data: PipelineData }) {
  const [syncDay, setSyncDay] = useState<string | null>(null);

  const rawRows = rowsOf(data, "daily_rows");
  const model = buildIngestModel(rawRows);
  const summary = summarizeDailyIngest(rawRows);

  const syncRow = syncDay
    ? model.dailyRows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;

  const avgBaseline =
    summary.avgPerDay !== null
      ? {
          value: summary.avgPerDay,
          label: `Avg ${fmtCount(Math.round(summary.avgPerDay))}/d`,
        }
      : undefined;

  return (
    <Section zone="trend-l2" dataQ="Q25" hideContributors>
      <Panel
        title="Daily telemetry rows by harness"
        signals={["pipeline.freshness"]}
        source="daily_rows"
        span={12}
        zone="trend-l2"
        dataQ="Q25"
        hideContributors
        chartGuide={INGEST_GUIDE}
        infoExtra={
          <p>
            Stacked daily totals combine loaded spans, logs, and activity hooks
            grouped by UTC day (UTC days) across the selected window.
          </p>
        }
      >
        {model.dailyRows.length === 0 ? (
          <p className="empty">
            No telemetry rows ingested in the selected range.
          </p>
        ) : (
          <div className="pl-daily-panel">
            <div className="pm-top-bar">
              <div className="aa-dot-legend">
                {model.series.map((entry) => (
                  <span key={entry.key}>
                    <i style={{ background: entry.color }} />
                    {entry.label}
                  </span>
                ))}
                {summary.avgPerDay !== null && (
                  <span>
                    <i
                      className="key-line dotted daily-key-ref"
                      aria-hidden="true"
                    />
                    Daily avg
                  </span>
                )}
              </div>
              <div className="pm-readout" aria-live="polite">
                <DailyIngestReadout
                  syncRow={syncRow}
                  series={model.series}
                  summary={summary}
                />
              </div>
            </div>

            <DailyChart
              rows={model.dailyRows}
              series={model.series}
              seriesKind="volume"
              height={230}
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              format={fmtCount}
              trackTitle="Daily loaded rows (spans + logs + hooks)"
              trackStat={
                summary.peakDay ? (
                  <span className="daily-stat-peak">
                    Peak {fmtCount(summary.peakRows)} (
                    {fmtShortIsoDay(summary.peakDay)})
                  </span>
                ) : undefined
              }
              baselineRef={avgBaseline}
            />
          </div>
        )}
      </Panel>
    </Section>
  );
}
