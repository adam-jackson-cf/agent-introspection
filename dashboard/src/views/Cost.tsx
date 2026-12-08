import {
  DailyChart,
  DataTable,
  idleBridges,
  TableView,
  TrackedBarList,
  type Column,
  type Series,
  type TrackedBarRow,
} from "../charts";
import { toTrendState, type Filters, type Row } from "../contracts";
import {
  FoldSection,
  HarnessName,
  HeadContext,
  KeyStrip,
  Kpi,
  Panel,
  rateSeriesColumns,
  Section,
  SessionLink,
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
  fmtSeconds,
  fmtUsd,
  formatUtcRange,
  maybe,
  num,
  orDash,
  plural,
  serviceTierLabel,
  shortTime,
} from "../format";

const DAY_MS = 86_400_000;

function formatTaskScope(
  tasks: number,
  cleanTasks: number,
  filters: Filters,
): string {
  const scope = filters.project_bucket
    ? `in ${filters.project_bucket}`
    : filters.bucket_class
      ? `in ${bucketClassLabel(filters.bucket_class)}`
      : "across all classes";
  if (cleanTasks > 0 && cleanTasks === tasks) {
    return `${plural(tasks, "root task")} ${scope} (all clean interactive)`;
  }
  if (cleanTasks > 0) {
    return `${plural(tasks, "root task")} ${scope} · ${plural(cleanTasks, "clean interactive task")}`;
  }
  return `${plural(tasks, "root task")} ${scope}`;
}

function fmtDeltaPp(
  recent: number | null,
  prior: number | null,
  base?: number,
): string {
  if (recent === null || prior === null) return "Insufficient history";
  const delta = recent - prior;
  const sign = delta > 0 ? "+" : "";
  const baseText =
    base !== undefined && base > 0 ? ` · ${plural(base, "task")}` : "";
  return `${sign}${delta.toFixed(1)} pp${baseText}`;
}

function hasRateIdleGaps(rows: Row[], series: readonly Series[]): boolean {
  if (rows.length < 2) return false;
  const dayNums = rows
    .map((row) => Date.parse(`${String(row["day"] ?? "")}T00:00:00Z`))
    .filter((ms) => Number.isFinite(ms))
    .toSorted((a, b) => a - b);
  for (let i = 1; i < dayNums.length; i += 1) {
    if (dayNums[i]! - dayNums[i - 1]! > DAY_MS) return true;
  }
  return series.some((entry) => {
    const pts = rows.map((row, idx) => [idx, maybe(row[entry.key])] as const);
    return idleBridges(pts).length > 0;
  });
}

function niceSpendMax(value: number): number {
  if (value <= 0) return 100;
  if (value <= 1000) {
    const step = [10, 25, 50, 100, 250, 500, 1000].find(
      (candidate) => candidate >= value,
    );
    return step ?? 1000;
  }
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((candidate) => candidate * power >= value)!;
  return step * power;
}

const fmtUsdWhole = (amount: number): string =>
  `$${Math.round(amount).toLocaleString("en")}`;

const DAILY_SPEND_SERIES: Series[] = [
  { key: "root_cost_usd", label: "Root spend", color: CHART_SERIES[0] },
  { key: "subagent_cost_usd", label: "Subagent spend", color: CHART_SERIES[1] },
];

const DAILY_SPEND_KEY = [
  { swatch: CHART_SERIES[0], label: "Root spend (calendar bars)" },
  {
    swatch: CHART_SERIES[1],
    label: "Subagent spend (stacked; empty gap on idle days)",
  },
] as const;

const DAILY_SHARE_SERIES: Series[] = [
  {
    key: "subagent_share_rate",
    label: "Subagent share",
    color: CHART_SERIES[1],
  },
  {
    key: "errored_spend_share",
    label: "Errored spend share",
    color: CHART_SERIES[2],
  },
];

