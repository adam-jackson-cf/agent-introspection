import { DailyChart, DataTable, TableView, type Column } from "../charts";
import { type Row } from "../contracts";
import {
  HarnessName,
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
  fmtCount,
  fmtDecimal,
  fmtPct,
  formatHarnesses,
  loadKindLabel,
  maybe,
  num,
  orDash,
  SERIES,
  shortTime,
} from "../format";

const DAILY_RATE_SERIES = [
  {
    key: "ignored_instruction_rate",
    label: "Ignored instruction",
    color: SERIES[2]!,
  },
  { key: "missed_context_rate", label: "Missed context", color: SERIES[1]! },
];

const DAILY_VOLUME_SERIES = [
  {
    key: "instruction_load_calls",
    label: "Instruction loads",
    color: SERIES[0]!,
  },
];

const DAILY_VOLUME_TABLE_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "instruction_load_calls", label: "Loads", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  { key: "explicit_compactions", label: "Explicit compactions", numeric: true },
  {
    key: "inferred_compactions",
    label: "Inferred compactions",
    numeric: true,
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
    label: "Context chars",
    numeric: true,
    render: (row) => fmtCount(maybe(row["context_chars"])),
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
    label: "Context chars",
    numeric: true,
    render: (row) => fmtCount(maybe(row["context_chars"])),
  },
  {
    key: "avg_context_chars",
    label: "Avg chars",
    numeric: true,
    render: (row) => fmtCount(maybe(row["avg_context_chars"])),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const BY_BUCKET_COLUMNS: Column[] = [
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
    label: "Ignored instruction",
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

export default function Instruction({ data }: { data: Record<string, Row[]> }) {
  const { minRateN } = useView();
  const kpi = allRow(data["kpi"]);
  const labelledDen = num(kpi["corrected_next_den"]);
  const daily = data["daily"] ?? [];
  const dailyRates = daily.map((row) => ({
    ...row,
    ignored_instruction_rate_n: num(row["corrected_next_den"]),
    missed_context_rate_n: num(row["corrected_next_den"]),
  }));

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} />
      <Section title="At a glance" zone="primary" strip>
        <Kpi
          title="Instruction loads"
          source="kpi"
          value={fmtCount(num(kpi["instruction_load_calls"]))}
          detail={`across ${fmtCount(num(kpi["tasks"]))} tasks in selected range`}
          signals={["instruction.loads"]}
        />
        <Kpi
          title="Ignored instruction rate"
          source="kpi"
          value={fmtPct(maybe(kpi["ignored_instruction_rate"]))}
          detail={`${fmtCount(num(kpi["ignored_instruction_tasks"]))} of ${fmtCount(labelledDen)} labelled follow-ups`}
          n={labelledDen}
          signals={["instruction.ignored"]}
        />
        <Kpi
          title="Missed context rate"
          source="kpi"
          value={fmtPct(maybe(kpi["missed_context_rate"]))}
          detail={`${fmtCount(num(kpi["missed_context_tasks"]))} of ${fmtCount(labelledDen)} labelled follow-ups`}
          n={labelledDen}
          signals={["instruction.ignored"]}
        />
        <Kpi
          title="Context compactions"
          source="kpi"
          value={fmtCount(num(kpi["total_compactions"]))}
          detail={`${fmtCount(num(kpi["explicit_compactions"]))} explicit · ${fmtCount(num(kpi["inferred_compactions"]))} inferred`}
          signals={["instruction.loads"]}
        />
      </Section>
      <Section title="Daily instruction trend" zone="primary">
        <Panel
          title="Daily ignored instruction and missed context rates"
          source="daily"
          subtitle="Share of labelled follow-up prompts flagging ignored instructions or missed context (UTC days); dashed bridges span idle gaps"
          signals={["instruction.ignored"]}
          span={6}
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
          title="Daily instruction loads"
          source="daily"
          subtitle="Skill, plugin, hook-context, and instruction-doc load events per calendar day (UTC days)"
          signals={["instruction.loads"]}
          span={6}
        >
          <DailyChart
            rows={daily}
            series={DAILY_VOLUME_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtCount}
          />
          <TableView columns={DAILY_VOLUME_TABLE_COLUMNS} rows={daily} />
        </Panel>
      </Section>
      <Section title="Instruction sources and project buckets" zone="detail">
        <Panel
          title="Loads by kind"
          source="loads_by_kind"
          subtitle="Instruction and skill load events grouped by harness and load kind"
          signals={["instruction.loads"]}
          span={5}
        >
          <DataTable
            columns={LOADS_BY_KIND_COLUMNS}
            rows={data["loads_by_kind"] ?? []}
            empty="No instruction or skill loads in the selected range."
          />
        </Panel>
        <Panel
          title="Top loaded targets"
          source="top_targets"
          subtitle="Most frequently loaded skills, plugins, hooks, and instruction files with injected context characters"
          signals={["instruction.loads"]}
          span={7}
        >
          <DataTable
            columns={TOP_TARGETS_COLUMNS}
            rows={data["top_targets"] ?? []}
            empty="No named instruction targets in the selected range."
          />
        </Panel>
        <Panel
          title="Instruction loads vs. compliance by project bucket"
          source="by_bucket"
          subtitle="Per-bucket instruction load volume alongside ignored-instruction and missed-context follow-up rates"
          signals={["instruction.loads", "instruction.ignored"]}
          span={12}
        >
          <DataTable
            columns={BY_BUCKET_COLUMNS}
            rows={data["by_bucket"] ?? []}
            empty="No bucket-level instruction rows in the selected range."
          />
          <div>
            <ViewLink view="context">Open Context</ViewLink>
            <ViewLink view="friction">Open Friction</ViewLink>
          </div>
        </Panel>
      </Section>
    </>
  );
}
