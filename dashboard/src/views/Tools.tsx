import { DailyChart, DataTable, TableView, type Column } from "../charts";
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
  ViewLink,
} from "../components";
import {
  allRow,
  bucketClassLabel,
  errorCategoryLabel,
  fmtCount,
  fmtMs,
  fmtPct,
  fmtSeconds,
  formatHarnesses,
  maybe,
  num,
  orDash,
  sentenceCase,
  SERIES,
  shortTime,
} from "../format";

const DAILY_RATE_SERIES = [
  { key: "failure_rate", label: "Tool failure", color: SERIES[2]! },
  { key: "env_failure_rate", label: "Environment failure", color: SERIES[1]! },
];

const DAILY_VOLUME_SERIES = [
  { key: "tool_calls", label: "Tool calls", color: SERIES[0]! },
];

const DAILY_VOLUME_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "tool_calls", label: "Tool calls", numeric: true },
  { key: "failed_tool_calls", label: "Failed", numeric: true },
  { key: "env_failure_calls", label: "Env failures", numeric: true },
  { key: "build_compile_errors", label: "Build errors", numeric: true },
];

const ERROR_CATEGORY_COLUMNS: Column[] = [
  {
    key: "error_category",
    label: "Category",
    render: (row) => errorCategoryLabel(row["error_category"]),
  },
  { key: "failures", label: "Failures", numeric: true },
  {
    key: "share_rate",
    label: "Share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_rate"])),
  },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "harnesses",
    label: "Harnesses",
    render: (row) => formatHarnesses(row["harnesses"]),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const BY_TOOL_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "tool", label: "Tool", render: (row) => orDash(row["tool"]) },
  {
    key: "mcp_server_name",
    label: "MCP server",
    render: (row) => orDash(row["mcp_server_name"]),
  },
  { key: "calls", label: "Calls", numeric: true },
  { key: "failed", label: "Failed", numeric: true },
  {
    key: "failure_rate",
    label: "Failure rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["failure_rate"])} n={num(row["explicit"])} />
    ),
  },
  { key: "failed_tasks", label: "Failed tasks", numeric: true },
  {
    key: "p95_duration_ms",
    label: "P95",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p95_duration_ms"])),
  },
];

const SIGNATURE_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "tool", label: "Tool", render: (row) => orDash(row["tool"]) },
  {
    key: "error_category",
    label: "Category",
    render: (row) => errorCategoryLabel(row["error_category"]),
  },
  {
    key: "signature",
    label: "Signature",
    render: (row) => orDash(row["signature"]),
  },
  { key: "occurrences", label: "Count", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  { key: "sessions", label: "Sessions", numeric: true },
  {
    key: "example_session",
    label: "Example",
    render: (row) => (
      <SessionLink harness={row["harness"]} session={row["example_session"]} />
    ),
  },
];

const REPEATED_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "example_session",
    label: "Session",
    render: (row) => (
      <SessionLink harness={row["harness"]} session={row["example_session"]} />
    ),
  },
  { key: "tool", label: "Tool", render: (row) => orDash(row["tool"]) },
  {
    key: "command",
    label: "Command",
    render: (row) => orDash(row["command"]),
  },
  { key: "attempts", label: "Attempts", numeric: true },
  { key: "longest_run", label: "Longest run", numeric: true },
  { key: "failed", label: "Failed", numeric: true },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => shortTime(row["started"]),
  },
];