const dailyShareKey = (minRateN: number, hasIdleGaps: boolean) => [
  { swatch: CHART_SERIES[1], label: "Subagent share of daily spend" },
  {
    swatch: CHART_SERIES[2],
    label: "Errored spend share (lower is better)",
  },
  {
    swatch: CHART_SERIES[1],
    hollow: true,
    label: `Hollow point: low daily volume (< ${minRateN} tasks)`,
  },
  ...(hasIdleGaps
    ? [
        {
          swatch: "var(--color-axis)",
          dashed: true,
          label: "Idle bridge (spans idle days with no observation)",
        },
      ]
    : []),
];

const DAILY_TABLE_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "root_cost_usd",
    label: "Root spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["root_cost_usd"])),
  },
  {
    key: "subagent_cost_usd",
    label: "Subagent spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["subagent_cost_usd"])),
  },
  {
    key: "errored_cost_usd",
    label: "Errored spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["errored_cost_usd"])),
  },
  {
    key: "cost_usd",
    label: "Total spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "cost_per_task",
    label: "Spend per task",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_per_task"])),
  },
];

const BY_BUCKET_COLUMNS: Column[] = [
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => {
      const bucket = String(row["project_bucket"] ?? "");
      if (!bucket) return "—";
      return (
        <ViewLink view="cost" filterPatch={{ project_bucket: bucket }}>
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
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share of spend",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "subagent_share_rate",
    label: "Subagent spend share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_share_rate"])),
  },
  {
    key: "errored_cost_usd",
    label: "Errored spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["errored_cost_usd"])),
  },
  {
    key: "cost_per_clean_task",
    label: "Per clean task",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_per_clean_task"])),
  },
];

const BY_CLASS_COLUMNS: Column[] = [
  {
    key: "bucket_class",
    label: "Bucket class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  {
    key: "buckets",
    label: "Buckets",
    numeric: true,
    render: (row) => fmtCount(num(row["buckets"])),
  },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share of spend",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "subagent_share_rate",
    label: "Subagent spend share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_share_rate"])),
  },
  {
    key: "errored_cost_usd",
    label: "Errored spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["errored_cost_usd"])),
  },
];

const BY_TIER_TTL_COLUMNS: Column[] = [
  {
    key: "service_tier",
    label: "Service tier",
    render: (row) => serviceTierLabel(row["service_tier"]),
  },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share of spend",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "input_tokens",
    label: "Input tokens",
    numeric: true,
    render: (row) => fmtCount(maybe(row["input_tokens"])),
  },
  {
    key: "cache_hit_rate",
    label: "Cache hit",
    numeric: true,
    render: (row) => fmtPct(maybe(row["cache_hit_rate"])),
  },
  {
    key: "cache_creation_5m_tokens",
    label: "5m tokens",
    numeric: true,
    render: (row) => {
      const value = maybe(row["cache_creation_5m_tokens"]);
      return value === null ? "" : fmtCount(value);
    },
  },
  {
    key: "cache_creation_1h_tokens",
    label: "1h tokens",
    numeric: true,
    render: (row) => {
      const value = maybe(row["cache_creation_1h_tokens"]);
      return value === null ? "" : fmtCount(value);
    },
  },
];

const TAIL_SESSION_COLUMNS: Column[] = [
  {
    key: "session_id",
    label: "Session",
    render: (row) => (
      <SessionLink
        harness={row["harness"]}
        session={row["session_id"]}
        showCopy
      />
    ),
  },
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => (
      <span className="bucket-key">{orDash(row["project_bucket"])}</span>
    ),
  },
  {
    key: "bucket_class",
    label: "Class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "duration_seconds",
    label: "Duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["duration_seconds"])),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "subagent_share_rate",
    label: "Subagent spend share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_share_rate"])),
  },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => shortTime(row["started"]),
  },
];

