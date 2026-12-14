import { useState, type KeyboardEvent, type ReactNode } from "react";
import {
  ChartScopeBadge,
  DailyChart,
  DEFAULT_CEILING_MIN_N,
  formatChartScope,
  stableRateCeiling,
} from "../../charts";
import {
  hasSparkCalendarGap,
  hasSparkLowSample,
  TrendSparklineList,
  type SparkRow,
} from "../../sparkline-list";
import {
  isViewId,
  toTrendState,
  TREND_STATE_LABELS,
  type Row,
  type TrendState,
  type ViewId,
} from "../../contracts";
import {
  comparatorWindowLabels,
  CoverageCaveatStrip,
  failedSources,
  HighlightsStrip,
  HoverTip,
  KeyStrip,
  Panel,
  Section,
  ThemeIconBadge,
  useView,
  VerdictBanner,
  verdictFromData,
  ViewLink,
  type ComparatorLabels,
} from "../../components";
import {
  bucketClassLabel,
  fmtCount,
  fmtPct,
  fmtPp,
  fmtTokens,
  maybe,
  num,
  orDash,
  ppDelta,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import {
  OverviewCostDragSection,
  pickHighlightCostDriver,
  type ThemeDriverRow,
} from "./cost-drag";
import { OverviewHarnessScorecardSection } from "./harness-scorecard";
import { OverviewPortfolioMapSection } from "./portfolio-map";
import {
  buildDailyRateRows,
  chartRangeText,
  COMPACT_TREND_LABELS,
  comparatorCalendarWindow,
  comparatorWindowText,
  expectedDayCount,
  extractSparkPoints,
  formatThemeFraction,
  friendlyOverviewError,
  hasDailyIdleSlot,
  hasDailyLowSample,
  hasDailyOffscale,
  hasDailySeriesGap,
  OVERVIEW_KEY_LABELS,
  presentTrendStates,
  shortPocketUnit,
  sortThemeHealthRows,
  THEME_COPY,
  themeUrgencyRank,
  TREND_STATE_COLOR,
} from "./model";

const fmtRateAxis = (value: number | null): string =>
  fmtPct(
    value,
    value !== null && ((value > 0 && value < 10) || !Number.isInteger(value))
      ? 1
      : 0,
  );

const TOOL_FAIL_SERIES = [
  {
    key: "failure_rate",
    label: "Tool failure",
    color: "var(--color-theme-tools)",
    numKey: "failure_rate_num",
    denKey: "failure_rate_n",
  },
];
const VERIFY_SERIES = [
  {
    key: "verify_rate",
    label: "Verified after edit",
    color: "var(--color-theme-verification)",
    numKey: "verify_rate_num",
    denKey: "verify_rate_n",
  },
];
const CORRECTION_SERIES = [
  {
    key: "assistant_correction_rate",
    label: "Assistant corrections",
    color: "var(--color-theme-friction)",
    numKey: "assistant_correction_rate_num",
    denKey: "assistant_correction_rate_n",
  },
];
const DAILY_DENOM_TASK_SERIES = [
  { key: "tasks", label: "Root tasks", color: "var(--color-muted)" },
];
const DAILY_TASK_SERIES = [
  { key: "tasks", label: "Root tasks", color: "var(--color-primary)" },
];
const DAILY_TOKEN_SERIES = [
  { key: "root_tokens", label: "Root tokens", color: "var(--color-text-2)" },
  {
    key: "subagent_tokens",
    label: "Subagent tokens",
    color: "var(--color-theme-models)",
  },
];

const VIEW_DISPLAY_NAME: Record<ViewId, string> = {
  overview: "Overview",
  verification: "Verification",
  instruction: "Instruction",
  tools: "Tools",
  models: "Models",
  context: "Context",
  friction: "Friction",
  cost: "Cost",
  safety: "Safety",
  pipeline: "Health",
};

const STATE_GATE_TIP = (
  <>
    <strong>Trend state gate:</strong> requires at least 20 tasks, 14 active
    days across the 56-day comparison window, and a non-overlapping confidence
    shift between recent and prior periods. <strong>Worsening</strong> =
    sustained rise; <strong>Spike</strong> = isolated recent burst;{" "}
    <strong>Stable</strong> = no significant shift;{" "}
    <strong>Improving / Resolved</strong> = verified drop toward zero.
  </>
);

const trendWindowTip = (
  recentUnit: string,
  priorUnit: string,
  windowText: string,
) => (
  <>
    <strong>
      Fixed {recentUnit} vs {priorUnit} comparison:
    </strong>{" "}
    {windowText}. Trend states stay fixed to this baseline so significance is
    consistent; the top range pills update <strong>Cost &amp; drag</strong> and{" "}
    <strong>Daily trajectories</strong>.
  </>
);

const sparklineGuide = (wl: WindowBaselineLabels) => (
  <ul className="popover-bullets">
    <li>
      <strong>Expand any row (▸)</strong> to open its recessed 56-day daily
      trend chart; lower rates are better on every row.
    </li>
    <li>
      <strong>Prior vs. recent:</strong> slate line and dotted reference show
      the {wl.priorBaseline}; shaded emerald band and line show{" "}
      {wl.recentShort.toLowerCase()} consistently across all views.
    </li>
    <li>
      <strong>Theme markers:</strong> solid coloured squares before each measure
      link it to its diagnostic theme (hover for definition; click the measure
      to open that view).
    </li>
    <li>
      <strong>Inspect &amp; drill down:</strong> click column headers to sort,
      hover rates or Best/Worst projects for exact counts, or click any project
      to open its theme view.
    </li>
  </ul>
);

const dailyRatesGuide = (wl: WindowBaselineLabels) => (
  <ul className="popover-bullets">
    <li>
      <strong>Three separate tracks</strong> keep low-rate series (like tool
      failures) legible instead of flattening them against 0–100% metrics.
    </li>
    <li>
      <strong>Direction hints:</strong> each track marks whether lower (↓) or
      higher (↑) is better; dotted reference line marks the {wl.priorPhrase}.
    </li>
    <li>
      <strong>Data markers:</strong> hollow diamonds (◇) flag days below the
      low-sample floor; upward triangles (△) mark points above the fixed Y-axis
      ceiling (hover for the exact rate); buckets under 50 denominator
      observations are excluded from Y-axis ceiling autoscaling, and dashed grey
      segments bridge idle days.
    </li>
    <li>
      <strong>Volume strip:</strong> the compact bottom track anchors daily
      root-task volume beneath the rate curves so spikes read against real
      activity.
    </li>
  </ul>
);

const DAILY_VOLUME_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Daily UTC bars:</strong> each bar represents one UTC calendar day
      of root tasks or total token volume (input + output).
    </li>
    <li>
      <strong>Token volume only:</strong> USD cost is omitted because
      subscription and tier pricing varies across harnesses and plans.
    </li>
    <li>
      <strong>Empty slots:</strong> blank horizontal slots indicate idle days
      with zero recorded activity rather than missing data.
    </li>
  </ul>
);

function CompactTrendBadge({ state }: { state: unknown }) {
  const resolved = toTrendState(state);
  const fullLabel = TREND_STATE_LABELS[resolved];
  return (
    <span
      className={`trend-chip trend-chip-compact trend-${resolved}`}
      data-state={resolved}
      title={fullLabel}
      aria-label={fullLabel}
    >
      <span className="trend-dot" aria-hidden="true" />
      {COMPACT_TREND_LABELS[resolved]}
    </span>
  );
}

