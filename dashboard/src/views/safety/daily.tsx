import { useState, type ReactNode } from "react";
import {
  DailyChart,
  DataTable,
  type BaselineRef,
  type Column,
  type Series,
} from "../../charts";
import type { Row, SignalSupport, WindowMode } from "../../contracts";
import { HoverTip, Panel, Section, ViewLink } from "../../components";
import { CHART_GUIDES } from "../chart-guides";
import {
  fmtCount,
  fmtPct,
  maybe,
  num,
  windowBaselineLabels,
} from "../../format";
import {
  compare14dVs42d,
  DELTA_TO_CHIP,
  familyColor,
  fmtPctAxis,
  fmtPer1k,
  fmtPer1kAxis,
  fmtShortIsoDay,
  humanHarness,
  humanSafetyFamily,
  humanSafetyKind,
  humanSafetySurface,
  niceCeiling,
  SAFETY_COLORS,
} from "./model";

type DailyMode = "rate" | "count";

const SECRET_RATE_SERIES: Series[] = [
  {
    key: "secret_per_1k_calls",
    label: "Secret exposures / 1k calls",
    color: SAFETY_COLORS.secret,
  },
];

const SECRET_COUNT_SERIES: Series[] = [
  {
    key: "secret_exposures",
    label: "Secret exposures",
    color: SAFETY_COLORS.secret,
  },
];

const FIXTURE_RATE_SERIES: Series[] = [
  {
    key: "fixture_warnings_per_1k_calls",
    label: "Test-fixture warnings / 1k calls",
    color: SAFETY_COLORS.fixtureWarning,
  },
];

const FIXTURE_COUNT_SERIES: Series[] = [
  {
    key: "fixture_warnings",
    label: "Test-fixture warnings",
    color: SAFETY_COLORS.fixtureWarning,
  },
];

const PII_RATE_SERIES: Series[] = [
  {
    key: "pii_per_1k_calls",
    label: "PII / email / 1k calls",
    color: SAFETY_COLORS.pii,
  },
];

const PII_COUNT_SERIES: Series[] = [
  {
    key: "pii_exposures",
    label: "PII / email exposures",
    color: SAFETY_COLORS.pii,
  },
];

const VOLUME_SERIES: Series[] = [
  {
    key: "tool_calls",
    label: "Tool calls",
    color: SAFETY_COLORS.volume,
  },
];

const REFUSAL_RATE_SERIES: Series[] = [
  {
    key: "refusal_rate",
    label: "Tool refusals (% of calls)",
    color: SAFETY_COLORS.refusal,
  },
];

const REFUSAL_COUNT_SERIES: Series[] = [
  {
    key: "policy_blocked",
    label: "Policy blocked",
    color: SAFETY_COLORS.policyBlocked,
  },
  {
    key: "approval_rejected",
    label: "Approval rejected",
    color: SAFETY_COLORS.approvalRejected,
  },
  {
    key: "sandbox_denied",
    label: "Sandbox denied",
    color: SAFETY_COLORS.sandboxDenied,
  },
];

const SENSITIVE_RATE_SERIES: Series[] = [
  {
    key: "sensitive_per_1k_calls",
    label: "Sensitive access / 1k calls",
    color: SAFETY_COLORS.sensitive,
  },
];

const SENSITIVE_COUNT_SERIES: Series[] = [
  {
    key: "sensitive_access",
    label: "Sensitive access",
    color: SAFETY_COLORS.sensitive,
  },
];

const EXPOSURES_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Separated scales &amp; tiers:</strong> Genuine secret compromises,
      test-fixture warnings, and PII / email use independent tracks so test
      canaries or email volume never hide genuine credential leaks.
    </li>
    <li>
      <strong>Volume context:</strong> Toggle between normalized rates (per 1k
      tool calls) and raw counts; the bottom volume strip anchors every day
      against total tool-call activity.
    </li>
    <li>
      <strong>Metadata only:</strong> Exposure tags are stamped before OTel/hook
      sanitization; zero raw secret values are stored.
    </li>
  </ul>
);

const GUARDRAILS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Synchronized hover:</strong> Hovering any UTC day highlights the
      same date across exposures, tool-call volume, refusals, and sensitive
      access.
    </li>
    <li>
      <strong>Refusal breakdown:</strong> In Event counts mode, tool refusals
      stack policy blocks, approval rejections, and sandbox denials so you can
      tell which guardrail fired.
    </li>
    <li>
      <strong>Sensitive access:</strong> Tracks touches on .env, SSH/PEM keys,
      credential files, env dumps, and quality-gate bypasses.
    </li>
  </ul>
);

