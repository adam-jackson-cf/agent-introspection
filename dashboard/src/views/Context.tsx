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
  type ViewContextValue,
} from "../components";
import {
  allRow,
  bucketClassLabel,
  CHART_SERIES,
  fmtCount,
  fmtPct,
  formatUtcRange,
  harnessLabel,
  maybe,
  num,
  orDash,
  plural,
} from "../format";

const DAY_MS = 86_400_000;

function taskScopeLabel(filters: Filters): string {
  if (filters.project_bucket) return `in ${filters.project_bucket}`;
  const suffix = filters.include_unattributed ? " + unattributed" : "";
  if (filters.bucket_class && filters.bucket_class !== "all") {
    return `in ${bucketClassLabel(filters.bucket_class)}${suffix}`;
  }
  return `(all categories${suffix})`;
}

const CLIFF_RATE_STEPS = [25, 50, 75, 100] as const;

function niceRateMax(values: number[], minCeiling: number): number {
  const maxVal = Math.max(0, ...values);
  return (
    CLIFF_RATE_STEPS.find((step) => step >= minCeiling && step >= maxVal) ?? 100
  );
}

const fmtRateAxis = (value: number | null): string =>
  fmtPct(value, value !== null && value > 0 && value < 10 ? 1 : 0);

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

const DAILY_RATE_SERIES: Series[] = [
  {
    key: "uncached_input_rate",
    label: "Uncached input",
    color: CHART_SERIES[0],
  },
  { key: "cache_cliff_rate", label: "Cache cliff", color: CHART_SERIES[2] },
];

const DAILY_TABLE_RATE_SERIES: Series[] = [
  { key: "cache_hit_rate", label: "Cache hit", color: CHART_SERIES[0] },
  ...DAILY_RATE_SERIES,
];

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

