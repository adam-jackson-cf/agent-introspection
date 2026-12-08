import { DailyChart, DataTable, TableView, type Column } from "../charts";
import { isViewId, type Row } from "../contracts";
import {
  Panel,
  RateValue,
  rateSeriesColumns,
  Section,
  TrendBadge,
  useView,
  VerdictBanner,
  verdictFromData,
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

const DAILY_RATE_SERIES = [
  { key: "failure_rate", label: "Tool failure", color: SERIES[2]! },
  { key: "verify_rate", label: "Verified after edit", color: SERIES[0]! },
  {
    key: "correction_rate",
    label: "Next-prompt correction",
    color: SERIES[1]!,
  },
];

const DAILY_VOLUME_SERIES = [
  { key: "tasks", label: "Tasks", color: SERIES[0]! },
];

const THEME_HEALTH_COLUMNS: Column[] = [
  {
    key: "theme_label",
    label: "Theme",
    render: (row) => {
      const id = String(row["theme_id"] ?? "");
      const label = orDash(row["theme_label"]);
      const text = id ? `${id} · ${label}` : label;
      return isViewId(row["view"]) ? (
        <ViewLink view={row["view"]}>{text}</ViewLink>
      ) : (
        text
      );
    },
  },
  {
    key: "metric_label",
    label: "Primary metric",
    render: (row) => orDash(row["metric_label"]),
  },
  {
    key: "trend_state",
    label: "Trend",
    render: (row) => <TrendBadge state={row["trend_state"]} />,
  },
  {
    key: "recent_rate",
    label: "Recent",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["recent_rate"])} n={num(row["recent_tasks"])} />
    ),
  },
  {
    key: "prior_rate",
    label: "Prior baseline",
    numeric: true,
    render: (row) => fmtPct(maybe(row["prior_rate"])),
  },
  {
    key: "rate_ratio",
    label: "Ratio",
    numeric: true,
    render: (row) => fmtRatio(maybe(row["rate_ratio"])),
  },
  { key: "active_days", label: "Active days", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
];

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
  {
    key: "recent_correction_rate",
    label: "Correction rate",
    numeric: true,
    render: (row) => fmtPct(maybe(row["recent_correction_rate"])),
  },
  {
    key: "recent_cost_per_task",
    label: "Recent $/task",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["recent_cost_per_task"])),
  },
  { key: "active_days", label: "Active days", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "drill",
    label: "Inspect",
    render: (row) => {
      const bucket = String(row["project_bucket"] ?? "");
      if (!bucket) return "—";
      return (
        <ViewLink view="tools" filterPatch={{ project_bucket: bucket }}>
          Tools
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
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "subagent_cost_usd",
    label: "Subagent spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["subagent_cost_usd"])),
  },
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
];

export default function Overview({ data }: { data: Record<string, Row[]> }) {
  const { minRateN } = useView();
  const themeHealth = data["theme_health"] ?? [];
  const trends = data["trends"] ?? [];
  const daily = data["daily"] ?? [];
  const tiers = data["tier_summary"] ?? [];
  const dailyRates = daily.map((row) => ({
    ...row,
    failure_rate_n: num(row["tool_calls"]),
    verify_rate_n: num(row["edited_source_tasks"]),
    correction_rate_n: num(row["corrected_next_den"]),
  }));

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} />
      <Section title="Diagnostic theme health" zone="primary">
        <Panel
          title="Theme health across all 11 telemetry themes"
          source="theme_health"
          subtitle="Recent 14d vs. prior 42d primary metric and AE-19 trend classification per theme; open any theme to drill into diagnostics"
          signals={["overview.theme_trends"]}
          span={12}
        >
          <DataTable
            columns={THEME_HEALTH_COLUMNS}
            rows={themeHealth}
            empty="No theme health rollup rows in the selected scope."
          />
          <p className="scope">
            TH-08 Codebase Quality runs via{" "}
            <code>agent-introspection diagnose extract</code> /{" "}
            <code>themes</code> CLI.
          </p>
        </Panel>
      </Section>
      <Section title="Project bucket trends" zone="primary">
        <Panel
          title="Project bucket trends"
          source="trends"
          subtitle="AE-19 trend state comparing 14d vs. prior 42d per project bucket; failure ratio above 1.00× means higher recent failure rate"
          signals={["overview.theme_trends"]}
          span={12}
        >
          <DataTable
            columns={TREND_COLUMNS}
            rows={trends}
            empty="No project bucket trends in the selected scope."
          />
          <div>
            <ViewLink view="verification">Open Verification</ViewLink>
            <ViewLink view="instruction">Open Instruction</ViewLink>
            <ViewLink view="tools">Open Tools</ViewLink>
            <ViewLink view="cost">Open Cost</ViewLink>
          </div>
        </Panel>
      </Section>
      <Section title="Daily activity and bucket classes" zone="detail">
        <Panel
          title="Daily quality rates"
          source="daily"
          subtitle="Tool failure, verification, and next-prompt correction rates per day over the selected range (UTC days); dashed bridges span idle gaps"
          signals={["overview.theme_trends"]}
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
          title="Daily tasks and spend"
          source="daily"
          subtitle="Completed tasks per calendar day over the selected range (UTC days); table includes daily USD spend"
          signals={["overview.theme_trends"]}
          span={6}
        >
          <DailyChart
            rows={daily}
            series={DAILY_VOLUME_SERIES}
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
          signals={["overview.theme_trends"]}
          span={12}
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
