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
} from "../components";
import {
  bucketClassLabel,
  CHART_SERIES,
  fmtCount,
  fmtPct,
  fmtRatio,
  fmtUsd,
  formatUtcRange,
  maybe,
  num,
  orDash,
  plural,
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

const DAILY_RATE_SERIES = [
  { key: "failure_rate", label: "Tool failure", color: CHART_SERIES[0] },
  { key: "verify_rate", label: "Verified after edit", color: CHART_SERIES[1] },
  { key: "correction_rate", label: "Corrected next", color: CHART_SERIES[2] },
];

const DAILY_TASK_SERIES = [
  { key: "tasks", label: "Daily tasks", color: CHART_SERIES[0] },
];

const DAILY_SPEND_SERIES = [
  { key: "cost_usd", label: "Daily spend", color: CHART_SERIES[2] },
];

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function comparatorLabel(filters: Filters): string {
  if (filters.window_mode === "active") {
    return "Trailing 14 active days vs. prior 42 active days";
  }
  const endMs = Date.parse(filters.end);
  if (!Number.isFinite(endMs)) return "Trailing 14d vs. prior 42d";
  const refMs = Math.floor((endMs - 1000) / DAY_MS) * DAY_MS;
  const recentStart = isoDay(refMs - 13 * DAY_MS);
  const recentEnd = isoDay(refMs).slice(5);
  const priorStart = isoDay(refMs - 55 * DAY_MS);
  const priorEnd = isoDay(refMs - 14 * DAY_MS).slice(5);
  return `Trailing 14d (${recentStart}..${recentEnd}) vs. prior 42d (${priorStart}..${priorEnd})`;
}

function presentTrendStates(rows: Row[]): TrendState[] {
  const seen = new Set(rows.map((row) => toTrendState(row["trend_state"])));
  return TREND_KEY_ORDER.filter((state) => seen.has(state));
}

type ThemeCounts = {
  worsening: number;
  episodic: number;
  improving: number;
  steady: number;
  insufficient: number;
};

type ThemeTone =
  | "worsening"
  | "episodic"
  | "improving"
  | "flat"
  | "insufficient";

type ThemeSummary = ThemeCounts & {
  tone: ThemeTone;
  mark: string;
  headline: string;
  metrics: number;
};

const THEME_STATE_BUCKET: Record<TrendState, keyof ThemeCounts> = {
  worsening_emerging: "worsening",
  episodic_spike: "episodic",
  improving_resolved: "improving",
  improving_partial: "improving",
  persistent_flat: "steady",
  insufficient_history: "insufficient",
};

const THEME_TONE_MARKS: Record<ThemeTone, string> = {
  worsening: "▼",
  episodic: "▲",
  improving: "↑",
  flat: "=",
  insufficient: "○",
};

const THEME_TONE_CLASS: Record<ThemeTone, string> = {
  worsening: "verdict-worsening",
  episodic: "verdict-episodic",
  improving: "verdict-improving verdict-improving_resolved",
  flat: "verdict-flat verdict-persistent_flat",
  insufficient: "verdict-insufficient",
};

function pickThemeTone(counts: ThemeCounts): ThemeTone {
  if (counts.worsening > 0) return "worsening";
  if (counts.episodic > 0) return "episodic";
  if (counts.improving > 0) return "improving";
  if (counts.steady > 0) return "flat";
  return "insufficient";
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

function summarizeThemeHealth(rows: Row[]): ThemeSummary {
  const counts: ThemeCounts = {
    worsening: 0,
    episodic: 0,
    improving: 0,
    steady: 0,
    insufficient: 0,
  };
  const themes = new Set<string>();
  for (const row of rows) {
    themes.add(String(row["theme_id"] ?? row["theme_label"] ?? ""));
    counts[THEME_STATE_BUCKET[toTrendState(row["trend_state"])]] += 1;
  }
  const tone = pickThemeTone(counts);
  const suffix =
    counts.insufficient > 0 ? `, ${counts.insufficient} low history` : "";
  const headline = `${plural(themes.size, "theme")}, ${plural(rows.length, "metric")} (14d vs. 42d): ${counts.worsening} worsening, ${counts.episodic} spiking, ${counts.improving} improving, ${counts.steady} steady${suffix}.`;
  return {
    tone,
    mark: THEME_TONE_MARKS[tone],
    headline,
    metrics: rows.length,
    ...counts,
  };
}

function ThemeHealthBanner({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return null;
  const summary = summarizeThemeHealth(rows);
  return (
    <div
      className={`verdict-banner theme-health-banner ${THEME_TONE_CLASS[summary.tone]}`}
      data-zone="head"
      data-q="Q1"
      data-state={summary.tone}
      role="status"
    >
      <div className="verdict-main">
        <span className="verdict-badge" data-state={summary.tone}>
          <b aria-hidden="true">{summary.mark}</b>
          Theme health
        </span>
        <p className="verdict-headline">{summary.headline}</p>
      </div>
    </div>
  );
}

function labelBucketVerdict(verdict: Row | undefined): Row | undefined {
  if (!verdict) return undefined;
  const headline = String(verdict["headline"] ?? "").trim();
  if (!headline) return verdict;
  if (headline.startsWith("Project bucket verdict:")) return verdict;
  return {
    ...verdict,
    headline: `Project bucket verdict: ${headline}`,
  };
}

function formatDenValue(value: number | null, unit: string): string {
  if (value === null) return "—";
  if (unit === "USD") return `${fmtUsd(value)} USD`;
  return `${fmtCount(value)} ${unit}`;
}

function formatThemeFraction(
  numerator: number | null,
  denominator: number | null,
  unit: string,
): string {
  if (numerator === null || denominator === null) return "—";
  if (unit === "USD") {
    return `${fmtUsd(numerator)} / ${fmtUsd(denominator)} USD`;
  }
  return `${fmtCount(numerator)} / ${fmtCount(denominator)} ${unit}`;
}

function buildThemeRows(rows: Row[]): TrackedBarRow[] {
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
          max: 25,
          color: CHART_SERIES[0],
          tick: priorRate,
          label: fmtPct(recentRate),
          title: `Recent 14d: ${fmtPct(recentRate)} (${formatThemeFraction(recentNum, recentDen, unit)}) · Prior 42d: ${fmtPct(priorRate)}`,
        },
      ],
      columns: [formatDenValue(recentDen, unit)],
      detail: [
        {
          label: "Theme",
          value: themeId ? `${themeId} · ${themeLabel}` : themeLabel,
        },
        {
          label: "Recent 14d",
          value: `${fmtPct(recentRate)} (${formatThemeFraction(recentNum, recentDen, unit)})`,
        },
        {
          label: "Prior 42d",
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

function buildBucketRows(rows: Row[]): TrackedBarRow[] {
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
          max: 5,
          color: CHART_SERIES[0],
          tick: priorRate,
          label: fmtPct(recentRate),
          title: `Recent tool failure: ${fmtPct(recentRate)} · Prior 42d: ${fmtPct(priorRate)}`,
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
          label: "Recent $/task",
          value: fmtUsd(maybe(row["recent_cost_per_task"])),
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
        n={num(row["recent_tasks"])}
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
    key: "recent_cost_per_task",
    label: "Recent $/task",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["recent_cost_per_task"])),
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
      <RateValue pct={maybe(row["failure_rate"])} n={num(row["tool_calls"])} />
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
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
];

const DAILY_TABLE_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "subagent_cost_usd",
    label: "Subagent spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["subagent_cost_usd"])),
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
    failure_rate_n: num(row["tool_calls"]),
    verify_rate_n: num(row["edited_source_tasks"]),
    correction_rate_n: num(row["corrected_next_den"]),
  }));

  const themeKeyItems = [
    ...presentTrendStates(themeHealth).map((state) => ({
      glyph: TREND_STATE_MARKS[state],
      swatch: TREND_STATE_COLOR[state],
      label: OVERVIEW_KEY_LABELS[state],
      state,
    })),
    { swatch: CHART_SERIES[0], label: "Bar fill: recent 14d rate" },
    {
      glyph: "|",
      swatch: "var(--color-text-2)",
      label: "Tick: prior 42d rate",
    },
    { swatch: "var(--color-raised)", label: "Track: 0..25% scale" },
  ];

  const bucketKeyItems = [
    ...presentTrendStates(eligibleBuckets).map((state) => ({
      glyph: TREND_STATE_MARKS[state],
      swatch: TREND_STATE_COLOR[state],
      label: OVERVIEW_KEY_LABELS[state],
      state,
    })),
    { swatch: CHART_SERIES[0], label: "Bar fill: recent 14d rate" },
    {
      glyph: "|",
      swatch: "var(--color-text-2)",
      label: "Tick: prior 42d rate",
    },
    { swatch: "var(--color-raised)", label: "Track: 0..5% scale" },
  ];

  const bucketVerdict = labelBucketVerdict(verdictFromData(data));

  return (
    <>
      <ThemeHealthBanner rows={themeHealth} />
      <VerdictBanner
        verdict={bucketVerdict}
        dataQ="Q2"
        infoExtra={
          <p>
            Applies to project buckets that meet the classification floor (at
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
            value: comparatorLabel(filters),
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
                Compares trailing 14d against the prior 42d baseline.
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
            barHeaders={["Recent rate vs. prior (0..25%)"]}
            columnHeaders={["Recent denominator"]}
            rows={buildThemeRows(themeHealth)}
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
            barHeaders={["Rate vs. prior (0..5%)"]}
            columnHeaders={["Tasks", "Days"]}
            rows={buildBucketRows(eligibleBuckets)}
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
            series={DAILY_RATE_SERIES}
            seriesKind="rate"
            height={220}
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
          title="Daily tasks and spend"
          source="daily"
          subtitle="Completed root tasks and USD spend per calendar day (UTC days); empty slots mark idle days"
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
              { swatch: CHART_SERIES[2], label: "Daily spend (USD)" },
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
            series={DAILY_SPEND_SERIES}
            seriesKind="volume"
            height={150}
            format={fmtUsd}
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
