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
  comparatorWindowLabels,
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
  fmtTokens,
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
  const suffix = filters.include_unattributed ? " + unattributed" : "";
  const scope = filters.project_bucket
    ? `in ${filters.project_bucket}`
    : filters.bucket_class && filters.bucket_class !== "all"
      ? `in ${bucketClassLabel(filters.bucket_class)}${suffix}`
      : `across all categories${suffix}`;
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

function niceTokenMax(value: number): number {
  if (value <= 0) return 100_000;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((candidate) => candidate * power >= value)!;
  return step * power;
}

const DAILY_TOKEN_SERIES: Series[] = [
  { key: "root_tokens", label: "Root tokens", color: CHART_SERIES[0] },
  { key: "subagent_tokens", label: "Subagent tokens", color: CHART_SERIES[1] },
];

const DAILY_TOKEN_KEY = [
  { swatch: CHART_SERIES[0], label: "Root tokens (calendar bars)" },
  {
    swatch: CHART_SERIES[1],
    label: "Subagent tokens (stacked; empty gap on idle days)",
  },
] as const;

const DAILY_SHARE_SERIES: Series[] = [
  {
    key: "subagent_token_share",
    label: "Subagent token share",
    color: CHART_SERIES[1],
  },
  {
    key: "errored_token_share",
    label: "Errored token share",
    color: CHART_SERIES[2],
  },
];

const dailyShareKey = (minRateN: number, hasIdleGaps: boolean) => [
  { swatch: CHART_SERIES[1], label: "Subagent share of daily tokens" },
  {
    swatch: CHART_SERIES[2],
    label: "Errored token share (lower is better)",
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
    key: "root_tokens",
    label: "Root tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["root_tokens"])),
  },
  {
    key: "subagent_tokens",
    label: "Subagent tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["subagent_tokens"])),
  },
  {
    key: "errored_tokens",
    label: "Errored tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["errored_tokens"])),
  },
  {
    key: "total_tokens",
    label: "Total tokens",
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
    key: "total_tokens",
    label: "Total tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share of tokens",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "subagent_token_share",
    label: "Subagent token share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_token_share"])),
  },
  {
    key: "errored_tokens",
    label: "Errored tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["errored_tokens"])),
  },
  {
    key: "tokens_per_clean_task",
    label: "Tokens / clean task",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["tokens_per_clean_task"])),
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
    key: "total_tokens",
    label: "Total tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share of tokens",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "subagent_token_share",
    label: "Subagent token share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_token_share"])),
  },
  {
    key: "errored_tokens",
    label: "Errored tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["errored_tokens"])),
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
    key: "total_tokens",
    label: "Total tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share of tokens",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "input_tokens",
    label: "Input tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["input_tokens"])),
  },
  {
    key: "output_tokens",
    label: "Output tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["output_tokens"])),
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
    key: "total_tokens",
    label: "Total tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "cache_hit_rate",
    label: "Cache hit",
    numeric: true,
    render: (row) => fmtPct(maybe(row["cache_hit_rate"])),
  },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => shortTime(row["started"]),
  },
];

function formatTailThresholds(tail: Row): {
  thresholdText: string;
  tokenLabel: string;
  durationLabel: string;
} {
  const tokens = maybe(tail["token_threshold"]);
  const duration = maybe(tail["duration_threshold_seconds"]);
  const tokenLabel =
    tokens === null ? "token threshold" : `${fmtTokens(tokens)} tokens`;
  const durationLabel =
    duration === null
      ? "duration threshold"
      : duration % 60 === 0
        ? `${duration / 60} min`
        : fmtSeconds(duration);
  return {
    tokenLabel,
    durationLabel,
    thresholdText: `At least ${tokenLabel} or ${durationLabel} duration`,
  };
}

