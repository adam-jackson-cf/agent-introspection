import { DailyChart, DataTable, TableView, type Column } from "../charts";
import { type Row } from "../contracts";
import {
  HarnessName,
  Kpi,
  Panel,
  Section,
  SessionLink,
  useView,
  ViewLink,
} from "../components";
import {
  bucketClassLabel,
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtUsd,
  maybe,
  num,
  orDash,
  SERIES,
  shortTime,
} from "../format";

const DAILY_SPEND_SERIES = [
  { key: "root_cost_usd", label: "Root spend", color: SERIES[0]! },
  { key: "subagent_cost_usd", label: "Subagent spend", color: SERIES[1]! },
];

const DAILY_TABLE_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "tasks", label: "Tasks", numeric: true },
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
    key: "cost_usd",
    label: "Total spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "cost_per_task",
    label: "Cost / task",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_per_task"])),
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
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "subagent_share_rate",
    label: "Subagent %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_share_rate"])),
  },
  {
    key: "cost_per_task",
    label: "Cost / task",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_per_task"])),
  },
];

const BY_CLASS_COLUMNS: Column[] = [
  {
    key: "bucket_class",
    label: "Bucket class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "buckets", label: "Buckets", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "share_of_total_rate",
    label: "Share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_of_total_rate"])),
  },
  {
    key: "subagent_share_rate",
    label: "Subagent %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_share_rate"])),
  },
];

const TAIL_SESSION_COLUMNS: Column[] = [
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
    key: "bucket_class",
    label: "Class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  { key: "tasks", label: "Tasks", numeric: true },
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
    label: "Subagent %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["subagent_share_rate"])),
  },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => shortTime(row["started"]),
  },
];

const HORIZON = "90-day session snapshot";

type TailCoverage = {
  scope: string;
  sessionsDetail: string;
  tailSessions: string;
  tailDetail: string;
  tableSubtitle: string;
  empty: string;
};

function tailCoverage(tail: Row, failed: boolean): TailCoverage {
  if (failed) {
    return {
      scope: "",
      sessionsDetail: "session count unavailable",
      tailSessions: "—",
      tailDetail: "Tail summary unavailable",
      tableSubtitle:
        "Sessions hitting at least $50 spend or 60 minutes duration; open a session to inspect turns",
      empty: "Tail summary unavailable.",
    };
  }
  if (num(tail["tail_unavailable"]) === 1) {
    const scope = `unavailable: selected range ends before the ${HORIZON} horizon`;
    return {
      scope,
      sessionsDetail: `— distinct sessions (${scope})`,
      tailSessions: "—",
      tailDetail: `Tail sessions ${scope}`,
      tableSubtitle: `Sessions hitting at least $50 spend or 60 minutes duration (${scope}); open a session to inspect turns`,
      empty: `Tail sessions ${scope}.`,
    };
  }
  const scope =
    num(tail["tail_partial"]) === 1
      ? `covers ${String(tail["covered_start"]).slice(0, 10)} onward only (${HORIZON} horizon)`
      : "up to 90 days";
  return {
    scope,
    sessionsDetail: `${fmtCount(num(tail["sessions"]))} distinct sessions (${scope})`,
    tailSessions: fmtCount(num(tail["tail_sessions"])),
    tailDetail: `${fmtPct(maybe(tail["tail_cost_share_rate"]))} of spend · ${fmtCount(num(tail["cost_ge_50_sessions"]))} ≥ $50 · ${fmtCount(num(tail["duration_ge_60m_sessions"]))} ≥ 60m (${scope})`,
    tableSubtitle: `Sessions hitting at least $50 spend or 60 minutes duration (${scope}); open a session to inspect turns`,
    empty: "No tail sessions (≥ $50 or ≥ 60m) in the selected range.",
  };
}

export default function Cost({ data }: { data: Record<string, Row[]> }) {
  const { errors } = useView();
  const kpi = data["kpi"]?.[0] ?? {};
  const coverage = tailCoverage(
    data["tail_summary"]?.[0] ?? {},
    "tail_summary" in errors,
  );
  const daily = data["daily"] ?? [];

  return (
    <>
      <Section title="At a glance" zone="primary" strip>
        <Kpi
          title="Total spend"
          source="kpi"
          value={fmtUsd(maybe(kpi["cost_usd"]))}
          detail={`${fmtCount(num(kpi["tasks"]))} tasks across ${fmtCount(num(kpi["active_days"]))} active days in selected range`}
          signals={["usage.input_tokens", "usage.output_tokens"]}
        />
        <Kpi
          title="Subagent spend share"
          source="kpi"
          value={fmtPct(maybe(kpi["subagent_share_rate"]))}
          detail={`${fmtUsd(maybe(kpi["subagent_cost_usd"]))} subagent · ${fmtUsd(maybe(kpi["root_cost_usd"]))} root in selected range`}
          signals={["usage.input_tokens"]}
        />
        <Kpi
          title="Cost per task"
          source="kpi"
          value={fmtUsd(maybe(kpi["cost_per_task"]))}
          detail={coverage.sessionsDetail}
          signals={["usage.active_sessions"]}
        />
        <Kpi
          title="Tail sessions"
          source="tail_summary"
          value={coverage.tailSessions}
          detail={coverage.tailDetail}
          signals={["usage.active_sessions"]}
        />
      </Section>
      <Section title="Daily spend" zone="primary">
        <Panel
          title="Daily spend breakdown"
          source="daily"
          subtitle="Root and subagent USD spend per calendar day in selected range (UTC days); idle days stay empty"
          signals={["usage.input_tokens", "usage.output_tokens"]}
          span={12}
        >
          <DailyChart
            rows={daily}
            series={DAILY_SPEND_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtUsd}
          />
          <TableView columns={DAILY_TABLE_COLUMNS} rows={daily} />
        </Panel>
      </Section>
      <Section title="Spend by project bucket and class" zone="detail">
        <Panel
          title="Spend by project bucket"
          source="by_bucket"
          subtitle="Top project buckets by USD spend in selected range; share is percent of total spend"
          signals={["tools.project_bucket", "usage.input_tokens"]}
          span={7}
        >
          <DataTable
            columns={BY_BUCKET_COLUMNS}
            rows={data["by_bucket"] ?? []}
            empty="No project bucket spend in the selected range."
          />
        </Panel>
        <Panel
          title="Spend by bucket class"
          source="by_class"
          subtitle="Rollup spend grouped by bucket class in selected range; share is percent of total spend"
          signals={["tools.project_bucket", "usage.input_tokens"]}
          span={5}
        >
          <DataTable
            columns={BY_CLASS_COLUMNS}
            rows={data["by_class"] ?? []}
            empty="No bucket-class spend in the selected range."
          />
          <ViewLink view="cache">Open Cache efficiency</ViewLink>
        </Panel>
      </Section>
      <Section title="Long-tail sessions" zone="detail">
        <Panel
          title="Sessions over $50 or 60 minutes"
          source={["tail_sessions", "tail_summary"]}
          subtitle={coverage.tableSubtitle}
          signals={["usage.active_sessions"]}
          span={12}
        >
          <DataTable
            columns={TAIL_SESSION_COLUMNS}
            rows={data["tail_sessions"] ?? []}
            empty={coverage.empty}
          />
          <ViewLink view="effort">Open Reasoning effort</ViewLink>
        </Panel>
      </Section>
    </>
  );
}
