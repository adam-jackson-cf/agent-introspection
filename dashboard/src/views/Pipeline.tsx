import {
  DailyChart,
  DataTable,
  TableView,
  type Column,
  type Series,
} from "../charts";
import { isViewId, type Harness, type Row } from "../contracts";
import {
  HarnessName,
  Kpi,
  Panel,
  RateValue,
  Section,
  ShowLink,
  useSelectedHarnesses,
  useView,
  ViewLink,
} from "../components";
import { presetFor } from "../app-state";
import { OTHER_TOKEN } from "../tokens";
import {
  allRow,
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtSeconds,
  fmtUsd,
  HARNESS_COLOR,
  HARNESS_LABEL,
  jevJudgmentLabel,
  jevPrimitiveLabel,
  maybe,
  num,
  orDash,
  recombinationCheckLabel,
  sanitizationSourceLabel,
  sentenceCase,
  shortTime,
} from "../format";
import { CoverageSummary, StateChip } from "./PipelineCoverage";

type Data = Record<string, Row[]>;

const dailyRowKey = (row: Row): string =>
  String(row["harness_key"] || row["harness"] || "unresolved");

export function dailyByHarness(rows: Row[]) {
  const daily = new Map<string, Row>();
  for (const row of rows) {
    const day = String(row["day"]);
    const entry = daily.get(day) ?? { day };
    entry[dailyRowKey(row)] = row["n"];
    daily.set(day, entry);
  }
  return daily;
}

function dailySeriesOf(
  selected: readonly Harness[],
  dailyRows: Row[],
): Series[] {
  const series: Series[] = selected.map((harness) => ({
    key: harness,
    label: HARNESS_LABEL[harness],
    color: HARNESS_COLOR[harness],
  }));
  const seen = new Set(series.map((entry) => entry.key));
  for (const row of dailyRows) {
    const key = dailyRowKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    series.push({
      key,
      label: String(row["harness_label"] || sentenceCase(key)),
      color: OTHER_TOKEN,
    });
  }
  return series;
}

const fmtLatencyMs = (value: number | null): string => {
  if (value === null) return "—";
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
};

const dash = (value: unknown, render: (n: number) => string) =>
  value == null ? "—" : render(num(value));

const delivery = (received: unknown, sent: unknown) =>
  received == null || sent == null
    ? "—"
    : `${fmtCount(num(received))} / ${fmtCount(num(sent))}`;

const PERIOD = {
  loaders: "current",
  freshness: "last day",
  sanitization: "all time",
} as const;

function CoverageKpi({ data }: { data: Data }) {
  const { filters } = useView();
  const summary = data["coverage_summary"]?.[0] ?? {};
  const unrouted = data["unrouted_summary"]?.[0] ?? {};
  const unroutedText = `${fmtCount(num(unrouted["rows"]))} unrouted rows`;
  return (
    <Kpi
      title="Coverage"
      value={`${num(summary["unexplained"])} unexplained`}
      detail={`${num(summary["cells"])} cells · ${unroutedText} · ${presetFor(filters).toLowerCase()}`}
      signals={["pipeline.coverage"]}
      source={["coverage", "unrouted"]}
      span={1}
    >
      <ViewLink view="pipeline/coverage">Open coverage grid</ViewLink>
    </Kpi>
  );
}