const ENV_BY_HOST_COLUMNS: Column[] = [
  {
    key: "host_name",
    label: "Host",
    render: (row) => (
      <span className="bucket-key">{orDash(row["host_name"])}</span>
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
  { key: "tool_calls", label: "Calls", numeric: true },
  { key: "env_failures", label: "Env failures", numeric: true },
  {
    key: "env_failure_rate",
    label: "Env rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["env_failure_rate"])}
        n={num(row["tool_calls"])}
      />
    ),
  },
  { key: "permission_sandbox", label: "Permission / sandbox", numeric: true },
  { key: "env_missing", label: "Missing env", numeric: true },
  { key: "path_not_found", label: "Path not found", numeric: true },
  { key: "timeout_oom", label: "Timeout / OOM", numeric: true },
  { key: "build_compile", label: "Build / compile", numeric: true },
  {
    key: "host_sandbox_denied",
    label: "Sandbox denied",
    numeric: true,
    render: (row) =>
      `${fmtCount(num(row["host_sandbox_denied"]))} / ${fmtCount(num(row["host_sandbox_outcomes"]))}`,
  },
];

const MCP_CONNECTION_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "server_name",
    label: "MCP server",
    render: (row) => (
      <span className="bucket-key">{orDash(row["server_name"])}</span>
    ),
  },
  {
    key: "transport_type",
    label: "Transport",
    render: (row) => sentenceCase(String(row["transport_type"] ?? "")),
  },
  {
    key: "server_scope",
    label: "Scope",
    render: (row) => sentenceCase(String(row["server_scope"] ?? "")),
  },
  { key: "events", label: "Events", numeric: true },
  { key: "failed", label: "Failed", numeric: true },
  {
    key: "failure_rate",
    label: "Failure rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["failure_rate"])} n={num(row["events"])} />
    ),
  },
  {
    key: "p50_duration_ms",
    label: "P50",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p50_duration_ms"])),
  },
  {
    key: "p95_duration_ms",
    label: "P95",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p95_duration_ms"])),
  },
  {
    key: "last_error_code",
    label: "Last error",
    render: (row) => orDash(row["last_error_code"]),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

export default function Tools({ data }: { data: Record<string, Row[]> }) {
  const { minRateN } = useView();
  const kpi = allRow(data["kpi"]);
  const tasks = num(kpi["tasks"]);
  const toolCalls = num(kpi["tool_calls"]);
  const daily = data["daily"] ?? [];
  const dailyRates = daily.map((row) => ({
    ...row,
    failure_rate_n: num(row["tool_calls"]),
    env_failure_rate_n: num(row["tool_calls"]),
  }));

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} />
      <Section title="At a glance" zone="primary" strip columns={6}>
        <Kpi
          title="Tool calls"
          source="kpi"
          span={1}
          value={fmtCount(toolCalls)}
          detail={`${fmtCount(num(kpi["failed_tool_calls"]))} failed across ${fmtCount(tasks)} tasks`}
          signals={["tools.calls"]}
        />
        <Kpi
          title="Tool failure rate"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["failure_rate"]))}
          detail={`${fmtCount(num(kpi["failed_tool_calls"]))} of ${fmtCount(toolCalls)} tool calls`}
          n={toolCalls}
          signals={["tools.failure_rate"]}
        />
        <Kpi
          title="Error burst rate"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["error_burst_rate"]))}
          detail={`${fmtCount(num(kpi["error_burst_tasks"]))} burst tasks · ${fmtCount(num(kpi["edit_ping_pong_tasks"]))} ping-pong`}
          n={tasks}
          signals={["tools.error_bursts"]}
        />
        <Kpi
          title="Env failure rate"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["env_failure_rate"]))}
          detail={`${fmtCount(num(kpi["env_failure_calls"]))} calls in ${fmtCount(num(kpi["env_failure_tasks"]))} tasks`}
          n={toolCalls}
          signals={["tools.env_failures"]}
        />
        <Kpi
          title="Failure recovery"
          source="kpi"
          span={1}
          value={fmtSeconds(maybe(kpi["failure_recovery_seconds"]))}
          detail={`${fmtCount(maybe(kpi["failure_recovery_tokens"]))} recovery tokens`}
          signals={["tools.failure_rate"]}
        />
        <Kpi
          title="Build & compile errors"
          source="kpi"
          span={1}
          value={fmtCount(num(kpi["build_compile_errors"]))}
          detail={`${fmtCount(num(kpi["env_friction_next_tasks"]))} env-friction follow-ups`}
          signals={["tools.error_category"]}
        />
      </Section>
      <Section title="Daily tool health" zone="primary">
        <Panel
          title="Daily tool and environment failure rates"
          source="daily"
          subtitle="Failed tool calls and environment failures as a share of tool calls per calendar day (UTC days); dashed bridges span idle gaps"
          signals={["tools.failure_rate", "tools.env_failures"]}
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
          title="Daily tool calls"
          source="daily"
          subtitle="Tool call volume per calendar day over the selected range (UTC days); table includes failures and build errors"
          signals={["tools.calls"]}
          span={6}
        >
          <DailyChart
            rows={daily}
            series={DAILY_VOLUME_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtCount}
          />
          <TableView columns={DAILY_VOLUME_COLUMNS} rows={daily} />
        </Panel>
      </Section>
      <Section title="Error categories and tool reliability" zone="detail">
        <Panel
          title="Error categories"
          source="error_categories"
          subtitle="Deterministic failure categories across failed and policy-blocked tool calls"
          signals={["tools.error_category"]}
          span={5}
        >
          <DataTable
            columns={ERROR_CATEGORY_COLUMNS}
            rows={data["error_categories"] ?? []}
            empty="No classified tool errors in the selected range."
          />
        </Panel>
        <Panel
          title="Failures by tool and MCP server"
          source="by_tool"
          subtitle="Most failures first; P95 duration covers timed calls"
          signals={["tools.failure_rate", "tools.calls"]}
          span={7}
        >
          <DataTable
            columns={BY_TOOL_COLUMNS}
            rows={data["by_tool"] ?? []}
            empty="No tool calls in the selected range."
          />
        </Panel>
      </Section>
      <Section
        title="Failure signatures, repeats, and workspace environment"
        zone="detail"
      >
        <Panel
          title="Failure signatures"
          source="signatures"
          subtitle="Normalized diagnostic error line (first 80 characters shown, grouped by full-line hash); open a session to inspect context"
          signals={["tools.failure_signature", "tools.error_category"]}
          span={12}
        >
          <DataTable
            columns={SIGNATURE_COLUMNS}
            rows={data["signatures"] ?? []}
            empty="No failure signatures in the selected range."
          />
        </Panel>
        <Panel
          title="Repeated calls"
          source="repeated_calls"
          subtitle="Same tool and identical arguments ≥ 2 times in one task; longest run counts consecutive repeats"
          signals={["tools.repeats"]}
          span={12}
        >
          <DataTable
            columns={REPEATED_COLUMNS}
            rows={data["repeated_calls"] ?? []}
            empty="No repeated tool calls in the selected range."
          />
        </Panel>
        <Panel
          title="Environment and sandbox by host and bucket"
          source="env_by_host"
          subtitle="Host and project-bucket breakdown of permission/sandbox, missing environment, missing path, timeout/OOM, and build/compile failures alongside sandbox outcomes"
          signals={["tools.env_failures", "guard.sandbox"]}
          span={12}
        >
          <DataTable
            columns={ENV_BY_HOST_COLUMNS}
            rows={data["env_by_host"] ?? []}
            empty="No environment, build, or sandbox failures in the selected range."
          />
        </Panel>
        <Panel
          title="MCP server connections"
          source="mcp_connections"
          subtitle="MCP server connection lifecycle events, failure rates, and handshake latency grouped by harness, server, transport, and scope"
          signals={["tools.calls"]}
          span={12}
        >
          <DataTable
            columns={MCP_CONNECTION_COLUMNS}
            rows={data["mcp_connections"] ?? []}
            empty="No MCP server connection events in the selected range."
          />
          <div>
            <ViewLink view="verification">Open Verification</ViewLink>
            <ViewLink view="friction">Open Friction</ViewLink>
          </div>
        </Panel>
      </Section>
    </>
  );
}
