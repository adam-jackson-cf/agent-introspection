import { DailyChart, DataTable, TableView, type Column } from "../charts";
import { type Row } from "../contracts";
import {
  Panel,
  RateValue,
  Section,
  TrendBadge,
  VerdictBanner,
  ViewLink,
} from "../components";
import {
  bucketClassLabel,
  fmtCount,
  fmtPct,
  fmtRatio,
  fmtUsd,
  maybe,
  num,
  orDash,
  SERIES,
} from "../format";

const DAILY_SERIES = [{ key: "tasks", label: "Tasks", color: SERIES[0]! }];

const TREND_COLUMNS: Column[] = [
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => {
      const bucket = String(row["project_bucket"] ?? "");
      if (!bucket) return "—";
      return (
        <ViewLink view="verification" filterPatch={{ project_bucket: bucket }}>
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
    key: "trend_state",
    label: "Trend",
    render: (row) => <TrendBadge state={row["trend_state"]} />,
  },
  {
    key: "recent_failure_rate",
    label: "Recent failure",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["recent_failure_rate"])}
        n={num(row["recent_tasks"])}
      />
    ),
  },
  {
    key: "prior_failure_rate",
    label: "Prior baseline",
    numeric: true,
    render: (row) => fmtPct(maybe(row["prior_failure_rate"])),
  },
  {
    key: "rate_ratio",
    label: "Ratio",
    numeric: true,
    render: (row) => fmtRatio(maybe(row["rate_ratio"])),
  },
  {
    key: "recent_verify_rate",
    label: "Verify rate",
    numeric: true,
    render: (row) => fmtPct(maybe(row["recent_verify_rate"])),
  },
  { key: "active_days", label: "Active days", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "drill",
    label: "Theme",
    render: (row) => {
      const bucket = String(row["project_bucket"] ?? "");
      if (!bucket) return "—";
      return (
        <ViewLink view="tools" filterPatch={{ project_bucket: bucket }}>
          Inspect tools
        </ViewLink>
      );
    },
  },
];

const TIER_COLUMNS: Column[] = [
  {
    key: "bucket_class",
    label: "Bucket class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "buckets", label: "Buckets", numeric: true },
  { key: "active_days", label: "Active days", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "failure_rate",
    label: "Failure rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["failure_rate"])} n={num(row["tool_calls"])} />
    ),
  },
  {
    key: "verify_rate",
    label: "Verify rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["verify_rate"])}
        n={num(row["edited_source_tasks"])}
      />
    ),
  },
  {
    key: "correction_rate",
    label: "Correction rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["correction_rate"])}
        n={num(row["corrected_next_den"])}
      />
    ),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
];

const DAILY_TABLE_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "tasks", label: "Tasks", numeric: true },
  { key: "sessions", label: "Sessions", numeric: true },
  {
    key: "failure_rate",
    label: "Failure %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["failure_rate"])),
  },
  {
    key: "verify_rate",
    label: "Verify %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["verify_rate"])),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
];

export default function Overview({ data }: { data: Record<string, Row[]> }) {
  const verdict = data["verdict"]?.[0];
  const trends = data["trends"] ?? [];
  const daily = data["daily"] ?? [];
  const tiers = data["tier_summary"] ?? [];
  return (
    <>
      <VerdictBanner verdict={verdict} />
      <Section title="Theme health by project bucket" zone="primary">
        <Panel
          title="Project bucket trends"
          source="trends"
          subtitle="AE-19 trend state comparing 14d vs. prior 42d per project bucket; failure ratio above 1.00× means higher recent failure rate, and fewer than 20 tasks or 14 active days reads Insufficient history"
          signals={[
            "tools.project_bucket",
            "tools.failure_rate",
            "guard.verification",
          ]}
          span={12}
        >
          <DataTable
            columns={TREND_COLUMNS}
            rows={trends}
            empty="No project bucket trends in the selected scope."
          />
          <div>
            <ViewLink view="verification">Open Verification</ViewLink>
            <ViewLink view="tools">Open Tool failures</ViewLink>
            <ViewLink view="cost">Open Cost</ViewLink>
          </div>
        </Panel>
      </Section>
      <Section title="Daily activity and bucket classes" zone="detail">
        <Panel
          title="Daily tasks"
          source="daily"
          subtitle="Completed tasks per calendar day over the selected range (UTC days); idle days stay empty"
          signals={["tools.project_bucket"]}
          span={6}
        >
          <DailyChart
            rows={daily}
            series={DAILY_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtCount}
          />
          <TableView columns={DAILY_TABLE_COLUMNS} rows={daily} />
        </Panel>
        <Panel
          title="Summary by bucket class"
          source="tier_summary"
          subtitle="Bucket classes over the selected range; failure rate uses tool calls, verify rate uses source-editing tasks, and correction rate uses labelled prompts"
          signals={[
            "tools.project_bucket",
            "tools.failure_rate",
            "guard.verification",
          ]}
          span={6}
        >
          <DataTable
            columns={TIER_COLUMNS}
            rows={tiers}
            empty="No bucket-class rollup rows in the selected range."
          />
        </Panel>
      </Section>
    </>
  );
}