function formatTailThresholds(tail: Row): {
  thresholdText: string;
  costLabel: string;
  durationLabel: string;
} {
  const cost = maybe(tail["cost_threshold_usd"]);
  const duration = maybe(tail["duration_threshold_seconds"]);
  const costLabel =
    cost === null
      ? "cost threshold"
      : Number.isInteger(cost)
        ? `$${cost}`
        : fmtUsd(cost);
  const durationLabel =
    duration === null
      ? "duration threshold"
      : duration % 60 === 0
        ? `${duration / 60} min`
        : fmtSeconds(duration);
  return {
    costLabel,
    durationLabel,
    thresholdText: `At least ${costLabel} spend or ${durationLabel} duration`,
  };
}

function CostDeltas({ kpi, trend }: { kpi: Row; trend: Row }) {
  const erroredTrendState = toTrendState(trend["trend_state"]);
  const erroredRecentRate = maybe(trend["recent_rate"]);
  const erroredPriorRate = maybe(trend["prior_rate"]);

  const costUsd = maybe(kpi["cost_usd"]);
  const subagentShare = maybe(kpi["subagent_share_rate"]);
  const subagentUsd = maybe(kpi["subagent_cost_usd"]);
  const perClean = maybe(kpi["cost_per_clean_interactive_task"]);
  const perVerified = maybe(kpi["cost_per_verified_source_edit"]);
  const cleanTasks = num(kpi["clean_interactive_tasks"]);
  const verifiedTasks = num(kpi["verified_tasks"]);

  return (
    <Section title="Spend summary" zone="deltas" dataQ="Q22" strip columns={5}>
      <Kpi
        title="Trend gate: Errored spend share"
        source={["trend", "kpi"]}
        dataQ="Q22"
        trendState={erroredTrendState}
        value={fmtPct(erroredRecentRate)}
        detail={fmtDeltaPp(
          erroredRecentRate,
          erroredPriorRate,
          num(trend["recent_tasks"]),
        )}
        signals={["cost.errored_spend"]}
        span={1}
        infoExtra={
          <div>
            <strong>Trailing 14d vs. prior 42d gate</strong>
            <p>
              Recent: {fmtPct(erroredRecentRate)} · Prior:{" "}
              {fmtPct(erroredPriorRate)}.
            </p>
            <p>
              Selected range: {fmtPct(maybe(kpi["errored_spend_share"]))} (
              {fmtUsd(maybe(kpi["errored_cost_usd"]))} of {fmtUsd(costUsd)}{" "}
              USD).
            </p>
          </div>
        }
      />
      <Kpi
        title="Total spend"
        source="kpi"
        dataQ="Q22"
        value={costUsd !== null ? fmtUsd(costUsd) : "—"}
        detail={`USD · ${plural(num(kpi["active_days"]), "active day")}`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <div>
            <strong>Trace and judge spend</strong>
            <p>
              Root spend: {fmtUsd(maybe(kpi["root_cost_usd"]))} USD · Subagent
              spend: {fmtUsd(subagentUsd)} USD.
            </p>
            <p>
              Sidecar judges: {fmtUsd(maybe(kpi["sidecar_judge_cost_usd"]))} USD
              ({fmtCount(num(kpi["sidecar_judge_calls"]))} judge calls in
              selected range).
            </p>
          </div>
        }
      />
      <Kpi
        title="Subagent share"
        source="kpi"
        dataQ="Q22"
        value={fmtPct(subagentShare)}
        detail={`${fmtUsd(subagentUsd)} of total spend`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <p>
            {fmtPct(subagentShare)} of total spend ({fmtUsd(subagentUsd)}{" "}
            subagent vs. {fmtUsd(maybe(kpi["root_cost_usd"]))} root).
          </p>
        }
      />
      <Kpi
        title="Per clean interactive task"
        source="kpi"
        dataQ="Q22"
        value={perClean !== null ? fmtUsd(perClean) : "—"}
        detail={`across ${plural(cleanTasks, "clean interactive task")}`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <p>
            Average spend across {fmtCount(cleanTasks)} clean interactive tasks
            in the selected range.
          </p>
        }
      />
      <Kpi
        title="Per verified edit"
        source="kpi"
        dataQ="Q22"
        value={perVerified !== null ? fmtUsd(perVerified) : "—"}
        detail={`across ${plural(verifiedTasks, "verified edit")}`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <div>
            <strong>Verified source-edit spend</strong>
            <p>
              {fmtUsd(maybe(kpi["verified_edit_cost_usd"]))} USD across{" "}
              {fmtCount(verifiedTasks)} verified source edits in the selected
              range.
            </p>
          </div>
        }
      />
    </Section>
  );
}

