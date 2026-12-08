import {
  DailyChart,
  DataTable,
  TableView,
  TrackedBarList,
  type Column,
  type TrackedBarRow,
} from "../charts";
import {
  isViewId,
  toTrendState,
  TREND_STATE_LABELS,
  type Filters,
  type Row,
  type TrendState,
} from "../contracts";
import {
  comparatorWindowLabels,
  FoldSection,
  HeadContext,
  KeyStrip,
  Panel,
  RateValue,
  rateSeriesColumns,
  Section,
  TrendBadge,
  useView,
  VerdictBanner,
  verdictFromData,
  ViewLink,
  type ComparatorLabels,
} from "../components";
import {
  bucketClassLabel,
  CHART_SERIES,
  fmtCount,
  fmtPct,
  fmtRatio,
  fmtTokens,
  formatUtcRange,
  maybe,
  num,
  orDash,
  TREND_STATE_MARKS,
} from "../format";

const DAY_MS = 86_400_000;

const TREND_STATE_COLOR: Record<TrendState, string> = {
  improving_resolved: "var(--color-trend-improving-resolved)",
  improving_partial: "var(--color-trend-improving-partial)",
  persistent_flat: "var(--color-trend-persistent-flat)",
  worsening_emerging: "var(--color-trend-worsening-emerging)",
  episodic_spike: "var(--color-trend-episodic-spike)",
  insufficient_history: "var(--color-trend-insufficient-history)",
};

const TREND_KEY_ORDER: readonly TrendState[] = [
  "improving_resolved",
  "improving_partial",
  "persistent_flat",
  "episodic_spike",
  "worsening_emerging",
  "insufficient_history",
];

const BUCKET_PRIORITY_ORDER: Record<TrendState, number> = {
  worsening_emerging: 0,
  episodic_spike: 1,
  persistent_flat: 2,
  improving_partial: 3,
  improving_resolved: 4,
  insufficient_history: 5,
};

const RATE_STEPS = [5, 10, 15, 25, 50, 75, 100] as const;

function niceRateMax(values: number[], minCeiling: number): number {
  const maxVal = Math.max(0, ...values);
  return RATE_STEPS.find((step) => step >= minCeiling && step >= maxVal) ?? 100;
}

const fmtRateAxis = (value: number | null): string =>
  fmtPct(value, value !== null && value > 0 && value < 10 ? 1 : 0);

const DAILY_RISK_SERIES = [
  { key: "failure_rate", label: "Tool failure", color: CHART_SERIES[0] },
  { key: "correction_rate", label: "Corrected next", color: CHART_SERIES[2] },
];

const DAILY_VERIFY_SERIES = [
  { key: "verify_rate", label: "Verified after edit", color: CHART_SERIES[1] },
];

const DAILY_RATE_SERIES = [
  DAILY_RISK_SERIES[0]!,
  DAILY_VERIFY_SERIES[0]!,
  DAILY_RISK_SERIES[1]!,
];

const DAILY_TASK_SERIES = [
  { key: "tasks", label: "Daily tasks", color: CHART_SERIES[0] },
];

const DAILY_TOKEN_SERIES = [
  { key: "total_tokens", label: "Daily tokens", color: CHART_SERIES[2] },
];

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function comparatorLabel(filters: Filters, labels: ComparatorLabels): string {
  if (labels.mode === "active") {
    return labels.comparison;
  }
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(endMs)) return labels.comparison;
  const refMs = Math.floor((endMs - 1000) / DAY_MS) * DAY_MS;
  const recentStart = isoDay(refMs - (labels.recentDays - 1) * DAY_MS);
  const recentEnd = isoDay(refMs).slice(5);
  const priorStart = isoDay(
    refMs - (labels.recentDays + labels.priorDays - 1) * DAY_MS,
  );
  const priorEnd = isoDay(refMs - labels.recentDays * DAY_MS).slice(5);
  return `Trailing ${labels.recentDays}d (${recentStart}..${recentEnd}) vs. prior ${labels.priorDays}d (${priorStart}..${priorEnd})`;
}

function presentTrendStates(rows: Row[]): TrendState[] {
  const seen = new Set(rows.map((row) => toTrendState(row["trend_state"])));
  return TREND_KEY_ORDER.filter((state) => seen.has(state));
}

