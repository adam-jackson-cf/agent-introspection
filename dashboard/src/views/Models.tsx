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
import {
  toTrendState,
  type Filters,
  type Row,
  type TrendState,
} from "../contracts";
import {
  comparatorWindowLabels,
  FoldSection,
  HarnessName,
  HeadContext,
  KeyStrip,
  Kpi,
  Panel,
  RateValue,
  rateSeriesColumns,
  Section,
  useView,
  VerdictBanner,
  verdictFromData,
  ViewLink,
} from "../components";
import {
  allRow,
  bucketClassLabel,
  CHART_SERIES,
  effortLabel,
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  formatUtcRange,
  harnessLabel,
  maybe,
  num,
  orDash,
  plural,
  sentenceCase,
  serviceTierLabel,
  shortTime,
  TREND_STATE_LABELS,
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

function taskScopeLabel(filters: Filters): string {
  if (filters.project_bucket) return `in ${filters.project_bucket}`;
  const suffix = filters.include_unattributed ? " + unattributed" : "";
  if (filters.bucket_class && filters.bucket_class !== "all") {
    return `in ${bucketClassLabel(filters.bucket_class)}${suffix}`;
  }
  return `(all categories${suffix})`;
}

function cleanScopeLabel(filters: Filters): string {
  if (filters.project_bucket) return filters.project_bucket;
  const suffix = filters.include_unattributed ? " + unattributed" : "";
  if (filters.bucket_class && filters.bucket_class !== "all") {
    return `${bucketClassLabel(filters.bucket_class)}${suffix}`;
  }
  return `all categories${suffix}`;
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

const isWorseningEmerging = (r: number, p: number): boolean =>
  p === 0 ? r >= 0.05 : r / p >= 1.3 && r - p >= 0.05;

const isImprovingResolved = (r: number, p: number): boolean => {
  if (p <= 0 || p - r < 0.05) return false;
  const reduction = 1 - r / p;
  return reduction >= 0.7 || (reduction >= 0.5 && r <= 0.05);
};

const isImprovingPartial = (r: number, p: number): boolean =>
  p > 0 && r / p <= 0.7 && p - r >= 0.05;

function deriveSecondaryTrendState(
  recent: number | null,
  prior: number | null,
): TrendState {
  if (recent === null || prior === null) return "insufficient_history";
  const r = recent / 100;
  const p = prior / 100;
  if (isWorseningEmerging(r, p)) return "worsening_emerging";
  if (isImprovingResolved(r, p)) return "improving_resolved";
  if (isImprovingPartial(r, p)) return "improving_partial";
  return "persistent_flat";
}

const fmtThroughput = (value: number | null, enough: number): string =>
  enough === 1 && value !== null ? value.toFixed(0) : "—";

const DAILY_ERROR_SERIES: Series[] = [
  {
    key: "errored_rate",
    label: "Root task error",
    color: CHART_SERIES[0],
  },
  {
    key: "delegated_error_rate",
    label: "Delegated task error",
    color: CHART_SERIES[2],
  },
];

const DAILY_CLEAN_SERIES: Series[] = [
  {
    key: "structural_clean_rate",
    label: "Structural clean",
    color: CHART_SERIES[1],
  },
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

const dailyErrorSeriesKey = (minRateN: number, hasIdleGaps: boolean) => [
  { swatch: CHART_SERIES[0], label: "Root error" },
  { swatch: CHART_SERIES[2], label: "Delegated error" },
  {
    swatch: CHART_SERIES[0],
    hollow: true,
    label: `Hollow: < ${minRateN} tasks`,
  },
  ...(hasIdleGaps
    ? [
        {
          swatch: "var(--color-axis)",
          dashed: true,
          label: "Dashed: idle gap",
        },
      ]
    : []),
];

const dailyCleanSeriesKey = (minRateN: number, hasIdleGaps: boolean) => [
  { swatch: CHART_SERIES[1], label: "Structural clean" },
  {
    swatch: CHART_SERIES[1],
    hollow: true,
    label: `Hollow: < ${minRateN} tasks`,
  },
  ...(hasIdleGaps
    ? [
        {
          swatch: "var(--color-axis)",
          dashed: true,
          label: "Dashed: idle gap",
        },
      ]
    : []),
];

const computeErrorScale = (rows: Row[], key: string): number => {
  const maxRate = Math.max(5, ...rows.map((row) => num(row[key])));
  return Math.min(100, Math.ceil(maxRate));
};

const fmtRateAxis = (value: number | null): string =>
  fmtPct(value, value !== null && value > 0 && value < 10 ? 1 : 0);

const MODEL_EFFORT_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "effort",
    label: "Effort",
    render: (row) => effortLabel(row["effort"]),
  },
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
    key: "structural_clean_rate",
    label: "Structural clean",
    numeric: true,
    render: (row) =>
      String(row["harness"]) === "codex_exec" ? (
        ""
      ) : (
        <RateValue
          pct={maybe(row["structural_clean_rate"])}
          n={num(row["tasks"])}
        />
      ),
  },
  {
    key: "errored_rate",
    label: "Root error",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["errored_rate"])} n={num(row["tasks"])} />
    ),
  },
  {
    key: "duration_per_task",
    label: "Average duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["duration_per_task"])),
  },
  {
    key: "total_tokens",
    label: "Total tokens",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["total_tokens"])),
  },
  {
    key: "tokens_per_task",
    label: "Tokens per task",
    numeric: true,
    render: (row) => fmtTokens(maybe(row["tokens_per_task"])),
  },
  {
    key: "reasoning_tokens",
    label: "Reasoning tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["reasoning_tokens"])),
  },
  {
    key: "model_steps",
    label: "Model steps",
    numeric: true,
    render: (row) => fmtCount(num(row["model_steps"])),
  },
];

