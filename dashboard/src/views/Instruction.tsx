import {
  DailyChart,
  DataTable,
  idleBridges,
  TableView,
  TrackedBarList,
  type Column,
  type TrackedBarRow,
} from "../charts";
import {
  toTrendState,
  TREND_STATE_LABELS,
  type Filters,
  type Row,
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
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtRatio,
  formatHarnesses,
  formatUtcRange,
  loadKindLabel,
  maybe,
  num,
  orDash,
  plural,
  shortTime,
} from "../format";

const DAY_MS = 86_400_000;

const DAILY_RATE_SERIES = [
  {
    key: "ignored_instruction_rate",
    label: "Ignored instructions",
    color: CHART_SERIES[0],
  },
  {
    key: "missed_context_rate",
    label: "Missed context",
    color: CHART_SERIES[2],
  },
];

const DAILY_LOADS_SERIES = [
  {
    key: "instruction_load_calls",
    label: "Instruction loads",
    color: CHART_SERIES[0],
  },
];

const DAILY_COMPACTION_SERIES = [
  {
    key: "explicit_compactions",
    label: "Explicit compaction",
    color: CHART_SERIES[1],
  },
  {
    key: "inferred_compactions",
    label: "Inferred compaction",
    color: CHART_SERIES[2],
  },
];

function taskScopeLabel(filters: Filters): string {
  if (filters.project_bucket) return `root tasks in ${filters.project_bucket}`;
  const base =
    filters.bucket_class && filters.bucket_class !== "all"
      ? bucketClassLabel(filters.bucket_class)
      : "all categories";
  const suffix = filters.include_unattributed ? " + unattributed" : "";
  return `root tasks (${base}${suffix})`;
}

function formatLabelledCoverage(labelledDen: number, tasks: number): string {
  if (tasks <= 0) return plural(labelledDen, "labelled prompt");
  const pct = (labelledDen / tasks) * 100;
  const lowNote = labelledDen / tasks < 0.2 ? " (low label coverage)" : "";
  return `${fmtCount(labelledDen)} of ${fmtCount(tasks)} tasks (${fmtPct(pct)})${lowNote}`;
}

function formatTrendDetail(
  trend: Row | undefined,
  recent: number | null,
  prior: number | null,
): string {
  if (recent === null || prior === null) return "Insufficient history";
  const diff = recent - prior;
  const sign = diff > 0 ? "+" : "";
  const recentDen = num(trend?.["recent_den"]);
  const recentTasks = num(trend?.["recent_tasks"]);
  const baseText =
    recentDen > 0
      ? ` · ${fmtCount(recentDen)} labelled`
      : recentTasks > 0
        ? ` · ${plural(recentTasks, "task")}`
        : "";
  return `${sign}${diff.toFixed(1)} pp${baseText}`;
}

function hasRateIdleGaps(rows: Row[]): boolean {
  if (rows.length < 2) return false;
  const dayNums = rows
    .map((row) => Date.parse(`${String(row["day"] ?? "")}T00:00:00Z`))
    .filter((ms) => Number.isFinite(ms))
    .toSorted((a, b) => a - b);
  for (let i = 1; i < dayNums.length; i += 1) {
    if (dayNums[i]! - dayNums[i - 1]! > DAY_MS) return true;
  }
  return DAILY_RATE_SERIES.some((entry) => {
    const pts = rows.map((row, idx) => [idx, maybe(row[entry.key])] as const);
    return idleBridges(pts).length > 0;
  });
}