const COMPACT_TREND_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Steady",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

const OVERVIEW_KEY_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved (Improving)",
  improving_partial: "Improving (partial)",
  persistent_flat: "Steady (Persistent flat)",
  worsening_emerging: "Worsening (emerging)",
  episodic_spike: "Spike (Episodic)",
  insufficient_history: "Low history (Insufficient)",
};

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
      <b aria-hidden="true">{TREND_STATE_MARKS[resolved]}</b>
      {COMPACT_TREND_LABELS[resolved]}
    </span>
  );
}

function formatDenValue(value: number | null, unit: string): string {
  if (value === null) return "—";
  return `${fmtCount(value)} ${unit}`;
}

function formatThemeFraction(
  numerator: number | null,
  denominator: number | null,
  unit: string,
): string {
  if (numerator === null || denominator === null) return "—";
  return `${fmtCount(numerator)} / ${fmtCount(denominator)} ${unit}`;
}

function buildThemeRows(
  rows: Row[],
  rateMax: number,
  labels: ComparatorLabels,
): TrackedBarRow[] {
  return rows.map((row) => {
    const themeId = String(row["theme_id"] ?? "");
    const themeLabel = orDash(row["theme_label"]);
    const metricLabel = orDash(row["metric_label"]);
    const unit = String(row["den_unit"] ?? "tasks");
    const recentRate = maybe(row["recent_rate"]);
    const priorRate = maybe(row["prior_rate"]);
    const recentNum = maybe(row["recent_num"]);
    const recentDen = maybe(row["recent_den"]);
    const priorNum = maybe(row["prior_num"]);
    const priorDen = maybe(row["prior_den"]);
    const display = `${metricLabel} (${themeLabel})`;
    return {
      key: `${themeId}-${String(row["metric"] ?? "")}`,
      ariaLabel: display,
      stateMark: <CompactTrendBadge state={row["trend_state"]} />,
      label: isViewId(row["view"]) ? (
        <ViewLink view={row["view"]}>{display}</ViewLink>
      ) : (
        display
      ),
      bars: [
        {
          value: recentRate,
          max: rateMax,
          color: CHART_SERIES[0],
          tick: priorRate,
          label: fmtPct(recentRate),
          title: `${labels.recentLabel}: ${fmtPct(recentRate)} (${formatThemeFraction(recentNum, recentDen, unit)}) · ${labels.priorLabel}: ${fmtPct(priorRate)}`,
        },
      ],
      columns: [formatDenValue(recentDen, unit)],
      detail: [
        {
          label: "Theme",
          value: themeId ? `${themeId} · ${themeLabel}` : themeLabel,
        },
        {
          label: labels.recentLabel,
          value: `${fmtPct(recentRate)} (${formatThemeFraction(recentNum, recentDen, unit)})`,
        },
        {
          label: labels.priorLabel,
          value: `${fmtPct(priorRate)} (${formatThemeFraction(priorNum, priorDen, unit)})`,
        },
        { label: "Rate ratio", value: fmtRatio(maybe(row["rate_ratio"])) },
        {
          label: "Active days",
          value: `${fmtCount(num(row["active_days"]))} (${fmtCount(num(row["recent_active_days"]))} recent / ${fmtCount(num(row["prior_active_days"]))} prior)`,
        },
      ],
    };
  });
}