const PROVIDER_LATENCY_COLUMNS: Column[] = [
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "calls",
    label: "Calls",
    numeric: true,
    render: (row) => fmtCount(num(row["calls"])),
  },
  {
    key: "error_rate",
    label: "Error rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["error_rate"])}
        n={num(row["rated_calls"])}
        digits={2}
      />
    ),
  },
  {
    key: "disconnects",
    label: "Disconnects",
    numeric: true,
    render: (row) => fmtCount(num(row["disconnects"])),
  },
  {
    key: "mismatched_response_model",
    label: "Model mismatch",
    numeric: true,
    render: (row) => fmtCount(num(row["mismatched_response_model"])),
  },
  {
    key: "p50",
    label: "Median latency",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p50"])),
  },
  {
    key: "p95",
    label: "95th pct latency",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p95"])),
  },
  {
    key: "ttft_p50",
    label: "Median time to first token (TTFT)",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["ttft_p50"])),
  },
  {
    key: "ttft_p95",
    label: "95th pct TTFT",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["ttft_p95"])),
  },
  {
    key: "output_rate",
    label: "Output (tok/s)",
    numeric: true,
    render: (row) =>
      fmtThroughput(maybe(row["output_rate"]), num(row["enough_calls"])),
  },
  {
    key: "output_rate_p50",
    label: "Median rate (tok/s)",
    numeric: true,
    render: (row) =>
      fmtThroughput(
        maybe(row["output_rate_p50"]),
        num(row["enough_rate_calls"]),
      ),
  },
  {
    key: "output_rate_p10",
    label: "10th pct rate (tok/s)",
    numeric: true,
    render: (row) =>
      fmtThroughput(
        maybe(row["output_rate_p10"]),
        num(row["enough_rate_calls"]),
      ),
  },
  {
    key: "tps_p50",
    label: "Median generation rate",
    numeric: true,
    render: (row) =>
      fmtThroughput(maybe(row["tps_p50"]), num(row["enough_gen_calls"])),
  },
];

const PROVIDER_ERROR_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "error_class",
    label: "Error class",
    render: (row) => sentenceCase(String(row["error_class"] ?? "")),
  },
  {
    key: "n",
    label: "Calls",
    numeric: true,
    render: (row) => fmtCount(num(row["n"])),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const PROVIDER_RETRY_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "kind",
    label: "Attempt kind",
    render: (row) => sentenceCase(String(row["kind"] ?? "")),
  },
  {
    key: "events",
    label: "Events",
    numeric: true,
    render: (row) => fmtCount(num(row["events"])),
  },
  {
    key: "p50_seconds",
    label: "Median duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p50_seconds"])),
  },
  {
    key: "p95_seconds",
    label: "95th pct duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p95_seconds"])),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const DELEGATION_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => {
      const bucket = String(row["project_bucket"] ?? "");
      if (!bucket) return "—";
      return (
        <ViewLink view="models" filterPatch={{ project_bucket: bucket }}>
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
    key: "sessions",
    label: "Sessions",
    numeric: true,
    render: (row) => fmtCount(num(row["sessions"])),
  },
  {
    key: "delegation_calls",
    label: "Delegation calls",
    numeric: true,
    render: (row) => fmtCount(num(row["delegation_calls"])),
  },
  {
    key: "max_depth",
    label: "Max depth",
    numeric: true,
    render: (row) => fmtCount(num(row["max_depth"])),
  },
  {
    key: "child_sessions",
    label: "Child sessions",
    numeric: true,
    render: (row) => fmtCount(num(row["child_sessions"])),
  },
];