function PocketLink({
  tag,
  kind,
  view,
  bucket,
  rate,
  numCount,
  den,
  unit,
}: {
  tag: "Best" | "Worst" | "Only";
  kind: "best" | "worst" | "only";
  view: ViewId;
  bucket: string;
  rate: number | null;
  numCount: number | null;
  den: number | null;
  unit: string;
}) {
  const destLabel = VIEW_DISPLAY_NAME[view];
  const sampleText =
    den !== null
      ? numCount !== null && unit !== "tokens"
        ? `${fmtCount(numCount)} / ${fmtCount(den)} ${unit}`
        : `${fmtCount(den)} ${unit}`
      : "";
  const tip = (
    <>
      <strong>{bucket}</strong> · {fmtPct(rate)}
      {sampleText ? ` (${sampleText} in recent window)` : ""}. Click to inspect
      in {destLabel}.
    </>
  );
  return (
    <span className="pocket-line pocket-line-clean">
      <span className={`pocket-tag pocket-tag-${kind}`}>{tag}</span>
      <HoverTip align="right" tip={tip}>
        <ViewLink
          view={view}
          filterPatch={{ project_bucket: bucket }}
          ariaLabel={`Open ${destLabel} for ${bucket} (${fmtPct(rate)})`}
        >
          <span className="pocket-bucket">{bucket}</span>
        </ViewLink>
      </HoverTip>
    </span>
  );
}

function PocketEmptyLine({
  tag,
  kind,
  tip,
}: {
  tag: "Best" | "Worst";
  kind: "best" | "worst";
  tip?: ReactNode;
}) {
  const dash = <span className="pocket-empty">—</span>;
  return (
    <span className="pocket-line pocket-line-clean">
      <span className={`pocket-tag pocket-tag-${kind}`}>{tag}</span>
      {tip ? (
        <HoverTip align="right" underline tip={tip}>
          <span className="pocket-empty" tabIndex={0}>
            —
          </span>
        </HoverTip>
      ) : (
        dash
      )}
    </span>
  );
}

function pocketLinkProps(pocket: Row, prefix: "best" | "worst", unit: string) {
  return {
    bucket: String(pocket[`${prefix}_bucket`] ?? ""),
    rate: maybe(pocket[`${prefix}_rate`]),
    numCount: maybe(pocket[`${prefix}_num`]),
    den: maybe(pocket[`${prefix}_den`]),
    unit,
  };
}

function PocketUniformBest({ pocket, view }: { pocket: Row; view: ViewId }) {
  const bucket = String(pocket["best_bucket"] ?? "");
  const qualifying = num(pocket["qualifying_projects"]);
  const rateText = fmtPct(maybe(pocket["uniform_rate"]));
  const excludedNum = num(pocket["excluded_num"]);
  const excludedProjects = num(pocket["excluded_projects"]);
  const destLabel = VIEW_DISPLAY_NAME[view];
  const tip = (
    <>
      All {fmtCount(qualifying)} qualifying projects tied at{" "}
      <strong>{rateText}</strong> (showing highest-volume project first).
      {excludedNum > 0 && (
        <>
          {" "}
          {fmtCount(excludedNum)} event(s) in {fmtCount(excludedProjects)} small
          project(s) below sample threshold.
        </>
      )}
    </>
  );
  if (!bucket) {
    return <PocketEmptyLine tag="Best" kind="best" tip={tip} />;
  }
  return (
    <span className="pocket-line pocket-line-clean">
      <span className="pocket-tag pocket-tag-best">Best</span>
      <HoverTip align="right" tip={tip}>
        <ViewLink
          view={view}
          filterPatch={{ project_bucket: bucket }}
          ariaLabel={`Open ${destLabel} for ${bucket} (${rateText})`}
        >
          <span className="pocket-bucket">{bucket}</span>
        </ViewLink>
      </HoverTip>
    </span>
  );
}

function pocketMinTip(pocket: Row, unit: string, isSingle: boolean) {
  const minDen = num(pocket["min_den"] ?? 10);
  const minUnit = String(pocket["min_unit"] ?? unit);
  return isSingle ? (
    <>
      Only 1 project reached the minimum sample of {fmtCount(minDen)} {minUnit}{" "}
      in the recent window.
    </>
  ) : (
    <>
      No projects reached the minimum sample of {fmtCount(minDen)} {minUnit} in
      the recent window.
    </>
  );
}

function PocketCell({
  pocket,
  view,
}: {
  pocket: Row | undefined;
  view: ViewId;
}) {
  if (!pocket) {
    return (
      <>
        <PocketEmptyLine tag="Best" kind="best" />
        <PocketEmptyLine tag="Worst" kind="worst" />
      </>
    );
  }
  const state = String(pocket["pocket_state"] ?? "empty");
  const unit = String(pocket["den_unit"] ?? "tasks");
  if (state === "spread") {
    return (
      <>
        <PocketLink
          tag="Best"
          kind="best"
          view={view}
          {...pocketLinkProps(pocket, "best", unit)}
        />
        <PocketLink
          tag="Worst"
          kind="worst"
          view={view}
          {...pocketLinkProps(pocket, "worst", unit)}
        />
      </>
    );
  }
  if (state === "single") {
    return (
      <>
        <PocketLink
          tag="Best"
          kind="best"
          view={view}
          {...pocketLinkProps(pocket, "best", unit)}
        />
        <PocketEmptyLine
          tag="Worst"
          kind="worst"
          tip={pocketMinTip(pocket, unit, true)}
        />
      </>
    );
  }
  if (state === "uniform") {
    const qualifying = num(pocket["qualifying_projects"]);
    const rateText = fmtPct(maybe(pocket["uniform_rate"]));
    return (
      <>
        <PocketUniformBest pocket={pocket} view={view} />
        <PocketEmptyLine
          tag="Worst"
          kind="worst"
          tip={
            <>
              All {fmtCount(qualifying)} qualifying projects tied at{" "}
              <strong>{rateText}</strong> (no worse outlier).
            </>
          }
        />
      </>
    );
  }
  return (
    <>
      <PocketEmptyLine
        tag="Best"
        kind="best"
        tip={pocketMinTip(pocket, unit, false)}
      />
      <PocketEmptyLine tag="Worst" kind="worst" />
    </>
  );
}

function themeRowMeta(row: Row) {
  const themeId = String(row["theme_id"] ?? "");
  const copy = THEME_COPY[themeId];
  return {
    themeId,
    name: copy ? copy.name : orDash(row["metric_label"]),
    subline: copy?.subline,
    themeTag: copy ? copy.themeTag : orDash(row["theme_label"]),
    meaning: copy?.meaning,
    unit: String(row["den_unit"] ?? "tasks"),
    view: isViewId(row["view"]) ? row["view"] : null,
    key: `${themeId}-${String(row["metric"] ?? "")}`,
  };
}

function formatRecentSample(den: number | null, unit: string): string {
  if (den === null || den <= 0) return `of ${shortPocketUnit(unit)}`;
  const count = unit === "tokens" ? fmtTokens(den) : fmtCount(den);
  return `${count} ${shortPocketUnit(unit)}`;
}

function buildThemeRow(
  row: Row,
  pocket: Row | undefined,
  labels: ComparatorLabels,
  showPockets: boolean,
): SparkRow {
  const meta = themeRowMeta(row);
  const state = toTrendState(row["trend_state"]);
  const targetView: ViewId = meta.view ?? "overview";
  const recentDen = maybe(row["recent_den"]);
  const recentText = formatThemeFraction(
    maybe(row["recent_num"]),
    recentDen,
    meta.unit,
  );
  const priorText = formatThemeFraction(
    maybe(row["prior_num"]),
    maybe(row["prior_den"]),
    meta.unit,
  );
  return {
    key: meta.key,
    ariaLabel: `${meta.name} (${meta.themeTag})`,
    label: (
      <span className="theme-label-inline">
        <ThemeIconBadge theme={targetView} label={meta.themeTag} />
        {meta.view ? (
          <ViewLink view={meta.view}>{meta.name}</ViewLink>
        ) : (
          <span>{meta.name}</span>
        )}
      </span>
    ),
    subline: meta.subline,
    meaning: (
      <>
        <strong>{meta.themeTag}</strong>
        {meta.meaning ? ` — ${meta.meaning}` : ""}
      </>
    ),
    state,
    stateColor: TREND_STATE_COLOR[state],
    stateBadge: <CompactTrendBadge state={state} />,
    recentRate: maybe(row["recent_rate"]),
    priorRate: maybe(row["prior_rate"]),
    points: extractSparkPoints(row),
    unit: meta.unit,
    baseLabel: `of ${shortPocketUnit(meta.unit)}`,
    sampleLabel: formatRecentSample(recentDen, meta.unit),
    rateHoverNote: (
      <>
        <div>
          <strong>{labels.recentLabel}:</strong>{" "}
          {fmtPct(maybe(row["recent_rate"]))} ({recentText})
        </div>
        <div>
          <strong>{labels.priorLabel}:</strong>{" "}
          {fmtPct(maybe(row["prior_rate"]))} ({priorText})
        </div>
      </>
    ),
    trailing: showPockets ? (
      <PocketCell pocket={pocket} view={targetView} />
    ) : (
      <span className="pocket-uniform">Filtered to 1 project</span>
    ),
    sortLabel: meta.name,
    sortState: themeUrgencyRank(row),
    sortTrailing: maybe(pocket?.["spread_pp"]) ?? -1,
  };
}

