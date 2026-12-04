import { DailyChart, DataTable, TableView, type Column } from "../charts";
import { VIEW_IDS, type Harness, type Row, type ViewId } from "../contracts";
import {
  HarnessName,
  Kpi,
  Panel,
  Section,
  ShowLink,
  useView,
  useSelectedHarnesses,
  ViewLink,
} from "../components";
import { presetFor } from "../app-state";

import { OTHER_TOKEN } from "../tokens";
import {
  fmtCount,
  fmtSeconds,
  HARNESS_COLOR,
  HARNESS_LABEL,
  maybe,
  num,
} from "../format";
import { CoverageSummary, StateChip } from "./PipelineCoverage";

const UNRESOLVED_KEY = "unresolved";
const UNRESOLVED_LABEL = "unresolved (Codex hook)";

export function dailyByHarness(rows: Row[]) {
  const daily = new Map<string, Row>();
  for (const row of rows) {
    const day = String(row["day"]);
    const entry = daily.get(day) ?? { day };
    entry[row["harness"] === "" ? UNRESOLVED_KEY : String(row["harness"])] =
      row["n"];
    daily.set(day, entry);
  }
  return daily;
}

function dailySeriesOf(selected: readonly Harness[], dailyRows: Row[]) {
  const series = selected.map((harness) => ({
    key: harness as string,
    label: HARNESS_LABEL[harness] as string,
    color: HARNESS_COLOR[harness] as string,
  }));
  if (dailyRows.some((row) => row["harness"] === ""))
    series.push({
      key: UNRESOLVED_KEY,
      label: UNRESOLVED_LABEL,
      color: OTHER_TOKEN,
    });
  return series;
}

type Data = Record<string, Row[]>;

const PERIOD = {
  loaders: "current",
  freshness: "last day",
  parity: "up to 7 days",
  sanitization: "all time",
} as const;