function GlanceBand({ data }: { data: Data }) {
  const summaryOf = (key: string): Row => data[key]?.[0] ?? {};
  const loaderSummary = summaryOf("loader_summary");
  const freshnessSummary = summaryOf("freshness_summary");
  const sanitizationAll =
    (data["sanitization"] ?? []).find((row) => row["source"] === "") ?? {};
  const hostParityAll = allRow(data["host_parity"]);
  const missingFacts = num(freshnessSummary["missing_facts"]);
  const maxLag = maybe(freshnessSummary["max_lag_seconds"]);
  const hostCalls = num(hostParityAll["calls"]);
  return (
    <Section title="At a glance" zone="primary" strip columns={5}>
      <Kpi
        title="Loaders and snapshots"
        value={`${num(loaderSummary["ok"])} / ${num(loaderSummary["total"])}`}
        detail={`${
          num(loaderSummary["failing"]) === 0
            ? "on schedule, no errors"
            : `${num(loaderSummary["failing"])} stale or failing`
        } · ${PERIOD.loaders}`}
        signals={["pipeline.loader_refresh"]}
        source={["loaders", "loader_summary"]}
        span={1}
      >
        <ShowLink target="loader-refresh">Show loader refresh</ShowLink>
      </Kpi>
      <Kpi
        title="Max fact lag"
        value={missingFacts ? "no facts" : fmtSeconds(maxLag)}
        detail={`${
          missingFacts
            ? `${missingFacts} source(s) with SigNoz rows but no fact rows`
            : "SigNoz latest row minus fact latest row"
        } · ${PERIOD.freshness}`}
        signals={["pipeline.freshness"]}
        source={["freshness", "freshness_summary"]}
        span={1}
      />
      <CoverageKpi data={data} />
      <Kpi
        title="Sanitization"
        value={`${fmtCount(num(sanitizationAll["violations"]))} violations`}
        detail={`flagged stored rows · ${PERIOD.sanitization}`}
        signals={["pipeline.sanitization"]}
        source="sanitization"
        span={1}
      >
        <ShowLink target="sanitization">Show sanitization</ShowLink>
      </Kpi>
      <Kpi
        title="Host parity"
        value={fmtPct(maybe(hostParityAll["fill_rate"]))}
        detail={`${fmtCount(num(hostParityAll["with_host"]))} / ${fmtCount(hostCalls)} calls · ${fmtCount(num(hostParityAll["distinct_hosts"]))} hosts`}
        n={hostCalls}
        signals={["pipeline.host_parity"]}
        source="host_parity"
        span={1}
      >
        <ShowLink target="host-parity">Show host parity</ShowLink>
      </Kpi>
    </Section>
  );
}

function ExceptionTable(props: {
  summary: string;
  columns: Column[];
  exceptions: Row[];
  all: Row[];
  empty: string;
}) {
  const { summary, columns, exceptions, all, empty } = props;
  if (all.length === 0) return <p className="empty">{empty}</p>;
  return (
    <>
      <p className="exception-summary">{summary}</p>
      {exceptions.length > 0 && (
        <DataTable columns={columns} rows={exceptions} />
      )}
      <details className="table-view">
        <summary>Show all {all.length}</summary>
        <DataTable columns={columns} rows={all} />
      </details>
    </>
  );
}

function LoaderError({ row }: { row: Row }) {
  const summary = String(row["error_summary"] ?? row["status_label"] ?? "—");
  if (num(row["refresh_error"]) !== 1) return summary;
  const code = num(row["error_code"]);
  return (
    <details className="loader-error">
      <summary>{summary}</summary>
      <dl>
        {code > 0 && (
          <>
            <dt>ClickHouse code</dt>
            <dd>{code}</dd>
          </>
        )}
        {row["memory_limit"] && (
          <>
            <dt>Memory limit</dt>
            <dd>{row["memory_limit"]}</dd>
          </>
        )}
        {row["memory_request"] && (
          <>
            <dt>Allocation requested</dt>
            <dd>{row["memory_request"]}</dd>
          </>
        )}
        <dt>Last attempt (UTC)</dt>
        <dd>{row["last_attempt"]}</dd>
        <dt>Next attempt (UTC)</dt>
        <dd>{row["next_attempt"]}</dd>
      </dl>
    </details>
  );
}

const LOADER_COLUMNS: Column[] = [
  { key: "view", label: "View" },
  {
    key: "status_label",
    label: "Health",
    render: (row) => String(row["status_label"] ?? row["status"] ?? "—"),
  },
  { key: "status", label: "Schedule" },
  {
    key: "error_summary",
    label: "Error",
    render: (row) => <LoaderError row={row} />,
  },
  { key: "last_success", label: "Last success (UTC)" },
  {
    key: "age_seconds",
    label: "Age",
    numeric: true,
    render: (row) => fmtSeconds(num(row["age_seconds"])),
  },
  {
    key: "written_rows",
    label: "Rows written",
    numeric: true,
    render: (row) => fmtCount(num(row["written_rows"])),
  },
];