function sparkKeyItems(
  states: TrendState[],
  labels: ComparatorLabels,
  flags: { hasGap: boolean; hasLowSample: boolean; minRateN: number },
) {
  const recentLabel =
    labels.mode === "active"
      ? `Last ${labels.recentDays} active d`
      : `Last ${labels.recentDays}d`;
  const priorLabel =
    labels.mode === "active"
      ? `Prior ${labels.priorDays} active-day avg`
      : `Prior ${labels.priorDays}d avg`;
  return [
    ...states.map((state) => ({
      swatch: TREND_STATE_COLOR[state],
      label: OVERVIEW_KEY_LABELS[state],
      state,
    })),
    { shade: true, label: `${recentLabel} band` },
    { swatch: "var(--color-muted)", dotted: true, label: priorLabel },
    ...(flags.hasLowSample
      ? [{ hollowDiamond: true, label: `Low sample (< ${flags.minRateN})` }]
      : []),
    ...(flags.hasGap
      ? [
          {
            swatch: "var(--color-chart-idle-bridge)",
            dashed: true,
            label: "Idle bridge",
          },
        ]
      : []),
  ];
}

const fmtShortIsoDay = (iso: string): string => {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
};

function pickDailyPeak(
  points: { val: number; rawN: number; day: string }[],
  minRateN: number,
): { peakVal: number; peakDay: string; peakLowSample: boolean } {
  let qualVal = -1;
  let qualDay = "";
  let anyVal = -1;
  let anyDay = "";
  for (const pt of points) {
    if (pt.rawN >= minRateN && pt.val > qualVal) {
      qualVal = pt.val;
      qualDay = pt.day;
    }
    if (pt.val > anyVal) {
      anyVal = pt.val;
      anyDay = pt.day;
    }
  }
  const peakLowSample = qualDay === "";
  return {
    peakVal: peakLowSample ? anyVal : qualVal,
    peakDay: peakLowSample ? anyDay : qualDay,
    peakLowSample,
  };
}

function computeDailyRateStats(
  rows: Row[],
  valKey: string,
  nKey: string,
  minRateN = 20,
): {
  avg: number;
  peakVal: number;
  peakDay: string;
  peakLowSample: boolean;
} | null {
  let weightedSum = 0;
  let totalN = 0;
  const points: { val: number; rawN: number; day: string }[] = [];
  for (const row of rows) {
    const val = maybe(row[valKey]);
    if (val === null) continue;
    const rawN = num(row[nKey]);
    const weight = Math.max(1, rawN);
    weightedSum += val * weight;
    totalN += weight;
    points.push({ val, rawN, day: String(row["day"] ?? "") });
  }
  if (totalN <= 0) return null;
  return {
    avg: weightedSum / totalN,
    ...pickDailyPeak(points, minRateN),
  };
}

const dailyDeltaClass = (diff: number, higherIsBetter: boolean): string => {
  if (Math.abs(diff) < 0.3) return "daily-stat-flat";
  const good = higherIsBetter ? diff > 0 : diff < 0;
  return good ? "daily-stat-good" : "daily-stat-bad";
};

function renderDailyPriorBadge(
  avg: number,
  prior: number | null,
  overlapsPrior: boolean,
  higherIsBetter: boolean,
  priorShort: string,
): ReactNode {
  if (prior === null) return null;
  if (overlapsPrior) {
    return (
      <span className="daily-stat-flat">
        · {priorShort} {fmtPct(prior)}
      </span>
    );
  }
  const diff = avg - prior;
  return (
    <span className={dailyDeltaClass(diff, higherIsBetter)}>
      {diff > 0 ? "+" : ""}
      {fmtPp(diff)} vs prior
    </span>
  );
}

function summarizeDailyRate(opts: {
  rows: Row[];
  valKey: string;
  nKey: string;
  prior: number | null;
  minRateN: number;
  priorShort: string;
  overlapsPrior?: boolean;
  higherIsBetter?: boolean;
}): ReactNode {
  const {
    rows,
    valKey,
    nKey,
    prior,
    minRateN,
    priorShort,
    overlapsPrior = false,
    higherIsBetter = false,
  } = opts;
  const stats = computeDailyRateStats(rows, valKey, nKey, minRateN);
  if (!stats) return null;
  const lowSuffix = stats.peakLowSample ? `, ◇ < ${minRateN}` : "";
  return (
    <>
      <strong className="daily-stat-val">{fmtPct(stats.avg)}</strong>
      {renderDailyPriorBadge(
        stats.avg,
        prior,
        overlapsPrior,
        higherIsBetter,
        priorShort,
      )}
      {stats.peakDay && (
        <span className="daily-stat-peak">
          · Peak {fmtPct(stats.peakVal)} ({fmtShortIsoDay(stats.peakDay)}
          {lowSuffix})
        </span>
      )}
    </>
  );
}