function CostDeltas({ kpi, trend }: { kpi: Row; trend: Row }) {
  const { filters } = useView();
  const comparator = comparatorWindowLabels(trend, filters.window_mode);
  const erroredTrendState = toTrendState(trend["trend_state"]);
  const erroredRecentRate = maybe(trend["recent_rate"]);
  const erroredPriorRate = maybe(trend["prior_rate"]);

  const totalTokens = maybe(kpi["total_tokens"]);
  const subagentShare = maybe(kpi["subagent_token_share"]);
  const subagentTokens = maybe(kpi["subagent_tokens"]);
  const perClean = maybe(kpi["tokens_per_clean_task"]);
  const perVerified = maybe(kpi["tokens_per_verified_edit"]);
  const cleanTasks = num(
    kpi["structural_clean_tasks"] ?? kpi["clean_interactive_tasks"],
  );
  const verifiedTasks = num(kpi["verified_tasks"]);

  return (
    <Section
      title="Token spend summary"
      zone="deltas"
      dataQ="Q22"
      strip
      columns={5}
    >
      <Kpi
        title="Trend gate: Errored token share"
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
            <strong>{comparator.comparison} gate</strong>
            <p>
              Recent: {fmtPct(erroredRecentRate)} · Prior:{" "}
              {fmtPct(erroredPriorRate)}.
            </p>
            <p>
              Selected range: {fmtPct(maybe(kpi["errored_token_share"]))} (
              {fmtTokens(maybe(kpi["errored_tokens"]))} of{" "}
              {fmtTokens(totalTokens)} tokens).
            </p>
          </div>
        }
      />
      <Kpi
        title="Total tokens"
        source="kpi"
        dataQ="Q22"
        value={totalTokens !== null ? fmtTokens(totalTokens) : "—"}
        detail={`tokens · ${plural(num(kpi["active_days"]), "active day")}`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <div>
            <strong>Input, output, and subagent tokens</strong>
            <p>
              Input: {fmtTokens(maybe(kpi["input_tokens"]))} · Output:{" "}
              {fmtTokens(maybe(kpi["output_tokens"]))} tokens.
            </p>
            <p>
              Root: {fmtTokens(maybe(kpi["root_tokens"]))} · Subagent:{" "}
              {fmtTokens(subagentTokens)} tokens.
            </p>
            <p>
              Sidecar judges: {fmtCount(num(kpi["sidecar_judge_calls"]))} judge
              calls in selected range.
            </p>
          </div>
        }
      />
      <Kpi
        title="Subagent token share"
        source="kpi"
        dataQ="Q22"
        value={fmtPct(subagentShare)}
        detail={`${fmtTokens(subagentTokens)} of total tokens`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <p>
            {fmtPct(subagentShare)} of total tokens ({fmtTokens(subagentTokens)}{" "}
            subagent vs. {fmtTokens(maybe(kpi["root_tokens"]))} root).
          </p>
        }
      />
      <Kpi
        title="Tokens / clean task"
        source="kpi"
        dataQ="Q22"
        value={perClean !== null ? fmtTokens(perClean) : "—"}
        detail={`across ${plural(cleanTasks, "clean task")}`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <p>
            Average tokens (input + output) across {fmtCount(cleanTasks)}{" "}
            structural clean tasks in the selected range.
          </p>
        }
      />
      <Kpi
        title="Tokens / verified edit"
        source="kpi"
        dataQ="Q22"
        value={perVerified !== null ? fmtTokens(perVerified) : "—"}
        detail={`across ${plural(verifiedTasks, "verified edit")}`}
        signals={["cost.trace_spend"]}
        span={1}
        infoExtra={
          <div>
            <strong>Verified source-edit tokens</strong>
            <p>
              {fmtTokens(maybe(kpi["verified_edit_tokens"]))} tokens across{" "}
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
  tokenScale: number,
): TrackedBarRow[] {
  return byBucket.slice(0, 12).map((row, i) => {
    const bucket = String(row["project_bucket"] ?? "");
    const tokens = maybe(row["total_tokens"]);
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
          value: tokens,
          max: tokenScale,
          color: CHART_SERIES[0],
          label: fmtTokens(tokens),
          title: `${bucket || "Bucket"}: ${fmtTokens(tokens)} tokens (${fmtPct(share)} of tokens)`,
        },
      ],
      columns: [
        fmtPct(maybe(row["subagent_token_share"])),
        fmtTokens(maybe(row["tokens_per_clean_task"])),
        fmtCount(
          num(
            row["structural_clean_tasks"] ??
              row["clean_interactive_tasks"] ??
              row["tasks"],
          ),
        ),
      ],
      detail: [
        { label: "Total tokens", value: `${fmtTokens(tokens)} tokens` },
        { label: "Share of total", value: fmtPct(share) },
        {
          label: "Subagent tokens",
          value: `${fmtTokens(maybe(row["subagent_tokens"]))} tokens`,
        },
        {
          label: "Errored tokens",
          value: `${fmtTokens(maybe(row["errored_tokens"]))} tokens`,
        },
        { label: "Class", value: bucketClassLabel(row["bucket_class"]) },
        { label: "Tasks", value: fmtCount(num(row["tasks"])) },
      ],
    };
  });
}