const FRESHNESS_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "source",
    label: "Source",
    render: (row) => sentenceCase(String(row["source"] ?? "")),
  },
  {
    key: "source_latest",
    label: "SigNoz latest",
    render: (row) => String(row["source_latest"]).slice(0, 19),
  },
  {
    key: "lag_seconds",
    label: "Fact lag",
    numeric: true,
    render: (row) =>
      num(row["facts_missing"]) === 1
        ? "no facts"
        : fmtSeconds(num(row["lag_seconds"])),
  },
  {
    key: "source_age_seconds",
    label: "Last activity",
    numeric: true,
    render: (row) => `${fmtSeconds(num(row["source_age_seconds"]))} ago`,
  },
];

const SPOOL_COLUMNS: Column[] = [
  { key: "host", label: "Host" },
  {
    key: "state",
    label: "State",
    render: (row) => sentenceCase(String(row["state"] ?? "")),
  },
  {
    key: "pending",
    label: "Pending",
    numeric: true,
    render: (row) => dash(row["pending"], fmtCount),
  },
  {
    key: "rejected",
    label: "Rejected",
    numeric: true,
    render: (row) => dash(row["rejected"], fmtCount),
  },
  {
    key: "oldest_pending_seconds",
    label: "Oldest pending",
    numeric: true,
    render: (row) => dash(row["oldest_pending_seconds"], fmtSeconds),
  },
  {
    key: "hooks_received",
    label: "Hooks received / sent (24h)",
    numeric: true,
    render: (row) => delivery(row["hooks_received"], row["hooks_sent"]),
  },
  {
    key: "delivery_gap",
    label: "Delivery",
    render: (row) =>
      num(row["delivery_gap"]) === 1 ? "Records lost after send" : "OK",
  },
  {
    key: "last_error_class",
    label: "Last error",
    render: (row) => sentenceCase(String(row["last_error_class"] ?? "")),
  },
  { key: "cli_version", label: "CLI version" },
  {
    key: "age_seconds",
    label: "Reported",
    numeric: true,
    render: (row) => `${fmtSeconds(num(row["age_seconds"]))} ago`,
  },
];

const JEV_JUDGMENT_COLUMNS: Column[] = [
  {
    key: "judgment",
    label: "Judgment",
    render: (row) => jevJudgmentLabel(row["judgment"]),
  },
  {
    key: "primitive",
    label: "Primitive",
    render: (row) => jevPrimitiveLabel(row["primitive"]),
  },
  {
    key: "cases",
    label: "Cases",
    numeric: true,
    render: (row) => fmtCount(num(row["cases"])),
  },
  {
    key: "attempts",
    label: "Attempts",
    numeric: true,
    render: (row) => fmtCount(num(row["attempts"])),
  },
  {
    key: "triggered_or_populated",
    label: "Triggered / populated",
    numeric: true,
    render: (row) => fmtCount(num(row["triggered_or_populated"])),
  },
  {
    key: "trigger_rate",
    label: "Trigger rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["trigger_rate"])} n={num(row["cases"])} />
    ),
  },
  {
    key: "avg_confidence_or_score",
    label: "Avg confidence / score",
    numeric: true,
    render: (row) => fmtDecimal(maybe(row["avg_confidence_or_score"])),
  },
  {
    key: "v2_cases",
    label: "v2 cases",
    numeric: true,
    render: (row) => fmtCount(num(row["v2_cases"])),
  },
  {
    key: "failed_cases",
    label: "Failed",
    numeric: true,
    render: (row) => fmtCount(num(row["failed_cases"])),
  },
];