function buildBucketRows(
  rows: Row[],
  rateMax: number,
  labels: ComparatorLabels,
): TrackedBarRow[] {
  return rows.map((row) => {
    const bucket = String(row["project_bucket"] ?? "");
    const recentRate = maybe(row["recent_failure_rate"]);
    const priorRate = maybe(row["prior_failure_rate"]);
    return {
      key: `${bucket}-${String(row["bucket_class"] ?? "")}`,
      ariaLabel: bucket || "Unknown bucket",
      stateMark: <CompactTrendBadge state={row["trend_state"]} />,
      label: bucket ? (
        <ViewLink view="tools" filterPatch={{ project_bucket: bucket }}>
          <span className="bucket-key" title={`Inspect ${bucket} in Tools`}>
            {bucket}
          </span>
        </ViewLink>
      ) : (
        "—"
      ),
      bars: [
        {
          value: recentRate,
          max: rateMax,
          color: CHART_SERIES[0],
          tick: priorRate,
          label: fmtPct(recentRate),
          title: `Recent tool failure: ${fmtPct(recentRate)} · ${labels.priorLabel}: ${fmtPct(priorRate)}`,
        },
      ],
      columns: [fmtCount(num(row["tasks"])), fmtCount(num(row["active_days"]))],
      detail: [
        { label: "Class", value: bucketClassLabel(row["bucket_class"]) },
        { label: "Recent failure", value: fmtPct(recentRate) },
        { label: "Prior baseline", value: fmtPct(priorRate) },
        { label: "Rate ratio", value: fmtRatio(maybe(row["rate_ratio"])) },
        {
          label: "Verify rate",
          value: fmtPct(maybe(row["recent_verify_rate"])),
        },
        {
          label: "Correction rate",
          value: fmtPct(maybe(row["recent_correction_rate"])),
        },
        {
          label: "Tokens",
          value: fmtTokens(maybe(row["total_tokens"])),
        },
        {
          label: "Recent tokens / task",
          value: fmtTokens(maybe(row["recent_tokens_per_task"])),
        },
      ],
    };
  });
}

const INSUFFICIENT_COLUMNS: Column[] = [
  {
    key: "project_bucket",
    label: "Bucket",
    render: (row) => {
      const bucket = String(row["project_bucket"] ?? "");
      if (!bucket) return "—";
      return (
        <ViewLink view="tools" filterPatch={{ project_bucket: bucket }}>
          <span className="bucket-key">{bucket}</span>
        </ViewLink>
      );
    },
  },
  {
    key: "bucket_class",
    label: "Class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "tasks", label: "Tasks", numeric: true },
  { key: "active_days", label: "Days", numeric: true },
  {
    key: "recent_failure_rate",
    label: "Recent failure",
    numeric: true,
    render: (row) => fmtPct(maybe(row["recent_failure_rate"])),
  },
];

const TREND_LOOKUP_COLUMNS: Column[] = [
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => {
      const bucket = String(row["project_bucket"] ?? "");
      if (!bucket) return "—";
      return (
        <ViewLink view="tools" filterPatch={{ project_bucket: bucket }}>
          <span className="bucket-key">{bucket}</span>
        </ViewLink>
      );
    },
  },
  {
    key: "bucket_class",
    label: "Class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  {
    key: "trend_state",
    label: "Trend",
    render: (row) => <TrendBadge state={row["trend_state"]} />,
  },
  {
    key: "recent_failure_rate",
    label: "Recent failure",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["recent_failure_rate"])}
        n={
          maybe(row["recent_explicit_outcome_calls"]) ??
          num(row["recent_tool_calls"] ?? row["recent_tasks"])
        }
      />
    ),
  },
  {
    key: "prior_failure_rate",
    label: "Prior baseline",
    numeric: true,
    render: (row) => fmtPct(maybe(row["prior_failure_rate"])),
  },
  {
    key: "rate_ratio",
    label: "Ratio",
    numeric: true,
    render: (row) => fmtRatio(maybe(row["rate_ratio"])),
  },
  {
    key: "recent_verify_rate",
    label: "Verify rate",
    numeric: true,
    render: (row) => fmtPct(maybe(row["recent_verify_rate"])),
  },
  {
    key: "recent_correction_rate",
    label: "Correction rate",
    numeric: true,
    render: (row) => fmtPct(maybe(row["recent_correction_rate"])),
  },
  {
    key: "total_tokens",
    label: "Tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "recent_tokens_per_task",
    label: "Tokens / task",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["recent_tokens_per_task"])),
  },
  { key: "active_days", label: "Days", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
];

const TIER_COLUMNS: Column[] = [
  {
    key: "bucket_class",
    label: "Bucket class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "buckets", label: "Buckets", numeric: true },
  { key: "active_days", label: "Days", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "failure_rate",
    label: "Failure rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["failure_rate"])}
        n={maybe(row["explicit_outcome_calls"]) ?? num(row["tool_calls"])}
      />
    ),
  },
  {
    key: "verify_rate",
    label: "Verify rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["verify_rate"])}
        n={num(row["edited_source_tasks"])}
      />
    ),
  },
  {
    key: "correction_rate",
    label: "Correction rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["correction_rate"])}
        n={num(row["corrected_next_den"])}
      />
    ),
  },
  {
    key: "total_tokens",
    label: "Tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "tokens_per_task",
    label: "Tokens / task",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["tokens_per_task"])),
  },
];