const dailyRateKey = (minRateN: number, hasIdleGaps: boolean) => [
  {
    swatch: CHART_SERIES[0],
    label: "Uncached input (100% − cache hit, lower is better)",
  },
  {
    swatch: CHART_SERIES[2],
    label: "Cache cliff (share of tasks, lower is better)",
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

const DAILY_INPUT_SERIES: Series[] = [
  { key: "input_tokens", label: "Input tokens", color: CHART_SERIES[0] },
];

const DAILY_INPUT_KEY = [
  {
    swatch: CHART_SERIES[0],
    label: "Daily input tokens (calendar bars; empty gap on idle days)",
  },
] as const;

const CACHE_WRITE_SIGNALS = ["context.cache_writes", "usage.cache_creation"];

function isCacheWritesUnsupportedByRegistry(
  context: Pick<ViewContextValue, "registry" | "filters">,
): boolean {
  const harnesses =
    context.filters.harness === ""
      ? context.registry.harnesses
          .filter((entry) => entry.enabled === 1)
          .map((entry) => entry.harness)
      : [context.filters.harness];
  if (harnesses.length === 0) return false;
  return CACHE_WRITE_SIGNALS.some((sig) => {
    const entries = harnesses.map((harness) =>
      context.registry.support.find(
        (entry) => entry.signal === sig && entry.harness === harness,
      ),
    );
    return (
      entries.some((entry) => entry !== undefined) &&
      entries.every(
        (entry) =>
          entry?.alignment === "not applicable" ||
          entry?.alignment === "not emitted",
      )
    );
  });
}

function isRowCacheWritesObserved(
  row: Row,
  registryUnsupported: boolean,
): boolean {
  const observedTasks = maybe(row["cache_write_observed_tasks"]);
  if (observedTasks !== null) return observedTasks > 0;
  return !registryUnsupported;
}

const buildDailyTokenColumns = (cacheWritesObserved: boolean): Column[] => [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  {
    key: "cached_input",
    label: "Cached input",
    numeric: true,
    render: (row) => fmtCount(num(row["cached_input"])),
  },
  {
    key: "cache_creation_input",
    label: "Cache writes",
    numeric: true,
    render: (row) => {
      const value = maybe(row["cache_creation_input"]);
      return value === null ? "—" : fmtCount(value);
    },
  },
  {
    key: "fresh_uncached",
    label: cacheWritesObserved
      ? "Fresh uncached"
      : "Uncached input (write split unmeasured)",
    numeric: true,
    render: (row) => {
      const value = fmtCount(num(row["fresh_uncached"]));
      if (
        cacheWritesObserved &&
        (num(row["cache_write_split_measured"]) === 0 ||
          maybe(row["cache_write_observed_tasks"]) === 0)
      ) {
        return `${value} (unmeasured)`;
      }
      return value;
    },
  },
  {
    key: "input_tokens",
    label: "Total input tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["input_tokens"])),
  },
];

const WRITES_COMPACTIONS_COLUMNS: Column[] = [
  {
    key: "cohort_label",
    label: "Harness · Model",
    render: (row) => (
      <span>
        <HarnessName value={row["harness"]} /> · {orDash(row["model"])}
      </span>
    ),
  },
  {
    key: "cache_creation_input",
    label: "Total write tokens",
    numeric: true,
    render: (row) => {
      const value = maybe(row["cache_creation_input"]);
      return value === null ? "—" : fmtCount(value);
    },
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
  {
    key: "explicit_compactions",
    label: "Explicit",
    numeric: true,
    render: (row) => fmtCount(num(row["explicit_compactions"])),
  },
  {
    key: "inferred_compactions",
    label: "Inferred",
    numeric: true,
    render: (row) => fmtCount(num(row["inferred_compactions"])),
  },
  {
    key: "duplicate_exact_rereads",
    label: "Duplicate re-reads",
    numeric: true,
    render: (row) => fmtCount(num(row["duplicate_exact_rereads"])),
  },
];

const UNCACHED_SESSION_COLUMNS: Column[] = [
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
    key: "uncached",
    label: "Uncached input tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["uncached"])),
  },
  {
    key: "input",
    label: "Total input tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["input"])),
  },
  {
    key: "cache_rate",
    label: "Cache hit",
    numeric: true,
    render: (row) => fmtPct(maybe(row["cache_rate"])),
  },
  {
    key: "operations",
    label: "Usage events",
    numeric: true,
    render: (row) => fmtCount(num(row["operations"])),
  },
];

function ContextDeltas({
  all,
  trend,
  cacheWritesObserved,
}: {
  all: Row;
  trend: Row;
  cacheWritesObserved: boolean;
}) {
  const { filters } = useView();
  const comparator = comparatorWindowLabels(trend, filters.window_mode);
  const tasks = num(all["tasks"]);
  const cliffTrendState = toTrendState(trend["trend_state"]);
  const cliffRecentRate = maybe(trend["recent_rate"]);
  const cliffPriorRate = maybe(trend["prior_rate"]);
  const cliffRecentTasks = num(trend["recent_tasks"]);
  const explicitCompactions = num(all["explicit_compactions"]);
  const inferredCompactions = num(all["inferred_compactions"]);
  const duplicateRereads = num(all["duplicate_exact_rereads"]);

  return (
    <Section
      title="Context efficiency summary"
      zone="deltas"
      dataQ="Q16"
      strip
      columns={5}
    >
      <Kpi
        title="Trend gate: Cache cliffs"
        source={["trend", "kpi"]}
        dataQ="Q16"
        trendState={cliffTrendState}
        value={fmtPct(cliffRecentRate)}
        detail={fmtDeltaPp(cliffRecentRate, cliffPriorRate, cliffRecentTasks)}
        n={cliffRecentTasks}
        signals={["context.cache_cliff"]}
        span={1}
        infoExtra={
          <div>
            <strong>{comparator.comparison} gate</strong>
            <p>
              Recent: {fmtPct(cliffRecentRate)} ({fmtCount(cliffRecentTasks)}{" "}
              tasks) · Prior: {fmtPct(cliffPriorRate)} (
              {fmtCount(num(trend["prior_tasks"]))} tasks).
            </p>
            <p>
              Selected range: {fmtPct(maybe(all["cache_cliff_rate"]))} (
              {fmtCount(num(all["cache_cliff_tasks"]))} of {fmtCount(tasks)}{" "}
              tasks).
            </p>
          </div>
        }
      />
      <Kpi
        title="Cache hit rate"
        source="kpi"
        dataQ="Q16"
        value={fmtPct(maybe(all["cache_hit_rate"]))}
        detail={`${fmtCount(num(all["cached_input"]))} / ${fmtCount(num(all["input_tokens"]))} input`}
        n={tasks}
        signals={["usage.cache_utilization"]}
        span={1}
        infoExtra={
          <p>
            Share of total prompt input tokens served from prompt cache across
            the selected range. Uncached input:{" "}
            {fmtCount(num(all["uncached_input"]))} tokens.
          </p>
        }
      />
      <Kpi
        title="Cache writes"
        source="kpi"
        dataQ="Q16"
        value={
          cacheWritesObserved
            ? fmtCount(num(all["cache_creation_input"]))
            : "Unmeasured"
        }
        detail={
          cacheWritesObserved
            ? "Cache creation tokens"
            : "Not emitted by selected harness"
        }
        signals={["usage.cache_creation", "context.cache_ttl"]}
        span={1}
        infoExtra={
          cacheWritesObserved ? (
            <div>
              <strong>Cache write TTL split</strong>
              <p>
                5-minute cache writes:{" "}
                {fmtCount(num(all["cache_creation_5m_tokens"]))} tokens
              </p>
              <p>
                1-hour cache writes:{" "}
                {fmtCount(num(all["cache_creation_1h_tokens"]))} tokens
              </p>
            </div>
          ) : (
            <p>
              Cache creation tokens are not observed for the selected harness or
              cohort, so cache write volume and fresh-uncached split are
              unmeasured.
            </p>
          )
        }
      />
      <Kpi
        title="Compactions"
        source="kpi"
        dataQ="Q16"
        value={fmtCount(num(all["total_compactions"]))}
        detail={`${fmtCount(explicitCompactions)} explicit · ${fmtCount(inferredCompactions)} inferred`}
        signals={["context.compaction"]}
        span={1}
        infoExtra={
          <div>
            <strong>Compaction breakdown</strong>
            <p>Explicit harness compactions: {fmtCount(explicitCompactions)}</p>
            <p>
              Inferred context-drop compactions: {fmtCount(inferredCompactions)}
            </p>
          </div>
        }
      />
      <Kpi
        title="Duplicate re-reads"
        source="kpi"
        dataQ="Q16"
        value={fmtCount(duplicateRereads)}
        detail="across selected tasks"
        signals={["context.compaction"]}
        span={1}
        infoExtra={
          <p>
            Count of repeated identical file reads within the same task in the
            selected range.
          </p>
        }
      />
    </Section>
  );
}

function fmtTtlWrites(writes5m: number, writes1h: number): string {
  if (writes5m === 0 && writes1h === 0) return "Not reported by harness";
  return `${fmtCount(writes5m)} (5m) / ${fmtCount(writes1h)} (1h)`;
}

function buildModelRowDetail(args: {
  row: Row;
  hitRate: number | null;
  cliffRate: number | null;
  inputTokens: number;
  rowTasks: number;
  observedWrites: boolean;
}) {
  const { row, hitRate, cliffRate, inputTokens, rowTasks, observedWrites } =
    args;
  const writes5m = num(row["cache_creation_5m_tokens"]);
  const writes1h = num(row["cache_creation_1h_tokens"]);
  const explicitComp = num(row["explicit_compactions"]);
  const inferredComp = num(row["inferred_compactions"]);
  const cacheWrites = num(row["cache_creation_input"]);
  return [
    {
      label: "Cache hit rate",
      value: hitRate !== null ? fmtPct(hitRate) : "Unmeasured",
    },
    {
      label: "Cached input tokens",
      value: fmtCount(num(row["cached_input"])),
    },
    { label: "Total input tokens", value: fmtCount(inputTokens) },
    {
      label: "Uncached input tokens",
      value: fmtCount(num(row["uncached_input"])),
    },
    {
      label: "Cache writes (total)",
      value: observedWrites ? `${fmtCount(cacheWrites)} tokens` : "Unmeasured",
    },
    {
      label: "Cache writes (5m / 1h TTL)",
      value: fmtTtlWrites(writes5m, writes1h),
    },
    {
      label: "Cache cliff rate",
      value:
        cliffRate !== null
          ? `${fmtPct(cliffRate)} (${fmtCount(num(row["cache_cliff_tasks"]))} / ${fmtCount(rowTasks)} tasks)`
          : "Unmeasured",
    },
    {
      label: "Compactions (explicit / inferred)",
      value: `${fmtCount(explicitComp)} explicit · ${fmtCount(inferredComp)} inferred`,
    },
    {
      label: "Duplicate re-reads",
      value: fmtCount(num(row["duplicate_exact_rereads"])),
    },
  ];
}

function buildModelBarRows(
  byModel: Row[],
  cliffScale: number,
  registryUnsupported: boolean,
): TrackedBarRow[] {
  return byModel.slice(0, 10).map((row, idx) => {
    const harness = String(row["harness"] ?? "");
    const model = orDash(row["model"]);
    const label = `${harnessLabel(harness)} · ${model}`;
    const inputTokens = num(row["input_tokens"]);
    const rowTasks = num(row["tasks"]);
    const hitRate = inputTokens > 0 ? maybe(row["cache_hit_rate"]) : null;
    const cliffRate = rowTasks > 0 ? maybe(row["cache_cliff_rate"]) : null;
    const explicitComp = num(row["explicit_compactions"]);
    const inferredComp = num(row["inferred_compactions"]);
    const observedWrites = isRowCacheWritesObserved(row, registryUnsupported);
    const cacheWrites = num(row["cache_creation_input"]);
    return {
      key: `${harness}-${model}-${idx}`,
      label,
      bars: [
        {
          value: hitRate,
          max: 100,
          color: CHART_SERIES[0],
          label: hitRate !== null ? fmtPct(hitRate) : "—",
          title:
            hitRate !== null
              ? `Cache hit: ${fmtPct(hitRate)} (${fmtCount(num(row["cached_input"]))} of ${fmtCount(inputTokens)} input tokens)`
              : "Cache hit rate is unmeasured (0 input tokens)",
        },
        {
          value: cliffRate,
          max: cliffScale,
          color: CHART_SERIES[2],
          label: cliffRate !== null ? fmtPct(cliffRate) : "—",
          title:
            cliffRate !== null
              ? `Cache cliff: ${fmtPct(cliffRate)} (${fmtCount(num(row["cache_cliff_tasks"]))} of ${fmtCount(rowTasks)} tasks)`
              : "Cache cliff rate is unmeasured",
        },
      ],
      columns: [
        fmtCount(rowTasks),
        observedWrites ? fmtCount(cacheWrites) : "—",
        `${fmtCount(explicitComp)} / ${fmtCount(inferredComp)}`,
      ],
      detail: buildModelRowDetail({
        row,
        hitRate,
        cliffRate,
        inputTokens,
        rowTasks,
        observedWrites,
      }),
    };
  });
}

export function Context({ data }: { data: Record<string, Row[]> }) {
  const view = useView();
  const { filters, minRateN } = view;
  const all = allRow(data["kpi"]);
  const trend = data["trend"]?.[0] ?? {};
  const daily = data["daily"] ?? [];
  const tasks = num(all["tasks"]);
  const registryUnsupported = isCacheWritesUnsupportedByRegistry(view);
  const cacheWritesObserved = isRowCacheWritesObserved(
    all,
    registryUnsupported,
  );

  const dailyRates = daily.map((row) => {
    const hitRate = maybe(row["cache_hit_rate"]);
    return {
      ...row,
      uncached_input_rate: hitRate !== null ? Math.max(0, 100 - hitRate) : null,
      uncached_input_rate_n: num(row["tasks"]),
      cache_hit_rate_n: num(row["tasks"]),
      cache_cliff_rate_n: num(row["tasks"]),
    };
  });

  const dailyTokens = daily.map((row) => {
    const dayObserved =
      cacheWritesObserved && isRowCacheWritesObserved(row, registryUnsupported);
    const creation = num(row["cache_creation_input"]);
    const uncached = num(row["uncached_input"]);
    return {
      ...row,
      cached_input: num(row["cached_input"]),
      cache_creation_input: dayObserved ? creation : null,
      cache_write_split_measured: dayObserved ? 1 : 0,
      fresh_uncached: dayObserved ? Math.max(0, uncached - creation) : uncached,
    };
  });
  const dailyTokenColumns = buildDailyTokenColumns(cacheWritesObserved);

  const byModel = data["by_model"] ?? [];
  const cliffScale = niceRateMax(
    byModel.map((row) => num(row["cache_cliff_rate"])),
    25,
  );
  const modelBarRows = buildModelBarRows(
    byModel,
    cliffScale,
    registryUnsupported,
  );

  const lookupRows: Row[] = byModel.map((row) => {
    const writes5m = num(row["cache_creation_5m_tokens"]);
    const writes1h = num(row["cache_creation_1h_tokens"]);
    const observedWrites = isRowCacheWritesObserved(row, registryUnsupported);
    const ttlUnreported = !observedWrites || (writes5m === 0 && writes1h === 0);
    return {
      ...row,
      cohort_label: `${harnessLabel(row["harness"])} · ${orDash(row["model"])}`,
      cache_creation_input: observedWrites
        ? num(row["cache_creation_input"])
        : null,
      cache_creation_5m_tokens: ttlUnreported ? null : writes5m,
      cache_creation_1h_tokens: ttlUnreported ? null : writes1h,
    };
  });

  const uncachedSessions = data["uncached_sessions"] ?? [];

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} dataQ="Q16" />
      <HeadContext
        dataQ="Q16"
        rows={[
          { label: "Range", value: formatUtcRange(filters) },
          {
            label: "Tasks",
            value: `${plural(tasks, "root task")} ${taskScopeLabel(filters)}`,
          },
        ]}
      />

      <Section
        title="Cache hit, cache cliffs and daily input tokens"
        zone="series"
        dataQ="Q16"
      >
        <Panel
          title="Daily uncached input and cache cliff rates"
          source="daily"
          subtitle="Lower uncached input (100% − cache hit) and cache cliff rates are better (UTC days)"
          signals={["usage.cache_utilization", "context.cache_cliff"]}
          span={12}
          zone="series"
          dataQ="Q16"
          infoExtra={
            <p>
              Uncached input rate is 100% − cache hit rate so small cache-miss
              shifts stay legible alongside cache cliffs on an auto-fitted axis;
              exact cache hit percentages remain in the table below. A cache
              cliff marks a sharp mid-session drop in prompt cache reuse. Hollow
              points indicate low daily volume (fewer than {minRateN} tasks).
              Contributor note: omp is Oh My Pi.
            </p>
          }
        >
          <KeyStrip
            items={dailyRateKey(
              minRateN,
              hasRateIdleGaps(dailyRates, DAILY_RATE_SERIES),
            )}
          />
          <DailyChart
            rows={dailyRates}
            series={DAILY_RATE_SERIES}
            seriesKind="rate"
            height={180}
            max={100}
            markers={{ minN: minRateN }}
            format={fmtRateAxis}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_TABLE_RATE_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>

        <Panel
          title="Daily input tokens"
          source="daily"
          subtitle="Total prompt input tokens processed per day (UTC days)"
          signals={[
            "usage.input_tokens",
            "usage.uncached_input",
            "usage.cache_creation",
          ]}
          span={12}
          zone="series"
          dataQ="Q16"
        >
          <KeyStrip items={DAILY_INPUT_KEY} />
          <DailyChart
            rows={daily}
            series={DAILY_INPUT_SERIES}
            seriesKind="volume"
            height={160}
            format={fmtCount}
          />
          <TableView columns={dailyTokenColumns} rows={dailyTokens} />
        </Panel>
      </Section>

      <ContextDeltas
        all={all}
        trend={trend}
        cacheWritesObserved={cacheWritesObserved}
      />

      <Section
        title="Cache efficiency and uncached sessions"
        zone="breakdown"
        dataQ="Q17 Q18"
        hideContributors
      >
        <Panel
          title="Cache hit and cache cliff by model"
          source="by_model"
          subtitle="Higher cache hit and lower cache cliff rates are better by model"
          signals={["usage.cache_utilization", "context.cache_cliff"]}
          span={12}
          zone="breakdown"
          dataQ="Q17"
          hideContributors
          infoExtra={
            <p>
              Cache hit rate is the share of prompt input tokens served from
              prompt cache. Cache cliff rate is the share of tasks with a sharp
              mid-session drop in cache reuse. Unmeasured rows display — instead
              of an empty track. Expand any row for 5m/1h cache write TTL splits
              and explicit vs. inferred compaction counts. omp is Oh My Pi.
            </p>
          }
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[0],
                label: "Cache hit rate (0..100%, higher is better)",
              },
              {
                swatch: CHART_SERIES[2],
                label: `Cache cliff rate (0..${cliffScale}%, lower is better)`,
              },
              {
                swatch: "var(--color-raised)",
                label: "Unfilled track = 0% measured; — = unmeasured",
              },
            ]}
          />
          <TrackedBarList
            labelHeader="Harness · Model"
            barHeaders={[
              "Cache hit (0..100%)",
              `Cache cliff (0..${cliffScale}%)`,
            ]}
            columnHeaders={[
              "Tasks",
              "Cache writes (tokens)",
              "Compactions (exp / inf)",
            ]}
            rows={modelBarRows}
            empty="No context and cache rows in the selected range."
          />
        </Panel>

        <Panel
          title="Cache writes, compactions and re-reads"
          source="by_model"
          subtitle="Cache write tokens (5m / 1h TTL), compactions, and duplicate re-reads by model"
          signals={[
            "usage.cache_creation",
            "context.cache_ttl",
            "context.compaction",
          ]}
          span={12}
          zone="breakdown"
          dataQ="Q17"
          hideContributors
          infoExtra={
            <p>
              Short-lived (5m) and long-lived (1h) write token columns are left
              blank when a harness does not report cache lifetime splits.
              Explicit compactions come from harness events; inferred
              compactions reflect sharp mid-session context drops.
            </p>
          }
        >
          <DataTable
            columns={WRITES_COMPACTIONS_COLUMNS}
            rows={lookupRows}
            empty="No context and cache rows in the selected range."
          />
        </Panel>

        <Panel
          title="Uncached sessions"
          source="uncached_sessions"
          subtitle="Top sessions by uncached input tokens; open a link to inspect turns"
          signals={["usage.uncached_input", "usage.cache_utilization"]}
          span={12}
          zone="breakdown"
          dataQ="Q18"
          hideContributors
        >
          <FoldSection
            summary="Top uncached sessions"
            count={uncachedSessions.length}
            dataQ="Q18"
          >
            <DataTable
              columns={UNCACHED_SESSION_COLUMNS}
              rows={uncachedSessions}
              empty="No usage-active sessions in the selected range."
            />
          </FoldSection>
        </Panel>
      </Section>
    </>
  );
}

export default Context;