function buildTargetRows(
  rows: Row[],
  maxLoads: number,
  maxChars: number,
): TrackedBarRow[] {
  return rows.slice(0, 10).map((row) => {
    const target = orDash(row["target_name"]);
    const loads = num(row["loads"]);
    const chars = num(row["context_chars"]);
    return {
      key: `${String(row["load_kind"] ?? "")}-${target}`,
      ariaLabel: target,
      label: (
        <span className="bucket-key" title={target}>
          {target}
        </span>
      ),
      bars: [
        {
          value: loads,
          max: maxLoads,
          color: CHART_SERIES[0],
          label: plural(loads, "load"),
          title: plural(loads, "load"),
        },
        {
          value: chars,
          max: maxChars,
          color: CHART_SERIES[2],
          label: fmtCount(chars),
          title: `${fmtCount(chars)} characters loaded`,
        },
      ],
      columns: [fmtCount(num(row["sessions"]))],
      detail: [
        { label: "Kind", value: loadKindLabel(row["load_kind"]) },
        { label: "Loads", value: plural(loads, "load") },
        { label: "Characters loaded", value: fmtCount(chars) },
        {
          label: "Average characters",
          value: fmtCount(maybe(row["avg_context_chars"])),
        },
        { label: "Harnesses", value: formatHarnesses(row["harnesses"]) },
        { label: "Last seen (UTC)", value: shortTime(row["last_seen"]) },
      ],
    };
  });
}

function formatPromptFraction(count: number, labelled: number): string {
  if (labelled <= 0) return "No labelled prompts";
  return `${fmtCount(count)} / ${plural(labelled, "labelled prompt")}`;
}

function formatRateBarTitle(
  rate: number | null,
  count: number,
  labelled: number,
  kind: string,
): string {
  if (rate === null) return "Unmeasured: 0 labelled prompts";
  return `${fmtPct(rate)} ${kind} (${formatPromptFraction(count, labelled)})`;
}

function bucketLabelNode(bucket: string) {
  if (!bucket) return "—";
  return (
    <ViewLink view="instruction" filterPatch={{ project_bucket: bucket }}>
      <span className="bucket-key" title={`Filter Instruction to ${bucket}`}>
        {bucket}
      </span>
    </ViewLink>
  );
}

function buildBucketComplianceRows(
  rows: Row[],
  maxLoadsPerTask: number,
  maxIgnored: number,
  maxMissed: number,
): TrackedBarRow[] {
  return rows.slice(0, 10).map((row) => {
    const bucket = String(row["project_bucket"] ?? "");
    const tasksCount = num(row["tasks"]);
    const loadsPerTask = tasksCount > 0 ? maybe(row["loads_per_task"]) : null;
    const labelled = num(row["corrected_next_den"]);
    const ignoredCount = num(row["ignored_instruction_tasks"]);
    const missedCount = num(row["missed_context_tasks"]);
    const ignoredRate =
      labelled > 0 ? maybe(row["ignored_instruction_rate"]) : null;
    const missedRate = labelled > 0 ? maybe(row["missed_context_rate"]) : null;
    return {
      key: `${bucket}-${String(row["bucket_class"] ?? "")}`,
      ariaLabel: bucket || "Unknown bucket",
      label: bucketLabelNode(bucket),
      bars: [
        {
          value: loadsPerTask,
          max: maxLoadsPerTask,
          color: CHART_SERIES[0],
          label: fmtDecimal(loadsPerTask, 1),
          title:
            loadsPerTask === null
              ? "Unmeasured: 0 tasks"
              : `${fmtDecimal(loadsPerTask, 2)} loads per task`,
        },
        {
          value: ignoredRate,
          max: maxIgnored,
          color: CHART_SERIES[0],
          label: fmtPct(ignoredRate),
          title: formatRateBarTitle(
            ignoredRate,
            ignoredCount,
            labelled,
            "ignored",
          ),
        },
        {
          value: missedRate,
          max: maxMissed,
          color: CHART_SERIES[2],
          label: fmtPct(missedRate),
          title: formatRateBarTitle(
            missedRate,
            missedCount,
            labelled,
            "missed context",
          ),
        },
      ],
      columns: [fmtCount(tasksCount), fmtCount(labelled)],
      detail: [
        { label: "Class", value: bucketClassLabel(row["bucket_class"]) },
        {
          label: "Total loads",
          value: plural(num(row["instruction_load_calls"]), "load"),
        },
        {
          label: "Ignored instructions",
          value: formatPromptFraction(ignoredCount, labelled),
        },
        {
          label: "Missed context",
          value: formatPromptFraction(missedCount, labelled),
        },
        { label: "Compactions", value: fmtCount(num(row["compaction_count"])) },
      ],
    };
  });
}