const DAILY_TABLE_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "total_tokens",
    label: "Total tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "subagent_tokens",
    label: "Subagent tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["subagent_tokens"])),
  },
  {
    key: "failure_rate",
    label: "Failure %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["failure_rate"])),
  },
  {
    key: "verify_rate",
    label: "Verify %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["verify_rate"])),
  },
];

export default function Overview({ data }: { data: Record<string, Row[]> }) {
  const { minRateN, filters } = useView();
  const themeHealth = data["theme_health"] ?? [];
  const trends = data["trends"] ?? [];
  const daily = data["daily"] ?? [];
  const tiers = data["tier_summary"] ?? [];

  const eligibleBuckets = trends
    .filter(
      (row) => toTrendState(row["trend_state"]) !== "insufficient_history",
    )
    .toSorted((a, b) => {
      const stateDiff =
        BUCKET_PRIORITY_ORDER[toTrendState(a["trend_state"])] -
        BUCKET_PRIORITY_ORDER[toTrendState(b["trend_state"])];
      if (stateDiff !== 0) return stateDiff;
      return (
        (maybe(b["recent_failure_rate"]) ?? -1) -
        (maybe(a["recent_failure_rate"]) ?? -1)
      );
    });
  const insufficientBuckets = trends.filter(
    (row) => toTrendState(row["trend_state"]) === "insufficient_history",
  );
  const attentionBuckets = eligibleBuckets.filter((row) => {
    const state = toTrendState(row["trend_state"]);
    return state === "worsening_emerging" || state === "episodic_spike";
  });

  const dailyRates = daily.map((row) => ({
    ...row,
    failure_rate_n:
      maybe(row["explicit_outcome_calls"]) ?? num(row["tool_calls"]),
    verify_rate_n: num(row["edited_source_tasks"]),
    correction_rate_n: num(row["corrected_next_den"]),
  }));

  const themeScale = niceRateMax(
    themeHealth.flatMap((row) => [
      num(row["recent_rate"]),
      num(row["prior_rate"]),
    ]),
    25,
  );
  const bucketScale = niceRateMax(
    eligibleBuckets.flatMap((row) => [
      num(row["recent_failure_rate"]),
      num(row["prior_failure_rate"]),
    ]),
    5,
  );

  const verdict = verdictFromData(data);
  const comparator = comparatorWindowLabels(verdict, filters.window_mode);

  const themeKeyItems = [
    ...presentTrendStates(themeHealth).map((state) => ({
      glyph: TREND_STATE_MARKS[state],
      swatch: TREND_STATE_COLOR[state],
      label: OVERVIEW_KEY_LABELS[state],
      state,
    })),
    { swatch: CHART_SERIES[0], label: comparator.barFillLegend },
    {
      glyph: "|",
      swatch: "var(--color-text-2)",
      label: comparator.tickLegend,
    },
    { swatch: "var(--color-raised)", label: `Track: 0..${themeScale}% scale` },
  ];

  const bucketKeyItems = [
    ...presentTrendStates(eligibleBuckets).map((state) => ({
      glyph: TREND_STATE_MARKS[state],
      swatch: TREND_STATE_COLOR[state],
      label: OVERVIEW_KEY_LABELS[state],
      state,
    })),
    { swatch: CHART_SERIES[0], label: comparator.barFillLegend },
    {
      glyph: "|",
      swatch: "var(--color-text-2)",
      label: comparator.tickLegend,
    },
    { swatch: "var(--color-raised)", label: `Track: 0..${bucketScale}% scale` },
  ];

  return (
    <>
      <VerdictBanner
        verdict={verdict}
        dataQ="Q1 Q2"
        infoExtra={
          <p>
            Combines diagnostic theme trends and classified project buckets (at
            least 20 tasks and 14 active days across both comparison windows).
            Smaller buckets appear in the folded insufficient-history list
            below.
          </p>
        }
      />
      <HeadContext
        dataQ="Q1 Q2 Q3"
        rows={[
          {
            label: "Selected range (charts)",
            value: formatUtcRange(filters),
          },
          {
            label: "Trend comparison (map & buckets)",
            value: comparatorLabel(filters, comparator),
          },
        ]}
      />

      <Section zone="map" dataQ="Q1" hideContributors>
        <Panel
          title="Diagnostic theme health"
          source="theme_health"
          subtitle="Lower rate is better · open any metric for theme diagnostics or expand ▸ for recent/prior counts"
          signals={["overview.theme_trends"]}
          span={12}
          zone="map"
          dataQ="Q1"
          hideContributors
          infoExtra={
            <>
              <div>
                Compares {comparator.comparison.toLowerCase()} baseline.
                Classification requires at least 20 tasks, 14 active days across
                the combined window, and a minimum effect-size shift; smaller
                shifts remain Steady (Persistent flat).
              </div>
              <div>
                <strong>Abandoned red verify</strong>: tasks ending with a
                failing verification check. <strong>Cache cliff</strong>: tasks
                with a sharp prompt-cache drop. <strong>Gate bypass</strong>:
                verification-skipping flags (such as --no-verify).
              </div>
            </>
          }
        >
          <KeyStrip items={themeKeyItems} />
          <TrackedBarList
            labelHeader="Metric (Theme)"
            barHeaders={[`Recent rate vs. prior (0..${themeScale}%)`]}
            columnHeaders={["Recent denominator"]}
            rows={buildThemeRows(themeHealth, themeScale, comparator)}
            empty="No theme health rollup rows in the selected scope."
          />
        </Panel>
      </Section>

      <Section
        title="Project bucket priorities and attention"
        zone="summary"
        dataQ="Q1 Q2"
        hideContributors
      >
        <Panel
          title="Project bucket priorities"
          source="trends"
          subtitle="Recent tool-failure rate (lower is better); ranked by state (worsening first), then failure rate — click a bucket to open Tools"
          signals={["overview.theme_trends"]}
          span={6}
          zone="summary"
          dataQ="Q2"
          hideContributors
          infoExtra={
            <>
              Buckets require at least 20 tasks and 14 active days across both
              comparison windows to be classified. Buckets below threshold are
              grouped in the folded insufficient-history list.
            </>
          }
        >
          <KeyStrip items={bucketKeyItems} />
          <TrackedBarList
            labelHeader="Bucket"
            barHeaders={[`Rate vs. prior (0..${bucketScale}%)`]}
            columnHeaders={["Tasks", "Days"]}
            rows={buildBucketRows(eligibleBuckets, bucketScale, comparator)}
            empty="No project buckets with sufficient history in scope."
          />
          <p className="scope">
            Tasks span both windows; Days counts active days across both
            windows.
          </p>
          {insufficientBuckets.length > 0 && (
            <FoldSection
              summary="Insufficient history buckets (<20 tasks or <14 active days)"
              count={insufficientBuckets.length}
              defaultOpen={false}
              dataQ="Q2"
            >
              <DataTable
                columns={INSUFFICIENT_COLUMNS}
                rows={insufficientBuckets}
                label="Insufficient history project buckets"
              />
            </FoldSection>
          )}
        </Panel>

        <Panel
          title="Attention queue and CLI theme"
          source="trends"
          subtitle="Worsening or spiking buckets plus CLI-only diagnostics"
          signals={["overview.theme_trends"]}
          span={6}
          zone="next"
          dataQ="Q1 Q2"
          hideContributors
        >
          <dl className="head-context">
            <div className="head-context-row">
              <dt>Worsening / spiking</dt>
              <dd>
                {attentionBuckets.length === 0 ? (
                  "None among classified buckets in scope"
                ) : (
                  <ul className="chip-details">
                    {attentionBuckets.map((row) => {
                      const bucket = String(row["project_bucket"] ?? "");
                      return (
                        <li key={bucket}>
                          <TrendBadge state={row["trend_state"]} />{" "}
                          <ViewLink
                            view="tools"
                            filterPatch={{ project_bucket: bucket }}
                          >
                            <span className="bucket-key">{bucket}</span>
                          </ViewLink>{" "}
                          ({fmtPct(maybe(row["recent_failure_rate"]))} vs.{" "}
                          {fmtPct(maybe(row["prior_failure_rate"]))} prior)
                        </li>
                      );
                    })}
                  </ul>
                )}
              </dd>
            </div>
            <div className="head-context-row">
              <dt>Codebase Quality</dt>
              <dd>
                TH-08 runs as a CLI diagnostic (deep repo scan outside
                telemetry):
                <ul className="chip-details">
                  <li>
                    <code>agent-introspection diagnose extract</code> — refresh
                    findings
                  </li>
                  <li>
                    <code>
                      agent-introspection diagnose themes --theme TH-08
                    </code>{" "}
                    — theme report
                  </li>
                </ul>
              </dd>
            </div>
          </dl>
        </Panel>
      </Section>

      <Section title="Daily quality and activity" zone="trend-l2" dataQ="Q3">
        <Panel
          title="Daily quality rates"
          source="daily"
          subtitle="Tool failure, verification, and next-prompt correction rates (UTC days)"
          signals={["overview.theme_trends"]}
          span={12}
          zone="trend-l2"
          dataQ="Q3"
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[0],
                label: "Tool failure (tool calls, lower is better)",
              },
              {
                swatch: CHART_SERIES[1],
                label: "Verified after edit (edited tasks, higher is better)",
              },
              {
                swatch: CHART_SERIES[2],
                label: "Corrected next (labelled prompts, lower is better)",
              },
              {
                swatch: CHART_SERIES[0],
                hollow: true,
                label: `Hollow point: low daily volume (< ${minRateN} tasks)`,
              },
              {
                swatch: "var(--color-axis)",
                dashed: true,
                label: "Dashed bridge: spans days with no observation",
              },
            ]}
          />
          <DailyChart
            rows={dailyRates}
            series={DAILY_RISK_SERIES}
            seriesKind="rate"
            height={170}
            max={100}
            markers={{ minN: minRateN }}
            format={fmtRateAxis}
          />
          <DailyChart
            rows={dailyRates}
            series={DAILY_VERIFY_SERIES}
            seriesKind="rate"
            height={160}
            max={100}
            fixed
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 0)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_RATE_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>

        <Panel
          title="Daily tasks and tokens"
          source="daily"
          subtitle="Completed root tasks and total tokens (input + output) per calendar day (UTC days); empty slots mark idle days"
          signals={["overview.theme_trends"]}
          span={12}
          zone="trend-l2"
          dataQ="Q3"
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[0],
                label: "Daily tasks (completed root tasks)",
              },
              {
                swatch: CHART_SERIES[2],
                label: "Daily tokens (input + output)",
              },
              {
                swatch: "var(--color-raised)",
                label: "Empty slot: idle UTC day with no completed tasks",
              },
            ]}
          />
          <DailyChart
            rows={daily}
            series={DAILY_TASK_SERIES}
            seriesKind="volume"
            height={170}
            format={fmtCount}
          />
          <DailyChart
            rows={daily}
            series={DAILY_TOKEN_SERIES}
            seriesKind="volume"
            height={150}
            format={fmtTokens}
          />
          <TableView columns={DAILY_TABLE_COLUMNS} rows={daily} />
        </Panel>

        <div style={{ gridColumn: "1 / -1" }} data-zone="trend-l2" data-q="Q3">
          <FoldSection
            summary="Project bucket lookup"
            count={trends.length}
            defaultOpen={false}
            dataQ="Q3"
          >
            <DataTable
              columns={TREND_LOOKUP_COLUMNS}
              rows={trends}
              label="Project bucket lookup"
              empty="No project bucket trends in the selected scope."
            />
          </FoldSection>
          <FoldSection
            summary="Summary by bucket class"
            count={tiers.length}
            defaultOpen={false}
            dataQ="Q3"
          >
            <DataTable
              columns={TIER_COLUMNS}
              rows={tiers}
              label="Summary by bucket class"
              empty="No bucket-class rollup rows in the selected range."
            />
          </FoldSection>
        </div>
      </Section>
    </>
  );
}