function fmtProbeRuns(row: Row): string {
  const runs = num(row["runs"]);
  const execErrors = num(row["exec_errors"]);
  if (execErrors <= 0) return fmtCount(runs);
  const completed =
    maybe(row["completed_runs"]) ?? Math.max(0, runs - execErrors);
  return `${fmtCount(completed)} / ${fmtCount(runs)} (${plural(execErrors, "exec error")})`;
}

const PROBE_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "runs",
    label: "Runs",
    numeric: true,
    render: (row) => fmtProbeRuns(row),
  },
  {
    key: "pass_rate",
    label: "Pass rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["pass_rate"])}
        n={maybe(row["completed_runs"]) ?? num(row["runs"])}
      />
    ),
  },
  {
    key: "avg_score",
    label: "Average score",
    numeric: true,
    render: (row) => fmtDecimal(maybe(row["avg_score"])),
  },
  {
    key: "proactive_pass_rate",
    label: "Proactive pass",
    numeric: true,
    render: (row) => fmtPct(maybe(row["proactive_pass_rate"])),
  },
  {
    key: "last_run_at",
    label: "Last run (UTC)",
    render: (row) => shortTime(row["last_run_at"]),
  },
];

function ModelsDeltas({
  all,
  trend,
  scopeLabel,
}: {
  all: Row;
  trend: Row;
  scopeLabel: string;
}) {
  const { filters } = useView();
  const comparator = comparatorWindowLabels(trend, filters.window_mode);
  const tasks = num(all["tasks"]);
  const delegatedTasks = num(all["delegated_tasks"]);
  const rootTrendState = toTrendState(trend["trend_state"]);
  const rootRecentRate = maybe(trend["recent_rate"]);
  const rootPriorRate = maybe(trend["prior_rate"]);
  const rootRecentTasks = num(trend["recent_tasks"]);

  const delRecentRate = maybe(trend["recent_delegated_error_rate"]);
  const delPriorRate = maybe(trend["prior_delegated_error_rate"]);
  const delTrendState = deriveSecondaryTrendState(delRecentRate, delPriorRate);

  const statesInView = [
    ...new Set<TrendState>([rootTrendState, delTrendState]),
  ];
  const deltaKeyItems =
    statesInView.length > 1
      ? statesInView.map((state) => ({
          glyph: TREND_STATE_MARKS[state],
          swatch: TREND_STATE_COLOR[state],
          label: TREND_STATE_LABELS[state],
          state,
        }))
      : [];

  return (
    <Section
      title="Reliability summary"
      zone="deltas"
      dataQ="Q13"
      strip
      columns={4}
      keySlot={
        deltaKeyItems.length > 0 ? (
          <KeyStrip items={deltaKeyItems} />
        ) : undefined
      }
    >
      <Kpi
        title="Trend gate: Root error"
        source={["trend", "kpi"]}
        dataQ="Q13"
        trendState={rootTrendState}
        value={fmtPct(rootRecentRate)}
        detail={fmtDeltaPp(rootRecentRate, rootPriorRate, rootRecentTasks)}
        n={rootRecentTasks}
        signals={["task.count"]}
        span={1}
        infoExtra={
          <div>
            <strong>{comparator.comparison} gate</strong>
            <p>
              Recent: {fmtPct(rootRecentRate)} ({fmtCount(rootRecentTasks)}{" "}
              tasks) · Prior: {fmtPct(rootPriorRate)} (
              {fmtCount(num(trend["prior_tasks"]))} tasks).
            </p>
            <p>
              Selected range: {fmtPct(maybe(all["errored_rate"]))} (
              {fmtCount(num(all["errored_tasks"]))} of {fmtCount(tasks)} tasks).
            </p>
          </div>
        }
      />
      <Kpi
        title="Trend gate: Delegated error"
        source={["trend", "kpi"]}
        dataQ="Q13"
        trendState={delTrendState}
        value={fmtPct(delRecentRate)}
        detail={fmtDeltaPp(delRecentRate, delPriorRate, delegatedTasks)}
        n={delegatedTasks}
        signals={["models.delegation"]}
        span={1}
        infoExtra={
          <div>
            <strong>{comparator.comparison} delegated gate</strong>
            <p>
              Recent: {fmtPct(delRecentRate)} · Prior: {fmtPct(delPriorRate)}.
            </p>
            <p>
              Selected range: {fmtPct(maybe(all["delegated_error_rate"]))} (
              {fmtCount(num(all["delegated_errored_tasks"]))} of{" "}
              {fmtCount(delegatedTasks)} delegated tasks).
            </p>
          </div>
        }
      />
      <Kpi
        title="Structural clean"
        source="kpi"
        dataQ="Q13"
        value={fmtPct(maybe(all["structural_clean_rate"]))}
        detail={`${fmtCount(num(all["structural_clean_tasks"]))} of ${fmtCount(tasks)} tasks (${scopeLabel})`}
        n={tasks}
        signals={["task.count"]}
        span={1}
        infoExtra={
          <div>
            <strong>Interactive hygiene check</strong>
            <p>
              Structural clean measures the share of tasks in the active
              category or bucket scope passing outcome-free interactive
              provenance and timing hygiene checks (excluding synthetic or
              automated noise).
            </p>
          </div>
        }
      />
      <Kpi
        title="Tasks with subagents"
        source="kpi"
        dataQ="Q13"
        value={fmtPct(maybe(all["delegated_task_share_rate"]))}
        detail={`${fmtCount(delegatedTasks)} of ${fmtCount(tasks)} tasks`}
        n={tasks}
        signals={["models.delegation"]}
        span={1}
        infoExtra={
          <div>
            <strong>Subagent delegation volume</strong>
            <p>
              {fmtCount(num(all["delegations"]))} delegation calls across{" "}
              {fmtCount(delegatedTasks)} tasks in the selected range. Subagent
              token share is tracked on the Cost view.
            </p>
          </div>
        }
      />
    </Section>
  );
}