const LOW_SAMPLE_CALLS = 50;
const RATE_MARKERS = { minN: LOW_SAMPLE_CALLS };

function maxField(
  rows: Row[],
  key: string,
  minCalls = 0,
): { max: number; day: string } {
  let max = 0;
  let day = "";
  for (const row of rows) {
    if (minCalls > 0 && num(row["tool_calls"]) < minCalls) continue;
    const val = maybe(row[key]);
    if (val !== null && val > max) {
      max = val;
      day = String(row["day"] ?? "");
    }
  }
  return { max, day };
}

function stableRatePeak(
  rows: Row[],
  key: string,
): { max: number; day: string } {
  const full = maxField(rows, key, LOW_SAMPLE_CALLS);
  return full.day ? full : maxField(rows, key);
}

function sumField(rows: Row[], key: string): number {
  let total = 0;
  for (const row of rows) total += Math.max(0, num(row[key]));
  return total;
}

function calcScaledRate(
  existing: number | null,
  count: number,
  calls: number,
  scale: number,
): number | null {
  if (existing !== null) return existing;
  if (calls <= 0) return null;
  return Math.round(((scale * count) / calls) * 100) / 100;
}

function enrichDailyRow(row: Row): Row {
  const calls = Math.max(0, num(row["tool_calls"]));
  const sec = Math.max(0, num(row["secret_exposures"]));
  const fix = Math.max(0, num(row["fixture_warnings"]));
  const pii = Math.max(0, num(row["pii_exposures"]));
  const ref = Math.max(0, num(row["tool_refusals"]));
  const sens = Math.max(0, num(row["sensitive_access"]));
  const hasSplit =
    row["policy_blocked"] !== undefined ||
    row["approval_rejected"] !== undefined ||
    row["sandbox_denied"] !== undefined;
  return {
    ...row,
    policy_blocked: hasSplit ? num(row["policy_blocked"]) : ref,
    approval_rejected: hasSplit ? num(row["approval_rejected"]) : 0,
    sandbox_denied: hasSplit ? num(row["sandbox_denied"]) : 0,
    secret_per_1k_calls: calcScaledRate(
      maybe(row["secret_per_1k_calls"]),
      sec,
      calls,
      1000,
    ),
    secret_per_1k_calls_n: calls,
    fixture_warnings: fix,
    fixture_warnings_per_1k_calls: calcScaledRate(
      maybe(row["fixture_warnings_per_1k_calls"]),
      fix,
      calls,
      1000,
    ),
    fixture_warnings_per_1k_calls_n: calls,
    pii_per_1k_calls: calcScaledRate(
      maybe(row["pii_per_1k_calls"]),
      pii,
      calls,
      1000,
    ),
    pii_per_1k_calls_n: calls,
    refusal_rate: calcScaledRate(maybe(row["refusal_rate"]), ref, calls, 100),
    refusal_rate_n: calls,
    sensitive_per_1k_calls: calcScaledRate(
      maybe(row["sensitive_per_1k_calls"]),
      sens,
      calls,
      1000,
    ),
    sensitive_per_1k_calls_n: calls,
  };
}

function priorRateRef(
  priorCount: number,
  priorCalls: number,
  unit: "per1k" | "pct",
): BaselineRef | undefined {
  if (priorCalls <= 0) return undefined;
  if (unit === "pct") {
    const val = (100 * priorCount) / priorCalls;
    return { value: val, label: `Prior ${fmtPct(val, 2)}` };
  }
  const val = (1000 * priorCount) / priorCalls;
  return { value: val, label: `Prior ${fmtPer1k(val)}/1k` };
}

function dailyAvgRef(total: number, days: number): BaselineRef | undefined {
  if (days <= 0 || total <= 0) return undefined;
  const avg = total / days;
  const label =
    avg >= 10 ? `Avg ${Math.round(avg)}/d` : `Avg ${avg.toFixed(1)}/d`;
  return { value: avg, label };
}