function CoverageKpi({ data }: { data: Data }) {
  const { filters } = useView();
  const summary = data["coverage_summary"]?.[0] ?? {};
  const unrouted = data["unrouted_summary"]?.[0] ?? {};
  const unroutedText = `${fmtCount(num(unrouted["rows"]))} unrouted rows, not used by any signal`;
  return (
    <Kpi
      title="Coverage"
      value={`${num(summary["unexplained"])} unexplained`}
      detail={`${num(summary["cells"])} signal × harness cells · ${unroutedText} · ${presetFor(filters).toLowerCase()}`}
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
  const paritySummary = summaryOf("parity_summary");
  const sanitizationAll =
    (data["sanitization"] ?? []).find((row) => row["source"] === "") ?? {};
  const missingFacts = num(freshnessSummary["missing_facts"]);
  const maxLag =
    freshnessSummary["max_lag_seconds"] == null
      ? null
      : num(freshnessSummary["max_lag_seconds"]);
  const compared = num(paritySummary["harnesses"]);
  return (
    <Section title="At a glance" columns={5}>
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
        title="Source parity"
        value={
          compared === 0
            ? "—"
            : `${num(paritySummary["matching"])} / ${compared}`
        }
        detail={`${
          compared === 0
            ? "no harness with usage rows to compare against the raw source"
            : "harnesses match the raw source"
        } · ${PERIOD.parity}`}
        signals={["pipeline.parity"]}
        source={["parity", "parity_summary"]}
        span={1}
      >
        <ShowLink target="source-parity">Show source parity</ShowLink>
      </Kpi>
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
  if (num(row["refresh_error"]) !== 1)
    return num(row["stale"]) === 1 ? "Overdue" : "—";

  const code = num(row["error_code"]);
  return (
    <details className="loader-error">
      <summary>
        {code === 241 ? "Memory limit exceeded" : "Refresh failed"}
      </summary>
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
  { key: "status", label: "Status" },
  {
    key: "refresh_error",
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
  { key: "written_rows", label: "Rows written", numeric: true },
];

const FRESHNESS_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "source", label: "Source" },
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

const loaderSummaryText = (summary: Row) => {
  const failing = num(summary["failing"]);
  return `${num(summary["ok"])} on schedule${failing > 0 ? `, ${failing} stale or failing` : ""}`;
};

const freshnessSummaryText = (summary: Row) => {
  const sources = num(summary["sources"]);
  const missing = num(summary["missing_facts"]);
  return `${sources} sources, ${missing === 0 ? "all with facts" : `${sources - missing} with facts`}`;
};

const dash = (value: unknown, render: (n: number) => string) =>
  value == null ? "—" : render(num(value));

const delivery = (received: unknown, sent: unknown) =>
  received == null || sent == null
    ? "—"
    : `${fmtCount(num(received))} / ${fmtCount(num(sent))}`;

const SPOOL_COLUMNS: Column[] = [
  { key: "host", label: "Host" },
  { key: "state", label: "State" },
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
      num(row["delivery_gap"]) === 1 ? "records lost after send" : "ok",
  },
  {
    key: "last_error_class",
    label: "Last error",
    render: (row) => String(row["last_error_class"] ?? "") || "—",
  },
  { key: "cli_version", label: "CLI version" },
  {
    key: "age_seconds",
    label: "Reported",
    numeric: true,
    render: (row) => `${fmtSeconds(num(row["age_seconds"]))} ago`,
  },
];

const spoolSummaryText = (summary: Row) => {
  const unknown = num(summary["unknown"]);
  return `${num(summary["reporting"])} hosts reporting${unknown > 0 ? `, ${unknown} unknown` : ""}`;
};

function SpoolPanel({ data }: { data: Data }) {
  return (
    <Panel
      id="spool-status"
      title="Hook spool by host"
      subtitle="Latest spool status per machine; a host silent for over 5 minutes is unknown, never a backlog of 0. Received vs sent compares records SigNoz holds with the host's own sent counter over 24h, ignoring the last 5 minutes; fewer received than sent means the collector accepted batches it lost"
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

function FreshnessBand({ data }: { data: Data }) {
  return (
    <Section title="Is the loader fresh?">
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
      <SpoolPanel data={data} />
      <Panel
        title="Freshness by harness"
        subtitle="Latest row in the last day: SigNoz versus facts"
        signals={["pipeline.freshness"]}
        source={["freshness", "freshness_summary"]}
      >
        <ExceptionTable
          summary={freshnessSummaryText(data["freshness_summary"]?.[0] ?? {})}
          columns={FRESHNESS_COLUMNS}
          exceptions={data["freshness_exceptions"] ?? []}
          all={data["freshness"] ?? []}
          empty="No harness produced rows in the last day."
        />
      </Panel>
    </Section>
  );
}

function DailyPanel({ data }: { data: Data; signals: string[] }) {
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
        kind="stack"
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

function checksPanels(data: Data) {
  const window = String(data["parity_summary"]?.[0]?.["window_label"] ?? "");
  return (
    <>
      <Panel
        id="source-parity"
        title="Source parity"
        subtitle={`usage_events versus a direct SigNoz recount · ${window}`}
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
            { key: "check", label: "Fact" },
            { key: "measure", label: "Measure" },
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
    </>
  );
}

function sanitizationPanel(data: Data) {
  return (
    <Panel
      id="sanitization"
      title="Sanitization"
      subtitle="Stored rows holding raw text, identity keys, or home paths · all time"
      signals={["pipeline.sanitization"]}
      source="sanitization"
    >
      <DataTable
        columns={[
          { key: "source", label: "Table" },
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
  );
}

const fmtLatencyMs = (value: number | null): string => {
  if (value === null) return "—";
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
};

const PROMPT_LABEL_FAILURE_COLUMNS: Column[] = [
  { key: "reason", label: "Reason" },
  {
    key: "failures",
    label: "Failed calls",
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
    render: (row) => String(row["last_seen"] ?? "").slice(0, 16) || "—",
  },
];

function promptLabelsSummary(usage: Row): string {
  const calls = fmtCount(num(usage["calls"]));
  const labelled = fmtCount(num(usage["labelled"]));
  const failed = fmtCount(num(usage["failed"]));
  const cost = `$${num(usage["cost_usd"]).toFixed(4)}`;
  const p50 = fmtLatencyMs(maybe(usage["p50_latency_ms"]));
  const p95 = fmtLatencyMs(maybe(usage["p95_latency_ms"]));
  return `${calls} calls (${labelled} labelled, ${failed} failed) · ${cost} · P50 ${p50} · P95 ${p95}`;
}

function PromptLabelsPanel({ data }: { data: Data }) {
  const usage = data["prompt_labels_usage"]?.[0] ?? {};
  return (
    <Panel
      id="prompt-labels"
      title="Prompt labelling (Jev usage)"
      subtitle="Labelling volume, cost, latency, and failures by reason code (ignores the harness filter)"
      signals={["labels.jev_usage"]}
      source={["prompt_labels_usage", "prompt_labels_failures"]}
    >
      <p className="exception-summary">{promptLabelsSummary(usage)}</p>
      <DataTable
        columns={PROMPT_LABEL_FAILURE_COLUMNS}
        rows={data["prompt_labels_failures"] ?? []}
        empty="No prompt-labelling failures in the selected range."
      />
    </Panel>
  );
}

function SignalView({ view }: { view: string }) {
  const { registry } = useView();
  const known = (VIEW_IDS as readonly string[]).includes(view);
  const title =
    registry.signals.find((entry) => entry.view === view)?.view_title ?? view;
  return known ? <ViewLink view={view as ViewId}>{title}</ViewLink> : title;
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
              { key: "source", label: "Source" },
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
                  row["harness"] === "" ? (
                    UNRESOLVED_LABEL
                  ) : (
                    <HarnessName value={row["harness"]} />
                  ),
              },
              { key: "source", label: "Source" },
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

export default function Pipeline({ data }: { data: Data }) {
  return (
    <>
      <GlanceBand data={data} />
      <FreshnessBand data={data} />
      <Section title="Is it complete and correct?">
        <DailyPanel data={data} signals={["pipeline.freshness"]} />
        <CoverageSummary
          data={data}
          span={4}
          linked
          signals={["pipeline.coverage"]}
        />
        {checksPanels(data)}
        {sanitizationPanel(data)}
        <PromptLabelsPanel data={data} />
      </Section>
      <RegistryLists data={data} />
    </>
  );
}