const rowsOf = (data: Record<string, Row[]>, key: string): Row[] =>
  data[key] ?? [];

const computeTokensScale = (cohorts: Row[]): number => {
  const maxTokensPerTask = Math.max(
    0,
    ...cohorts.map((row) => num(row["tokens_per_task"])),
  );
  if (maxTokensPerTask <= 0) return 100_000;
  const power = 10 ** Math.floor(Math.log10(maxTokensPerTask));
  const step = [1, 2, 5, 10].find(
    (candidate) => candidate * power >= maxTokensPerTask,
  )!;
  return step * power;
};

function buildCohortBarRows(
  visibleCohorts: Row[],
  tokensScale: number,
  errorScale: number,
): TrackedBarRow[] {
  return visibleCohorts.map((row, index) => {
    const harness = String(row["harness"] ?? "");
    const isCodexExec = harness === "codex_exec";
    const model = orDash(row["model"]);
    const effort = effortLabel(row["effort"]);
    const tier = serviceTierLabel(row["service_tier"]);
    const labelText = `${harnessLabel(harness)} · ${model} (${effort}, ${tier})`;
    const tokensPerTask = maybe(row["tokens_per_task"]);
    const cleanRate = isCodexExec ? null : maybe(row["structural_clean_rate"]);
    const errorRate = maybe(row["errored_rate"]);
    const rowTasks = num(row["tasks"]);
    return {
      key: `${harness}-${model}-${String(row["effort"] ?? "")}-${String(row["service_tier"] ?? "")}-${index}`,
      label: labelText,
      bars: [
        {
          value: tokensPerTask,
          max: tokensScale,
          color: CHART_SERIES[2],
          label: fmtTokens(tokensPerTask),
          title: `Tokens per task: ${fmtTokens(tokensPerTask)} (${fmtTokens(maybe(row["total_tokens"]))} total tokens)`,
        },
        {
          value: cleanRate,
          max: 100,
          color: CHART_SERIES[1],
          label: cleanRate !== null ? fmtPct(cleanRate) : "—",
          title: isCodexExec
            ? "Structural clean is unmeasured for non-interactive Codex Exec runs"
            : `Structural clean: ${fmtPct(cleanRate)} (${fmtCount(num(row["structural_clean_tasks"]))} of ${fmtCount(rowTasks)} tasks)`,
        },
        {
          value: errorRate,
          max: errorScale,
          color: CHART_SERIES[0],
          label: errorRate !== null ? fmtPct(errorRate) : "—",
          title: `Root error: ${fmtPct(errorRate)} (${fmtCount(num(row["errored_tasks"]))} of ${fmtCount(rowTasks)} tasks)`,
        },
      ],
      columns: [
        rowTasks < 20 ? `${fmtCount(rowTasks)} (low n)` : fmtCount(rowTasks),
      ],
      detail: [
        { label: "Tokens per task", value: fmtTokens(tokensPerTask) },
        { label: "Total tokens", value: fmtTokens(maybe(row["total_tokens"])) },
        {
          label: "Structural clean",
          value: isCodexExec
            ? "Not applicable for non-interactive Codex Exec runs"
            : `${fmtPct(cleanRate)} (${fmtCount(num(row["structural_clean_tasks"]))} / ${fmtCount(rowTasks)} tasks)`,
        },
        {
          label: "Root error",
          value: `${fmtPct(errorRate)} (${fmtCount(num(row["errored_tasks"]))} / ${fmtCount(rowTasks)} tasks)`,
        },
        {
          label: "Average duration",
          value: fmtSeconds(maybe(row["duration_per_task"])),
        },
        {
          label: "Reasoning tokens",
          value: fmtCount(num(row["reasoning_tokens"])),
        },
        { label: "Model steps", value: fmtCount(num(row["model_steps"])) },
      ],
    };
  });
}

