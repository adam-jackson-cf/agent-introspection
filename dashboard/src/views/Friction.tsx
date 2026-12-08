import {
  DailyChart,
  DataTable,
  TableView,
  type Column,
  type Series,
} from "../charts";
import { type Row } from "../contracts";
import {
  HarnessName,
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
  correctionKindLabel,
  fmtCount,
  fmtPct,
  fmtProbabilityFlag,
  fmtSeconds,
  frictionTargetLabel,
  handoffIntentLabel,
  lookupLabel,
  maybe,
  num,
  orDash,
  outcomeLabel,
  regimeLabel,
  sentenceCase,
  SERIES,
  shortTime,
  taskTypeLabel,
} from "../format";

const DIMENSION_LABELS: Record<string, string> = {
  handoff_intent: "Handoff intent",
  prompt_specificity: "Prompt specificity",
  rework_severity: "Rework severity",
  task_type: "Task type",
};

const dimensionValueLabel = (dimension: unknown, value: unknown): string => {
  const dim = String(dimension ?? "");
  const raw = String(value ?? "").trim();
  if (raw === "") return "—";
  if (dim === "handoff_intent") return handoffIntentLabel(raw);
  if (dim === "task_type") return taskTypeLabel(raw);
  if (dim === "prompt_specificity" || dim === "rework_severity")
    return `${raw} / 2`;
  return sentenceCase(raw);
};