function summarizeDailyVolume(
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

function buildDailyVolumeRows(daily: Row[]): Row[] {
  return daily.map((row) => {
    const total = Math.max(0, num(row["total_tokens"]));
    const sub = Math.min(total, Math.max(0, num(row["subagent_tokens"])));
    return { ...row, root_tokens: total - sub, subagent_tokens: sub };
  });
}

function resolveRateNumerator(
  explicit: number | null,
  rate: number | null,
  den: number,
): number | null {
  if (explicit !== null) return explicit;
  return rate !== null && den > 0 ? Math.round((rate / 100) * den) : null;
}

function enrichDailyRateRowsWithNumerators(daily: Row[]): Row[] {
  return buildDailyRateRows(daily).map((row) => ({
    ...row,
    failure_rate_num: resolveRateNumerator(
      maybe(row["failed_tool_calls"]),
      maybe(row["failure_rate"]),
      Math.max(0, num(row["failure_rate_n"])),
    ),
    verify_rate_num: resolveRateNumerator(
      maybe(row["verified_tasks"]),
      maybe(row["verify_rate"]),
      Math.max(0, num(row["verify_rate_n"])),
    ),
    assistant_correction_rate_num: resolveRateNumerator(
      maybe(row["assistant_correction_next_tasks"]) ??
        maybe(row["corrected_next_tasks"]),
      maybe(row["assistant_correction_rate"]),
      Math.max(0, num(row["assistant_correction_rate_n"])),
    ),
  }));
}

function formatReadoutRatio(
  rate: number | null,
  numVal: number | null,
  denVal: number,
  digits = 1,
): string {
  if (rate === null) return "—";
  if (numVal !== null && denVal > 0) {
    return `${fmtPct(rate, digits)} (${fmtCount(numVal)} / ${fmtCount(denVal)})`;
  }
  return fmtPct(rate, digits);
}

function DailyRatesTopBar({
  dailyRates,
  minRateN,
  expectedDays,
  hasBaseline,
  showOffscale,
  totalTasks,
  unfilteredTasks,
  totalCalls,
  totalEdited,
  syncRow,
  priorAvgLabel,
}: {
  dailyRates: Row[];
  minRateN: number;
  expectedDays: number;
  hasBaseline: boolean;
  showOffscale: boolean;
  totalTasks: number;
  unfilteredTasks: number | null;
  totalCalls: number;
  totalEdited: number;
  syncRow: Row | undefined;
  priorAvgLabel: string;
}) {
  const showLow = hasDailyLowSample(dailyRates, minRateN);
  const showGap = hasDailySeriesGap(dailyRates, expectedDays);
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        {hasBaseline && (
          <span>
            <i className="key-line dotted daily-key-ref" aria-hidden="true" />
            {priorAvgLabel}
          </span>
        )}
        {totalTasks > 0 && (
          <span>
            <i
              style={{ background: "var(--color-muted)" }}
              aria-hidden="true"
            />
            Daily task volume
          </span>
        )}
        {showLow && (
          <span>
            <i className="key-hollow-diamond" aria-hidden="true" />
            Low sample (&lt; {minRateN})
          </span>
        )}
        {showOffscale && (
          <span>
            <svg
              width="10"
              height="9"
              viewBox="0 0 10 9"
              className="key-offscale-svg"
              aria-hidden="true"
            >
              <polygon
                points="5,1 9,8 1,8"
                fill="var(--color-surface)"
                stroke="var(--color-theme-friction)"
                strokeWidth={1.5}
              />
            </svg>
            Above scale ceiling (hover for value)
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
          <span className="pm-readout-live">
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong>
            <span className="pm-sep">·</span>
            <span>
              Fail{" "}
              {formatReadoutRatio(
                maybe(syncRow["failure_rate"]),
                maybe(syncRow["failure_rate_num"]),
                num(syncRow["failure_rate_n"]),
              )}
            </span>
            <span className="pm-sep">·</span>
            <span>
              Verified{" "}
              {formatReadoutRatio(
                maybe(syncRow["verify_rate"]),
                maybe(syncRow["verify_rate_num"]),
                num(syncRow["verify_rate_n"]),
                0,
              )}
            </span>
            <span className="pm-sep">·</span>
            <span>
              Corr.{" "}
              {formatReadoutRatio(
                maybe(syncRow["assistant_correction_rate"]),
                maybe(syncRow["assistant_correction_rate_num"]),
                num(syncRow["assistant_correction_rate_n"]),
              )}
            </span>
            <span className="pm-sep">·</span>
            <span>{fmtCount(num(syncRow["tasks"]))} tasks</span>
          </span>
        ) : (
          <span className="pm-readout-hint">
            Scope: {formatChartScope(totalTasks, "tasks", unfilteredTasks)}
            {totalCalls > 0 ? ` · ${fmtCount(totalCalls)} calls` : ""}
            {totalEdited > 0 ? ` · ${fmtCount(totalEdited)} edited` : ""} ·
            hover any day to inspect
          </span>
        )}
      </div>
    </div>
  );
}

function DailyVolumeTopBar({
  volumeRows,
  syncRow,
  hasIdleSlot,
}: {
  volumeRows: Row[];
  syncRow: Row | undefined;
  hasIdleSlot: boolean;
}) {
  const totalTasks = volumeRows.reduce((s, r) => s + num(r["tasks"]), 0);
  const totalTok = volumeRows.reduce((s, r) => s + num(r["total_tokens"]), 0);
  const subTok = volumeRows.reduce((s, r) => s + num(r["subagent_tokens"]), 0);
  const subPct = totalTok > 0 ? (subTok / totalTok) * 100 : 0;
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: "var(--color-primary)" }} />
          Root tasks
        </span>
        <span>
          <i style={{ background: "var(--color-text-2)" }} />
          Root tokens
        </span>
        <span>
          <i style={{ background: "var(--color-theme-models)" }} />
          Subagent tokens
        </span>
        <span>
          <i className="key-line dotted daily-key-ref" aria-hidden="true" />
          Daily avg
        </span>
        {hasIdleSlot && (
          <span>
            <i style={{ background: "var(--color-raised)" }} />
            Idle UTC day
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
            <strong>{fmtCount(totalTasks)}</strong> tasks ·{" "}
            <strong>{fmtTokens(totalTok)}</strong> tokens ({fmtPct(subPct, 0)}{" "}
            subagent)
          </>
        )}
      </div>
    </div>
  );
}

const priorBaselineRef = (value: number | null) =>
  value !== null ? { value, label: `Prior ${fmtPct(value)}` } : undefined;