const errorRateDigits = (errorRate: number | null): number =>
  errorRate !== null && errorRate > 0 && errorRate < 1 ? 2 : 1;

function fmtCallErrors(
  failed: number | null,
  ratedCalls: number,
  errorRate: number | null,
): string {
  if (ratedCalls <= 0) return "Unavailable (n=0)";
  const digits = errorRateDigits(errorRate);
  if (failed === null) return fmtPct(errorRate, digits);
  if (failed === 0) return `0 / ${fmtCount(ratedCalls)}`;
  return `${fmtCount(failed)} / ${fmtCount(ratedCalls)} (${fmtPct(errorRate, digits)})`;
}

function fmtCallErrorFraction(
  failed: number | null,
  ratedCalls: number,
): string {
  if (ratedCalls <= 0 || failed === null) return "—";
  return `${fmtCount(failed)} / ${fmtCount(ratedCalls)}`;
}

const computeTtftScale = (rows: Row[]): number => {
  const maxObservedTtft = Math.max(
    0,
    ...rows.map((row) =>
      Math.max(maybe(row["ttft_p50"]) ?? 0, maybe(row["ttft_p95"]) ?? 0),
    ),
  );
  return Math.max(10, Math.ceil(maxObservedTtft));
};

const computeTpsScale = (rows: Row[]): number => {
  const maxObservedTps = Math.max(
    0,
    ...rows.map((row) =>
      num(row["enough_calls"]) === 1 ? (maybe(row["output_rate"]) ?? 0) : 0,
    ),
  );
  return Math.max(120, Math.ceil(maxObservedTps / 20) * 20);
};

function buildLatencyBars(args: {
  ttftP50: number | null;
  ttftP95: number | null;
  throughput: number | null;
  errorRate: number | null;
  maxTtft: number;
  maxTps: number;
  errorScale: number;
  errorSummary: string;
}) {
  const {
    ttftP50,
    ttftP95,
    throughput,
    errorRate,
    maxTtft,
    maxTps,
    errorScale,
    errorSummary,
  } = args;
  return [
    {
      value: ttftP50,
      tick: ttftP50 !== null ? ttftP95 : null,
      max: maxTtft,
      color: CHART_SERIES[0],
      label: fmtSeconds(ttftP50),
      title:
        ttftP50 !== null
          ? `Median time to first token (TTFT) ${fmtSeconds(ttftP50)} · 95th pct ${fmtSeconds(ttftP95)} (lower is better)`
          : "Time to first token (TTFT) is unmeasured for this model",
    },
    {
      value: throughput,
      max: maxTps,
      color: CHART_SERIES[1],
      label: throughput !== null ? `${throughput.toFixed(0)} tok/s` : "—",
      title:
        throughput !== null
          ? `Output throughput: ${throughput.toFixed(0)} tok/s (higher is better)`
          : "Output throughput is unmeasured (requires at least 5 timed calls)",
    },
    {
      value: errorRate,
      max: errorScale,
      color: CHART_SERIES[2],
      label: fmtPct(errorRate, errorRateDigits(errorRate)),
      title: `Call error rate: ${errorSummary}`,
    },
  ];
}