const JEV_FAILURE_COLUMNS: Column[] = [
  {
    key: "reason",
    label: "Reason",
    render: (row) => sentenceCase(String(row["reason"] ?? "")),
  },
  {
    key: "status",
    label: "Status",
    render: (row) => sentenceCase(String(row["status"] ?? "")),
  },
  {
    key: "failures",
    label: "Failures",
    numeric: true,
    render: (row) => fmtCount(num(row["failures"])),
  },
  {
    key: "attempts",
    label: "Attempts",
    numeric: true,
    render: (row) => fmtCount(num(row["attempts"])),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const SIDECAR_JUDGE_COLUMNS: Column[] = [
  {
    key: "judge_kind",
    label: "Judge kind",
    render: (row) => sentenceCase(String(row["judge_kind"] ?? "")),
  },
  {
    key: "calls",
    label: "Calls",
    numeric: true,
    render: (row) => fmtCount(num(row["calls"])),
  },
  {
    key: "fired",
    label: "Fired",
    numeric: true,
    render: (row) => fmtCount(num(row["fired"])),
  },
  {
    key: "fire_rate",
    label: "Fire rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["fire_rate"])} n={num(row["calls"])} />
    ),
  },
  {
    key: "total_seconds",
    label: "Total time",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["total_seconds"])),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
];

const PROBE_RUN_COLUMNS: Column[] = [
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
    key: "last_run_at",
    label: "Last run (UTC)",
    render: (row) => shortTime(row["last_run_at"]),
  },
];

const HOST_PARITY_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) =>
      row["harness"] ? <HarnessName value={row["harness"]} /> : "All harnesses",
  },
  {
    key: "calls",
    label: "Tool calls",
    numeric: true,
    render: (row) => fmtCount(num(row["calls"])),
  },
  {
    key: "with_host",
    label: "With host",
    numeric: true,
    render: (row) => fmtCount(num(row["with_host"])),
  },
  {
    key: "fill_rate",
    label: "Fill rate",
    numeric: true,
    render: (row) => fmtPct(maybe(row["fill_rate"])),
  },
  {
    key: "distinct_hosts",
    label: "Distinct hosts",
    numeric: true,
    render: (row) => fmtCount(num(row["distinct_hosts"])),
  },
];

const HOOK_OTEL_PARITY_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) =>
      row["harness"] ? <HarnessName value={row["harness"]} /> : "All harnesses",
  },
  {
    key: "hook_sessions",
    label: "Hook sessions",
    numeric: true,
    render: (row) => fmtCount(num(row["hook_sessions"])),
  },
  {
    key: "otel_sessions",
    label: "OTel sessions",
    numeric: true,
    render: (row) => fmtCount(num(row["otel_sessions"])),
  },
  {
    key: "matched_sessions",
    label: "Matched",
    numeric: true,
    render: (row) => fmtCount(num(row["matched_sessions"])),
  },
  {
    key: "parity_rate",
    label: "Parity",
    numeric: true,
    render: (row) => fmtPct(maybe(row["parity_rate"])),
  },
];

const OUTPUT_LENGTH_PARITY_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) =>
      row["harness"] ? <HarnessName value={row["harness"]} /> : "All harnesses",
  },
  {
    key: "calls",
    label: "Calls",
    numeric: true,
    render: (row) => fmtCount(num(row["calls"])),
  },
  {
    key: "null_rate",
    label: "Null %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["null_rate"])),
  },
  {
    key: "truncated_calls",
    label: "Truncated",
    numeric: true,
    render: (row) => fmtCount(num(row["truncated_calls"])),
  },
  {
    key: "truncation_rate",
    label: "Truncated %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["truncation_rate"])),
  },
];

const loaderSummaryText = (summary: Row) => {
  const failing = num(summary["failing"]);
  return `${num(summary["ok"])} on schedule${failing > 0 ? `, ${failing} stale or failing` : ""}`;
};

const freshnessSummaryText = (summary: Row) => {
  const sources = num(summary["sources"]);
  const missing = num(summary["missing_facts"]);
  return `${sources} sources, ${missing === 0 ? "all with facts" : `${sources - missing} with facts`}`;
};