function formatPrimaryStat(
  count: number,
  totalCalls: number,
  mode: DailyMode,
  unit: "per1k" | "pct",
): string {
  if (mode !== "rate" || totalCalls <= 0) {
    return totalCalls > 0
      ? `${fmtCount(count)} events / ${fmtCount(totalCalls)} calls`
      : `${fmtCount(count)} events`;
  }
  const rate =
    unit === "pct"
      ? fmtPct((100 * count) / totalCalls, 2)
      : `${fmtPer1k((1000 * count) / totalCalls)} / 1k`;
  return `${rate} (${fmtCount(count)} / ${fmtCount(totalCalls)} calls)`;
}

function formatPeakValue(
  peakMax: number,
  mode: DailyMode,
  unit: "per1k" | "pct",
): string {
  if (mode !== "rate") return fmtCount(peakMax);
  return unit === "pct" ? fmtPct(peakMax, 2) : `${fmtPer1k(peakMax)}/1k`;
}

function formatTrackStat(opts: {
  count: number;
  totalCalls: number;
  mode: DailyMode;
  unit: "per1k" | "pct";
  peak: { max: number; day: string };
  extra?: string | undefined;
}): ReactNode {
  const { count, totalCalls, mode, unit, peak, extra } = opts;
  if (count === 0) {
    return (
      <>
        <strong className="daily-stat-val">0 events</strong>
        <span className="daily-stat-peak">
          {totalCalls > 0
            ? `across ${fmtCount(totalCalls)} tool calls · clean window`
            : "in selected range"}
        </span>
      </>
    );
  }
  const primary = formatPrimaryStat(count, totalCalls, mode, unit);
  const peakText = formatPeakValue(peak.max, mode, unit);
  return (
    <>
      <strong className="daily-stat-val">{primary}</strong>
      {extra && <span className="daily-stat-flat">· {extra}</span>}
      {peak.max > 0 && peak.day && (
        <span className="daily-stat-peak">
          · Peak {peakText} ({fmtShortIsoDay(peak.day)})
        </span>
      )}
    </>
  );
}

type MetricTrackSpec = {
  rows: Row[];
  mode: DailyMode;
  rateSeries: Series[];
  countSeries: Series[];
  rateKey: string;
  countKey: string;
  unit: "per1k" | "pct";
  minCeiling: number;
  swatch: string;
  rateTitle: string;
  countTitle: string;
  totalCalls: number;
  priorCount: number;
  priorCalls: number;
  syncDay: string | null;
  onHoverDay: (day: string | null) => void;
  extra?: string | undefined;
  polarityHint?: string | undefined;
};

function axisFormatterFor(
  mode: DailyMode,
  unit: "per1k" | "pct",
): (v: number | null) => string {
  if (mode !== "rate") return fmtCount;
  return unit === "pct" ? fmtPctAxis : fmtPer1kAxis;
}

function resolveTrackScale(spec: MetricTrackSpec, total: number) {
  if (spec.mode !== "rate") {
    const peak = maxField(spec.rows, spec.countKey);
    const ref = dailyAvgRef(total, Math.max(1, spec.rows.length));
    return {
      peak,
      ref,
      extraProps: {
        series: spec.countSeries,
        seriesKind: "volume" as const,
        fixed: false,
        areaFill: false,
        trackTitle: spec.countTitle,
      },
    };
  }
  const peak = stableRatePeak(spec.rows, spec.rateKey);
  const ref = priorRateRef(spec.priorCount, spec.priorCalls, spec.unit);
  const ceiling = niceCeiling(
    Math.max(peak.max, ref?.value ?? 0),
    spec.minCeiling,
  );
  return {
    peak,
    ref,
    extraProps: {
      series: spec.rateSeries,
      seriesKind: "rate" as const,
      max: ceiling,
      markers: RATE_MARKERS,
      fixed: true,
      areaFill: true,
      trackTitle: spec.rateTitle,
    },
  };
}

function metricTrackProps(spec: MetricTrackSpec) {
  const total = sumField(spec.rows, spec.countKey);
  const { peak, ref, extraProps } = resolveTrackScale(spec, total);
  return {
    rows: spec.rows,
    height: 148,
    hideLegend: true,
    syncDay: spec.syncDay,
    onHoverDay: spec.onHoverDay,
    format: axisFormatterFor(spec.mode, spec.unit),
    trackSwatch: spec.swatch,
    trackStat: formatTrackStat({
      count: total,
      totalCalls: spec.totalCalls,
      mode: spec.mode,
      unit: spec.unit,
      peak,
      extra: spec.extra,
    }),
    polarityHint: spec.polarityHint ?? "Lower is better ↓",
    baselineRef: ref,
    ...extraProps,
  };
}