function buildClassBarRows(
  byClass: Row[],
  tokenScale: number,
): TrackedBarRow[] {
  return byClass.map((row, i) => {
    const label = bucketClassLabel(row["bucket_class"]);
    const tokens = maybe(row["total_tokens"]);
    const share = maybe(row["share_of_total_rate"]);
    const rowTasks = num(row["tasks"]);
    const tokensPerTask =
      maybe(row["tokens_per_task"]) ??
      (tokens !== null && rowTasks > 0 ? tokens / rowTasks : null);
    return {
      key: `${String(row["bucket_class"] ?? "")}-${i}`,
      label,
      bars: [
        {
          value: tokens,
          max: tokenScale,
          color: CHART_SERIES[0],
          label: fmtTokens(tokens),
          title: `${label}: ${fmtTokens(tokens)} tokens (${fmtPct(share)} of tokens)`,
        },
      ],
      columns: [
        fmtPct(maybe(row["subagent_token_share"])),
        fmtTokens(tokensPerTask),
        fmtCount(rowTasks),
      ],
      detail: [
        { label: "Total tokens", value: `${fmtTokens(tokens)} tokens` },
        { label: "Share of total", value: fmtPct(share) },
        { label: "Buckets", value: fmtCount(num(row["buckets"])) },
        {
          label: "Subagent tokens",
          value: `${fmtTokens(maybe(row["subagent_tokens"]))} tokens`,
        },
        {
          label: "Errored tokens",
          value: `${fmtTokens(maybe(row["errored_tokens"]))} tokens`,
        },
      ],
    };
  });
}

function buildTierBarRows(byTier: Row[], tokenScale: number): TrackedBarRow[] {
  return byTier.map((row, i) => {
    const label = serviceTierLabel(row["service_tier"]);
    const tokens = maybe(row["total_tokens"]);
    const share = maybe(row["share_of_total_rate"]);
    const inputTokens = num(row["input_tokens"]);
    const outputTokens = num(row["output_tokens"]);
    const cacheHit = maybe(row["cache_hit_rate"]);
    return {
      key: `${String(row["service_tier"] ?? "")}-${i}`,
      label,
      bars: [
        {
          value: tokens,
          max: tokenScale,
          color: CHART_SERIES[0],
          label: fmtTokens(tokens),
          title: `${label}: ${fmtTokens(tokens)} tokens (${fmtPct(share)} of tokens)`,
        },
      ],
      columns: [
        fmtCount(num(row["tasks"])),
        `${fmtPct(cacheHit)} (${fmtCount(inputTokens)} input tokens)`,
      ],
      detail: [
        { label: "Total tokens", value: `${fmtTokens(tokens)} tokens` },
        { label: "Share of total", value: fmtPct(share) },
        { label: "Input tokens", value: fmtTokens(inputTokens) },
        { label: "Output tokens", value: fmtTokens(outputTokens) },
        { label: "Cache hit", value: fmtPct(cacheHit) },
      ],
    };
  });
}