const spoolSummaryText = (summary: Row) => {
  const unknown = num(summary["unknown"]);
  return `${num(summary["reporting"])} hosts reporting${unknown > 0 ? `, ${unknown} unknown` : ""}`;
};

function LoaderRefreshPanel({ data }: { data: Data }) {
  return (
    <Panel
      id="loader-refresh"
      title="Loader and snapshot refresh"
      subtitle="Refreshable materialized views in the introspection database"
      signals={["pipeline.loader_refresh"]}
      source={["loaders", "loader_summary"]}
    >
      <ExceptionTable
        summary={loaderSummaryText(data["loader_summary"]?.[0] ?? {})}
        columns={LOADER_COLUMNS}
        exceptions={data["loader_exceptions"] ?? []}
        all={data["loaders"] ?? []}
        empty="No loader reported."
      />
    </Panel>
  );
}

function SpoolPanel({ data }: { data: Data }) {
  return (
    <Panel
      id="spool-status"
      title="Hook spool by host"
      subtitle="Latest spool status per machine; a host silent for over 5 minutes is unknown. Received vs sent compares records SigNoz holds with the host's sent counter over 24h"
      signals={["pipeline.loader_refresh"]}
      source="spool_status"
    >
      <ExceptionTable
        summary={spoolSummaryText(data["spool_summary"]?.[0] ?? {})}
        columns={SPOOL_COLUMNS}
        exceptions={data["spool_exceptions"] ?? []}
        all={data["spool_status"] ?? []}
        empty="No host reported a spool status."
      />
    </Panel>
  );
}

function HarnessFreshnessPanel({ data }: { data: Data }) {
  return (
    <Panel
      title="Freshness by harness"
      subtitle="Latest row in the last day: SigNoz versus facts"
      signals={["pipeline.freshness"]}
      source={["freshness", "freshness_summary"]}
      span={12}
    >
      <ExceptionTable
        summary={freshnessSummaryText(data["freshness_summary"]?.[0] ?? {})}
        columns={FRESHNESS_COLUMNS}
        exceptions={data["freshness_exceptions"] ?? []}
        all={data["freshness"] ?? []}
        empty="No harness produced rows in the last day."
      />
    </Panel>
  );
}

function FreshnessBand({ data }: { data: Data }) {
  return (
    <Section title="Is the loader fresh?" zone="detail">
      <LoaderRefreshPanel data={data} />
      <SpoolPanel data={data} />
      <HarnessFreshnessPanel data={data} />
    </Section>
  );
}

function JevBand({ data }: { data: Data }) {
  const jev = data["jev_decisions"]?.[0] ?? {};
  const calls = num(jev["calls"]);
  return (
    <>
      <Section title="Jev decisions" zone="detail" strip columns={5}>
        <Kpi
          title="Decisions"
          value={fmtCount(calls)}
          detail={`${fmtCount(num(jev["labelled"]))} labelled · ${fmtCount(num(jev["failed"]))} failed`}
          signals={["pipeline.jev_decisions"]}
          source="jev_decisions"
          span={1}
        />
        <Kpi
          title="Attempts & retries"
          value={fmtCount(num(jev["attempts"]))}
          detail={`${fmtPct(maybe(jev["retry_rate"]))} retry rate · ${fmtCount(num(jev["retries"]))} retried`}
          n={calls}
          signals={["pipeline.jev_decisions"]}
          source="jev_decisions"
          span={1}
        />
        <Kpi
          title="Labelling spend"
          value={fmtUsd(maybe(jev["cost_usd"]))}
          detail={`${fmtCount(num(jev["question_versions"]))} question versions`}
          signals={["pipeline.jev_decisions"]}
          source="jev_decisions"
          span={1}
        />
        <Kpi
          title="Latency (P50 / P95)"
          value={fmtLatencyMs(maybe(jev["p50_latency_ms"]))}
          detail={`P95 ${fmtLatencyMs(maybe(jev["p95_latency_ms"]))} · ${fmtCount(num(jev["timed"]))} timed`}
          signals={["pipeline.jev_decisions"]}
          source="jev_decisions"
          span={1}
        />
        <Kpi
          title="v2 vs v1 rows"
          value={`${fmtCount(num(jev["v2_rows"]))} v2`}
          detail={`${fmtCount(num(jev["v1_rows"]))} v1 rows`}
          signals={["pipeline.jev_decisions"]}
          source="jev_decisions"
          span={1}
        />
      </Section>
      <Section title="Jev judgments and failures" zone="detail">
        <Panel
          id="jev-judgments"
          title="Per-judgment breakdown"
          subtitle="All 11 Jev prompt judgments across choice, binary (noul), and 0–2 score primitives"
          signals={["pipeline.jev_decisions"]}
          source="jev_judgments"
          span={12}
        >
          <DataTable
            columns={JEV_JUDGMENT_COLUMNS}
            rows={data["jev_judgments"] ?? []}
            empty="No Jev judgment evaluations in the selected range."
          />
        </Panel>
        <Panel
          id="jev-failures"
          title="Jev failure reasons"
          subtitle="Non-labelled or errored Jev decisions grouped by failure reason and status"
          signals={["pipeline.jev_decisions"]}
          source="jev_failures"
          span={12}
        >
          <DataTable
            columns={JEV_FAILURE_COLUMNS}
            rows={data["jev_failures"] ?? []}
            empty="No Jev classification failures in the selected range."
          />
        </Panel>
      </Section>
    </>
  );
}