const rowsOf = (data: Record<string, Row[]>, key: string): Row[] =>
  data[key] ?? [];
const firstRow = (data: Record<string, Row[]>, key: string): Row =>
  rowsOf(data, key)[0] ?? {};

function normalizeTierRows(byTierRaw: Row[]): Row[] {
  return byTierRaw.map((row) => {
    const writes5m = num(row["cache_creation_5m_tokens"]);
    const writes1h = num(row["cache_creation_1h_tokens"]);
    const ttlUnreported = writes5m === 0 && writes1h === 0;
    return {
      ...row,
      cache_creation_5m_tokens: ttlUnreported ? null : writes5m,
      cache_creation_1h_tokens: ttlUnreported ? null : writes1h,
    };
  });
}

function buildBucketBarRows(
  byBucket: Row[],
  spendScale: number,
): TrackedBarRow[] {
  return byBucket.slice(0, 12).map((row, i) => {
    const bucket = String(row["project_bucket"] ?? "");
    const cost = maybe(row["cost_usd"]);
    const share = maybe(row["share_of_total_rate"]);
    return {
      key: `${bucket}-${i}`,
      ariaLabel: bucket || "Bucket",
      label: bucket ? (
        <ViewLink view="cost" filterPatch={{ project_bucket: bucket }}>
          <span className="bucket-key">{bucket}</span>
        </ViewLink>
      ) : (
        "—"
      ),
      bars: [
        {
          value: cost,
          max: spendScale,
          color: CHART_SERIES[0],
          label: fmtUsd(cost),
          title: `${bucket || "Bucket"}: ${fmtUsd(cost)} USD (${fmtPct(share)} of spend)`,
        },
      ],
      columns: [
        fmtPct(maybe(row["subagent_share_rate"])),
        fmtUsd(maybe(row["cost_per_clean_task"])),
        fmtCount(num(row["clean_interactive_tasks"] ?? row["tasks"])),
      ],
      detail: [
        { label: "Spend", value: `${fmtUsd(cost)} USD` },
        { label: "Share of total", value: fmtPct(share) },
        {
          label: "Subagent spend",
          value: `${fmtUsd(maybe(row["subagent_cost_usd"]))} USD`,
        },
        {
          label: "Errored spend",
          value: `${fmtUsd(maybe(row["errored_cost_usd"]))} USD`,
        },
        { label: "Class", value: bucketClassLabel(row["bucket_class"]) },
        { label: "Tasks", value: fmtCount(num(row["tasks"])) },
      ],
    };
  });
}

function buildClassBarRows(
  byClass: Row[],
  spendScale: number,
): TrackedBarRow[] {
  return byClass.map((row, i) => {
    const label = bucketClassLabel(row["bucket_class"]);
    const cost = maybe(row["cost_usd"]);
    const share = maybe(row["share_of_total_rate"]);
    const rowTasks = num(row["tasks"]);
    const costPerTask =
      maybe(row["cost_per_task"]) ??
      (cost !== null && rowTasks > 0 ? cost / rowTasks : null);
    return {
      key: `${String(row["bucket_class"] ?? "")}-${i}`,
      label,
      bars: [
        {
          value: cost,
          max: spendScale,
          color: CHART_SERIES[0],
          label: fmtUsd(cost),
          title: `${label}: ${fmtUsd(cost)} USD (${fmtPct(share)} of spend)`,
        },
      ],
      columns: [
        fmtPct(maybe(row["subagent_share_rate"])),
        fmtUsd(costPerTask),
        fmtCount(rowTasks),
      ],
      detail: [
        { label: "Spend", value: `${fmtUsd(cost)} USD` },
        { label: "Share of total", value: fmtPct(share) },
        { label: "Buckets", value: fmtCount(num(row["buckets"])) },
        {
          label: "Subagent spend",
          value: `${fmtUsd(maybe(row["subagent_cost_usd"]))} USD`,
        },
        {
          label: "Errored spend",
          value: `${fmtUsd(maybe(row["errored_cost_usd"]))} USD`,
        },
      ],
    };
  });
}