const DAILY_VOLUME_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "instruction_load_calls", label: "Loads", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "explicit_compactions",
    label: "Explicit compactions",
    numeric: true,
  },
  {
    key: "inferred_compactions",
    label: "Inferred compactions",
    numeric: true,
  },
];

const TOP_TARGETS_COLUMNS: Column[] = [
  {
    key: "load_kind",
    label: "Kind",
    render: (row) => loadKindLabel(row["load_kind"]),
  },
  {
    key: "target_name",
    label: "Target",
    render: (row) => (
      <span className="bucket-key">{orDash(row["target_name"])}</span>
    ),
  },
  { key: "loads", label: "Loads", numeric: true },
  { key: "sessions", label: "Sessions", numeric: true },
  {
    key: "harnesses",
    label: "Harnesses",
    render: (row) => formatHarnesses(row["harnesses"]),
  },
  {
    key: "context_chars",
    label: "Characters loaded",
    numeric: true,
    render: (row) => fmtCount(maybe(row["context_chars"])),
  },
  {
    key: "avg_context_chars",
    label: "Average chars",
    numeric: true,
    render: (row) => fmtCount(maybe(row["avg_context_chars"])),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const LOADS_BY_KIND_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "load_kind",
    label: "Load kind",
    render: (row) => loadKindLabel(row["load_kind"]),
  },
  { key: "loads", label: "Loads", numeric: true },
  { key: "sessions", label: "Sessions", numeric: true },
  { key: "unique_targets", label: "Targets", numeric: true },
  {
    key: "context_chars",
    label: "Characters loaded",
    numeric: true,
    render: (row) => fmtCount(maybe(row["context_chars"])),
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
        <ViewLink view="instruction" filterPatch={{ project_bucket: bucket }}>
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
  { key: "instruction_load_calls", label: "Loads", numeric: true },
  {
    key: "loads_per_task",
    label: "Loads / task",
    numeric: true,
    render: (row) => fmtDecimal(maybe(row["loads_per_task"])),
  },
  {
    key: "ignored_instruction_rate",
    label: "Ignored instructions",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["ignored_instruction_rate"])}
        n={num(row["corrected_next_den"])}
      />
    ),
  },
  {
    key: "missed_context_rate",
    label: "Missed context",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["missed_context_rate"])}
        n={num(row["corrected_next_den"])}
      />
    ),
  },
  { key: "compaction_count", label: "Compactions", numeric: true },
];

function TrendGateInfo({ trend }: { trend: Row | undefined }) {
  const { filters } = useView();
  const recent = maybe(trend?.["recent_rate"]);
  const prior = maybe(trend?.["prior_rate"]);
  const state = toTrendState(trend?.["trend_state"]);
  const labels = comparatorWindowLabels(trend, filters.window_mode);
  return (
    <>
      <div>
        <strong>{TREND_STATE_LABELS[state]}</strong> (
        {labels.comparison.toLowerCase()})
      </div>
      <div>
        {labels.recentLabel}: {fmtPct(recent)} · {labels.priorLabel}:{" "}
        {fmtPct(prior)} · Ratio: {fmtRatio(maybe(trend?.["rate_ratio"]))}
      </div>
      <div>
        Window base: {fmtCount(num(trend?.["recent_tasks"]))} recent /{" "}
        {fmtCount(num(trend?.["prior_tasks"]))} prior tasks across{" "}
        {fmtCount(num(trend?.["active_days"]))} active days.
      </div>
    </>
  );
}