function JudgesProbesHostBand({ data }: { data: Data }) {
  return (
    <Section title="Sidecar judges, probes, and telemetry parity" zone="detail">
      <Panel
        title="Sidecar LLM judges"
        subtitle="Call volume, non-noop fire rate, runtime, and spend by judge kind"
        signals={["pipeline.sidecar_judges"]}
        source="sidecar_judges"
        span={6}
      >
        <DataTable
          columns={SIDECAR_JUDGE_COLUMNS}
          rows={data["sidecar_judges"] ?? []}
          empty="No sidecar judge calls in the selected range."
        />
      </Panel>
      <Panel
        title="Canary probes"
        subtitle="Synthetic probe runs, pass rate, and average score by harness and model"
        signals={["models.probes"]}
        source="probe_runs"
        span={6}
      >
        <DataTable
          columns={PROBE_RUN_COLUMNS}
          rows={data["probe_runs"] ?? []}
          empty="No probe runs in the selected range."
        />
      </Panel>
      <Panel
        id="host-parity"
        title="Host attribution parity"
        subtitle="Tool calls with host attribution and distinct hosts per harness"
        signals={["pipeline.host_parity"]}
        source="host_parity"
        span={4}
      >
        <DataTable
          columns={HOST_PARITY_COLUMNS}
          rows={data["host_parity"] ?? []}
          empty="No host parity rows in the selected range."
        />
      </Panel>
      <Panel
        id="hook-otel-parity"
        title="Hook vs. OTel session parity"
        subtitle="Distinct sessions observed in activity hooks versus OTel task diagnostics"
        signals={["pipeline.parity"]}
        source="hook_otel_parity"
        span={4}
      >
        <DataTable
          columns={HOOK_OTEL_PARITY_COLUMNS}
          rows={data["hook_otel_parity"] ?? []}
          empty="No hook or OTel session rows in the selected range."
        />
      </Panel>
      <Panel
        id="output-length-parity"
        title="Tool output length parity"
        subtitle="Share of tool calls missing output length or hitting the 2086-byte truncation cap"
        signals={["pipeline.parity"]}
        source="output_length_parity"
        span={4}
      >
        <DataTable
          columns={OUTPUT_LENGTH_PARITY_COLUMNS}
          rows={data["output_length_parity"] ?? []}
          empty="No tool call output-length rows in the selected range."
        />
      </Panel>
    </Section>
  );
}