function buildTierBarRows(byTier: Row[], spendScale: number): TrackedBarRow[] {
  return byTier.map((row, i) => {
    const label = serviceTierLabel(row["service_tier"]);
    const cost = maybe(row["cost_usd"]);
    const share = maybe(row["share_of_total_rate"]);
    const inputTokens = num(row["input_tokens"]);
    const cacheHit = maybe(row["cache_hit_rate"]);
    return {
      key: `${String(row["service_tier"] ?? "")}-${i}`,
      label,
      bars: [
        {
          value: cost,
          max: spendScale,
          color: CHART_SERIES[0],
          label: fmtUsd(cost),
          title: `${label}: ${fmtUsd(cost)} USD (${fmtPct(share)} of spend)`,
        },
      ],
      columns: [
        fmtCount(num(row["tasks"])),
        `${fmtPct(cacheHit)} (${fmtCount(inputTokens)} input tokens)`,
      ],
      detail: [
        { label: "Spend", value: `${fmtUsd(cost)} USD` },
        { label: "Share of total", value: fmtPct(share) },
        { label: "Input tokens", value: fmtCount(inputTokens) },
        { label: "Cache hit", value: fmtPct(cacheHit) },
      ],
    };
  });
}

function describeTailSummary(
  tail: Row,
  tailFailed: boolean,
  thresholds: ReturnType<typeof formatTailThresholds>,
) {
  const tailUnavailable = num(tail["tail_unavailable"]) === 1;
  const tailPartial = num(tail["tail_partial"]) === 1;
  const partialSuffix = tailPartial
    ? ` (covers ${String(tail["covered_start"]).slice(0, 10)} onward only)`
    : "";
  const tailSessionsValue = tailFailed
    ? "Unavailable (session count query failed)"
    : tailUnavailable
      ? "Unavailable: selected range ends before the snapshot horizon"
      : `${fmtCount(num(tail["tail_sessions"]))} of ${fmtCount(num(tail["sessions"]))} sessions${partialSuffix}`;
  const tailShareValue =
    tailFailed || tailUnavailable
      ? "—"
      : `${fmtPct(maybe(tail["tail_cost_share_rate"]))} of selected spend`;
  const tailEmpty = tailUnavailable
    ? "Tail sessions unavailable: selected range ends before the snapshot horizon."
    : `No long-tail sessions (${thresholds.thresholdText.toLowerCase()}) in the selected range.`;
  return { tailSessionsValue, tailShareValue, tailEmpty };
}