function buildLatencyBarRows(
  visibleLatency: Row[],
  maxTtft: number,
  maxTps: number,
  errorScale: number,
): TrackedBarRow[] {
  return visibleLatency.map((row, index) => {
    const model = orDash(row["model"]);
    const calls = num(row["calls"]);
    const ratedCalls = num(row["rated_calls"]);
    const failed = maybe(row["failed"]);
    const errorRate = ratedCalls > 0 ? maybe(row["error_rate"]) : null;
    const ttftP50 = maybe(row["ttft_p50"]);
    const ttftP95 = maybe(row["ttft_p95"]);
    const throughput =
      num(row["enough_calls"]) === 1 ? maybe(row["output_rate"]) : null;
    const errorSummary = fmtCallErrors(failed, ratedCalls, errorRate);
    return {
      key: `${model}-${index}`,
      label: model,
      bars: buildLatencyBars({
        ttftP50,
        ttftP95,
        throughput,
        errorRate,
        maxTtft,
        maxTps,
        errorScale,
        errorSummary,
      }),
      columns: [fmtCount(calls), fmtCallErrorFraction(failed, ratedCalls)],
      detail: [
        { label: "Calls", value: fmtCount(calls) },
        { label: "Failed calls", value: errorSummary },
        {
          label: "Median time to first token (TTFT)",
          value: fmtSeconds(ttftP50),
        },
        { label: "95th pct TTFT", value: fmtSeconds(ttftP95) },
        { label: "Median latency", value: fmtSeconds(maybe(row["p50"])) },
        { label: "95th pct latency", value: fmtSeconds(maybe(row["p95"])) },
        {
          label: "Output throughput",
          value: throughput !== null ? `${throughput.toFixed(0)} tok/s` : "—",
        },
        {
          label: "Disconnects",
          value: fmtCount(num(row["disconnects"])),
        },
        {
          label: "Model mismatches",
          value: fmtCount(num(row["mismatched_response_model"])),
        },
      ],
    };
  });
}