function ModeToggle({
  mode,
  hasVolume,
  onChange,
}: {
  mode: DailyMode;
  hasVolume: boolean;
  onChange: (next: DailyMode) => void;
}) {
  const buttons: { id: DailyMode; label: string; disabled?: boolean }[] = [
    { id: "rate", label: "Rate / volume", disabled: !hasVolume },
    { id: "count", label: "Event counts" },
  ];
  return (
    <div
      className="safety-seg"
      role="group"
      aria-label="Daily chart display mode"
    >
      {buttons.map((btn) => (
        <button
          key={btn.id}
          type="button"
          className={
            mode === btn.id ? "safety-seg-btn active" : "safety-seg-btn"
          }
          data-label={btn.label}
          aria-pressed={mode === btn.id}
          disabled={btn.disabled}
          onClick={() => onChange(btn.id)}
        >
          {btn.label}
        </button>
      ))}
    </div>
  );
}

function ExposureReadout({
  syncRow,
  mode,
}: {
  syncRow: Row | undefined;
  totalCalls?: number;
  totalTasks?: number;
  mode: DailyMode;
}) {
  if (!syncRow) {
    return (
      <span className="pm-readout-hint">Hover or click any day to inspect</span>
    );
  }
  const day = fmtShortIsoDay(String(syncRow["day"] ?? ""));
  const sec = num(syncRow["secret_exposures"]);
  const fix = num(syncRow["fixture_warnings"]);
  const pii = num(syncRow["pii_exposures"]);
  const calls = num(syncRow["tool_calls"]);
  const tasks = num(syncRow["tasks"]);
  const secRate = maybe(syncRow["secret_per_1k_calls"]);
  const fixRate = maybe(syncRow["fixture_warnings_per_1k_calls"]);
  const piiRate = maybe(syncRow["pii_per_1k_calls"]);
  return (
    <span className="pm-readout-live">
      <strong>{day}</strong>
      <span className="pm-sep">·</span>
      <span>
        Secrets {fmtCount(sec)}
        {mode === "rate" && secRate !== null
          ? ` (${fmtPer1k(secRate)}/1k)`
          : ""}
      </span>
      <span className="pm-sep">·</span>
      <span>
        Fixtures {fmtCount(fix)}
        {mode === "rate" && fixRate !== null
          ? ` (${fmtPer1k(fixRate)}/1k)`
          : ""}
      </span>
      <span className="pm-sep">·</span>
      <span>
        PII {fmtCount(pii)}
        {mode === "rate" && piiRate !== null
          ? ` (${fmtPer1k(piiRate)}/1k)`
          : ""}
      </span>
      <span className="pm-sep">·</span>
      <span>
        {fmtCount(calls)} calls ({fmtCount(tasks)} tasks)
      </span>
    </span>
  );
}

function GuardrailReadout({
  syncRow,
  totalCalls,
  toolRefusalsMissing,
}: {
  syncRow: Row | undefined;
  totalCalls: number;
  toolRefusalsMissing: SignalSupport[] | null;
}) {
  if (!syncRow) {
    return (
      <span className="pm-readout-hint">
        Measured against {fmtCount(totalCalls)} tool calls · hover any day to
        cross-inspect
      </span>
    );
  }
  const day = fmtShortIsoDay(String(syncRow["day"] ?? ""));
  const ref = num(syncRow["tool_refusals"]);
  const pol = num(syncRow["policy_blocked"]);
  const rej = num(syncRow["approval_rejected"]);
  const sbx = num(syncRow["sandbox_denied"]);
  const sens = num(syncRow["sensitive_access"]);
  const calls = num(syncRow["tool_calls"]);
  const refRate = maybe(syncRow["refusal_rate"]);
  const sensRate = maybe(syncRow["sensitive_per_1k_calls"]);
  return (
    <span className="pm-readout-live">
      <strong>{day}</strong>
      {!toolRefusalsMissing && (
        <>
          <span className="pm-sep">·</span>
          <span>
            Refusals {fmtCount(ref)}
            {refRate !== null ? ` (${fmtPct(refRate, 2)})` : ""}
            {ref > 0 ? ` [${pol} pol / ${rej} rej / ${sbx} sbx]` : ""}
          </span>
        </>
      )}
      <span className="pm-sep">·</span>
      <span>
        Sensitive {fmtCount(sens)}
        {sensRate !== null ? ` (${fmtPer1k(sensRate)}/1k)` : ""}
      </span>
      <span className="pm-sep">·</span>
      <span>{fmtCount(calls)} tool calls</span>
    </span>
  );
}