export default function Cost({ data }: { data: Record<string, Row[]> }) {
  const { filters, errors, minRateN } = useView();
  const kpi = firstRow(data, "kpi");
  const trend = firstRow(data, "trend");
  const daily = rowsOf(data, "daily");
  const tasks = num(kpi["tasks"]);
  const cleanTasks = num(kpi["clean_interactive_tasks"]);

  const dailyShares = daily.map((row) => ({
    ...row,
    subagent_share_rate_n: num(row["tasks"]),
    errored_spend_share_n: num(row["tasks"]),
  }));

  const byBucket = rowsOf(data, "by_bucket");
  const byClass = rowsOf(data, "by_class");
  const byTier = normalizeTierRows(rowsOf(data, "by_tier_ttl"));

  const maxSpendRaw = Math.max(
    0,
    ...byBucket.map((r) => num(r["cost_usd"])),
    ...byClass.map((r) => num(r["cost_usd"])),
    ...byTier.map((r) => num(r["cost_usd"])),
  );
  const spendScale = niceSpendMax(maxSpendRaw);
  const spendScaleLabel = fmtUsdWhole(spendScale);

  const sharedSpendKey = [
    { swatch: CHART_SERIES[0], label: "Spend" },
    {
      swatch: "var(--color-raised)",
      label: `Unfilled track = $0..${spendScaleLabel} USD`,
    },
  ];

  const bucketBarRows = buildBucketBarRows(byBucket, spendScale);
  const classBarRows = buildClassBarRows(byClass, spendScale);
  const tierBarRows = buildTierBarRows(byTier, spendScale);

  const tail = firstRow(data, "tail_summary");
  const tailSessions = rowsOf(data, "tail_sessions");
  const thresholds = formatTailThresholds(tail);
  const { tailSessionsValue, tailShareValue, tailEmpty } = describeTailSummary(
    tail,
    "tail_summary" in errors,
    thresholds,
  );

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} dataQ="Q22" />
      <HeadContext
        dataQ="Q22"
        rows={[
          { label: "Range", value: formatUtcRange(filters) },
          {
            label: "Root tasks",
            value: formatTaskScope(tasks, cleanTasks, filters),
          },
        ]}
      />

      <Section title="Daily trace spend and shares" zone="series" dataQ="Q22">
        <Panel
          title="Daily spend"
          source="daily"
          subtitle="Stacked root and subagent USD spend per day (UTC days)"
          signals={["cost.trace_spend"]}
          span={12}
          zone="series"
          dataQ="Q22"
        >
          <KeyStrip items={DAILY_SPEND_KEY} />
          <DailyChart
            rows={daily}
            series={DAILY_SPEND_SERIES}
            seriesKind="volume"
            height={200}
            format={fmtUsd}
          />
          <TableView columns={DAILY_TABLE_COLUMNS} rows={daily} />
        </Panel>

        <Panel
          title="Daily subagent and errored spend shares"
          source="daily"
          subtitle="Subagent and errored spend shares per day; lower errored share is better (UTC days)"
          signals={["cost.trace_spend", "cost.errored_spend"]}
          span={12}
          zone="series"
          dataQ="Q22"
          infoExtra={
            <p>
              Hollow points mark days with fewer than {minRateN} tasks.
              Contributor note: omp is Oh My Pi.
            </p>
          }
        >
          <KeyStrip
            items={dailyShareKey(
              minRateN,
              hasRateIdleGaps(dailyShares, DAILY_SHARE_SERIES),
            )}
          />
          <DailyChart
            rows={dailyShares}
            series={DAILY_SHARE_SERIES}
            seriesKind="rate"
            height={190}
            max={100}
            fixed
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 0)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_SHARE_SERIES),
            ]}
            rows={dailyShares}
          />
        </Panel>
      </Section>

      <CostDeltas kpi={kpi} trend={trend} />

      <Section
        title="Spend distribution and long-tail sessions"
        zone="breakdown"
        dataQ="Q23 Q24"
        hideContributors
        keySlot={<KeyStrip items={sharedSpendKey} />}
      >
        <Panel
          title="Spend by project bucket"
          source="by_bucket"
          subtitle="Click a bucket to filter Cost, or expand ▸ for root, subagent, and errored spend"
          signals={["cost.trace_spend", "cost.errored_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q23"
          hideContributors
          infoExtra={
            <p>
              Expand ▸ on any row for root, subagent, and errored spend. Per
              clean interactive task divides bucket spend by clean interactive
              tasks.
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Project bucket"
            barHeaders={[`Spend ($0..${spendScaleLabel} USD)`]}
            columnHeaders={[
              "Subagent share",
              "Per clean interactive",
              "Clean interactive",
            ]}
            rows={bucketBarRows}
            empty="No project bucket spend in the selected range."
          />
        </Panel>

        <Panel
          title="Spend by bucket class"
          source="by_class"
          subtitle="Rollup spend by bucket class; expand ▸ for root, subagent, and errored spend"
          signals={["cost.trace_spend", "cost.errored_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q23"
          hideContributors
          infoExtra={
            <p>
              Expand ▸ on any row for root, subagent, and errored spend across
              all root tasks in each bucket class.
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Bucket class"
            barHeaders={[`Spend ($0..${spendScaleLabel} USD)`]}
            columnHeaders={["Subagent share", "Per root task", "Root tasks"]}
            rows={classBarRows}
            empty="No bucket-class spend in the selected range."
          />
        </Panel>

        <Panel
          title="Spend by service tier"
          source="by_tier_ttl"
          subtitle="Spend, root task volume, and cache hit rate by billing service tier"
          signals={["cost.trace_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q23"
          hideContributors
          infoExtra={
            <p>
              Service tiers reflect the provider billing tier reported on model
              calls (Normal/Standard default throughput, Priority faster queue,
              Flex/Batch discounted tiers). Expand ▸ on any row for spend share,
              input tokens, and cache hit rate.
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Service tier"
            barHeaders={[`Spend ($0..${spendScaleLabel} USD)`]}
            columnHeaders={["Root tasks", "Cache hit (input token base)"]}
            rows={tierBarRows}
            empty="No service-tier spend rows in the selected range."
          />
        </Panel>

        <Panel
          title="Spend lookup tables"
          source={["by_bucket", "by_class", "by_tier_ttl"]}
          subtitle="Full sortable project bucket, bucket class, and service tier tables"
          signals={["cost.trace_spend", "cost.errored_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q23"
          hideContributors
        >
          <FoldSection
            summary="Project bucket lookup table"
            count={byBucket.length}
            dataQ="Q23"
          >
            <DataTable
              label="Project bucket lookup table"
              columns={BY_BUCKET_COLUMNS}
              rows={byBucket}
              empty="No project bucket spend in the selected range."
            />
          </FoldSection>

          <FoldSection
            summary="Bucket class lookup table"
            count={byClass.length}
            dataQ="Q23"
          >
            <DataTable
              label="Bucket class lookup table"
              columns={BY_CLASS_COLUMNS}
              rows={byClass}
              empty="No bucket-class spend in the selected range."
            />
          </FoldSection>

          <FoldSection
            summary="Service tier lookup table"
            count={byTier.length}
            dataQ="Q23"
          >
            <DataTable
              label="Service tier lookup table"
              columns={BY_TIER_TTL_COLUMNS}
              rows={byTier}
              empty="No service-tier spend rows in the selected range."
            />
          </FoldSection>
        </Panel>

        <Panel
          title="Long-tail sessions"
          source={["tail_sessions", "tail_summary"]}
          subtitle="High-spend or long-duration sessions; open a session link to inspect turns and calls"
          signals={["cost.trace_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q24"
          hideContributors
        >
          <dl className="head-context" data-zone="breakdown" data-q="Q24">
            <div className="head-context-row">
              <dt>Threshold</dt>
              <dd>{thresholds.thresholdText}</dd>
            </div>
            <div className="head-context-row">
              <dt>Tail sessions</dt>
              <dd>{tailSessionsValue}</dd>
            </div>
            <div className="head-context-row">
              <dt>Tail share of spend</dt>
              <dd>{tailShareValue}</dd>
            </div>
          </dl>
          <FoldSection
            summary="Long-tail sessions table"
            count={tailSessions.length}
            dataQ="Q24"
          >
            <DataTable
              columns={TAIL_SESSION_COLUMNS}
              rows={tailSessions}
              empty={tailEmpty}
            />
          </FoldSection>
        </Panel>
      </Section>
    </>
  );
}
