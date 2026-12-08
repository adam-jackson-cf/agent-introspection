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
  RateValue,
  rateSeriesColumns,
  Section,
  SessionLink,
  useView,
  VerdictBanner,
  verdictFromData,
} from "../components";
import {
  allRow,
  bucketClassLabel,
  CHART_SERIES,
  correctionKindLabel,
  fmtCount,
  fmtPct,
  fmtSeconds,
  formatUtcRange,
  frictionTargetLabel,
  handoffIntentLabel,
  maybe,
  num,
  orDash,
  outcomeLabel,
  plural,
  regimeLabel,
  shortTime,
  taskTypeLabel,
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

function formatLabelledCoverage(labelledDen: number, tasks: number): string {
  if (tasks <= 0) {
    return `${plural(labelledDen, "labelled follow-up task")} · correction denominator`;
  }
  const pct = (labelledDen / tasks) * 100;
  const lowNote = labelledDen / tasks < 0.2 ? " (low label coverage)" : "";
  return `${fmtCount(labelledDen)} of ${fmtCount(tasks)} tasks labelled (${fmtPct(pct)}) · correction denominator${lowNote}`;
}

function fmtDeltaPp(
  recent: number | null,
  prior: number | null,
  base?: number,
  unit: "labelled" | "tasks" = "labelled",
): string {
  if (recent === null || prior === null) return "Insufficient history";
  const delta = recent - prior;
  const sign = delta > 0 ? "+" : "";
  const baseText =
    base !== undefined && base > 0
      ? ` · ${unit === "tasks" ? plural(base, "task") : `${fmtCount(base)} labelled`}`
      : "";
  return `${sign}${delta.toFixed(1)} pp${baseText}`;
}

const fmtSeverity = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(2)} / 2`;

const fmtObservedCorrected = (row: Row): string => {
  const den = num(row["corrected_den"]);
  if (den <= 0) return "";
  return `${fmtPct(maybe(row["corrected_rate"]))} (${fmtCount(num(row["corrected_n"]))} / ${fmtCount(den)})`;
};

const DAILY_RATE_SERIES: Series[] = [
  {
    key: "assistant_correction_rate",
    label: "Assistant correction",
    color: CHART_SERIES[0],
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

const dailyRateKey = (minRateN: number, hasIdleGaps: boolean) => [
  {
    swatch: CHART_SERIES[0],
    label:
      "Assistant correction rate (labelled follow-up tasks, lower is better)",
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
          label: "Idle bridge (spans days with no labelled follow-ups)",
        },
      ]
    : []),
];

const DAILY_SIGNAL_SERIES: Series[] = [
  {
    key: "interrupted_tasks",
    label: "Interrupted tasks",
    color: CHART_SERIES[2],
  },
  { key: "steered_tasks", label: "Steered tasks", color: CHART_SERIES[1] },
];

const DAILY_SIGNAL_KEY = [
  {
    swatch: CHART_SERIES[2],
    label: "Interrupted tasks (lower is better)",
  },
  {
    swatch: CHART_SERIES[1],
    label: "Steered tasks (lower is better)",
  },
] as const;

const SHARED_SHARE_KEY = [
  { swatch: CHART_SERIES[0], label: "Share of tasks or prompts" },
  {
    swatch: "var(--color-raised)",
    label: "Track span: 0..100% scale",
  },
] as const;

const DAILY_SIGNAL_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  {
    key: "interrupted_tasks",
    label: "Interrupted tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["interrupted_tasks"])),
  },
  {
    key: "steered_tasks",
    label: "Steered tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["steered_tasks"])),
  },
  {
    key: "ended_on_failed_tool_tasks",
    label: "Ended on failed tool",
    numeric: true,
    render: (row) => fmtCount(num(row["ended_on_failed_tool_tasks"])),
  },
];

const REGIME_COLUMNS: Column[] = [
  {
    key: "behavioral_regime",
    label: "Regime",
    render: (row) => regimeLabel(row["behavioral_regime"]),
  },
  {
    key: "outcome_state",
    label: "Terminal outcome",
    render: (row) => outcomeLabel(row["outcome_state"]),
  },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "share_rate",
    label: "Share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_rate"])),
  },
  {
    key: "corrected_rate",
    label: "Observed corrected",
    numeric: true,
    render: (row) =>
      num(row["corrected_den"]) > 0 ? (
        <RateValue
          pct={maybe(row["corrected_rate"])}
          n={num(row["corrected_den"])}
        />
      ) : (
        ""
      ),
  },
];

const dimensionColumns = (
  valueHeader: string,
  renderValue: (row: Row) => string,
): Column[] => [
  { key: "value", label: valueHeader, render: renderValue },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "share_rate",
    label: "Share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_rate"])),
  },
  {
    key: "corrected_rate",
    label: "Observed corrected",
    numeric: true,
    render: (row) =>
      num(row["corrected_den"]) > 0 ? (
        <RateValue
          pct={maybe(row["corrected_rate"])}
          n={num(row["corrected_den"])}
        />
      ) : (
        ""
      ),
  },
];

const TASK_TYPE_COLUMNS = dimensionColumns("Task type", (row) =>
  taskTypeLabel(row["value"]),
);

const HANDOFF_INTENT_COLUMNS = dimensionColumns("Handoff intent", (row) =>
  handoffIntentLabel(row["value"]),
);

const PROMPT_SPECIFICITY_COLUMNS = dimensionColumns(
  "Prompt specificity",
  (row) => {
    const raw = String(row["value"] ?? "").trim();
    return raw === "" ? "—" : `${raw} / 2`;
  },
);

const REWORK_SEVERITY_COLUMNS = dimensionColumns("Rework severity", (row) => {
  const raw = String(row["value"] ?? "").trim();
  return raw === "" ? "—" : `${raw} / 2`;
});

const FRICTION_TASK_COLUMNS: Column[] = [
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
    key: "outcome_state",
    label: "Terminal outcome",
    render: (row) => outcomeLabel(row["outcome_state"]),
  },
  {
    key: "friction_target_next",
    label: "Target",
    render: (row) => frictionTargetLabel(row["friction_target_next"]),
  },
  {
    key: "correction_kind_next",
    label: "Correction kind",
    render: (row) => correctionKindLabel(row["correction_kind_next"]),
  },
  {
    key: "duration_seconds",
    label: "Duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["duration_seconds"])),
  },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => shortTime(row["started"]),
  },
];

function fmtTrendDetail(
  trend: Row,
  recent: number | null,
  prior: number | null,
  labelledDen: number,
): string {
  const recentDen = num(trend["recent_den"]);
  if (recentDen > 0) return fmtDeltaPp(recent, prior, recentDen, "labelled");
  const recentTasks = num(trend["recent_tasks"]);
  if (recentTasks > 0) return fmtDeltaPp(recent, prior, recentTasks, "tasks");
  return fmtDeltaPp(recent, prior, labelledDen, "labelled");
}

const assistantCorrectionDen = (row: Row): number => {
  const explicit = maybe(row["assistant_correction_den"]);
  if (explicit !== null) return explicit;
  const v2 = maybe(row["v2_followup_labelled_tasks"]);
  if (v2 !== null && v2 > 0) return v2;
  return num(row["corrected_next_den"]);
};

function FrictionDeltas({ all, trend }: { all: Row; trend: Row }) {
  const { filters } = useView();
  const comparator = comparatorWindowLabels(trend, filters.window_mode);
  const tasks = num(all["tasks"]);
  const interruptObserved = maybe(all["interrupt_observed_tasks"]) ?? tasks;
  const steerObserved = maybe(all["steer_observed_tasks"]) ?? tasks;
  const corrDen = assistantCorrectionDen(all);
  const corrTrendState = toTrendState(trend["trend_state"]);
  const corrRecentRate = maybe(trend["recent_rate"]);
  const corrPriorRate = maybe(trend["prior_rate"]);

  return (
    <Section
      title="Friction summary"
      zone="deltas"
      dataQ="Q19"
      strip
      columns={3}
    >
      <Kpi
        title="Trend gate: Assistant corrections"
        source={["trend", "kpi"]}
        dataQ="Q19"
        trendState={corrTrendState}
        value={fmtPct(corrRecentRate)}
        detail={fmtTrendDetail(trend, corrRecentRate, corrPriorRate, corrDen)}
        n={corrDen}
        signals={["intent.corrected", "intent.friction_target"]}
        span={1}
        infoExtra={
          <div>
            <strong>{comparator.comparison} gate</strong>
            <p>
              Recent: {fmtPct(corrRecentRate)} · Prior: {fmtPct(corrPriorRate)}.
            </p>
            <p>
              Selected range: {fmtPct(maybe(all["assistant_correction_rate"]))}{" "}
              (
              {fmtCount(
                num(
                  all["assistant_correction_next_tasks"] ??
                    all["assistant_friction_next_tasks"],
                ),
              )}{" "}
              of {fmtCount(corrDen)} labelled follow-up tasks).
            </p>
          </div>
        }
      />
      <Kpi
        title="Interrupted tasks"
        source="kpi"
        dataQ="Q19"
        value={fmtPct(maybe(all["interrupted_rate"]))}
        detail={`${fmtCount(num(all["interrupted_tasks"]))} of ${fmtCount(interruptObserved)} ${interruptObserved !== tasks ? "observed " : ""}tasks`}
        n={interruptObserved}
        signals={["friction.interrupt"]}
        span={1}
        infoExtra={
          <p>
            Share of tasks in the selected range where the user interrupted an
            active turn before completion.
          </p>
        }
      />
      <Kpi
        title="Steered tasks"
        source="kpi"
        dataQ="Q19"
        value={fmtPct(maybe(all["steered_rate"]))}
        detail={`${fmtCount(num(all["steered_tasks"]))} of ${fmtCount(steerObserved)} ${steerObserved !== tasks ? "observed " : ""}tasks`}
        n={steerObserved}
        signals={["friction.steer"]}
        span={1}
        infoExtra={
          <p>
            Share of tasks in the selected range where the user sent a mid-task
            steering message to adjust direction.
          </p>
        }
      />
    </Section>
  );
}

const rowsOf = (data: Record<string, Row[]>, key: string): Row[] =>
  data[key] ?? [];

function buildTargetBarRows(frictionTargets: Row[]): {
  total: number;
  rows: TrackedBarRow[];
} {
  const total = frictionTargets.reduce(
    (sum, row) => sum + num(row["tasks"]),
    0,
  );
  const sorted = frictionTargets.toSorted(
    (a, b) => num(b["tasks"]) - num(a["tasks"]),
  );
  const rows: TrackedBarRow[] = sorted.map((row, idx) => {
    const label = frictionTargetLabel(row["friction_target"]);
    const share = maybe(row["share_rate"]);
    const count = num(row["tasks"]);
    return {
      key: `${String(row["friction_target"] ?? "")}-${idx}`,
      label,
      bars: [
        {
          value: share,
          max: 100,
          color: CHART_SERIES[0],
          label: share !== null ? fmtPct(share) : "—",
          title: `${label}: ${fmtPct(share)} (${fmtCount(count)} of ${fmtCount(total)} v2 target-attributed follow-ups)`,
        },
      ],
      columns: [fmtCount(count)],
      detail: [
        { label: "Share", value: fmtPct(share) },
        { label: "v2 target-attributed follow-ups", value: fmtCount(count) },
        { label: "Corrected", value: fmtCount(num(row["corrected_n"])) },
        { label: "Frustrated", value: fmtCount(num(row["frustrated_n"])) },
      ],
    };
  });
  return { total, rows };
}

function buildCorrectionBarRows(correctionKinds: Row[]): {
  total: number;
  rows: TrackedBarRow[];
} {
  const total = correctionKinds.reduce(
    (sum, row) => sum + num(row["tasks"]),
    0,
  );
  const rows: TrackedBarRow[] = correctionKinds.map((row, idx) => {
    const label = correctionKindLabel(row["correction_kind"]);
    const share = maybe(row["share_rate"]);
    const count = num(row["tasks"]);
    const severity = maybe(row["avg_rework_severity"]);
    return {
      key: `${String(row["correction_kind"] ?? "")}-${idx}`,
      label,
      bars: [
        {
          value: share,
          max: 100,
          color: CHART_SERIES[0],
          label: share !== null ? fmtPct(share) : "—",
          title: `${label}: ${fmtPct(share)} (${fmtCount(count)} of ${fmtCount(total)} corrected tasks)`,
        },
      ],
      columns: [fmtSeverity(severity)],
      detail: [
        { label: "Share", value: fmtPct(share) },
        { label: "Corrected tasks", value: fmtCount(count) },
        { label: "Mean rework score", value: fmtSeverity(severity) },
      ],
    };
  });
  return { total, rows };
}

function buildRegimeBarRows(regimes: Row[]): {
  total: number;
  rows: TrackedBarRow[];
} {
  const total = regimes.reduce((sum, row) => sum + num(row["tasks"]), 0);
  const rows: TrackedBarRow[] = regimes.slice(0, 10).map((row, idx) => {
    const regime = regimeLabel(row["behavioral_regime"]);
    const outcome = outcomeLabel(row["outcome_state"]);
    const share = maybe(row["share_rate"]);
    const count = num(row["tasks"]);
    const observed = fmtObservedCorrected(row);
    return {
      key: `${String(row["behavioral_regime"] ?? "")}-${String(row["outcome_state"] ?? "")}-${idx}`,
      label: regime,
      bars: [
        {
          value: share,
          max: 100,
          color: CHART_SERIES[0],
          label: share !== null ? fmtPct(share) : "—",
          title: `${regime} · ${outcome}: ${fmtPct(share)} (${fmtCount(count)} of ${fmtCount(total)} tasks)`,
        },
      ],
      columns: [outcome, observed || "—"],
      detail: [
        { label: "Regime", value: regime },
        { label: "Terminal outcome", value: outcome },
        { label: "Tasks", value: fmtCount(count) },
        { label: "Share", value: fmtPct(share) },
        {
          label: "Observed corrected (labelled follow-ups)",
          value: observed || "No labelled follow-up tasks",
        },
      ],
    };
  });
  return { total, rows };
}

export function Friction({ data }: { data: Record<string, Row[]> }) {
  const { filters, minRateN } = useView();
  const all = allRow(data["kpi"]);
  const trend = rowsOf(data, "trend")[0] ?? {};
  const daily = rowsOf(data, "daily");
  const tasks = num(all["tasks"]);
  const labelledDen = num(all["corrected_next_den"]);
  const v2FollowupDen = maybe(all["v2_followup_labelled_tasks"]);

  const dailyRates = daily.map((row) => {
    const dayTasks = num(row["tasks"]);
    return {
      ...row,
      assistant_correction_rate_n: assistantCorrectionDen(row),
      interrupted_rate_n: maybe(row["interrupt_observed_tasks"]) ?? dayTasks,
      steered_rate_n: maybe(row["steer_observed_tasks"]) ?? dayTasks,
    };
  });

  const frictionTargets = rowsOf(data, "friction_targets");
  const { total: targetTotal, rows: targetBarRows } =
    buildTargetBarRows(frictionTargets);
  const correctionKinds = rowsOf(data, "correction_kinds");
  const { total: correctionTotal, rows: correctionBarRows } =
    buildCorrectionBarRows(correctionKinds);
  const regimes = rowsOf(data, "regimes");
  const { total: regimeTotal, rows: regimeBarRows } =
    buildRegimeBarRows(regimes);

  const handoffRows = rowsOf(data, "handoff_and_specificity");
  const taskTypes = handoffRows.filter(
    (row) => row["dimension"] === "task_type",
  );
  const handoffIntents = handoffRows.filter(
    (row) => row["dimension"] === "handoff_intent",
  );
  const promptSpecificity = handoffRows.filter(
    (row) => row["dimension"] === "prompt_specificity",
  );
  const reworkSeverity = handoffRows.filter(
    (row) => row["dimension"] === "rework_severity",
  );
  const frictionTasks = rowsOf(data, "tasks");

  const targetAttributedCount = targetTotal > 0 ? targetTotal : v2FollowupDen;
  const headRows = [
    { label: "Range", value: formatUtcRange(filters) },
    {
      label: "Tasks",
      value: `${plural(tasks, "root task")} ${taskScopeLabel(filters)}`,
    },
    {
      label: "Labelled follow-ups",
      value: formatLabelledCoverage(labelledDen, tasks),
    },
    ...(targetAttributedCount !== null
      ? [
          {
            label: "v2 target-attributed follow-ups",
            value:
              labelledDen > 0
                ? `${fmtCount(targetAttributedCount)} of ${fmtCount(labelledDen)} labelled follow-ups · friction target denominator`
                : `${plural(targetAttributedCount, "v2 target-attributed follow-up")} · friction target denominator`,
          },
        ]
      : []),
  ];

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} dataQ="Q19" />
      <HeadContext dataQ="Q19" rows={headRows} />

      <Section
        title="Assistant corrections, interrupts and steers"
        zone="series"
        dataQ="Q19"
      >
        <Panel
          title="Daily assistant correction rate"
          source="daily"
          subtitle="Share of labelled follow-up tasks targeting the assistant; lower is better (UTC days) · blank days have zero labelled prompts"
          signals={["intent.corrected", "intent.friction_target"]}
          span={12}
          zone="series"
          dataQ="Q19"
          infoExtra={
            <p>
              Denominator is labelled follow-up tasks per UTC day. Trailing
              blank days had no labelled follow-up prompts yet; hollow points
              mark days with fewer than {minRateN} labelled tasks. Contributor
              note: omp is Oh My Pi.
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
            height={200}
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
          title="Daily interrupted and steered tasks"
          source="daily"
          subtitle="Tasks with an explicit user interrupt or steer signal per day (UTC days)"
          signals={["friction.interrupt", "friction.steer"]}
          span={12}
          zone="series"
          dataQ="Q19"
        >
          <KeyStrip items={DAILY_SIGNAL_KEY} />
          <DailyChart
            rows={daily}
            series={DAILY_SIGNAL_SERIES}
            seriesKind="volume"
            height={180}
            format={fmtCount}
          />
          <TableView columns={DAILY_SIGNAL_COLUMNS} rows={daily} />
        </Panel>
      </Section>

      <FrictionDeltas all={all} trend={trend} />

      <Section
        title="Friction attribution, correction kinds and regimes"
        zone="breakdown"
        dataQ="Q20 Q21"
        hideContributors
        keySlot={<KeyStrip items={SHARED_SHARE_KEY} />}
      >
        <Panel
          title="Friction targets"
          source="friction_targets"
          subtitle="Share of v2 target-attributed follow-up tasks by friction attribution (excludes legacy v1 labels without target attribution)"
          signals={["intent.friction_target", "intent.frustration"]}
          span={12}
          zone="breakdown"
          dataQ="Q20"
          hideContributors
          infoExtra={
            <p>
              Counts only follow-up tasks evaluated with v2 friction-target
              attribution ({fmtCount(targetTotal)} tasks), which can be smaller
              than total labelled follow-ups ({fmtCount(labelledDen)}) when
              legacy v1 correction labels are present.
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Target"
            barHeaders={[
              `Share of ${fmtCount(targetTotal)} v2 target-attributed follow-ups (0..100%)`,
            ]}
            columnHeaders={["Tasks"]}
            rows={targetBarRows}
            empty="No friction target labels in the selected range."
          />
        </Panel>

        <Panel
          title="Correction kinds"
          source="correction_kinds"
          subtitle="Share of corrected tasks by kind and mean rework severity (0–2, lower is better)"
          signals={["intent.correction_kind"]}
          span={12}
          zone="breakdown"
          dataQ="Q20"
          hideContributors
          infoExtra={
            <p>
              Correction kinds classify why the user redirected the assistant on
              a follow-up turn. Passive punt means stopping early or deferring
              work the assistant could finish directly. Mean rework score ranges
              from 0 (no rework) to 2 (major rework).
            </p>
          }
        >
          <TrackedBarList
            labelHeader="Kind"
            barHeaders={[
              `Share of ${fmtCount(correctionTotal)} corrected tasks (0..100%)`,
            ]}
            columnHeaders={["Mean rework score (0–2, lower is better)"]}
            rows={correctionBarRows}
            empty="No corrected tasks in the selected range."
          />
        </Panel>

        <Panel
          title="Behavioral regimes"
          source="regimes"
          subtitle="Top workflow regimes and outcomes with labelled follow-up correction rates"
          signals={["friction.outcome_state", "intent.corrected"]}
          span={12}
          zone="breakdown"
          dataQ="Q21"
          hideContributors
          infoExtra={
            <div>
              <p>
                Regime shares are computed across {fmtCount(regimeTotal)}{" "}
                snapshot tasks in the selected range (which can differ slightly
                from daily rollup totals across UTC midnight). Observed
                corrected measures only the labelled follow-up subset inside
                each regime; — means zero labelled follow-ups.
              </p>
              <p>
                Verification thrash marks repeated failed verify loops; Blind
                edit marks edits made without prior file reads.
              </p>
            </div>
          }
        >
          <TrackedBarList
            labelHeader="Regime"
            barHeaders={[
              `Share of ${fmtCount(regimeTotal)} snapshot tasks (0..100%)`,
            ]}
            columnHeaders={[
              "Terminal outcome",
              "Observed corrected (labelled follow-ups)",
            ]}
            rows={regimeBarRows}
            empty="No behavioral regime rows in the selected range."
          />
          <FoldSection
            summary="Full behavioral regimes"
            count={regimes.length}
            dataQ="Q21"
          >
            <DataTable
              columns={REGIME_COLUMNS}
              rows={regimes}
              empty="No behavioral regime rows in the selected range."
            />
          </FoldSection>
        </Panel>

        <Panel
          title="Follow-up labels and severity"
          source="handoff_and_specificity"
          subtitle="Task types, handoff intents, prompt specificity, and rework severity on labelled tasks"
          signals={["friction.handoff_intent", "intent.corrected"]}
          span={12}
          zone="breakdown"
          dataQ="Q21"
          hideContributors
        >
          <FoldSection
            summary="Task types"
            count={taskTypes.length}
            dataQ="Q21"
          >
            <DataTable
              label="Task types"
              columns={TASK_TYPE_COLUMNS}
              rows={taskTypes}
              empty="No task type rows in the selected range."
            />
          </FoldSection>

          <FoldSection
            summary="Handoff intents"
            count={handoffIntents.length}
            dataQ="Q21"
          >
            <DataTable
              label="Handoff intents"
              columns={HANDOFF_INTENT_COLUMNS}
              rows={handoffIntents}
              empty="No handoff intent rows in the selected range."
            />
          </FoldSection>

          <FoldSection
            summary="Prompt specificity"
            count={promptSpecificity.length}
            dataQ="Q21"
          >
            <DataTable
              label="Prompt specificity"
              columns={PROMPT_SPECIFICITY_COLUMNS}
              rows={promptSpecificity}
              empty="No prompt specificity rows in the selected range."
            />
          </FoldSection>

          <FoldSection
            summary="Rework severity"
            count={reworkSeverity.length}
            dataQ="Q21"
          >
            <DataTable
              label="Rework severity"
              columns={REWORK_SEVERITY_COLUMNS}
              rows={reworkSeverity}
              empty="No rework severity rows in the selected range."
            />
          </FoldSection>
        </Panel>

        <Panel
          title="Recent friction tasks"
          source="tasks"
          subtitle="Latest tasks with corrections, interrupts, errors, or failed verification"
          signals={[
            "friction.outcome_state",
            "intent.corrected",
            "intent.friction_target",
          ]}
          span={12}
          zone="breakdown"
          dataQ="Q21"
          hideContributors
        >
          <FoldSection
            summary="Recent tasks table"
            count={frictionTasks.length}
            dataQ="Q21"
          >
            <DataTable
              columns={FRICTION_TASK_COLUMNS}
              rows={frictionTasks}
              empty="No friction or corrected tasks in the selected range."
            />
          </FoldSection>
        </Panel>
      </Section>
    </>
  );
}

export default Friction;