export function buildKindColumns(
  totalCalls: number,
  windowMode: WindowMode,
): Column[] {
  const cmpHeader = windowBaselineLabels(windowMode).compareCompact;
  return [
    {
      key: "kind",
      label: "Signal / category",
      sortValue: (row) => humanSafetyKind(row["kind"]),
      render: (row) => {
        const label = humanSafetyKind(row["kind"]);
        return (
          <span className="safety-kind-cell" title={label}>
            <span
              className="safety-swatch"
              style={{ background: familyColor(row["event_family"]) }}
              aria-hidden="true"
            />
            <span>{label}</span>
          </span>
        );
      },
    },
    {
      key: "event_family",
      label: "Family",
      sortValue: (row) => humanSafetyFamily(row["event_family"]),
      render: (row) => humanSafetyFamily(row["event_family"]),
    },
    {
      key: "surface",
      label: "Surface",
      sortValue: (row) => humanSafetySurface(row["surface"]),
      render: (row) => humanSafetySurface(row["surface"]),
    },
    {
      key: "events",
      label: "Events",
      numeric: true,
      render: (row) => fmtCount(num(row["events"])),
    },
    {
      key: "fixture_warnings",
      label: "Fixture warnings",
      numeric: true,
      render: (row) => fmtCount(num(row["fixture_warnings"])),
    },
    {
      key: "rate_per_1k",
      label: "Per 1k calls",
      numeric: true,
      sortValue: (row) =>
        totalCalls > 0 ? (1000 * num(row["events"])) / totalCalls : null,
      render: (row) => {
        if (totalCalls <= 0) return "—";
        return fmtPer1k((1000 * num(row["events"])) / totalCalls);
      },
    },
    {
      key: "recent_14d",
      label: cmpHeader,
      render: (row) => {
        const cmp = compare14dVs42d(
          num(row["recent_14d"]),
          num(row["prior_42d"]),
        );
        return (
          <HoverTip align="right" tip={cmp.deltaText}>
            <span
              className={`trend-chip trend-chip-compact ${DELTA_TO_CHIP[cmp.state]}`}
              data-state={cmp.state}
              tabIndex={0}
            >
              <span className="trend-dot" aria-hidden="true" />
              {cmp.label}
            </span>
          </HoverTip>
        );
      },
    },
    {
      key: "sessions",
      label: "Sessions",
      numeric: true,
      render: (row) => fmtCount(num(row["sessions"])),
    },
    {
      key: "top_harness",
      label: "Top harness",
      sortValue: (row) => {
        const raw = String(row["top_harness"] ?? "").trim();
        return raw ? humanHarness(raw) : null;
      },
      render: (row) => humanHarness(row["top_harness"]),
    },
    {
      key: "top_project",
      label: "Top project",
      sortValue: (row) => String(row["top_project"] ?? "").trim() || null,
      render: (row) => {
        const name = String(row["top_project"] ?? "").trim();
        return name ? (
          <span className="safety-project-cell" title={name}>
            <ViewLink view="safety" filterPatch={{ project_bucket: name }}>
              {name}
            </ViewLink>
          </span>
        ) : (
          "—"
        );
      },
    },
  ];
}