function rangeExceedsHorizon(filters: Filters, horizonDays: number): boolean {
  if (filters.range !== undefined) return filters.range > horizonDays;
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  return (
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    endMs - startMs > horizonDays * DAY_MS
  );
}

function describeTailSummary(args: {
  tail: Row;
  tailFailed: boolean;
  thresholds: ReturnType<typeof formatTailThresholds>;
  snapshotBounded: boolean;
  horizonDays: number;
}) {
  const { tail, tailFailed, thresholds, snapshotBounded, horizonDays } = args;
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
  const shareScope =
    tailPartial || snapshotBounded
      ? `of snapshot-covered tokens (last ${horizonDays}d)`
      : "of selected tokens";
  const tailShareValue =
    tailFailed || tailUnavailable
      ? "—"
      : `${fmtPct(maybe(tail["tail_token_share_rate"]))} ${shareScope}`;
  const tailEmpty = tailUnavailable
    ? "Tail sessions unavailable: selected range ends before the snapshot horizon."
    : `No long-tail sessions (${thresholds.thresholdText.toLowerCase()}) in the selected range.`;
  return { tailSessionsValue, tailShareValue, tailEmpty };
}

export default function Cost({ data }: { data: Record<string, Row[]> }) {
  const { filters, errors, minRateN, coverage } = useView();
  const kpi = firstRow(data, "kpi");
  const trend = firstRow(data, "trend");
  const daily = rowsOf(data, "daily");
  const tasks = num(kpi["tasks"]);
  const cleanTasks = num(kpi["clean_interactive_tasks"]);

  const dailyShares = daily.map((row) => ({
    ...row,
    subagent_token_share_n: num(row["tasks"]),
    errored_token_share_n: num(row["tasks"]),
  }));

  const byBucket = rowsOf(data, "by_bucket");
  const byClass = rowsOf(data, "by_class");
  const byTier = normalizeTierRows(rowsOf(data, "by_tier_ttl"));

  const bucketScale = niceTokenMax(
    Math.max(0, ...byBucket.map((r) => num(r["total_tokens"]))),
  );
  const classScale = niceTokenMax(
    Math.max(0, ...byClass.map((r) => num(r["total_tokens"]))),
  );
  const tierScale = niceTokenMax(
    Math.max(0, ...byTier.map((r) => num(r["total_tokens"]))),
  );
  const bucketScaleLabel = fmtTokens(bucketScale);
  const classScaleLabel = fmtTokens(classScale);
  const tierScaleLabel = fmtTokens(tierScale);

  const sharedTokenKey = [
    {
      swatch: CHART_SERIES[0],
      label: "Bar fill: total tokens (input + output)",
    },
    {
      swatch: "var(--color-raised)",
      label: "Unfilled track: panel scale maximum",
    },
  ];

  const bucketBarRows = buildBucketBarRows(byBucket, bucketScale);
  const classBarRows = buildClassBarRows(byClass, classScale);
  const tierBarRows = buildTierBarRows(byTier, tierScale);

  const tail = firstRow(data, "tail_summary");
  const tailSessions = rowsOf(data, "tail_sessions");
  const thresholds = formatTailThresholds(tail);
  const horizonDays = coverage?.horizonDays ?? 90;
  const snapshotBounded =
    coverage !== undefined || rangeExceedsHorizon(filters, horizonDays);
  const { tailSessionsValue, tailShareValue, tailEmpty } = describeTailSummary({
    tail,
    tailFailed: "tail_summary" in errors,
    thresholds,
    snapshotBounded,
    horizonDays,
  });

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

      <Section title="Daily token spend and shares" zone="series" dataQ="Q22">
        <Panel
          title="Daily total tokens"
          source="daily"
          subtitle="Stacked root and subagent tokens (input + output) per day (UTC days)"
          signals={["cost.trace_spend"]}
          span={12}
          zone="series"
          dataQ="Q22"
        >
          <KeyStrip items={DAILY_TOKEN_KEY} />
          <DailyChart
            rows={daily}
            series={DAILY_TOKEN_SERIES}
            seriesKind="volume"
            height={200}
            format={fmtTokens}
          />
          <TableView columns={DAILY_TABLE_COLUMNS} rows={daily} />
        </Panel>

        <Panel
          title="Daily subagent and errored token shares"
          source="daily"
          subtitle="Subagent and errored token shares per day; lower errored share is better (UTC days)"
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
        title="Token spend distribution and long-tail sessions"
        zone="breakdown"
        dataQ="Q23 Q24"
        hideContributors
        keySlot={<KeyStrip items={sharedTokenKey} />}
      >
        <Panel
          title="Token spend by project bucket"
          source="by_bucket"
          subtitle="Click a bucket to filter Cost, or expand ▸ for root, subagent, and errored tokens"
          signals={["cost.trace_spend", "cost.errored_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q23"
          hideContributors
          infoExtra={
            <p>
              Expand ▸ on any row for total, subagent, and errored tokens.
              Tokens / clean task divides structural clean tokens by structural
              clean tasks.
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Project bucket"
            barHeaders={[`Tokens (0..${bucketScaleLabel})`]}
            columnHeaders={[
              "Subagent share",
              "Tokens / clean task",
              "Clean tasks",
            ]}
            rows={bucketBarRows}
            empty="No project bucket token spend in the selected range."
          />
          <p className="scope">
            Bar scale: 0..{bucketScaleLabel} tokens (independent of class and
            service tier panels).
          </p>
        </Panel>

        <Panel
          title="Token spend by bucket class"
          source="by_class"
          subtitle="Rollup token spend by bucket class; expand ▸ for subagent and errored tokens"
          signals={["cost.trace_spend", "cost.errored_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q23"
          hideContributors
          infoExtra={
            <p>
              Expand ▸ on any row for total, subagent, and errored tokens across
              all root tasks in each bucket class.
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Bucket class"
            barHeaders={[`Tokens (0..${classScaleLabel})`]}
            columnHeaders={["Subagent share", "Tokens / task", "Root tasks"]}
            rows={classBarRows}
            empty="No bucket-class token spend in the selected range."
          />
          <p className="scope">
            Bar scale: 0..{classScaleLabel} tokens (independent of project
            bucket and service tier panels).
          </p>
        </Panel>

        <Panel
          title="Token spend by service tier"
          source="by_tier_ttl"
          subtitle="Total tokens, root task volume, and cache hit rate by service tier"
          signals={["cost.trace_spend"]}
          span={12}
          zone="breakdown"
          dataQ="Q23"
          hideContributors
          infoExtra={
            <p>
              Service tiers reflect the provider service tier reported on model
              calls (Normal/Standard default throughput, Priority faster queue,
              Flex/Batch discounted tiers). Expand ▸ on any row for token share,
              input/output split, and cache hit rate.
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Service tier"
            barHeaders={[`Tokens (0..${tierScaleLabel})`]}
            columnHeaders={["Root tasks", "Cache hit (input token base)"]}
            rows={tierBarRows}
            empty="No service-tier token spend rows in the selected range."
          />
          <p className="scope">
            Bar scale: 0..{tierScaleLabel} tokens (independent of project bucket
            and bucket class panels).
          </p>
        </Panel>

        <Panel
          title="Token spend lookup tables"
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
              empty="No project bucket token spend in the selected range."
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
              empty="No bucket-class token spend in the selected range."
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
              empty="No service-tier token spend rows in the selected range."
            />
          </FoldSection>
        </Panel>

        <Panel
          title="Long-tail sessions"
          source={["tail_sessions", "tail_summary"]}
          subtitle="High-token or long-duration sessions (>= 5M tokens or >= 30 min); open a session link to inspect turns and calls"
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
              <dt>Tail share of tokens</dt>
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