function DailySection({
  daily,
  scopeTotals,
  minRateN,
  expectedDays,
  toolPrior,
  verifyPrior,
  corrPrior,
}: {
  daily: Row[];
  scopeTotals: Row | undefined;
  minRateN: number;
  expectedDays: number;
  toolPrior: number | null;
  verifyPrior: number | null;
  corrPrior: number | null;
}) {
  const { filters } = useView();
  const wl = windowBaselineLabels(filters.window_mode);
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const dailyRates: Row[] = enrichDailyRateRowsWithNumerators(daily);
  const volumeRows: Row[] = buildDailyVolumeRows(daily);
  const unfilteredTasks = maybe(scopeTotals?.["unfiltered_tasks"]);
  const overlapsPrior = expectedDays > 15;
  const hasBaseline =
    toolPrior !== null || verifyPrior !== null || corrPrior !== null;
  const ceilingMinN = Math.max(DEFAULT_CEILING_MIN_N, minRateN);
  const toolMax = stableRateCeiling(
    dailyRates,
    "failure_rate",
    "failure_rate_n",
    { minN: ceilingMinN, minCeiling: 10, extraValues: [toolPrior] },
  );
  const corrMax = stableRateCeiling(
    dailyRates,
    "assistant_correction_rate",
    "assistant_correction_rate_n",
    { minN: ceilingMinN, minCeiling: 20, extraValues: [corrPrior] },
  );
  const showOffscale = hasDailyOffscale(dailyRates, [
    { key: "failure_rate", max: toolMax },
    { key: "assistant_correction_rate", max: corrMax },
  ]);
  const totalTasks = dailyRates.reduce(
    (s, r) => s + Math.max(0, num(r["tasks"])),
    0,
  );
  const totalCalls = dailyRates.reduce(
    (s, r) => s + Math.max(0, num(r["failure_rate_n"])),
    0,
  );
  const totalEdited = dailyRates.reduce(
    (s, r) => s + Math.max(0, num(r["verify_rate_n"])),
    0,
  );
  const hasIdleSlot = hasDailyIdleSlot(daily, expectedDays);
  const syncRateRow = syncDay
    ? dailyRates.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  const syncVolRow = syncDay
    ? volumeRows.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  const taskSummary = summarizeDailyVolume(volumeRows, "tasks", fmtCount);
  const tokSummary = summarizeDailyVolume(
    volumeRows,
    "total_tokens",
    fmtTokens,
  );
  return (
    <Section zone="trend-l2" dataQ="Q3" hideContributors>
      <Panel
        title="Daily rates"
        titleTip="Daily quality trajectories with prior baseline references and synchronized activity volume (UTC days)."
        source="daily"
        signals={["overview.theme_trends"]}
        span={12}
        zone="trend-l2"
        dataQ="Q3"
        hideContributors
        headerAction={
          <ChartScopeBadge
            filteredTotal={totalTasks}
            unfilteredTotal={unfilteredTasks}
            unit="tasks"
          />
        }
        chartGuide={dailyRatesGuide(wl)}
      >
        <DailyRatesTopBar
          dailyRates={dailyRates}
          minRateN={minRateN}
          expectedDays={expectedDays}
          hasBaseline={hasBaseline}
          showOffscale={showOffscale}
          totalTasks={totalTasks}
          unfilteredTasks={unfilteredTasks}
          totalCalls={totalCalls}
          totalEdited={totalEdited}
          syncRow={syncRateRow}
          priorAvgLabel={wl.priorAvg}
        />
        <div className="daily-track-stack">
          <DailyChart
            rows={dailyRates}
            series={TOOL_FAIL_SERIES}
            seriesKind="rate"
            height={145}
            max={toolMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxis}
            trackSwatch="var(--color-theme-tools)"
            trackTitle={`Tool failure rate (0–${toolMax}%)`}
            trackStat={summarizeDailyRate({
              rows: dailyRates,
              valKey: "failure_rate",
              nKey: "failure_rate_n",
              prior: toolPrior,
              minRateN,
              priorShort: wl.priorShort,
              overlapsPrior,
            })}
            polarityHint="Lower is better ↓"
            baselineRef={priorBaselineRef(toolPrior)}
          />
          <DailyChart
            rows={dailyRates}
            series={VERIFY_SERIES}
            seriesKind="rate"
            height={140}
            max={100}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 0)}
            trackSwatch="var(--color-theme-verification)"
            trackTitle="Verified after edit (0–100%)"
            trackStat={summarizeDailyRate({
              rows: dailyRates,
              valKey: "verify_rate",
              nKey: "verify_rate_n",
              prior: verifyPrior,
              minRateN,
              priorShort: wl.priorShort,
              overlapsPrior,
              higherIsBetter: true,
            })}
            polarityHint="Higher is better ↑"
            baselineRef={priorBaselineRef(verifyPrior)}
          />
          <DailyChart
            rows={dailyRates}
            series={CORRECTION_SERIES}
            seriesKind="rate"
            height={140}
            max={corrMax}
            fixed
            areaFill
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            markers={{ minN: minRateN }}
            format={fmtRateAxis}
            trackSwatch="var(--color-theme-friction)"
            trackTitle={`Assistant corrections (0–${corrMax}%)`}
            trackStat={summarizeDailyRate({
              rows: dailyRates,
              valKey: "assistant_correction_rate",
              nKey: "assistant_correction_rate_n",
              prior: corrPrior,
              minRateN,
              priorShort: wl.priorShort,
              overlapsPrior,
            })}
            polarityHint="Lower is better ↓"
            baselineRef={priorBaselineRef(corrPrior)}
          />
          {totalTasks > 0 && (
            <DailyChart
              rows={volumeRows}
              series={DAILY_DENOM_TASK_SERIES}
              seriesKind="volume"
              height={88}
              hideLegend
              syncDay={syncDay}
              onHoverDay={setSyncDay}
              format={fmtCount}
              trackSwatch="var(--color-muted)"
              trackTitle="Daily activity volume (root tasks denominator)"
              trackStat={taskSummary.stat}
              polarityHint="Volume context"
              baselineRef={
                taskSummary.avg !== null
                  ? {
                      value: taskSummary.avg,
                      label: `Avg ${fmtCount(Math.round(taskSummary.avg))}/d`,
                    }
                  : undefined
              }
            />
          )}
        </div>
      </Panel>

      <Panel
        title="Daily volume"
        titleTip="Completed root tasks and root vs. subagent token volume (UTC days). USD is omitted because subscription and tier pricing varies."
        source="daily"
        signals={["overview.theme_trends"]}
        span={12}
        zone="trend-l2"
        dataQ="Q3"
        hideContributors
        headerAction={
          <ChartScopeBadge
            filteredTotal={totalTasks}
            unfilteredTotal={unfilteredTasks}
            unit="tasks"
          />
        }
        chartGuide={DAILY_VOLUME_GUIDE}
      >
        <DailyVolumeTopBar
          volumeRows={volumeRows}
          syncRow={syncVolRow}
          hasIdleSlot={hasIdleSlot}
        />
        <div className="daily-track-stack">
          <DailyChart
            rows={volumeRows}
            series={DAILY_TASK_SERIES}
            seriesKind="volume"
            height={145}
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtCount}
            trackSwatch="var(--color-primary)"
            trackTitle="Daily root tasks"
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
            rows={volumeRows}
            series={DAILY_TOKEN_SERIES}
            seriesKind="volume"
            height={145}
            hideLegend
            syncDay={syncDay}
            onHoverDay={setSyncDay}
            format={fmtTokens}
            trackSwatch="var(--color-text-2)"
            trackTitle="Daily token volume (root + subagent)"
            trackStat={tokSummary.stat}
            baselineRef={
              tokSummary.avg !== null
                ? {
                    value: tokSummary.avg,
                    label: `Avg ${fmtTokens(tokSummary.avg)}/d`,
                  }
                : undefined
            }
          />
        </div>
      </Panel>
    </Section>
  );
}

function extractPriorBaselines(rawThemes: Row[]): {
  toolPrior: number | null;
  verifyPrior: number | null;
  corrPrior: number | null;
} {
  const toolRow = rawThemes.find((row) => row["theme_id"] === "TH-03");
  const corrRow = rawThemes.find((row) => row["theme_id"] === "TH-07");
  return {
    toolPrior: maybe(toolRow?.["prior_rate"]),
    verifyPrior: maybe(rawThemes[0]?.["prior_verify_rate"]),
    corrPrior: maybe(corrRow?.["prior_rate"]),
  };
}

function rowsOf(data: Record<string, Row[]>, key: string): Row[] {
  return data[key] ?? [];
}

function buildOverviewModel(data: Record<string, Row[]>) {
  const rawThemes = rowsOf(data, "theme_health");
  const themeHealth = sortThemeHealthRows(rawThemes);
  const pockets = rowsOf(data, "theme_pockets");
  const pocketByTheme = new Map(
    pockets.map((row) => [String(row["theme_id"] ?? ""), row]),
  );
  return {
    themeHealth,
    pocketByTheme,
    highlights: rowsOf(data, "highlights"),
    trends: rowsOf(data, "trends"),
    daily: rowsOf(data, "daily"),
    costDrag: rowsOf(data, "cost_drag"),
    costByWorkType: rowsOf(data, "cost_by_work_type"),
    costDrivers: rowsOf(data, "cost_drivers"),
    projectProfiles: rowsOf(data, "project_profiles"),
    byHarness: rowsOf(data, "by_harness"),
    scopeTotals: rowsOf(data, "scope_totals")[0],
    baselines: extractPriorBaselines(rawThemes),
  };
}

function highlightThemeDisplay(row: Row) {
  const themeId = String(row["theme_id"] ?? "");
  const copy = THEME_COPY[themeId];
  const view: ViewId = isViewId(row["view"]) ? row["view"] : "overview";
  const unit = String(row["den_unit"] ?? "tasks");
  return {
    name: copy?.name ?? orDash(themeId),
    view,
    destLabel: VIEW_DISPLAY_NAME[view],
    unit,
  };
}