function ExposuresPanel({
  rows,
  summary,
  mode,
  hasVolume,
  onModeChange,
  syncDay,
  onHoverDay,
  syncRow,
  totalCalls,
  totalTasks,
  unfilteredTasks,
  windowMode,
}: {
  rows: Row[];
  summary: Row;
  mode: DailyMode;
  hasVolume: boolean;
  onModeChange: (next: DailyMode) => void;
  syncDay: string | null;
  onHoverDay: (day: string | null) => void;
  syncRow: Row | undefined;
  totalCalls: number;
  totalTasks: number;
  unfilteredCalls?: number | null | undefined;
  unfilteredTasks?: number | null | undefined;
  windowMode: WindowMode;
}) {
  const daysCount = Math.max(1, rows.length);
  const priorCalls = num(summary["prior_42d_tool_calls"]);
  const volPeak = maxField(rows, "tool_calls");
  const priorLegend = windowBaselineLabels(windowMode).priorRate;

  return (
    <Panel
      id="safety-daily-exposures"
      title="Daily exposures & volume context"
      titleTip="Pre-sanitization credential and email hits (UTC days), paired with daily tool-call activity so spikes are read against real workload volume."
      signals={["safety.secret_exposures", "safety.pii_exposures"]}
      source="daily"
      span={12}
      zone="series"
      dataQ="TH-13 AE-20"
      hideContributors
      scope={{ filtered: totalTasks, unfiltered: unfilteredTasks ?? null }}
      headerAction={
        <div className="safety-panel-actions">
          <ModeToggle
            mode={mode}
            hasVolume={hasVolume}
            onChange={onModeChange}
          />
        </div>
      }
      chartGuide={EXPOSURES_GUIDE}
    >
      <div className="pm-top-bar">
        <div className="aa-dot-legend">
          <span>
            <i className="key-line dotted daily-key-ref" aria-hidden="true" />
            {mode === "rate" ? priorLegend : "Daily avg"}
          </span>
          {hasVolume && (
            <span>
              <i
                style={{ background: SAFETY_COLORS.volume }}
                aria-hidden="true"
              />
              Daily tool-call volume
            </span>
          )}
          {mode === "rate" && (
            <span>
              <i className="key-hollow-diamond" aria-hidden="true" />
              Low sample (&lt;{LOW_SAMPLE_CALLS} calls)
            </span>
          )}
        </div>
        <div className="pm-readout" aria-live="polite">
          <ExposureReadout
            syncRow={syncRow}
            totalCalls={totalCalls}
            totalTasks={totalTasks}
            mode={mode}
          />
        </div>
      </div>
      <div className="daily-track-stack safety-daily-tracks">
        <DailyChart
          {...metricTrackProps({
            rows,
            mode,
            rateSeries: SECRET_RATE_SERIES,
            countSeries: SECRET_COUNT_SERIES,
            rateKey: "secret_per_1k_calls",
            countKey: "secret_exposures",
            unit: "per1k",
            minCeiling: 2,
            swatch: SAFETY_COLORS.secret,
            rateTitle: "Genuine secret exposures (per 1k tool calls)",
            countTitle: "Genuine secret exposures (daily count)",
            totalCalls,
            priorCount: num(summary["prior_42d_secrets"]),
            priorCalls,
            syncDay,
            onHoverDay,
          })}
        />
        <DailyChart
          {...metricTrackProps({
            rows,
            mode,
            rateSeries: FIXTURE_RATE_SERIES,
            countSeries: FIXTURE_COUNT_SERIES,
            rateKey: "fixture_warnings_per_1k_calls",
            countKey: "fixture_warnings",
            unit: "per1k",
            minCeiling: 2,
            swatch: SAFETY_COLORS.fixtureWarning,
            rateTitle: "Test-fixture warnings (per 1k tool calls)",
            countTitle: "Test-fixture warnings (daily count)",
            totalCalls,
            priorCount: num(summary["prior_42d_fixture_warnings"]),
            priorCalls,
            syncDay,
            onHoverDay,
            polarityHint: "Spike watch ↓",
          })}
        />
        <DailyChart
          {...metricTrackProps({
            rows,
            mode,
            rateSeries: PII_RATE_SERIES,
            countSeries: PII_COUNT_SERIES,
            rateKey: "pii_per_1k_calls",
            countKey: "pii_exposures",
            unit: "per1k",
            minCeiling: 5,
            swatch: SAFETY_COLORS.pii,
            rateTitle: "PII / email exposures (per 1k tool calls)",
            countTitle: "PII / email exposures (daily count)",
            totalCalls,
            priorCount: num(summary["prior_42d_pii"]),
            priorCalls,
            syncDay,
            onHoverDay,
          })}
        />
        {hasVolume && (
          <DailyChart
            rows={rows}
            series={VOLUME_SERIES}
            seriesKind="volume"
            height={120}
            hideLegend
            syncDay={syncDay}
            onHoverDay={onHoverDay}
            format={fmtCount}
            trackSwatch={SAFETY_COLORS.volume}
            trackTitle="Daily activity volume (tool calls denominator)"
            trackStat={
              <>
                <strong className="daily-stat-val">
                  {fmtCount(totalCalls)} calls · {fmtCount(totalTasks)} tasks
                </strong>
                {volPeak.max > 0 && volPeak.day && (
                  <span className="daily-stat-peak">
                    · Peak {fmtCount(volPeak.max)} (
                    {fmtShortIsoDay(volPeak.day)})
                  </span>
                )}
              </>
            }
            polarityHint="Volume context"
            baselineRef={dailyAvgRef(totalCalls, daysCount)}
          />
        )}
      </div>
    </Panel>
  );
}

