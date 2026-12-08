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
  useView,
  VerdictBanner,
  verdictFromData,
} from "../components";
import {
  allRow,
  bucketClassLabel,
  effortLabel,
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtSeconds,
  fmtUsd,
  maybe,
  num,
  orDash,
  sentenceCase,
  SERIES,
  serviceTierLabel,
  shortTime,
} from "../format";

const fmtThroughput = (value: number | null, enough: number): string =>
  enough === 1 && value !== null ? value.toFixed(0) : "—";

const DAILY_RATE_SERIES: Series[] = [
  {
    key: "structural_clean_rate",
    label: "Structural clean",
    color: SERIES[0]!,
  },
  { key: "errored_rate", label: "Errored tasks", color: SERIES[1]! },
  { key: "delegated_error_rate", label: "Delegated errors", color: SERIES[2]! },
];

const DAILY_REASONING_SERIES: Series[] = [
  { key: "reasoning_tokens", label: "Reasoning tokens", color: SERIES[0]! },
];

const DAILY_REASONING_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "reasoning_tokens",
    label: "Reasoning tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["reasoning_tokens"])),
  },
];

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
    render: (row) => (
      <RateValue
        pct={maybe(row["structural_clean_rate"])}
        n={num(row["tasks"])}
      />
    ),
  },
  {
    key: "errored_rate",
    label: "Errored",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["errored_rate"])} n={num(row["tasks"])} />
    ),
  },
  {
    key: "duration_per_task",
    label: "Avg duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["duration_per_task"])),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "cost_per_task",
    label: "Cost / task",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_per_task"])),
  },
  {
    key: "reasoning_tokens",
    label: "Reasoning",
    numeric: true,
    render: (row) => fmtCount(num(row["reasoning_tokens"])),
  },
  {
    key: "model_steps",
    label: "Steps",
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
    label: "P50 latency",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p50"])),
  },
  {
    key: "p95",
    label: "P95 latency",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p95"])),
  },
  {
    key: "ttft_p50",
    label: "P50 TTFT",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["ttft_p50"])),
  },
  {
    key: "ttft_p95",
    label: "P95 TTFT",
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
    label: "P50 rate",
    numeric: true,
    render: (row) =>
      fmtThroughput(
        maybe(row["output_rate_p50"]),
        num(row["enough_rate_calls"]),
      ),
  },
  {
    key: "output_rate_p10",
    label: "P10 rate",
    numeric: true,
    render: (row) =>
      fmtThroughput(
        maybe(row["output_rate_p10"]),
        num(row["enough_rate_calls"]),
      ),
  },
  {
    key: "tps_p50",
    label: "Gen rate P50",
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
    label: "P50 duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["p50_seconds"])),
  },
  {
    key: "p95_seconds",
    label: "P95 duration",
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
    render: (row) => (
      <span className="bucket-key">{orDash(row["project_bucket"])}</span>
    ),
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
  {
    key: "subagent_cost_usd",
    label: "Subagent spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["subagent_cost_usd"])),
  },
];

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
    render: (row) => fmtCount(num(row["runs"])),
  },
  {
    key: "pass_rate",
    label: "Pass rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["pass_rate"])} n={num(row["runs"])} />
    ),
  },
  {
    key: "avg_score",
    label: "Avg score",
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

function ModelsGlance({ all }: { all: Row }) {
  const tasks = num(all["tasks"]);
  const delegated = num(all["delegated_tasks"]);
  return (
    <Section title="At a glance" zone="primary" strip columns={5}>
      <Kpi
        title="Tasks"
        source="kpi"
        value={fmtCount(tasks)}
        detail={`${fmtCount(num(all["model_steps"]))} steps · ${fmtSeconds(maybe(all["avg_duration_seconds"]))} avg duration`}
        signals={["task.count"]}
        span={1}
      />
      <Kpi
        title="Errored task rate"
        source="kpi"
        value={fmtPct(maybe(all["errored_rate"]))}
        detail={`${fmtCount(num(all["errored_tasks"]))} of ${fmtCount(tasks)} tasks`}
        n={tasks}
        signals={["task.count"]}
        span={1}
      />
      <Kpi
        title="Structural clean rate"
        source="kpi"
        value={fmtPct(maybe(all["structural_clean_rate"]))}
        detail={`${fmtCount(num(all["structural_clean_tasks"]))} of ${fmtCount(tasks)} tasks`}
        n={tasks}
        signals={["task.count"]}
        span={1}
      />
      <Kpi
        title="Delegation & subagents"
        source="kpi"
        value={fmtPct(maybe(all["delegated_task_share_rate"]))}
        detail={`${fmtPct(maybe(all["delegated_error_rate"]))} delegated error (${fmtCount(delegated)} tasks) · ${fmtPct(maybe(all["subagent_cost_share_rate"]))} subagent spend`}
        n={tasks}
        signals={["models.delegation"]}
        span={1}
      />
      <Kpi
        title="Reasoning tokens"
        source="kpi"
        value={fmtCount(num(all["reasoning_tokens"]))}
        detail={`${fmtCount(num(all["delegations"]))} delegations · ${fmtUsd(maybe(all["subagent_cost_usd"]))} subagent spend`}
        signals={["effort.reasoning_tokens"]}
        span={1}
      />
    </Section>
  );
}

export function Models({ data }: { data: Record<string, Row[]> }) {
  const { filters, minRateN } = useView();
  const all = allRow(data["kpi"]);
  const daily = data["daily"] ?? [];
  const bucketFiltered =
    filters.project_bucket !== "" || filters.bucket_class !== "";
  const dailyRates = daily.map((row) => ({
    ...row,
    structural_clean_rate_n: num(row["tasks"]),
    errored_rate_n: num(row["tasks"]),
    delegated_error_rate_n: num(row["delegated_tasks"]),
  }));

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} />
      <ModelsGlance all={all} />
      <Section title="Daily trend" zone="primary">
        <Panel
          title="Daily errored and structural-clean rates"
          source="daily"
          subtitle="Structural clean, errored, and delegated-error task rates per day (UTC days); dashed bridges connect active days across idle gaps"
          signals={["task.count", "models.delegation"]}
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
          title="Daily reasoning tokens"
          source="daily"
          subtitle="Reasoning tokens consumed per day in selected range (UTC days)"
          signals={["effort.reasoning_tokens"]}
          span={6}
        >
          <DailyChart
            rows={daily}
            series={DAILY_REASONING_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtCount}
          />
          <TableView columns={DAILY_REASONING_COLUMNS} rows={daily} />
        </Panel>
      </Section>
      <Section title="Model, effort, and service tier" zone="detail">
        <Panel
          title="Model × effort and service tier"
          source="by_model_effort"
          subtitle="Tasks, structural cleanliness, error rates, duration, spend, and reasoning volume by model, requested effort, and service tier"
          signals={["task.count", "effort.level", "effort.reasoning_tokens"]}
          span={12}
        >
          <DataTable
            columns={MODEL_EFFORT_COLUMNS}
            rows={data["by_model_effort"] ?? []}
            empty="No model and effort rows in the selected range."
          />
        </Panel>
      </Section>
      <Section
        title="Provider reliability, latency, and throughput"
        zone="detail"
      >
        <Panel
          title="Provider latency, TTFT, throughput, and conformance"
          source="provider_latency"
          subtitle="Per model across selected harnesses; throughput and generation-rate cells require server-qualified call volume"
          signals={[
            "provider.latency",
            "provider.ttft",
            "provider.throughput",
            "provider.calls",
            "provider.error_rate",
            "provider.model_conformance",
          ]}
          span={12}
        >
          <DataTable
            columns={PROVIDER_LATENCY_COLUMNS}
            rows={data["provider_latency"] ?? []}
            empty="No provider latency rows in the selected range."
          />
        </Panel>
        <Panel
          title="Provider error classes"
          source="provider_errors"
          subtitle="Failed model calls grouped by harness, model, and error class"
          signals={["provider.error_rate", "provider.calls"]}
          span={6}
        >
          <DataTable
            columns={PROVIDER_ERROR_COLUMNS}
            rows={data["provider_errors"] ?? []}
            empty="No failed model calls in the selected range."
          />
        </Panel>
        <Panel
          title="Provider retries and attempts"
          source="provider_retries"
          subtitle="Model call retries and failed/abandoned attempts grouped by harness, model, and attempt kind (not bucket-attributed)"
          signals={["provider.retries"]}
          span={6}
        >
          <DataTable
            columns={PROVIDER_RETRY_COLUMNS}
            rows={data["provider_retries"] ?? []}
            empty={
              bucketFiltered
                ? "Provider retry attempts are not attributed to a project bucket or bucket class; clear the bucket filter to inspect them."
                : "No provider retry attempts in the selected range."
            }
          />
        </Panel>
      </Section>
      <Section title="Orchestration, delegation, and probes" zone="detail">
        <Panel
          title="Orchestration and delegation"
          source="delegation_summary"
          subtitle="Subagent delegation sessions, call depth, child sessions, and subagent spend by harness and project bucket"
          signals={["models.delegation"]}
          span={7}
        >
          <DataTable
            columns={DELEGATION_COLUMNS}
            rows={data["delegation_summary"] ?? []}
            empty="No delegated sessions in the selected range."
          />
        </Panel>
        <Panel
          title="Canary probes"
          source="probe_summary"
          subtitle="Scheduled synthetic model probes tracking pass rate, score, and proactive compliance"
          signals={["models.probes"]}
          span={5}
        >
          <DataTable
            columns={PROBE_COLUMNS}
            rows={data["probe_summary"] ?? []}
            empty="No canary probe runs in the selected range."
          />
        </Panel>
      </Section>
    </>
  );
}

export default Models;