function InstructionBreakdown({
  topTargets,
  loadsByKind,
  byBucket,
}: {
  topTargets: Row[];
  loadsByKind: Row[];
  byBucket: Row[];
}) {
  const maxTargetLoads = Math.max(
    1,
    ...topTargets.map((row) => num(row["loads"])),
  );
  const maxTargetChars = Math.max(
    1,
    ...topTargets.map((row) => num(row["context_chars"])),
  );
  const maxLoadsPerTask = Math.max(
    5,
    Math.ceil(
      Math.max(0, ...byBucket.map((row) => num(row["loads_per_task"]))),
    ),
  );
  const maxIgnored = Math.max(
    20,
    Math.ceil(
      Math.max(
        0,
        ...byBucket.map((row) => num(row["ignored_instruction_rate"])),
      ),
    ),
  );
  const maxMissed = Math.max(
    5,
    Math.ceil(
      Math.max(0, ...byBucket.map((row) => num(row["missed_context_rate"]))),
    ),
  );

  return (
    <Section
      title="Instruction targets and bucket compliance"
      zone="breakdown"
      dataQ="Q8 Q9"
      hideContributors
    >
      <Panel
        title="Top instruction targets"
        source="top_targets"
        subtitle="Raw load events across all sessions (see info for root-task scope)"
        signals={["instruction.loads"]}
        span={12}
        zone="breakdown"
        dataQ="Q8"
        hideContributors
        infoExtra={
          <>
            <div>
              Counts raw target load events across skills, plugins, hooks, and
              instruction files (including subagent sessions and turns that load
              multiple targets), so summed target counts can exceed the
              root-task <strong>Total loads</strong> KPI above.
            </div>
            <div>
              Targets showing <code>0</code> characters represent activations
              whose harness does not emit character length.
            </div>
          </>
        }
      >
        <KeyStrip
          items={[
            {
              swatch: CHART_SERIES[0],
              label: `Loads (0..${fmtCount(maxTargetLoads)} loads)`,
            },
            {
              swatch: CHART_SERIES[2],
              label: `Characters loaded (0..${fmtCount(maxTargetChars)} chars)`,
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: scale maximum",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="Target"
          barHeaders={[
            `Loads (0..${fmtCount(maxTargetLoads)})`,
            `Characters loaded (0..${fmtCount(maxTargetChars)})`,
          ]}
          columnHeaders={["Sessions"]}
          rows={buildTargetRows(topTargets, maxTargetLoads, maxTargetChars)}
          empty="No named instruction targets in the selected range."
        />
      </Panel>

      <Panel
        title="Instruction compliance by bucket"
        source="by_bucket"
        subtitle="Workload loads per task and prompt-labelled compliance rates by bucket"
        signals={["instruction.loads", "instruction.ignored"]}
        span={12}
        zone="breakdown"
        dataQ="Q9"
        hideContributors
        infoExtra={
          <>
            Click any bucket to filter this page. Ignored-instruction and
            missed-context rates divide by <strong>Labelled prompts</strong>;
            buckets with 0 labelled prompts render as <code>—</code> without a
            bar track to distinguish unmeasured cohorts from measured 0.0%.
          </>
        }
      >
        <KeyStrip
          items={[
            {
              swatch: CHART_SERIES[0],
              label: `Loads per task (0..${maxLoadsPerTask} loads/task, workload context)`,
            },
            {
              swatch: CHART_SERIES[0],
              label: `Ignored rate (0..${maxIgnored}%, lower is better)`,
            },
            {
              swatch: CHART_SERIES[2],
              label: `Missed context (0..${maxMissed}%, lower is better)`,
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: scale maximum",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="Bucket"
          barHeaders={[
            `Loads per task (0..${maxLoadsPerTask})`,
            `Ignored rate (0..${maxIgnored}%)`,
            `Missed context (0..${maxMissed}%)`,
          ]}
          columnHeaders={["Tasks", "Labelled prompts"]}
          rows={buildBucketComplianceRows(
            byBucket,
            maxLoadsPerTask,
            maxIgnored,
            maxMissed,
          )}
          empty="No bucket-level instruction rows in the selected range."
        />
      </Panel>

      <div
        style={{ gridColumn: "1 / -1" }}
        data-zone="breakdown"
        data-q="Q8 Q9"
      >
        <FoldSection
          summary="Full target list"
          source="top_targets"
          count={topTargets.length}
          defaultOpen={false}
          dataQ="Q8"
        >
          <DataTable
            columns={TOP_TARGETS_COLUMNS}
            rows={topTargets}
            label="Full target list"
            empty="No named instruction targets in the selected range."
          />
        </FoldSection>
        <FoldSection
          summary="Loads by kind"
          source="loads_by_kind"
          count={loadsByKind.length}
          defaultOpen={false}
          dataQ="Q8"
        >
          <DataTable
            columns={LOADS_BY_KIND_COLUMNS}
            rows={loadsByKind}
            label="Loads by kind"
            empty="No instruction or skill loads in the selected range."
          />
        </FoldSection>
        <FoldSection
          summary="Compliance by bucket"
          source="by_bucket"
          count={byBucket.length}
          defaultOpen={false}
          dataQ="Q9"
        >
          <DataTable
            columns={BY_BUCKET_COLUMNS}
            rows={byBucket}
            label="Compliance by bucket"
            empty="No bucket-level instruction rows in the selected range."
          />
        </FoldSection>
      </div>
    </Section>
  );
}

function formatLoadsPerTask(totalLoads: number, tasks: number): string {
  return tasks > 0
    ? `${(totalLoads / tasks).toFixed(1)} loads / root task`
    : "Root-task load events";
}

function buildRateKeyItems(minRateN: number, hasIdleGaps: boolean) {
  return [
    {
      swatch: CHART_SERIES[0],
      label: "Ignored instructions (labelled prompts, lower is better)",
    },
    {
      swatch: CHART_SERIES[2],
      label: "Missed context (labelled prompts, lower is better)",
    },
    {
      swatch: CHART_SERIES[0],
      hollow: true,
      label: `Hollow point: low daily volume (< ${minRateN} tasks)`,
    },
    ...(hasIdleGaps
      ? [
          {
            swatch: "var(--color-axis)",
            dashed: true,
            label: "Dashed bridge: spans days with no labelled prompts",
          },
        ]
      : []),
  ];
}

export default function Instruction({ data }: { data: Record<string, Row[]> }) {
  const { minRateN, filters } = useView();
  const kpi = allRow(data["kpi"]);
  const trend = data["trend"]?.[0];
  const tasks = num(kpi["tasks"]);
  const labelledDen = num(kpi["corrected_next_den"]);
  const daily = data["daily"] ?? [];
  const dailyRates = daily.map((row) => ({
    ...row,
    ignored_instruction_rate_n: num(row["corrected_next_den"]),
    missed_context_rate_n: num(row["corrected_next_den"]),
  }));
  const trendRecent = maybe(trend?.["recent_rate"]);
  const trendPrior = maybe(trend?.["prior_rate"]);
  const trendState = toTrendState(trend?.["trend_state"]);
  const totalLoads = num(kpi["instruction_load_calls"]);
  const loadsPerTaskDetail = formatLoadsPerTask(totalLoads, tasks);
  const rateKeyItems = buildRateKeyItems(minRateN, hasRateIdleGaps(dailyRates));

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} dataQ="Q7" />
      <HeadContext
        dataQ="Q7"
        rows={[
          { label: "Range", value: formatUtcRange(filters) },
          {
            label: "Tasks",
            value: `${fmtCount(tasks)} ${taskScopeLabel(filters)}`,
          },
          {
            label: "Labelled prompts",
            value: formatLabelledCoverage(labelledDen, tasks),
          },
        ]}
      />

      <Section zone="series" dataQ="Q7">
        <Panel
          title="Daily compliance rates"
          source="daily"
          subtitle="Lower ignored instructions and missed context rates are better (UTC days) · blank days have zero labelled prompts"
          signals={["instruction.ignored"]}
          span={12}
          zone="series"
          dataQ="Q7"
          hideContributors
        >
          <KeyStrip items={rateKeyItems} />
          <DailyChart
            rows={dailyRates}
            series={DAILY_RATE_SERIES}
            seriesKind="rate"
            height={190}
            max={100}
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
          title="Daily instruction loads"
          source="daily"
          subtitle="Root-task skill, hook, and doc loads per day (UTC days)"
          signals={["instruction.loads"]}
          span={6}
          zone="series"
          dataQ="Q7"
          hideContributors
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[0],
                label: "Instruction loads (root-task loads per UTC day)",
              },
              {
                swatch: "var(--color-raised)",
                label: "Empty slot: idle UTC day with no loads",
              },
            ]}
          />
          <DailyChart
            rows={daily}
            series={DAILY_LOADS_SERIES}
            seriesKind="volume"
            height={170}
            format={fmtCount}
          />
          <TableView columns={DAILY_VOLUME_COLUMNS} rows={daily} />
        </Panel>

        <Panel
          title="Daily compactions"
          source="daily"
          subtitle="Explicit and inferred context compactions per day (UTC days)"
          signals={["instruction.loads"]}
          span={6}
          zone="series"
          dataQ="Q7"
          hideContributors
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[1],
                label: "Explicit compaction (harness event)",
              },
              {
                swatch: CHART_SERIES[2],
                label: "Inferred compaction (context-drop detected)",
              },
              {
                swatch: "var(--color-raised)",
                label: "Empty slot: UTC day with zero compactions",
              },
            ]}
          />
          <DailyChart
            rows={daily}
            series={DAILY_COMPACTION_SERIES}
            seriesKind="volume"
            height={170}
            format={fmtCount}
          />
          <TableView columns={DAILY_VOLUME_COLUMNS} rows={daily} />
        </Panel>
      </Section>

      <Section
        title="Instruction summary"
        zone="deltas"
        dataQ="Q7"
        strip
        columns={5}
      >
        <Kpi
          title="Trend gate: Ignored instructions"
          source="trend"
          span={1}
          dataQ="Q7"
          value={fmtPct(trendRecent)}
          detail={formatTrendDetail(trend, trendRecent, trendPrior)}
          trendState={trendState}
          signals={["instruction.ignored"]}
          infoExtra={<TrendGateInfo trend={trend} />}
        />
        <Kpi
          title="Total loads (selected)"
          source="kpi"
          span={1}
          dataQ="Q7"
          value={plural(totalLoads, "load")}
          detail={loadsPerTaskDetail}
          signals={["instruction.loads"]}
        />
        <Kpi
          title="Ignored (selected)"
          source="kpi"
          span={1}
          dataQ="Q7"
          value={fmtPct(maybe(kpi["ignored_instruction_rate"]))}
          detail={`${fmtCount(num(kpi["ignored_instruction_tasks"]))} of ${fmtCount(labelledDen)} labelled`}
          n={labelledDen}
          signals={["instruction.ignored"]}
        />
        <Kpi
          title="Missed context (selected)"
          source="kpi"
          span={1}
          dataQ="Q7"
          value={fmtPct(maybe(kpi["missed_context_rate"]))}
          detail={`${fmtCount(num(kpi["missed_context_tasks"]))} of ${fmtCount(labelledDen)} labelled`}
          n={labelledDen}
          signals={["instruction.ignored"]}
        />
        <Kpi
          title="Compactions"
          source="kpi"
          span={1}
          dataQ="Q7"
          value={plural(num(kpi["total_compactions"]), "compaction")}
          detail={`${fmtCount(num(kpi["explicit_compactions"]))} explicit · ${fmtCount(num(kpi["inferred_compactions"]))} inferred`}
          signals={["instruction.loads"]}
          infoExtra={
            <>
              <div>
                Explicit compactions:{" "}
                {fmtCount(num(kpi["explicit_compactions"]))} (harness event)
              </div>
              <div>
                Inferred compactions:{" "}
                {fmtCount(num(kpi["inferred_compactions"]))} (context-drop
                detected)
              </div>
            </>
          }
        />
      </Section>

      <InstructionBreakdown
        topTargets={data["top_targets"] ?? []}
        loadsByKind={data["loads_by_kind"] ?? []}
        byBucket={data["by_bucket"] ?? []}
      />
    </>
  );
}