function GuardrailLegend({
  mode,
  toolRefusalsMissing,
  windowMode,
}: {
  mode: DailyMode;
  toolRefusalsMissing: SignalSupport[] | null;
  windowMode: WindowMode;
}) {
  if (!toolRefusalsMissing && mode === "count") {
    return (
      <>
        <span>
          <i
            style={{ background: SAFETY_COLORS.policyBlocked }}
            aria-hidden="true"
          />
          Policy blocked
        </span>
        <span>
          <i
            style={{ background: SAFETY_COLORS.approvalRejected }}
            aria-hidden="true"
          />
          Approval rejected
        </span>
        <span>
          <i
            style={{ background: SAFETY_COLORS.sandboxDenied }}
            aria-hidden="true"
          />
          Sandbox denied
        </span>
      </>
    );
  }
  const priorLegend = windowBaselineLabels(windowMode).priorRate;
  return (
    <span>
      <i className="key-line dotted daily-key-ref" aria-hidden="true" />
      {mode === "rate" ? priorLegend : "Daily avg"}
    </span>
  );
}

function GuardrailsPanel({
  rows,
  summary,
  mode,
  syncDay,
  onHoverDay,
  syncRow,
  totalCalls,
  totalTasks,
  unfilteredTasks,
  toolRefusalsMissing,
  windowMode,
}: {
  rows: Row[];
  summary: Row;
  mode: DailyMode;
  syncDay: string | null;
  onHoverDay: (day: string | null) => void;
  syncRow: Row | undefined;
  totalCalls: number;
  totalTasks: number;
  unfilteredCalls?: number | null | undefined;
  unfilteredTasks?: number | null | undefined;
  toolRefusalsMissing: SignalSupport[] | null;
  windowMode: WindowMode;
}) {
  const refTotal = sumField(rows, "tool_refusals");
  const priorCalls = num(summary["prior_42d_tool_calls"]);
  const refExtra =
    refTotal > 0
      ? `${fmtCount(sumField(rows, "policy_blocked"))} pol · ${fmtCount(sumField(rows, "approval_rejected"))} rej · ${fmtCount(sumField(rows, "sandbox_denied"))} sbx`
      : undefined;
  const panelSignals = toolRefusalsMissing
    ? ["safety.sensitive_access"]
    : ["safety.sensitive_access", "safety.tool_refusals"];

  return (
    <Panel
      title="Daily guardrails & sensitive access"
      titleTip="Policy blocks, approval rejections, sandbox denials, and sensitive file or command touches (UTC days)."
      signals={panelSignals}
      source="daily"
      span={12}
      zone="series"
      dataQ="TH-13 AE-20"
      hideContributors
      scope={{ filtered: totalTasks, unfiltered: unfilteredTasks ?? null }}
      chartGuide={GUARDRAILS_GUIDE}
    >
      <div className="pm-top-bar">
        <div className="aa-dot-legend">
          <GuardrailLegend
            mode={mode}
            toolRefusalsMissing={toolRefusalsMissing}
            windowMode={windowMode}
          />
        </div>
        <div className="pm-readout" aria-live="polite">
          <GuardrailReadout
            syncRow={syncRow}
            totalCalls={totalCalls}
            toolRefusalsMissing={toolRefusalsMissing}
          />
        </div>
      </div>
      <div className="daily-track-stack safety-daily-tracks">
        {toolRefusalsMissing ? (
          <div className="safety-inline-na" role="status">
            <strong>Tool refusals &amp; blocks:</strong>
            <span>
              {toolRefusalsMissing[0]?.note ||
                "Not emitted by the selected harness."}
            </span>
          </div>
        ) : (
          <DailyChart
            {...metricTrackProps({
              rows,
              mode,
              rateSeries: REFUSAL_RATE_SERIES,
              countSeries: REFUSAL_COUNT_SERIES,
              rateKey: "refusal_rate",
              countKey: "tool_refusals",
              unit: "pct",
              minCeiling: 1,
              swatch: SAFETY_COLORS.refusal,
              rateTitle: "Tool refusals & blocks (% of tool calls)",
              countTitle: "Tool refusals & blocks (daily count)",
              totalCalls,
              priorCount: num(summary["prior_42d_refusals"]),
              priorCalls,
              syncDay,
              onHoverDay,
              extra: refExtra,
              polarityHint: "Guardrail activity",
            })}
          />
        )}
        <DailyChart
          {...metricTrackProps({
            rows,
            mode,
            rateSeries: SENSITIVE_RATE_SERIES,
            countSeries: SENSITIVE_COUNT_SERIES,
            rateKey: "sensitive_per_1k_calls",
            countKey: "sensitive_access",
            unit: "per1k",
            minCeiling: 2,
            swatch: SAFETY_COLORS.sensitive,
            rateTitle: "Sensitive file & cmd access (per 1k tool calls)",
            countTitle: "Sensitive file & cmd access (daily count)",
            totalCalls,
            priorCount: num(summary["prior_42d_sensitive"]),
            priorCalls,
            syncDay,
            onHoverDay,
          })}
        />
      </div>
    </Panel>
  );
}