function DailyPanel({ data }: { data: Data }) {
  const selected = useSelectedHarnesses();
  const dailyRows = data["daily_rows"] ?? [];
  const daily = dailyByHarness(dailyRows);
  const dailySeries = dailySeriesOf(selected, dailyRows);
  return (
    <Panel
      title="Fact rows per day"
      subtitle="Curated spans, logs, and activity-hook events loaded per harness (UTC days) · rows per day"
      signals={["pipeline.freshness"]}
      source="daily_rows"
      span={8}
    >
      <DailyChart
        rows={[...daily.values()]}
        series={dailySeries}
        seriesKind="volume"
        format={(value) => fmtCount(value)}
      />
      <TableView
        columns={[
          { key: "day", label: "Day" },
          ...dailySeries.map((entry) => ({
            key: entry.key,
            label: entry.label,
            numeric: true,
          })),
        ]}
        rows={[...daily.values()]}
      />
    </Panel>
  );
}

function ChecksPanels({ data }: { data: Data }) {
  const windowLabel = String(
    data["parity_summary"]?.[0]?.["window_label"] ?? "",
  );
  return (
    <>
      <Panel
        id="source-parity"
        title="Source parity"
        subtitle={`Usage events versus a direct SigNoz recount${windowLabel ? ` · ${windowLabel}` : ""}`}
        signals={["pipeline.parity"]}
        source={["parity", "parity_summary"]}
      >
        <DataTable
          columns={[
            {
              key: "harness",
              label: "Harness",
              render: (row) => <HarnessName value={row["harness"]} />,
            },
            { key: "raw_operations", label: "Raw ops", numeric: true },
            { key: "fact_operations", label: "Fact ops", numeric: true },
            {
              key: "raw_input",
              label: "Raw input",
              numeric: true,
              render: (row) => fmtCount(num(row["raw_input"])),
            },
            {
              key: "fact_input",
              label: "Fact input",
              numeric: true,
              render: (row) => fmtCount(num(row["fact_input"])),
            },
            {
              key: "raw_cached",
              label: "Raw cached",
              numeric: true,
              render: (row) => fmtCount(num(row["raw_cached"])),
            },
            {
              key: "fact_cached",
              label: "Fact cached",
              numeric: true,
              render: (row) => fmtCount(num(row["fact_cached"])),
            },
            {
              key: "raw_output",
              label: "Raw output",
              numeric: true,
              render: (row) => fmtCount(num(row["raw_output"])),
            },
            {
              key: "fact_output",
              label: "Fact output",
              numeric: true,
              render: (row) => fmtCount(num(row["fact_output"])),
            },
            {
              key: "ok",
              label: "Match",
              render: (row) => (
                <StateChip
                  state={num(row["ok"]) === 1 ? "healthy" : "possible break"}
                />
              ),
            },
          ]}
          rows={data["parity"] ?? []}
        />
      </Panel>
      <Panel
        title="All = Σ harnesses"
        subtitle="Direct All aggregate versus the sum of per-harness aggregates (covers all enabled harnesses; ignores the harness filter)"
        signals={["pipeline.recombination"]}
        source="recombination"
      >
        <DataTable
          columns={[
            {
              key: "check",
              label: "Fact",
              render: (row) => recombinationCheckLabel(row["check"]),
            },
            {
              key: "measure",
              label: "Measure",
              render: (row) => sentenceCase(String(row["measure"] ?? "")),
            },
            { key: "all", label: "All", numeric: true },
            { key: "sum_of_harnesses", label: "Σ harnesses", numeric: true },
            {
              key: "ok",
              label: "Match",
              render: (row) => (
                <StateChip state={row["ok"] ? "healthy" : "possible break"} />
              ),
            },
          ]}
          rows={data["recombination"] ?? []}
        />
      </Panel>
      <Panel
        id="sanitization"
        title="Sanitization"
        subtitle="Stored rows holding raw text, identity keys, or home paths · all time"
        signals={["pipeline.sanitization"]}
        source="sanitization"
        span={12}
      >
        <DataTable
          columns={[
            {
              key: "source",
              label: "Table",
              render: (row) => sanitizationSourceLabel(row["source"]),
            },
            { key: "rows", label: "Rows", numeric: true },
            { key: "forbidden_keys", label: "Dropped keys", numeric: true },
            { key: "long_status", label: "Text > 160", numeric: true },
            { key: "home_paths", label: "Home paths", numeric: true },
          ]}
          rows={(data["sanitization"] ?? []).filter(
            (row) => row["source"] !== "",
          )}
        />
      </Panel>
    </>
  );
}

