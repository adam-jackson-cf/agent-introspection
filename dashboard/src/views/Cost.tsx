import { DailyChart, DataTable, TableView, type Column } from "../charts";
import { type Row } from "../contracts";
import {
  HarnessName,
  Kpi,
  Panel,
  Section,
  SessionLink,
  useView,
  VerdictBanner,
  verdictFromData,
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
  serviceTierLabel,
  shortTime,
} from "../format";

const DAILY_SPEND_SERIES = [
  { key: "root_cost_usd", label: "Root spend", color: SERIES[0]! },
  { key: "subagent_cost_usd", label: "Subagent spend", color: SERIES[1]! },
  { key: "errored_cost_usd", label: "Errored spend", color: SERIES[2]! },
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
    key: "errored_cost_usd",
    label: "Errored spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["errored_cost_usd"])),
  },
  {
    key: "cost_per_clean_task",
    label: "$ / clean task",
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
    key: "input_tokens",
    label: "Input tokens",
    numeric: true,
    render: (row) => fmtCount(maybe(row["input_tokens"])),
  },
  {
    key: "cache_hit_rate",
    label: "Cache hit %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["cache_hit_rate"])),
  },
  {
    key: "cache_creation_5m_tokens",
    label: "5m cache write",
    numeric: true,
    render: (row) => fmtCount(maybe(row["cache_creation_5m_tokens"])),
  },
  {
    key: "cache_creation_1h_tokens",
    label: "1h cache write",
    numeric: true,
    render: (row) => fmtCount(maybe(row["cache_creation_1h_tokens"])),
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

type TailThresholds = {
  costLabel: string;
  durationLabel: string;
  criteria: string;
};

function tailThresholds(tail: Row): TailThresholds {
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
        ? `${duration / 60}m`
        : fmtSeconds(duration);
  return {
    costLabel,
    durationLabel,
    criteria: `≥ ${costLabel} spend or ≥ ${durationLabel} duration`,
  };
}

type TailCoverage = {
  panelTitle: string;
  summaryLine: string;
  tableSubtitle: string;
  empty: string;
};

function tailCoverage(tail: Row, failed: boolean): TailCoverage {
  const thresholds = tailThresholds(tail);
  const hasServerThresholds =
    maybe(tail["cost_threshold_usd"]) !== null &&
    maybe(tail["duration_threshold_seconds"]) !== null;
  const panelTitle = hasServerThresholds
    ? `Tail sessions (${thresholds.criteria})`
    : "Long-tail sessions";

  if (failed) {
    return {
      panelTitle,
      summaryLine: "Tail summary unavailable (session count unavailable).",
      tableSubtitle:
        "High-spend or long-duration sessions; open a session to inspect turns",
      empty: "Tail summary unavailable.",
    };
  }
  if (num(tail["tail_unavailable"]) === 1) {
    const scope =
      "unavailable: selected range ends before the snapshot horizon";
    return {
      panelTitle,
      summaryLine: `Tail sessions ${scope}.`,
      tableSubtitle: `Sessions hitting ${thresholds.criteria} (${scope}); open a session to inspect turns`,
      empty: `Tail sessions ${scope}.`,
    };
  }
  const scope =
    num(tail["tail_partial"]) === 1
      ? `covers ${String(tail["covered_start"]).slice(0, 10)} onward only`
      : "selected range";
  return {
    panelTitle,
    summaryLine: `${fmtCount(num(tail["tail_sessions"]))} tail of ${fmtCount(num(tail["sessions"]))} distinct sessions · ${fmtPct(maybe(tail["tail_cost_share_rate"]))} of spend · ${fmtCount(num(tail["cost_ge_50_sessions"]))} ≥ ${thresholds.costLabel} · ${fmtCount(num(tail["duration_ge_60m_sessions"]))} ≥ ${thresholds.durationLabel} (${scope})`,
    tableSubtitle: `Sessions hitting ${thresholds.criteria} (${scope}); open a session to inspect turns`,
    empty: `No tail sessions (${thresholds.criteria}) in the selected range.`,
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
      <VerdictBanner verdict={verdictFromData(data)} />
      <Section title="At a glance" zone="primary" strip columns={6}>
        <Kpi
          title="Total trace spend"
          source="kpi"
          span={1}
          value={fmtUsd(maybe(kpi["cost_usd"]))}
          detail={`${fmtCount(num(kpi["tasks"]))} tasks · ${fmtCount(num(kpi["active_days"]))} active days`}
          signals={["cost.trace_spend"]}
        />
        <Kpi
          title="Subagent share"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["subagent_share_rate"]))}
          detail={`${fmtUsd(maybe(kpi["subagent_cost_usd"]))} subagent · ${fmtUsd(maybe(kpi["root_cost_usd"]))} root`}
          signals={["cost.trace_spend"]}
        />
        <Kpi
          title="Errored spend share"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["errored_spend_share"]))}
          detail={`${fmtUsd(maybe(kpi["errored_cost_usd"]))} on errored tasks`}
          signals={["cost.errored_spend"]}
        />
        <Kpi
          title="$ / clean interactive task"
          source="kpi"
          span={1}
          value={fmtUsd(maybe(kpi["cost_per_clean_interactive_task"]))}
          detail={`${fmtCount(num(kpi["clean_interactive_tasks"]))} clean interactive tasks`}
          signals={["cost.trace_spend"]}
        />
        <Kpi
          title="$ / verified source edit"
          source="kpi"
          span={1}
          value={fmtUsd(maybe(kpi["cost_per_verified_source_edit"]))}
          detail={`${fmtCount(num(kpi["verified_tasks"]))} verified tasks`}
          signals={["cost.trace_spend"]}
        />
        <Kpi
          title="Sidecar judge spend"
          source="kpi"
          span={1}
          value={fmtUsd(maybe(kpi["sidecar_judge_cost_usd"]))}
          detail={`${fmtCount(num(kpi["sidecar_judge_calls"]))} judge calls`}
          signals={["cost.trace_spend"]}
        />
      </Section>
      <Section title="Daily spend" zone="primary">
        <Panel
          title="Daily spend breakdown"
          source="daily"
          subtitle="Stacked root, subagent, and errored task USD spend per calendar day over the selected range (UTC days); idle days stay empty"
          signals={["cost.trace_spend", "cost.errored_spend"]}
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
      <Section
        title="Spend by project bucket, class, and billing tier"
        zone="detail"
      >
        <Panel
          title="Spend by project bucket"
          source="by_bucket"
          subtitle="Top project buckets by USD spend in selected range; share is percent of total spend"
          signals={["cost.trace_spend", "cost.errored_spend"]}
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
          signals={["cost.trace_spend", "cost.errored_spend"]}
          span={5}
        >
          <DataTable
            columns={BY_CLASS_COLUMNS}
            rows={data["by_class"] ?? []}
            empty="No bucket-class spend in the selected range."
          />
          <ViewLink view="context">Open Context</ViewLink>
        </Panel>
        <Panel
          title="Service tier and cache TTL"
          source="by_tier_ttl"
          subtitle="Spend, input volume, 5m vs. 1h cache-creation tokens, and cache hit rate by service tier"
          signals={["cost.trace_spend"]}
          span={12}
        >
          <DataTable
            columns={BY_TIER_TTL_COLUMNS}
            rows={data["by_tier_ttl"] ?? []}
            empty="No service-tier spend rows in the selected range."
          />
        </Panel>
      </Section>
      <Section title="Long-tail sessions" zone="detail">
        <Panel
          title={coverage.panelTitle}
          source={["tail_sessions", "tail_summary"]}
          subtitle={coverage.tableSubtitle}
          signals={["cost.trace_spend"]}
          span={12}
        >
          <p className="scope">{coverage.summaryLine}</p>
          <DataTable
            columns={TAIL_SESSION_COLUMNS}
            rows={data["tail_sessions"] ?? []}
            empty={coverage.empty}
          />
          <ViewLink view="models">Open Models</ViewLink>
        </Panel>
      </Section>
    </>
  );
}