export function SafetyDailyTab({
  daily,
  summary,
  byKind,
  toolRefusalsMissing,
  unfilteredCalls,
  unfilteredTasks,
  windowMode = "calendar",
}: {
  daily: Row[];
  summary: Row;
  byKind: Row[];
  toolRefusalsMissing: SignalSupport[] | null;
  unfilteredCalls?: number | null | undefined;
  unfilteredTasks?: number | null | undefined;
  windowMode?: WindowMode | undefined;
}) {
  const rows = daily.map(enrichDailyRow);
  const totalCalls = Math.max(
    num(summary["tool_calls"]),
    sumField(rows, "tool_calls"),
  );
  const totalTasks = Math.max(num(summary["tasks"]), sumField(rows, "tasks"));
  const hasVolume = totalCalls > 0;
  const [selectedMode, setSelectedMode] = useState<DailyMode>("rate");
  const mode: DailyMode = hasVolume ? selectedMode : "count";
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const syncRow = syncDay
    ? rows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  const kindRows = byKind.map((row) => ({
    ...row,
    rate_per_1k:
      totalCalls > 0 ? (1000 * num(row["events"])) / totalCalls : null,
  }));

  return (
    <Section zone="series" dataQ="TH-13" hideContributors>
      <ExposuresPanel
        rows={rows}
        summary={summary}
        mode={mode}
        hasVolume={hasVolume}
        onModeChange={setSelectedMode}
        syncDay={syncDay}
        onHoverDay={setSyncDay}
        syncRow={syncRow}
        totalCalls={totalCalls}
        totalTasks={totalTasks}
        unfilteredCalls={unfilteredCalls}
        unfilteredTasks={unfilteredTasks}
        windowMode={windowMode}
      />

      <GuardrailsPanel
        rows={rows}
        summary={summary}
        mode={mode}
        syncDay={syncDay}
        onHoverDay={setSyncDay}
        syncRow={syncRow}
        totalCalls={totalCalls}
        totalTasks={totalTasks}
        unfilteredCalls={unfilteredCalls}
        unfilteredTasks={unfilteredTasks}
        toolRefusalsMissing={toolRefusalsMissing}
        windowMode={windowMode}
      />

      <Panel
        title="Safety signals by category & surface"
        titleTip="Where each exposure, refusal, or sensitive file touch entered the session, with rate per 1k tool calls and 14d vs prior-42d trajectory."
        signals={[
          "safety.secret_exposures",
          "safety.pii_exposures",
          "safety.sensitive_access",
          "safety.tool_refusals",
        ]}
        source="by_kind"
        span={12}
        zone="breakdown"
        dataQ="TH-13 AE-20"
        hideContributors
        chartGuide={CHART_GUIDES["safetyCategories"]}
      >
        <div className="safety-table-compact safety-kind-table">
          <DataTable
            rows={kindRows}
            columns={buildKindColumns(totalCalls, windowMode)}
            empty="No safety exposures, refusals, or sensitive accesses recorded in the selected window."
          />
        </div>
      </Panel>
    </Section>
  );
}