export function Models({ data }: { data: Record<string, Row[]> }) {
  const { filters, minRateN } = useView();
  const all = allRow(data["kpi"]);
  const trend = rowsOf(data, "trend")[0] ?? {};
  const daily = rowsOf(data, "daily");
  const tasks = num(all["tasks"]);
  const bucketFiltered = Boolean(
    filters.project_bucket ||
      (filters.bucket_class && filters.bucket_class !== "all"),
  );
  const scopeLabel = cleanScopeLabel(filters);

  const dailyRates = daily.map((row) => ({
    ...row,
    structural_clean_rate_n: num(row["tasks"]),
    errored_rate_n: num(row["tasks"]),
    delegated_error_rate_n: num(row["delegated_tasks"]),
  }));

  const byModelEffort = rowsOf(data, "by_model_effort");
  const visibleCohorts = byModelEffort.slice(0, 15);
  const tokensScale = computeTokensScale(visibleCohorts);
  const tokensScaleLabel = fmtTokens(tokensScale);
  const cohortErrorScale = computeErrorScale(visibleCohorts, "errored_rate");
  const cohortRows = buildCohortBarRows(
    visibleCohorts,
    tokensScale,
    cohortErrorScale,
  );
  const providerLatency = rowsOf(data, "provider_latency");
  const visibleLatency = providerLatency.slice(0, 15);
  const maxTtft = computeTtftScale(visibleLatency);
  const maxTps = computeTpsScale(visibleLatency);
  const latencyErrorScale = computeErrorScale(visibleLatency, "error_rate");
  const latencyBarRows = buildLatencyBarRows(
    visibleLatency,
    maxTtft,
    maxTps,
    latencyErrorScale,
  );

  const providerErrors = rowsOf(data, "provider_errors");
  const providerRetries = rowsOf(data, "provider_retries");
  const delegationSummary = rowsOf(data, "delegation_summary");
  const probeSummary = rowsOf(data, "probe_summary");

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} dataQ="Q13" />
      <HeadContext
        dataQ="Q13"
        rows={[
          { label: "Range", value: formatUtcRange(filters) },
          {
            label: "Tasks",
            value: `${plural(tasks, "root task")} ${taskScopeLabel(filters)}`,
          },
        ]}
      />

      <Section zone="series" dataQ="Q13">
        <Panel
          title="Daily model error rates"
          source="daily"
          subtitle="Lower is better · root and delegated task error rates (UTC days)"
          signals={["task.count", "models.delegation"]}
          span={6}
          zone="series"
          dataQ="Q13"
          infoExtra={
            <p>
              The y-axis auto-fits to daily error rates so small shifts stay
              legible. Hollow points mark days with fewer than {minRateN} tasks.
              Contributor note: omp is Oh My Pi.
            </p>
          }
        >
          <KeyStrip
            items={dailyErrorSeriesKey(
              minRateN,
              hasRateIdleGaps(dailyRates, DAILY_ERROR_SERIES),
            )}
          />
          <DailyChart
            rows={dailyRates}
            series={DAILY_ERROR_SERIES}
            seriesKind="rate"
            height={200}
            max={100}
            markers={{ minN: minRateN }}
            format={fmtRateAxis}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_ERROR_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>

        <Panel
          title="Daily structural clean share"
          source="daily"
          subtitle="Higher is better · share of tasks passing hygiene checks (UTC days)"
          signals={["task.count"]}
          span={6}
          zone="series"
          dataQ="Q13"
          infoExtra={
            <p>
              Structural clean measures the daily share of tasks in the active
              category or bucket scope passing interactive provenance and timing
              hygiene checks; it intentionally ignores tool errors and
              verification outcomes.
            </p>
          }
        >
          <KeyStrip
            items={dailyCleanSeriesKey(
              minRateN,
              hasRateIdleGaps(dailyRates, DAILY_CLEAN_SERIES),
            )}
          />
          <DailyChart
            rows={dailyRates}
            series={DAILY_CLEAN_SERIES}
            seriesKind="rate"
            height={200}
            max={100}
            fixed
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 0)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_CLEAN_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>
      </Section>

      <ModelsDeltas all={all} trend={trend} scopeLabel={scopeLabel} />

      <Section
        title="Model cohorts, latency and orchestration"
        zone="breakdown"
        dataQ="Q14 Q15"
        hideContributors
      >
        <Panel
          title="Task-level cohorts"
          source="by_model_effort"
          subtitle={
            bucketFiltered
              ? "Compare tokens per task, structural clean rate, and root error rate across harness, model, effort, and service tier"
              : "Compare tokens per task, structural clean rate, and root error rate across all categories; filter by project bucket for matched comparisons"
          }
          signals={["task.count", "effort.level", "effort.reasoning_tokens"]}
          span={12}
          zone="breakdown"
          dataQ="Q14"
          hideContributors
          infoExtra={
            <p>
              Structural clean is unmeasured (—) for Codex Exec cohorts because
              non-interactive headless runs are not scored for interactive
              structural cleanliness. omp is Oh My Pi. Expand any row for exact
              figures.
            </p>
          }
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[2],
                label: `Tokens per task (0..${tokensScaleLabel} tokens, lower is better)`,
              },
              {
                swatch: CHART_SERIES[1],
                label:
                  "Structural clean (0..100%, higher is better; — = unmeasured)",
              },
              {
                swatch: CHART_SERIES[0],
                label: `Root error (0..${cohortErrorScale}%, lower is better)`,
              },
              {
                swatch: "var(--color-raised)",
                label: "Unfilled track = 0% measured; — = unmeasured",
              },
            ]}
          />
          <TrackedBarList
            labelHeader="Harness · Model (Effort, Service tier)"
            barHeaders={[
              `Tokens per task (0..${tokensScaleLabel})`,
              "Structural clean (0..100%)",
              `Root error (0..${cohortErrorScale}%)`,
            ]}
            columnHeaders={["Tasks"]}
            rows={cohortRows}
            empty="No model and effort cohorts in the selected range."
          />
        </Panel>

        <Panel
          title="Call-level latency, throughput and errors"
          source="provider_latency"
          subtitle="Model call responsiveness, generation speed, and call error rate across selected harnesses"
          signals={[
            "provider.latency",
            "provider.ttft",
            "provider.throughput",
            "provider.calls",
            "provider.error_rate",
            "provider.model_conformance",
          ]}
          span={12}
          zone="breakdown"
          dataQ="Q14"
          hideContributors
          infoExtra={
            <p>
              Time to first token (TTFT) measures time from request start to
              first output token (median bar and 95th percentile tick; lower is
              better). Output throughput requires at least 5 timed calls.
              Unmeasured cells display — instead of an empty bar track. omp is
              Oh My Pi.
            </p>
          }
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[0],
                label: `Median TTFT bar / 95th pct tick (0..${maxTtft} s, lower is better)`,
              },
              {
                swatch: CHART_SERIES[1],
                label: `Throughput (0..${maxTps} tok/s, higher is better)`,
              },
              {
                swatch: CHART_SERIES[2],
                label: `Error rate (0..${latencyErrorScale}%, lower is better)`,
              },
              {
                swatch: "var(--color-raised)",
                label: "Unfilled track = 0% measured; — = unmeasured",
              },
            ]}
          />
          <TrackedBarList
            labelHeader="Model"
            barHeaders={[
              `Median TTFT (0..${maxTtft} s)`,
              `Throughput (0..${maxTps} tok/s)`,
              `Error rate (0..${latencyErrorScale}%)`,
            ]}
            columnHeaders={["Calls", "Errors"]}
            rows={latencyBarRows}
            empty="No provider latency rows in the selected range."
          />
          <FoldSection
            summary="Provider latency and throughput table"
            count={providerLatency.length}
            dataQ="Q14"
          >
            <DataTable
              columns={PROVIDER_LATENCY_COLUMNS}
              rows={providerLatency}
              empty="No provider latency rows in the selected range."
            />
          </FoldSection>
        </Panel>

        <Panel
          title="Provider retries"
          source="provider_retries"
          subtitle="Recorded model call retry attempts grouped by harness, model, and attempt kind (tracked at harness and model level)"
          signals={["provider.retries"]}
          span={12}
          zone="breakdown"
          dataQ="Q14"
          hideContributors
          infoExtra={
            <p>
              Retry attempts are tracked at harness and model level across the
              selected time range, independent of project bucket or category
              filters.
            </p>
          }
        >
          {providerRetries.length === 0 ? (
            <p className="empty">Zero recorded retry attempts in scope.</p>
          ) : (
            <DataTable
              columns={PROVIDER_RETRY_COLUMNS}
              rows={providerRetries}
              empty="Zero recorded retry attempts in scope."
            />
          )}
        </Panel>

        <Panel
          title="Model detail tables"
          subtitle="Full sortable cohort, provider error, delegation depth, and canary probe tables"
          signals={[
            "task.count",
            "provider.error_rate",
            "models.delegation",
            "models.probes",
          ]}
          span={12}
          zone="breakdown"
          dataQ="Q14 Q15"
          hideContributors
        >
          <FoldSection
            summary="Model and effort table"
            source="by_model_effort"
            count={byModelEffort.length}
            dataQ="Q14"
          >
            <DataTable
              label="Model and effort table"
              columns={MODEL_EFFORT_COLUMNS}
              rows={byModelEffort}
              empty="No model and effort rows in the selected range."
            />
          </FoldSection>

          <FoldSection
            summary="Provider errors"
            source="provider_errors"
            count={providerErrors.length}
            dataQ="Q14"
          >
            <DataTable
              label="Provider errors"
              columns={PROVIDER_ERROR_COLUMNS}
              rows={providerErrors}
              empty="Zero failed model calls in scope."
            />
          </FoldSection>

          <FoldSection
            summary="Delegation topology"
            source="delegation_summary"
            count={delegationSummary.length}
            dataQ="Q15"
          >
            <DataTable
              label="Delegation topology"
              columns={DELEGATION_COLUMNS}
              rows={delegationSummary}
              empty="No delegated sessions in the selected range."
            />
          </FoldSection>

          <FoldSection
            summary="Canary probes"
            source="probe_summary"
            count={probeSummary.length}
            dataQ="Q15"
          >
            <DataTable
              label="Canary probes"
              columns={PROBE_COLUMNS}
              rows={probeSummary}
              empty="Zero canary probe runs in the selected range."
            />
          </FoldSection>
        </Panel>
      </Section>
    </>
  );
}

export default Models;