const fmtSeverity = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(2)} / 2`;

const DAILY_RATE_SERIES: Series[] = [
  {
    key: "assistant_correction_rate",
    label: "Assistant correction",
    color: SERIES[0]!,
  },
  { key: "correction_rate", label: "All corrections", color: SERIES[1]! },
];

const DAILY_SIGNAL_SERIES: Series[] = [
  { key: "interrupted_tasks", label: "Interrupted", color: SERIES[0]! },
  { key: "steered_tasks", label: "Steered", color: SERIES[1]! },
];

const DAILY_SIGNAL_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  {
    key: "interrupted_tasks",
    label: "Interrupted",
    numeric: true,
    render: (row) => fmtCount(num(row["interrupted_tasks"])),
  },
  {
    key: "steered_tasks",
    label: "Steered",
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
    label: "Behavioral regime",
    render: (row) => regimeLabel(row["behavioral_regime"]),
  },
  {
    key: "outcome_state",
    label: "Outcome state",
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
    label: "Correction rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["corrected_rate"])}
        n={num(row["corrected_den"])}
      />
    ),
  },
];

const FRICTION_TARGET_COLUMNS: Column[] = [
  {
    key: "friction_target",
    label: "Friction target",
    render: (row) => frictionTargetLabel(row["friction_target"]),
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
    key: "corrected_n",
    label: "Corrected",
    numeric: true,
    render: (row) => fmtCount(num(row["corrected_n"])),
  },
  {
    key: "frustrated_n",
    label: "Frustrated",
    numeric: true,
    render: (row) => fmtCount(num(row["frustrated_n"])),
  },
];

const CORRECTION_KIND_COLUMNS: Column[] = [
  {
    key: "correction_kind",
    label: "Correction kind",
    render: (row) => correctionKindLabel(row["correction_kind"]),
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
    key: "avg_rework_severity",
    label: "Avg rework severity",
    numeric: true,
    render: (row) => fmtSeverity(maybe(row["avg_rework_severity"])),
  },
];

const HANDOFF_COLUMNS: Column[] = [
  {
    key: "dimension",
    label: "Dimension",
    render: (row) => lookupLabel(DIMENSION_LABELS, row["dimension"]),
  },
  {
    key: "value",
    label: "Value",
    render: (row) => dimensionValueLabel(row["dimension"], row["value"]),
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
    label: "Correction rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["corrected_rate"])}
        n={num(row["corrected_den"])}
      />
    ),
  },
];

const FRICTION_TASK_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "session_id",
    label: "Session",
    render: (row) => (
      <SessionLink harness={row["harness"]} session={row["session_id"]} />
    ),
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => (
      <span className="bucket-key">{orDash(row["project_bucket"])}</span>
    ),
  },
  {
    key: "task_type",
    label: "Task type",
    render: (row) => taskTypeLabel(row["task_type"]),
  },
  {
    key: "outcome_state",
    label: "Outcome",
    render: (row) => outcomeLabel(row["outcome_state"]),
  },
  {
    key: "behavioral_regime",
    label: "Regime",
    render: (row) => regimeLabel(row["behavioral_regime"]),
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
    key: "proactive_gap_next",
    label: "Proactive gap",
    render: (row) => fmtProbabilityFlag(row["proactive_gap_next"]),
  },
  {
    key: "failed_tool_calls",
    label: "Failed tools",
    numeric: true,
    render: (row) => fmtCount(num(row["failed_tool_calls"])),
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

function FrictionGlance({ all }: { all: Row }) {
  const tasks = num(all["tasks"]);
  const correctedDen = num(all["corrected_next_den"]);
  const proactiveDen = num(all["proactive_gap_next_den"]);
  return (
    <Section title="At a glance" zone="primary" strip columns={5}>
      <Kpi
        title="Structural clean rate"
        source="kpi"
        value={fmtPct(maybe(all["structural_clean_rate"]))}
        detail={`${fmtCount(num(all["structural_clean_tasks"]))} of ${fmtCount(tasks)} tasks`}
        n={tasks}
        signals={["friction.outcome_state"]}
        span={1}
      />
      <Kpi
        title="Assistant correction rate"
        source="kpi"
        value={fmtPct(maybe(all["assistant_correction_rate"]))}
        detail={`${fmtCount(num(all["assistant_friction_next_tasks"]))} assistant · ${fmtPct(maybe(all["env_friction_rate"]))} env friction (n=${fmtCount(correctedDen)})`}
        n={correctedDen}
        signals={["intent.corrected", "intent.friction_target"]}
        span={1}
      />
      <Kpi
        title="Proactive gap rate"
        source="kpi"
        value={fmtPct(maybe(all["proactive_gap_rate"]))}
        detail={`${fmtCount(num(all["proactive_gap_next_tasks"]))} of ${fmtCount(proactiveDen)} labelled prompts`}
        n={proactiveDen}
        signals={["friction.proactive_gap"]}
        span={1}
      />
      <Kpi
        title="Interrupted rate"
        source="kpi"
        value={fmtPct(maybe(all["interrupted_rate"]))}
        detail={`${fmtCount(num(all["interrupted_tasks"]))} interrupted · ${fmtPct(maybe(all["steered_rate"]))} steered (${fmtCount(num(all["steered_tasks"]))})`}
        n={tasks}
        signals={["friction.interrupt", "friction.steer"]}
        span={1}
      />
      <Kpi
        title="Ended on failed tool"
        source="kpi"
        value={fmtPct(maybe(all["ended_on_failed_tool_rate"]))}
        detail={`${fmtCount(num(all["ended_on_failed_tool_tasks"]))} of ${fmtCount(tasks)} tasks · ${fmtPct(maybe(all["frustrated_rate"]))} frustrated`}
        n={tasks}
        signals={["friction.ended_on_failed_tool", "intent.frustration"]}
        span={1}
      />
    </Section>
  );
}

export function Friction({ data }: { data: Record<string, Row[]> }) {
  const { minRateN } = useView();
  const all = allRow(data["kpi"]);
  const daily = data["daily"] ?? [];
  const dailyRates = daily.map((row) => ({
    ...row,
    assistant_correction_rate_n: num(row["corrected_next_den"]),
    correction_rate_n: num(row["corrected_next_den"]),
  }));

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} />
      <FrictionGlance all={all} />
      <Section title="Daily trend" zone="primary">
        <Panel
          title="Daily assistant correction rate"
          source="daily"
          subtitle="Assistant-targeted and total correction rates on labelled follow-up prompts per day (UTC days); dashed bridges connect active days across idle gaps"
          signals={["intent.corrected", "intent.friction_target"]}
          span={7}
        >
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
          title="Daily interrupt and steer signals"
          source="daily"
          subtitle="Tasks with an explicit user interrupt or steer signal per day (UTC days)"
          signals={["friction.interrupt", "friction.steer"]}
          span={5}
        >
          <DailyChart
            rows={daily}
            series={DAILY_SIGNAL_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtCount}
          />
          <TableView columns={DAILY_SIGNAL_COLUMNS} rows={daily} />
        </Panel>
      </Section>
      <Section title="Regimes, attribution, and correction kinds" zone="detail">
        <Panel
          title="Behavioral regimes and outcome states"
          source="regimes"
          subtitle="Task distribution by behavioral regime and terminal outcome state, with next-prompt correction rate"
          signals={["friction.outcome_state", "intent.corrected"]}
          span={12}
        >
          <DataTable
            columns={REGIME_COLUMNS}
            rows={data["regimes"] ?? []}
            empty="No behavioral regime rows in the selected range."
          />
        </Panel>
        <Panel
          title="Friction target attribution"
          source="friction_targets"
          subtitle="Whether user friction targets the assistant, environment or tooling, external or user factors, or none"
          signals={["intent.friction_target", "intent.frustration"]}
          span={6}
        >
          <DataTable
            columns={FRICTION_TARGET_COLUMNS}
            rows={data["friction_targets"] ?? []}
            empty="No friction target labels in the selected range."
          />
        </Panel>
        <Panel
          title="Correction kinds"
          source="correction_kinds"
          subtitle="Breakdown across v2 correction kinds with average rework severity"
          signals={["intent.correction_kind"]}
          span={6}
        >
          <DataTable
            columns={CORRECTION_KIND_COLUMNS}
            rows={data["correction_kinds"] ?? []}
            empty="No corrected tasks in the selected range."
          />
        </Panel>
      </Section>
      <Section
        title="Handoff, specificity, rework, and task type"
        zone="detail"
      >
        <Panel
          title="Handoff intent, prompt specificity, rework severity, and task type"
          source="handoff_and_specificity"
          subtitle="Follow-up handoff intent, prompt specificity (0–2), rework severity (0–2), and task type with next-prompt correction rate"
          signals={[
            "friction.handoff_intent",
            "intent.task_type",
            "intent.corrected",
          ]}
          span={12}
        >
          <DataTable
            columns={HANDOFF_COLUMNS}
            rows={data["handoff_and_specificity"] ?? []}
            empty="No handoff or specificity rows in the selected range."
          />
        </Panel>
      </Section>
      <Section title="Latest friction and corrected tasks" zone="detail">
        <Panel
          title="Recent friction or corrected tasks"
          source="tasks"
          subtitle="Most recent tasks with corrections, interrupts, errors, abandoned red checks, failed final tools, or frustration"
          signals={[
            "friction.outcome_state",
            "intent.corrected",
            "intent.friction_target",
            "friction.proactive_gap",
          ]}
          span={12}
        >
          <DataTable
            columns={FRICTION_TASK_COLUMNS}
            rows={data["tasks"] ?? []}
            empty="No friction or corrected tasks in the selected range."
          />
        </Panel>
      </Section>
    </>
  );
}

export default Friction;