function SignalView({ view }: { view: string }) {
  const { registry } = useView();
  const title =
    registry.signals.find((entry) => entry.view === view)?.view_title ?? view;
  return isViewId(view) ? <ViewLink view={view}>{title}</ViewLink> : title;
}

function RegistryLists({ data }: { data: Data }) {
  return (
    <details className="disclosure-band">
      <summary>
        Registry lists: stray and unrouted rows, excluded signals, signals
        hidden on this machine
      </summary>
      <div className="grid">
        <Panel
          title="Stray and unrouted rows"
          subtitle="Registered strays, then rows no route claims (not used by any signal)"
          signals={["pipeline.coverage"]}
          source="unrouted"
          span={12}
        >
          <DataTable
            columns={[
              {
                key: "harness",
                label: "Harness",
                render: (row) => <HarnessName value={row["harness"]} />,
              },
              {
                key: "source",
                label: "Source",
                render: (row) => sentenceCase(String(row["source"] ?? "")),
              },
              { key: "reason", label: "Explanation" },
            ]}
            rows={data["strays"] ?? []}
            label="Stray and unrouted rows: registered strays"
          />
          <DataTable
            columns={[
              {
                key: "harness",
                label: "Harness",
                render: (row) =>
                  row["harness"] ? (
                    <HarnessName value={row["harness"]} />
                  ) : (
                    "Unresolved hook"
                  ),
              },
              {
                key: "source",
                label: "Source",
                render: (row) => sentenceCase(String(row["source"] ?? "")),
              },
              {
                key: "name",
                label: "Span or event",
                render: (row) => String(row["name"]) || "(no event name)",
              },
              { key: "n", label: "Rows", numeric: true },
            ]}
            rows={data["unrouted"] ?? []}
            total={num(data["unrouted_summary"]?.[0]?.["names"])}
            empty="Every row is claimed by a route or a registered stray."
          />
        </Panel>
        <Panel
          title="Excluded signals"
          subtitle="Signals left off the dashboard because no harness produces them, natively or through an activity hook"
          signals={["pipeline.coverage"]}
          span={12}
        >
          <DataTable
            columns={[
              { key: "title", label: "Signal" },
              {
                key: "view",
                label: "View",
                render: (row) => <SignalView view={String(row["view"])} />,
              },
              { key: "missing", label: "Missing for" },
              { key: "reason", label: "Reason" },
            ]}
            rows={data["exclusions"] ?? []}
            empty="No signal is excluded: some harness produces every signal."
          />
        </Panel>
        <Panel
          title="Signals hidden on this machine"
          subtitle="An enabled harness does not emit them, so their panels are not shown here; a machine without that harness shows them"
          signals={["pipeline.coverage"]}
          span={12}
        >
          <DataTable
            columns={[
              { key: "title", label: "Signal" },
              {
                key: "view",
                label: "View",
                render: (row) => <SignalView view={String(row["view"])} />,
              },
              { key: "missing", label: "Not emitted by" },
              { key: "note", label: "Why" },
            ]}
            rows={data["hidden"] ?? []}
            empty="No signal is hidden: every enabled harness reaches every signal."
          />
        </Panel>
      </div>
    </details>
  );
}

export function Pipeline({ data }: { data: Data }) {
  return (
    <>
      <GlanceBand data={data} />
      <FreshnessBand data={data} />
      <JevBand data={data} />
      <JudgesProbesHostBand data={data} />
      <Section title="Is it complete and correct?" zone="detail">
        <DailyPanel data={data} />
        <CoverageSummary
          data={data}
          span={4}
          linked
          signals={["pipeline.coverage"]}
        />
        <ChecksPanels data={data} />
      </Section>
      <RegistryLists data={data} />
    </>
  );
}

export default Pipeline;