function HighlightPocketRows({
  row,
  view,
  destLabel,
  showPockets,
}: {
  row: Row;
  view: ViewId;
  destLabel: string;
  showPockets: boolean;
}) {
  if (!showPockets) return null;
  const worst = String(row["worst_bucket"] ?? "");
  const best = String(row["best_bucket"] ?? "");
  if (!worst && !best) return null;
  const ordered = [
    best
      ? {
          dt: "Best",
          kind: "best" as const,
          bucket: best,
          rate: fmtPct(maybe(row["best_rate"])),
        }
      : null,
    worst
      ? {
          dt: "Worst",
          kind: "worst" as const,
          bucket: worst,
          rate: fmtPct(maybe(row["worst_rate"])),
        }
      : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null);
  return (
    <dl className="highlight-dl">
      {ordered.map((item) => (
        <div key={item.dt} className="highlight-dl-row">
          <dt className={`pocket-tag pocket-tag-${item.kind}`}>{item.dt}</dt>
          <dd>
            <ViewLink
              view={view}
              filterPatch={{ project_bucket: item.bucket }}
              ariaLabel={`Open ${destLabel} for ${item.bucket}`}
            >
              {item.bucket}
            </ViewLink>
            <span className="highlight-dl-rate">{item.rate}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function priorDeltaText(recent: number | null, prior: number | null): string {
  const diff = ppDelta(recent, prior);
  if (diff === null) return fmtPct(prior);
  if (Math.abs(diff) < 0.05) return `${fmtPct(prior)} (0.0 pp)`;
  const sign = diff > 0 ? "+" : "−";
  return `${fmtPct(prior)} (${sign}${Math.abs(diff).toFixed(1)} pp)`;
}

function HighlightStatList({
  rows,
}: {
  rows: { label: string; value: string }[];
}) {
  return (
    <dl className="highlight-meta-dl">
      {rows.map((r) => (
        <div key={r.label} className="highlight-dl-row">
          <dt className="highlight-meta-dt">{r.label}</dt>
          <dd className="highlight-meta-dd">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function AttentionHighlightCard({
  row,
  showPockets,
}: {
  row: Row | undefined;
  showPockets: boolean;
}) {
  const targetKind = String(row?.["target_kind"] ?? "calm");
  if (row && targetKind === "theme") {
    const info = highlightThemeDisplay(row);
    const state = toTrendState(row["trend_state"]);
    const recent = maybe(row["recent_rate"]);
    const prior = maybe(row["prior_rate"]);
    return (
      <article className="highlight-card" data-state={state}>
        <div className="highlight-head">
          <span className="highlight-kicker">Needs attention</span>
          <CompactTrendBadge state={state} />
        </div>
        <div className="highlight-title">
          <span className="theme-label-inline">
            <ThemeIconBadge theme={info.view} label={info.destLabel} />
            <ViewLink view={info.view}>{info.name}</ViewLink>
          </span>
        </div>
        <div className="highlight-hero">{fmtPct(recent)}</div>
        <HighlightStatList
          rows={[
            { label: "Prior", value: priorDeltaText(recent, prior) },
            {
              label: "Sample",
              value: formatRecentSample(maybe(row["recent_den"]), info.unit),
            },
          ]}
        />
        <HighlightPocketRows
          row={row}
          view={info.view}
          destLabel={info.destLabel}
          showPockets={showPockets}
        />
      </article>
    );
  }
  if (row && targetKind === "project") {
    const bucket = String(row["project_bucket"] ?? "");
    const state = toTrendState(row["trend_state"]);
    return (
      <article className="highlight-card" data-state={state}>
        <div className="highlight-head">
          <span className="highlight-kicker">Needs attention</span>
          <CompactTrendBadge state={state} />
        </div>
        <div className="highlight-title">
          <span className="theme-label-inline">
            <ThemeIconBadge theme="tools" label="Tools" />
            <ViewLink
              view="tools"
              filterPatch={{ project_bucket: bucket }}
              ariaLabel={`Open Tools for ${bucket}`}
            >
              {bucket}
            </ViewLink>
          </span>
        </div>
        <div className="highlight-hero">
          {fmtPct(maybe(row["recent_rate"]))}
        </div>
        <HighlightStatList
          rows={[
            { label: "Prior", value: fmtPct(maybe(row["prior_rate"])) },
            { label: "Basis", value: "Explicit calls" },
          ]}
        />
      </article>
    );
  }
  return (
    <article className="highlight-card" data-state="persistent_flat">
      <div className="highlight-head">
        <span className="highlight-kicker">Needs attention</span>
        <CompactTrendBadge state="persistent_flat" />
      </div>
      <div className="highlight-title">No active regressions</div>
      <div className="highlight-hero">0</div>
      <HighlightStatList
        rows={[{ label: "Status", value: "All themes stable" }]}
      />
    </article>
  );
}

function WinHighlightCard({
  row,
  showPockets,
}: {
  row: Row | undefined;
  showPockets: boolean;
}) {
  if (!row || String(row["target_kind"] ?? "calm") !== "theme") {
    return (
      <article className="highlight-card" data-state="persistent_flat">
        <div className="highlight-head">
          <span className="highlight-kicker">Biggest improvement</span>
          <CompactTrendBadge state="persistent_flat" />
        </div>
        <div className="highlight-title">Holding stable</div>
        <div className="highlight-hero">0</div>
        <HighlightStatList
          rows={[{ label: "Status", value: "No verified drops yet" }]}
        />
      </article>
    );
  }
  const info = highlightThemeDisplay(row);
  const state = toTrendState(row["trend_state"]);
  const recent = maybe(row["recent_rate"]);
  const prior = maybe(row["prior_rate"]);
  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Biggest improvement</span>
        <CompactTrendBadge state={state} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme={info.view} label={info.destLabel} />
          <ViewLink view={info.view}>{info.name}</ViewLink>
        </span>
      </div>
      <div className="highlight-hero">{fmtPct(recent)}</div>
      <HighlightStatList
        rows={[
          { label: "Prior", value: priorDeltaText(recent, prior) },
          {
            label: "Sample",
            value: formatRecentSample(maybe(row["recent_den"]), info.unit),
          },
        ]}
      />
      <HighlightPocketRows
        row={row}
        view={info.view}
        destLabel={info.destLabel}
        showPockets={showPockets}
      />
    </article>
  );
}

function ScopedProjectHighlightCard({
  topBucket,
  scopedBucket,
}: {
  topBucket: Row | undefined;
  scopedBucket: string;
}) {
  const bucketLabel = topBucket
    ? String(topBucket["project_bucket"] ?? (scopedBucket || "Scoped"))
    : scopedBucket || "Scoped";
  const rateText = topBucket
    ? fmtPct(maybe(topBucket["recent_failure_rate"]))
    : "—";
  return (
    <article className="highlight-card" data-state="persistent_flat">
      <div className="highlight-head">
        <span className="highlight-kicker">Project scope</span>
        <span className="highlight-tag">Single project</span>
      </div>
      <div className="highlight-title">{bucketLabel}</div>
      <div className="highlight-hero">{rateText}</div>
      <HighlightStatList
        rows={[{ label: "Basis", value: "Explicit tool calls" }]}
      />
    </article>
  );
}

function ReplicationHighlightCard({
  row,
  scopedRow,
  scopedBucket,
  showPockets,
}: {
  row: Row | undefined;
  scopedRow: Row | undefined;
  scopedBucket: string;
  showPockets: boolean;
}) {
  if (!showPockets || !row || String(row["target_kind"] ?? "") !== "theme") {
    return (
      <ScopedProjectHighlightCard
        topBucket={scopedRow}
        scopedBucket={scopedBucket}
      />
    );
  }
  const info = highlightThemeDisplay(row);
  const best = String(row["best_bucket"] ?? "");
  const worst = String(row["worst_bucket"] ?? "");
  const spread = maybe(row["spread_pp"]);
  const rangeText = `${fmtPct(maybe(row["best_rate"]))} – ${fmtPct(maybe(row["worst_rate"]))}`;
  const spreadText = spread !== null ? fmtPp(spread) : rangeText;
  const aboveBest = num(row["projects_above_best"]);
  const benefitLabel =
    aboveBest === 1
      ? "1 project behind"
      : `${fmtCount(aboveBest)} projects behind`;
  return (
    <article className="highlight-card" data-tone="opportunity">
      <div className="highlight-head">
        <span className="highlight-kicker">Replication gap</span>
        <HoverTip
          align="right"
          tip="Largest best-to-worst project spread among projects with at least 10 denominator units in the recent window."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-opportunity"
              aria-hidden="true"
            />
            Widest gap
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme={info.view} label={info.destLabel} />
          <ViewLink view={info.view}>{info.name}</ViewLink>
        </span>
      </div>
      <div className="highlight-hero">{spreadText}</div>
      <HighlightStatList
        rows={[
          { label: "Range", value: rangeText },
          { label: "Lagging", value: benefitLabel },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-best">Best</dt>
          <dd>
            <ViewLink
              view={info.view}
              filterPatch={{ project_bucket: best }}
              ariaLabel={`Open ${info.destLabel} for ${best}`}
            >
              {best}
            </ViewLink>
            <span className="highlight-dl-rate">
              {fmtPct(maybe(row["best_rate"]))}
            </span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-worst">Worst</dt>
          <dd>
            <ViewLink
              view={info.view}
              filterPatch={{ project_bucket: worst }}
              ariaLabel={`Open ${info.destLabel} for ${worst}`}
            >
              {worst}
            </ViewLink>
            <span className="highlight-dl-rate">
              {fmtPct(maybe(row["worst_rate"]))}
            </span>
          </dd>
        </div>
      </dl>
    </article>
  );
}

function CostDriverHighlightCard({
  driver,
  showPockets,
}: {
  driver: ThemeDriverRow;
  showPockets: boolean;
}) {
  const destLabel = VIEW_DISPLAY_NAME[driver.theme];
  return (
    <article className="highlight-card" data-tone="cost">
      <div className="highlight-head">
        <span className="highlight-kicker">Top cost driver</span>
        <HoverTip
          align="right"
          tip="Highest token-volume actionable theme driver across tasks in the selected range. USD is omitted because subscription and tier pricing varies."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-cost"
              aria-hidden="true"
            />
            Cost lever
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme={driver.theme} label={destLabel} />
          <ViewLink view={driver.theme}>{driver.label}</ViewLink>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtTokens(driver.tokens)}{" "}
        <span className="highlight-hero-unit">tokens</span>
      </div>
      <HighlightStatList
        rows={[
          {
            label: "Share",
            value: `${fmtPct(driver.sharePct)} of token volume`,
          },
          {
            label: driver.multiplier ? "Cost lift" : "Affected",
            value: driver.multiplier
              ? `${driver.multiplier.toFixed(1)}× vs. clean`
              : `${fmtCount(driver.tasks)} tasks`,
          },
        ]}
      />
      {showPockets && driver.topBucket && (
        <dl className="highlight-dl">
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-worst">Top</dt>
            <dd>
              <ViewLink
                view={driver.theme}
                filterPatch={{ project_bucket: driver.topBucket }}
                ariaLabel={`Open ${destLabel} for ${driver.topBucket}`}
              >
                {driver.topBucket}
              </ViewLink>
              {driver.topDetail && (
                <span className="highlight-dl-rate">{driver.topDetail}</span>
              )}
            </dd>
          </div>
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-only">Scope</dt>
            <dd>
              <span className="highlight-dl-rate">
                {fmtCount(driver.tasks)} tasks affected
              </span>
            </dd>
          </div>
        </dl>
      )}
    </article>
  );
}

function PortfolioHighlights({
  highlights,
  trends,
  costDrivers,
  costDrag,
  scopedBucket,
  verdict,
  showPockets,
  errors,
}: {
  highlights: Row[];
  trends: Row[];
  costDrivers: Row[];
  costDrag: Row[];
  scopedBucket: string;
  verdict: Row | undefined;
  showPockets: boolean;
  errors: Record<string, string>;
}) {
  const trendErrors = failedSources(errors, [
    "highlights",
    "theme_health",
    "theme_pockets",
  ]);
  if (highlights.length === 0) {
    if (trendErrors.length > 0) {
      return (
        <div
          className="state-notice overview-highlights-notice"
          role="alert"
          data-zone="head"
          data-q="Q1 Q2"
        >
          <b>Portfolio trend highlights could not be loaded.</b>
          <span>{friendlyOverviewError(trendErrors)}</span>
        </div>
      );
    }
    return (
      <VerdictBanner
        verdict={verdict}
        dataQ="Q1 Q2"
        hideFacts
        infoExtra={
          <p>
            Scope covers {fmtCount(num(verdict?.["buckets_total"]))} projects
            and {fmtCount(num(verdict?.["tasks"]))} tasks across{" "}
            {fmtCount(num(verdict?.["comparator_active_days"]))} active days in
            the combined comparison window.
          </p>
        }
      />
    );
  }
  const byKind = new Map(
    highlights.map((row) => [String(row["kind"] ?? ""), row]),
  );
  const scopedRow =
    (scopedBucket
      ? trends.find(
          (row) => String(row["project_bucket"] ?? "") === scopedBucket,
        )
      : undefined) ?? trends[0];
  const topDriver = pickHighlightCostDriver(costDrivers, costDrag);
  return (
    <HighlightsStrip
      className={
        topDriver ? "highlights-strip highlights-strip-4" : "highlights-strip"
      }
      dataZone="head"
      dataQ="Q1 Q2"
      ariaLabel="Portfolio highlights"
    >
      <AttentionHighlightCard
        row={byKind.get("attention")}
        showPockets={showPockets}
      />
      <WinHighlightCard row={byKind.get("win")} showPockets={showPockets} />
      <ReplicationHighlightCard
        row={byKind.get("opportunity")}
        scopedRow={scopedRow}
        scopedBucket={scopedBucket}
        showPockets={showPockets}
      />
      {topDriver && (
        <CostDriverHighlightCard driver={topDriver} showPockets={showPockets} />
      )}
    </HighlightsStrip>
  );
}

export type OverviewTab = "map" | "harnesses" | "failures" | "cost" | "daily";

const OVERVIEW_TABS: readonly OverviewTab[] = [
  "map",
  "harnesses",
  "failures",
  "cost",
  "daily",
];

let rememberedOverviewTab: OverviewTab = "map";

const OVERVIEW_TAB_ALIASES: Record<string, OverviewTab> = {
  quality: "failures",
  failures: "failures",
  projects: "failures",
  harnesses: "harnesses",
  by_harness: "harnesses",
  map: "map",
  cost: "cost",
  daily: "daily",
};

function readInitialOverviewTab(override?: OverviewTab): OverviewTab {
  if (override) return override;
  if (typeof window === "undefined") return "map";
  const raw = new URLSearchParams(window.location.search).get("tab");
  const resolved = raw ? OVERVIEW_TAB_ALIASES[raw] : undefined;
  if (resolved) {
    rememberedOverviewTab = resolved;
    return resolved;
  }
  return rememberedOverviewTab;
}

function syncOverviewTabUrl(tab: OverviewTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "map") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function OverviewTabBar({
  active,
  onSelect,
}: {
  active: OverviewTab;
  onSelect: (tab: OverviewTab) => void;
}) {
  const moveToTab = (next: OverviewTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`overview-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = OVERVIEW_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(OVERVIEW_TABS[(idx + 1) % OVERVIEW_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(
        OVERVIEW_TABS[(idx - 1 + OVERVIEW_TABS.length) % OVERVIEW_TABS.length]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("map");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("daily");
    }
  };
  const tabs: { id: OverviewTab; label: string }[] = [
    { id: "map", label: "Portfolio map" },
    { id: "harnesses", label: "By harness" },
    { id: "failures", label: "Failure trends" },
    { id: "cost", label: "Cost & drag" },
    { id: "daily", label: "Daily trajectories" },
  ];
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Overview sections"
      data-q="Q1 Q2 Q3"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`overview-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`overview-tabpanel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            className={selected ? "section-tab active" : "section-tab"}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

function FailureTrendsTabPanel({
  model,
  comparator,
  comparatorText,
  recentUnit,
  priorUnit,
  calendarWindow,
  minRateN,
  showPockets,
  errors,
}: {
  model: ReturnType<typeof buildOverviewModel>;
  comparator: ComparatorLabels;
  comparatorText: string;
  recentUnit: string;
  priorUnit: string;
  calendarWindow: ReturnType<typeof comparatorCalendarWindow>;
  minRateN: number;
  showPockets: boolean;
  errors: Record<string, string>;
}) {
  const { filters } = useView();
  const wl = windowBaselineLabels(filters.window_mode);
  const themeHealthErrors = failedSources(errors, "theme_health");
  const themePocketErrors = failedSources(errors, "theme_pockets");
  const themeSparkRows = model.themeHealth.map((row) =>
    buildThemeRow(
      row,
      model.pocketByTheme.get(String(row["theme_id"] ?? "")),
      comparator,
      showPockets,
    ),
  );
  const hasThemeGap = hasSparkCalendarGap(
    themeSparkRows,
    Boolean(calendarWindow),
  );
  const hasThemeLow = hasSparkLowSample(themeSparkRows, minRateN);
  return (
    <div
      id="overview-tabpanel-failures"
      role="tabpanel"
      aria-labelledby="overview-tab-failures"
      className="section-tabpanel"
    >
      <Section zone="map" dataQ="Q1" hideContributors>
        <Panel
          title="Failure trends"
          titleTip="Are failure and friction rates improving or worsening, and which projects lead or lag? Lower is better."
          signals={["overview.theme_trends"]}
          span={12}
          zone="map"
          dataQ="Q1"
          hideContributors
          chartGuide={sparklineGuide(wl)}
          infoExtra={
            <ul className="popover-bullets">
              <li>
                <strong>Comparison window:</strong> {comparatorText}.
              </li>
              <li>
                <strong>Default ranking:</strong> worsening and spiking themes
                first, then active stable, then improving.
              </li>
              <li>
                <strong>Project pockets:</strong> Best and Worst require at
                least 10 denominator units (10 tasks for token share) in the
                recent window to prevent small-repo noise.
              </li>
              <li>
                <strong>Single-value ties:</strong> when all qualifying projects
                match or only one qualifies, Best lists the leading project and
                Worst shows —.
              </li>
            </ul>
          }
        >
          {themeHealthErrors.length > 0 ? (
            <div className="state-notice" role="alert">
              <b>Failure trends could not be loaded.</b>
              <span>{friendlyOverviewError(themeHealthErrors)}</span>
            </div>
          ) : (
            <>
              {themePocketErrors.length > 0 && showPockets && (
                <div className="coverage-caveat-strip" role="status">
                  <span className="coverage-caveat-label">
                    Partial breakdown
                  </span>
                  <span>
                    Project Best / Worst pockets could not be loaded for this
                    scope. {friendlyOverviewError(themePocketErrors)}
                  </span>
                </div>
              )}
              <KeyStrip
                items={sparkKeyItems(
                  presentTrendStates(model.themeHealth),
                  comparator,
                  {
                    hasGap: hasThemeGap,
                    hasLowSample: hasThemeLow,
                    minRateN,
                  },
                )}
              />
              <TrendSparklineList
                labelHeader="Measure"
                trendHeader={`${recentUnit} vs ${priorUnit}`}
                trendTip={trendWindowTip(recentUnit, priorUnit, comparatorText)}
                trailingHeader="Best / Worst"
                trailingSortHint="project spread"
                windowLabels={{
                  prior: `Prior ${priorUnit}`,
                  recent: `Last ${recentUnit}`,
                }}
                calendarWindow={calendarWindow}
                minRateN={minRateN}
                stateTip={STATE_GATE_TIP}
                rows={themeSparkRows}
                empty="No failure trend rows in the selected scope."
              />
            </>
          )}
        </Panel>
      </Section>
    </div>
  );
}

function OverviewActivePanel({
  activeTab,
  model,
  scopedBucket,
  scopeLabel,
  comparator,
  comparatorText,
  recentUnit,
  priorUnit,
  calendarWindow,
  expectedDays,
  dailyRangeText,
  minRateN,
  showPockets,
  errors,
}: {
  activeTab: OverviewTab;
  model: ReturnType<typeof buildOverviewModel>;
  scopedBucket: string;
  scopeLabel: string;
  comparator: ComparatorLabels;
  comparatorText: string;
  recentUnit: string;
  priorUnit: string;
  calendarWindow: ReturnType<typeof comparatorCalendarWindow>;
  expectedDays: number;
  dailyRangeText: string;
  minRateN: number;
  showPockets: boolean;
  errors: Record<string, string>;
}) {
  if (activeTab === "map") {
    return (
      <div
        id="overview-tabpanel-map"
        role="tabpanel"
        aria-labelledby="overview-tab-map"
        className="section-tabpanel"
      >
        <OverviewPortfolioMapSection
          profileRows={model.projectProfiles}
          trendRows={model.trends}
          scopedBucket={scopedBucket}
          scopeLabel={scopeLabel}
        />
      </div>
    );
  }
  if (activeTab === "harnesses") {
    return (
      <div
        id="overview-tabpanel-harnesses"
        role="tabpanel"
        aria-labelledby="overview-tab-harnesses"
        className="section-tabpanel"
      >
        <OverviewHarnessScorecardSection
          rows={model.byHarness}
          scopeLabel={scopeLabel}
          scopedBucket={scopedBucket}
        />
      </div>
    );
  }
  if (activeTab === "cost") {
    return (
      <div
        id="overview-tabpanel-cost"
        role="tabpanel"
        aria-labelledby="overview-tab-cost"
        className="section-tabpanel"
      >
        <OverviewCostDragSection
          workRows={model.costByWorkType}
          driverRows={model.costDrivers}
          projectRows={model.costDrag}
        />
      </div>
    );
  }
  if (activeTab === "daily") {
    return (
      <div
        id="overview-tabpanel-daily"
        role="tabpanel"
        aria-labelledby="overview-tab-daily"
        className="section-tabpanel"
        data-range={dailyRangeText}
      >
        <DailySection
          daily={model.daily}
          scopeTotals={model.scopeTotals}
          minRateN={minRateN}
          expectedDays={expectedDays}
          toolPrior={model.baselines.toolPrior}
          verifyPrior={model.baselines.verifyPrior}
          corrPrior={model.baselines.corrPrior}
        />
      </div>
    );
  }
  return (
    <FailureTrendsTabPanel
      model={model}
      comparator={comparator}
      comparatorText={comparatorText}
      recentUnit={recentUnit}
      priorUnit={priorUnit}
      calendarWindow={calendarWindow}
      minRateN={minRateN}
      showPockets={showPockets}
      errors={errors}
    />
  );
}

export default function Overview({
  data,
  filterSlot,
  initialTab,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: OverviewTab;
}) {
  const { minRateN, filters, errors } = useView();
  const [activeTab, setActiveTab] = useState<OverviewTab>(() =>
    readInitialOverviewTab(initialTab),
  );
  const selectTab = (tab: OverviewTab) => {
    rememberedOverviewTab = tab;
    syncOverviewTabUrl(tab);
    setActiveTab(tab);
  };
  const scopedBucket = filters.project_bucket ?? "";
  const showPockets = !scopedBucket;
  const scopeLabel = filters.bucket_class
    ? bucketClassLabel(filters.bucket_class)
    : "All categories";
  const model = buildOverviewModel(data);
  const verdict = verdictFromData(data);
  const comparator = comparatorWindowLabels(verdict, filters.window_mode);
  const calendarWindow = comparatorCalendarWindow(filters, comparator);
  const expectedDays = expectedDayCount(filters);
  const recentUnit =
    comparator.mode === "active"
      ? `${comparator.recentDays} active d`
      : `${comparator.recentDays}d`;
  const priorUnit =
    comparator.mode === "active"
      ? `${comparator.priorDays} active d`
      : `${comparator.priorDays}d`;
  const comparatorText = comparatorWindowText(filters, comparator);
  const dailyRangeText = chartRangeText(filters);

  return (
    <>
      <PortfolioHighlights
        highlights={model.highlights}
        trends={model.trends}
        costDrivers={model.costDrivers}
        costDrag={model.costDrag}
        scopedBucket={scopedBucket}
        verdict={verdict}
        showPockets={showPockets}
        errors={errors}
      />

      <CoverageCaveatStrip
        signals={["cost.trace_spend", "tools.failure_rate"]}
      />

      <div className="overview-toolbar">
        <OverviewTabBar active={activeTab} onSelect={selectTab} />
        {filterSlot ?? (
          <span className="toolbar-scope-note">
            <HoverTip
              align="right"
              tip={trendWindowTip(recentUnit, priorUnit, comparatorText)}
            >
              Baseline: {recentUnit} vs. prior {priorUnit}
            </HoverTip>
          </span>
        )}
      </div>

      <OverviewActivePanel
        activeTab={activeTab}
        model={model}
        scopedBucket={scopedBucket}
        scopeLabel={scopeLabel}
        comparator={comparator}
        comparatorText={comparatorText}
        recentUnit={recentUnit}
        priorUnit={priorUnit}
        calendarWindow={calendarWindow}
        expectedDays={expectedDays}
        dailyRangeText={dailyRangeText}
        minRateN={minRateN}
        showPockets={showPockets}
        errors={errors}
      />
    </>
  );
}
