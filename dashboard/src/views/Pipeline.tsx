import type { ReactNode } from "react";
import {
  DataTable,
  TrackedBarList,
  type Column,
  type TrackedBarRow,
} from "../charts";
import { isViewId, type Harness, type Row } from "../contracts";
import {
  HarnessName,
  InfoPopover,
  KeyStrip,
  Panel,
  RateValue,
  Section,
  useSelectedHarnesses,
  useView,
  ViewLink,
} from "../components";
import {
  allRow,
  CHART_SERIES,
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtSeconds,
  fmtUsd,
  HARNESS_LABEL,
  jevJudgmentLabel,
  jevPrimitiveLabel,
  maybe,
  num,
  orDash,
  plural,
  recombinationCheckLabel,
  sanitizationSourceLabel,
  sentenceCase,
  shortTime,
} from "../format";
import { StateChip } from "./PipelineCoverage";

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

const fmtLatencyMs = (value: number | null): string => {
  if (value === null) return "—";
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
};

const fmtLag = (seconds: number): string => {
  if (seconds <= 0) return "0 s";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 7200) return `${(seconds / 60).toFixed(1)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
};

const dash = (value: unknown, render: (n: number) => string) =>
  value == null ? "—" : render(num(value));

const delivery = (received: unknown, sent: unknown) =>
  received == null || sent == null
    ? "—"
    : `${fmtCount(num(received))} / ${fmtCount(num(sent))}`;

const UNEXPLAINED_STATES = new Set([
  "stray (unexplained)",
  "possible break",
  "not in use, rows present",
]);

const CORRECTION_SCOPED_JUDGMENTS = new Set([
  "correction_kind",
  "rework_severity",
]);

const FACT_LAG_WARN_SECONDS = 3600;
const FACT_LAG_CRITICAL_SECONDS = 21_600;
const HOST_PARITY_GOOD_PCT = 95;
const HOST_PARITY_WARN_PCT = 50;

type LagSeverity = "missing" | "critical" | "warning" | "healthy";

function resolveLagSeverity(entry: {
  missing: number;
  maxLag: number;
  worstStatus?: LagSeverity | undefined;
}): LagSeverity {
  if (entry.worstStatus) return entry.worstStatus;
  if (entry.missing > 0) return "missing";
  if (entry.maxLag > FACT_LAG_CRITICAL_SECONDS) return "critical";
  if (entry.maxLag > FACT_LAG_WARN_SECONDS) return "warning";
  return "healthy";
}

function hostParityBarColor(
  rate: number | null,
  serverStatus?: unknown,
): string {
  const status = String(serverStatus ?? "");
  if (status === "critical") return "var(--color-status-stray-unexplained)";
  if (status === "warning") return "var(--color-status-possible-break)";
  if (status === "healthy") return "var(--color-status-healthy)";
  if (rate === null) return CHART_SERIES[0];
  if (rate >= HOST_PARITY_GOOD_PCT) return "var(--color-status-healthy)";
  if (rate >= HOST_PARITY_WARN_PCT) return "var(--color-status-possible-break)";
  return "var(--color-status-stray-unexplained)";
}

function HealthMark({
  kind,
}: {
  kind: "healthy" | "unexplained" | "mismatch";
}) {
  if (kind === "healthy") {
    return (
      <span className="state-chip good">
        <b aria-hidden="true">✓</b>
      </span>
    );
  }
  if (kind === "unexplained") {
    return (
      <span className="state-chip critical">
        <b aria-hidden="true">✕</b>
      </span>
    );
  }
  return (
    <span className="state-chip serious">
      <b aria-hidden="true">!</b>
    </span>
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
    render: (row) => String(row["source_latest"] ?? "").slice(0, 19),
  },
  {
    key: "lag_seconds",
    label: "Fact lag",
    numeric: true,
    render: (row) =>
      num(row["facts_missing"]) === 1
        ? "no facts"
        : fmtLag(num(row["lag_seconds"])),
  },
  {
    key: "source_age_seconds",
    label: "Last activity",
    numeric: true,
    render: (row) => `${fmtSeconds(num(row["source_age_seconds"]))} ago`,
  },
];

const spoolDeliveryCounts = (row: Row): string => {
  const base = delivery(row["hooks_received"], row["hooks_sent"]);
  if (base === "—") return base;
  return row["hooks_loaded"] == null
    ? base
    : `${base} (${fmtCount(num(row["hooks_loaded"]))} loaded)`;
};

const hasSpoolLoadLag = (row: Row): boolean =>
  row["hooks_loaded"] != null &&
  row["hooks_received"] != null &&
  num(row["hooks_received"]) > 0 &&
  num(row["hooks_loaded"]) < num(row["hooks_received"]);

const missingSpoolEvidence = (row: Row): boolean =>
  row["state"] === "unknown" ||
  row["hooks_received"] == null ||
  row["hooks_sent"] == null;

const SPOOL_GAP_STAGE_LABELS: Record<string, string> = {
  facts_store: "Facts store load gap",
  signoz: "Records lost after send",
  signoz_and_facts: "Lost after send & facts gap",
};

const spoolGapStatus = (row: Row): string | null => {
  const stage = String(row["delivery_gap_stage"] ?? "").trim();
  const stagedLabel = SPOOL_GAP_STAGE_LABELS[stage];
  if (stagedLabel) return stagedLabel;
  if (num(row["delivery_gap"]) === 1) return "Records lost after send";
  if (num(row["load_gap"]) === 1 || num(row["facts_gap"]) === 1) {
    return "Missing in facts store";
  }
  return hasSpoolLoadLag(row) ? "Behind in facts store" : null;
};

const spoolDeliveryStatus = (row: Row): string => {
  const explicit = String(row["delivery_status"] ?? "").trim();
  if (explicit !== "") return sentenceCase(explicit);
  const gap = spoolGapStatus(row);
  if (gap !== null) return gap;
  if (missingSpoolEvidence(row)) return "Unknown";
  return row["hooks_loaded"] == null
    ? "Unknown (facts check unavailable)"
    : "OK";
};

const fmtProbeRuns = (row: Row): string => {
  const runs = num(row["runs"]);
  const execErrors = num(row["exec_errors"]);
  if (execErrors <= 0) return fmtCount(runs);
  const completed =
    maybe(row["completed_runs"]) ?? Math.max(0, runs - execErrors);
  return `${fmtCount(completed)} / ${fmtCount(runs)} (${plural(execErrors, "exec error")})`;
};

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
    render: (row) => spoolDeliveryCounts(row),
  },
  {
    key: "delivery_gap",
    label: "Delivery",
    render: (row) => spoolDeliveryStatus(row),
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
    render: (row) => fmtProbeRuns(row),
  },
  {
    key: "pass_rate",
    label: "Pass rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["pass_rate"])}
        n={maybe(row["completed_runs"]) ?? num(row["runs"])}
      />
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
    label: "OpenTelemetry sessions",
    numeric: true,
    render: (row) => fmtCount(num(row["otel_sessions"])),
  },
  {
    key: "eligible_sessions",
    label: "Eligible",
    numeric: true,
    render: (row) =>
      row["eligible_sessions"] == null
        ? "—"
        : fmtCount(num(row["eligible_sessions"])),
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
    render: (row) =>
      num(row["not_applicable"]) === 1 ||
      row["status"] === "not_applicable" ||
      row["parity_applicability"] === "not_applicable" ||
      maybe(row["parity_rate"]) === null
        ? "N/A"
        : fmtPct(maybe(row["parity_rate"])),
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

const SOURCE_PARITY_COLUMNS: Column[] = [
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
      <StateChip state={num(row["ok"]) === 1 ? "healthy" : "possible break"} />
    ),
  },
];

const RECOMBINATION_COLUMNS: Column[] = [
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
];

const SANITIZATION_COLUMNS: Column[] = [
  {
    key: "source",
    label: "Table",
    render: (row) => sanitizationSourceLabel(row["source"]),
  },
  { key: "rows", label: "Rows", numeric: true },
  { key: "forbidden_keys", label: "Dropped keys", numeric: true },
  { key: "long_status", label: "Text > 160 chars", numeric: true },
  { key: "home_paths", label: "Home paths", numeric: true },
];

function SignalView({ view }: { view: string }) {
  const { registry } = useView();
  const title =
    registry.signals.find((entry) => entry.view === view)?.view_title ?? view;
  return isViewId(view) ? <ViewLink view={view}>{title}</ViewLink> : title;
}

const rowsOf = (data: Data, key: string): Row[] => data[key] ?? [];
const firstRow = (data: Data, key: string): Row => rowsOf(data, key)[0] ?? {};

const STRAY_COLUMNS: Column[] = [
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
];

const UNROUTED_COLUMNS: Column[] = [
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
];

const EXCLUSION_COLUMNS: Column[] = [
  { key: "title", label: "Signal" },
  {
    key: "view",
    label: "View",
    render: (row) => <SignalView view={String(row["view"])} />,
  },
  { key: "missing", label: "Missing for" },
  { key: "reason", label: "Reason" },
];

const HIDDEN_COLUMNS: Column[] = [
  { key: "title", label: "Signal" },
  {
    key: "view",
    label: "View",
    render: (row) => <SignalView view={String(row["view"])} />,
  },
  { key: "missing", label: "Not emitted by" },
  { key: "note", label: "Why" },
];

const sanitizationSummaryRow = (data: Data): Row =>
  rowsOf(data, "sanitization").find((row) => row["source"] === "") ?? {};

const parityMismatchNames = (parityMismatches: Row[]): string =>
  parityMismatches
    .map(
      (row) =>
        HARNESS_LABEL[String(row["harness"]) as Harness] ??
        String(row["harness"]),
    )
    .join(", ");

const joinIssues = (items: string[]): string => {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
};

interface VerdictIssueSummary {
  issues: string[];
  criticalCount: number;
  parityNames: string;
}

function collectVerdictIssues(data: Data): VerdictIssueSummary {
  const unexplained = num(firstRow(data, "coverage_summary")["unexplained"]);
  const parityMismatches = rowsOf(data, "parity").filter(
    (row) => num(row["ok"]) !== 1,
  );
  const parityNames = parityMismatchNames(parityMismatches);
  const sanitizationViolations = num(
    sanitizationSummaryRow(data)["violations"],
  );
  const loadersFailing = num(firstRow(data, "loader_summary")["failing"]);
  const spoolExceptions = rowsOf(data, "spool_exceptions").length;

  const issues: string[] = [];
  if (unexplained > 0) issues.push("unexplained coverage cells");
  if (parityMismatches.length > 0) issues.push(`${parityNames} source parity`);
  if (sanitizationViolations > 0) {
    issues.push(
      `${plural(sanitizationViolations, "all-time sanitization violation")}`,
    );
  }
  if (loadersFailing > 0) issues.push(plural(loadersFailing, "failing loader"));
  if (spoolExceptions > 0) {
    issues.push(plural(spoolExceptions, "hook spool exception"));
  }
  const criticalCount =
    (unexplained > 0 ? 1 : 0) +
    (sanitizationViolations > 0 ? 1 : 0) +
    (loadersFailing > 0 ? 1 : 0) +
    (spoolExceptions > 0 ? 1 : 0);
  return { issues, criticalCount, parityNames };
}

const SERVER_TONE_DEFAULTS: Record<
  "worsening" | "episodic" | "improving",
  { mark: string; label: string }
> = {
  worsening: { mark: "✕", label: "Inspect" },
  episodic: { mark: "!", label: "Degraded" },
  improving: { mark: "✓", label: "Healthy" },
};

function serverStatusHeadline(data: Data): {
  tone: "worsening" | "episodic" | "improving";
  mark: string;
  label: string;
  headline: string;
} | null {
  const verdictRows = data["verdict"];
  if (!verdictRows || verdictRows.length === 0) return null;
  const row = verdictRows[0]!;
  if (typeof row["headline"] !== "string" || !row["headline"]) return null;
  const rawTone = String(row["tone"] || "");
  const tone =
    rawTone in SERVER_TONE_DEFAULTS
      ? (rawTone as keyof typeof SERVER_TONE_DEFAULTS)
      : "improving";
  const fallback = SERVER_TONE_DEFAULTS[tone];
  return {
    tone,
    mark: typeof row["mark"] === "string" ? row["mark"] : fallback.mark,
    label: typeof row["label"] === "string" ? row["label"] : fallback.label,
    headline: row["headline"],
  };
}

function buildStatusHeadline(data: Data): {
  tone: "worsening" | "episodic" | "improving";
  mark: string;
  label: string;
  headline: string;
} {
  const server = serverStatusHeadline(data);
  if (server) return server;
  const { issues, criticalCount, parityNames } = collectVerdictIssues(data);
  if (criticalCount > 0) {
    return {
      tone: "worsening",
      mark: "✕",
      label: "Inspect",
      headline: `Inspect ${joinIssues(issues)} before trusting affected metrics.`,
    };
  }
  if (parityNames !== "") {
    return {
      tone: "episodic",
      mark: "!",
      label: "Parity mismatch",
      headline: `Inspect ${parityNames} source parity mismatch before trusting affected metrics.`,
    };
  }
  return {
    tone: "improving",
    mark: "✓",
    label: "Healthy",
    headline:
      "Pipeline loaders, hook spools, sanitization, coverage, and source parity checks are healthy.",
  };
}

interface HarnessCoverageStat {
  unexplained: number;
  healthy: number;
  total: number;
}

interface HarnessFreshnessStat {
  maxLag: number;
  missing: number;
  sources: string[];
  worstStatus: LagSeverity;
}

interface SpoolSummaryInfo {
  reporting: number;
  unknown: number;
  maxAge: number | null;
  pending: number;
  rejected: number;
  healthy: boolean;
}

function summarizeSpools(data: Data): SpoolSummaryInfo {
  const spoolSummary = firstRow(data, "spool_summary");
  const reportingSpools = rowsOf(data, "spool_status").filter(
    (row) => row["state"] !== "unknown",
  );
  return {
    reporting: num(spoolSummary["reporting"]),
    unknown: num(spoolSummary["unknown"]),
    maxAge:
      reportingSpools.length > 0
        ? Math.max(...reportingSpools.map((row) => num(row["age_seconds"])))
        : null,
    pending: reportingSpools.reduce((sum, row) => sum + num(row["pending"]), 0),
    rejected: reportingSpools.reduce(
      (sum, row) => sum + num(row["rejected"]),
      0,
    ),
    healthy: rowsOf(data, "spool_exceptions").length === 0,
  };
}

function buildCoverageByHarness(
  selected: readonly Harness[],
  coverageRows: Row[],
): Map<Harness, HarnessCoverageStat> {
  const map = new Map<Harness, HarnessCoverageStat>();
  for (const harness of selected) {
    const rows = coverageRows.filter((row) => row["harness"] === harness);
    map.set(harness, {
      total: rows.length,
      healthy: rows.filter((row) => row["state"] === "healthy").length,
      unexplained: rows.filter((row) =>
        UNEXPLAINED_STATES.has(String(row["state"] ?? "")),
      ).length,
    });
  }
  return map;
}

function buildParityByHarness(parityRows: Row[]): Map<Harness, Row> {
  const map = new Map<Harness, Row>();
  for (const row of parityRows) {
    map.set(String(row["harness"]) as Harness, row);
  }
  return map;
}

const LAG_SEVERITY_RANK: Record<LagSeverity, number> = {
  missing: 3,
  critical: 2,
  warning: 1,
  healthy: 0,
};

function rowLagSeverity(row: Row): LagSeverity {
  const raw = String(row["lag_status"] ?? "");
  if (
    raw === "missing" ||
    raw === "critical" ||
    raw === "warning" ||
    raw === "healthy"
  ) {
    return raw;
  }
  return resolveLagSeverity({
    missing: num(row["facts_missing"]),
    maxLag: num(row["lag_seconds"]),
  });
}

function buildFreshnessByHarness(
  selected: readonly Harness[],
  freshnessRows: Row[],
): Map<Harness, HarnessFreshnessStat> {
  const map = new Map<Harness, HarnessFreshnessStat>();
  for (const harness of selected) {
    const rows = freshnessRows.filter((row) => row["harness"] === harness);
    if (rows.length === 0) continue;
    let worstStatus: LagSeverity = "healthy";
    for (const row of rows) {
      const severity = rowLagSeverity(row);
      if (LAG_SEVERITY_RANK[severity] > LAG_SEVERITY_RANK[worstStatus]) {
        worstStatus = severity;
      }
    }
    map.set(harness, {
      missing: rows.filter((row) => num(row["facts_missing"]) === 1).length,
      maxLag: Math.max(...rows.map((row) => num(row["lag_seconds"]))),
      sources: rows.map((row) => sentenceCase(String(row["source"] ?? ""))),
      worstStatus,
    });
  }
  return map;
}

interface HealthKeyArgs {
  selected: readonly Harness[];
  loadersFailing: number;
  spoolHealthy: boolean;
  sanitizationViolations: number;
  coverageByHarness: Map<Harness, HarnessCoverageStat>;
  parityByHarness: Map<Harness, Row>;
  freshnessByHarness: Map<Harness, HarnessFreshnessStat>;
}

const hasHealthyHealthMark = (args: HealthKeyArgs): boolean =>
  args.loadersFailing === 0 ||
  args.spoolHealthy ||
  args.sanitizationViolations === 0 ||
  [...args.coverageByHarness.values()].some(
    (entry) => entry.total > 0 && entry.unexplained === 0,
  ) ||
  [...args.parityByHarness.values()].some((row) => num(row["ok"]) === 1);

const hasCoverageOrFreshnessCritical = (args: HealthKeyArgs): boolean =>
  [...args.coverageByHarness.values()].some((entry) => entry.unexplained > 0) ||
  [...args.freshnessByHarness.values()].some(
    (entry) =>
      entry.missing > 0 ||
      entry.worstStatus === "missing" ||
      entry.worstStatus === "critical",
  );

const hasMismatchHealthMark = (args: HealthKeyArgs): boolean =>
  args.loadersFailing > 0 ||
  !args.spoolHealthy ||
  [...args.parityByHarness.values()].some((row) => num(row["ok"]) !== 1) ||
  [...args.freshnessByHarness.values()].some(
    (entry) => entry.worstStatus === "warning",
  );

const hasBlankHealthCell = (args: HealthKeyArgs): boolean =>
  args.selected.some(
    (harness) =>
      !args.coverageByHarness.get(harness)?.total ||
      !args.parityByHarness.has(harness),
  );

const criticalKeyLabel = (args: HealthKeyArgs): string => {
  const hasCov = hasCoverageOrFreshnessCritical(args);
  const hasSan = args.sanitizationViolations > 0;
  if (hasCov && hasSan) {
    return "Unexplained foreign rows or all-time sanitization violation";
  }
  if (hasSan) return "Sanitization violation (all-time stored rows)";
  return "Unexplained foreign rows or missing facts";
};

function buildHealthKeyItems(args: HealthKeyArgs) {
  const items: { glyph: string; swatch: string; label: string }[] = [];
  if (hasHealthyHealthMark(args)) {
    items.push({
      glyph: "✓",
      swatch: "var(--color-status-healthy)",
      label: "Healthy",
    });
  }
  if (hasCoverageOrFreshnessCritical(args) || args.sanitizationViolations > 0) {
    items.push({
      glyph: "✕",
      swatch: "var(--color-status-stray-unexplained)",
      label: criticalKeyLabel(args),
    });
  }
  if (hasMismatchHealthMark(args)) {
    items.push({
      glyph: "!",
      swatch: "var(--color-status-possible-break)",
      label: "Parity mismatch (raw source vs facts counts differ)",
    });
  }
  if (hasBlankHealthCell(args)) {
    items.push({
      glyph: "—",
      swatch: "var(--color-muted)",
      label: "No rows or idle in check window",
    });
  }
  return items;
}

function buildHostParityRows(rows: Row[]): TrackedBarRow[] {
  return rows
    .filter((row) => String(row["harness"] ?? "") !== "")
    .map((row) => {
      const harness = String(row["harness"]);
      const rate = maybe(row["fill_rate"]);
      const calls = num(row["calls"]);
      const withHost = num(row["with_host"]);
      const distinctHosts = num(row["distinct_hosts"]);
      return {
        key: harness,
        label: <HarnessName value={harness} />,
        bars: [
          {
            value: rate,
            max: 100,
            color: hostParityBarColor(rate, row["parity_status"]),
            label: fmtPct(rate),
            title: `${fmtCount(withHost)} / ${fmtCount(calls)} tool calls carry host attribution`,
          },
        ],
        columns: [
          `${fmtCount(withHost)} / ${fmtCount(calls)}`,
          plural(distinctHosts, "host"),
        ],
        detail: [
          { label: "Fill rate", value: fmtPct(rate) },
          { label: "Calls with host", value: fmtCount(withHost) },
          { label: "Total tool calls", value: fmtCount(calls) },
          { label: "Distinct hosts", value: fmtCount(distinctHosts) },
        ],
      };
    });
}

function SanitizationDetail({
  violations,
  rows,
  forbiddenKeys,
  longStatus,
  homePaths,
}: {
  violations: number;
  rows: number;
  forbiddenKeys: number;
  longStatus: number;
  homePaths: number;
}) {
  const hasBreakdown = forbiddenKeys + longStatus + homePaths > 0;
  return (
    <span className="session-link-wrap">
      <span>
        <HealthMark kind={violations === 0 ? "healthy" : "unexplained"} />{" "}
        {plural(violations, "violation")} of {fmtCount(rows)} stored rows
        {hasBreakdown
          ? ` (${fmtCount(forbiddenKeys)} dropped keys · ${fmtCount(longStatus)} text > 160 chars · ${fmtCount(homePaths)} home paths)`
          : ""}
      </span>
      <InfoPopover label="About sanitization violations">
        <div className="verdict-gate-note">
          <p>
            Violations sum three all-time checks across stored facts tables:
          </p>
          <p>
            <strong>Dropped keys</strong>: {fmtCount(forbiddenKeys)} ·{" "}
            <strong>Text &gt; 160 chars</strong>: {fmtCount(longStatus)} ·{" "}
            <strong>Home paths</strong>: {fmtCount(homePaths)}.
          </p>
          <p>
            Open <strong>Registry exceptions</strong> below for per-table
            counts.
          </p>
        </div>
      </InfoPopover>
    </span>
  );
}

function SystemChecksList({
  loadersOk,
  loadersTotal,
  loadersFailing,
  spools,
  sanitizationAll,
}: {
  loadersOk: number;
  loadersTotal: number;
  loadersFailing: number;
  spools: SpoolSummaryInfo;
  sanitizationAll: Row;
}) {
  return (
    <dl className="head-context">
      <div className="head-context-row">
        <dt>Loaders (Current)</dt>
        <dd>
          <HealthMark kind={loadersFailing === 0 ? "healthy" : "mismatch"} />{" "}
          {fmtCount(loadersOk)} of {fmtCount(loadersTotal)} on schedule
          {loadersFailing > 0
            ? ` (${fmtCount(loadersFailing)} stale or failing)`
            : ""}
        </dd>
      </div>
      <div className="head-context-row">
        <dt>Hook spools (Current)</dt>
        <dd>
          <HealthMark kind={spools.healthy ? "healthy" : "mismatch"} />{" "}
          {plural(spools.reporting, "spool reporting host")}
          {spools.unknown > 0 ? `, ${fmtCount(spools.unknown)} unknown` : ""}
        </dd>
      </div>
      <div className="head-context-row">
        <dt>Max heartbeat age</dt>
        <dd>
          {spools.maxAge === null
            ? "—"
            : `${fmtLag(spools.maxAge)} (oldest reporting host)`}
        </dd>
      </div>
      <div className="head-context-row">
        <dt>Pending events</dt>
        <dd>{plural(spools.pending, "event")} queued across reporting hosts</dd>
      </div>
      <div className="head-context-row">
        <dt>Rejected events</dt>
        <dd>
          {plural(spools.rejected, "event")} rejected across reporting hosts
        </dd>
      </div>
      <div className="head-context-row">
        <dt>Sanitization (All-time)</dt>
        <dd>
          <SanitizationDetail
            violations={num(sanitizationAll["violations"])}
            rows={num(sanitizationAll["rows"])}
            forbiddenKeys={num(sanitizationAll["forbidden_keys"])}
            longStatus={num(sanitizationAll["long_status"])}
            homePaths={num(sanitizationAll["home_paths"])}
          />
        </dd>
      </div>
    </dl>
  );
}

function CoverageHealthCell({
  harness,
  stat,
}: {
  harness: Harness;
  stat: HarnessCoverageStat | undefined;
}) {
  if (!stat || stat.total === 0) {
    return (
      <td>
        <span className="muted-rate">—</span>
      </td>
    );
  }
  const bad = stat.unexplained > 0;
  return (
    <td>
      <details className="cell-detail">
        <summary
          aria-label={`${HARNESS_LABEL[harness]} coverage: ${bad ? "unexplained foreign rows" : "healthy"}`}
        >
          <HealthMark kind={bad ? "unexplained" : "healthy"} />
        </summary>
        <dl className="turn-node-dl">
          <dt>Healthy</dt>
          <dd>
            {fmtCount(stat.healthy)} / {fmtCount(stat.total)}
          </dd>
          <dt>Unexplained</dt>
          <dd>{fmtCount(stat.unexplained)}</dd>
        </dl>
        <ViewLink view="pipeline/coverage" filterPatch={{ harness }}>
          Open {HARNESS_LABEL[harness]} Coverage grid →
        </ViewLink>
      </details>
    </td>
  );
}

function ParityHealthCell({
  harness,
  row,
  parityWindow,
}: {
  harness: Harness;
  row: Row | undefined;
  parityWindow: string;
}) {
  if (!row) {
    return (
      <td>
        <span className="muted-rate">—</span>
      </td>
    );
  }
  const ok = num(row["ok"]) === 1;
  const rawInput = num(row["raw_input"]);
  const factInput = num(row["fact_input"]);
  const deltaPct = rawInput > 0 ? ((factInput - rawInput) / rawInput) * 100 : 0;
  const signedDelta = `${deltaPct >= 0 ? "+" : ""}${deltaPct.toFixed(1)}% input tokens`;
  return (
    <td>
      <details className="cell-detail">
        <summary
          aria-label={`${HARNESS_LABEL[harness]} source parity: ${ok ? "healthy" : "parity mismatch"}`}
        >
          <HealthMark kind={ok ? "healthy" : "mismatch"} />
        </summary>
        <dl className="turn-node-dl">
          <dt>State</dt>
          <dd>
            {ok
              ? "Healthy"
              : "Parity mismatch (source and facts counts differ)"}
          </dd>
          <dt>Operations</dt>
          <dd>
            {fmtCount(num(row["fact_operations"]))} of{" "}
            {fmtCount(num(row["raw_operations"]))}
          </dd>
          <dt>Input delta</dt>
          <dd>{signedDelta}</dd>
          <dt>Window</dt>
          <dd>{parityWindow}</dd>
        </dl>
      </details>
    </td>
  );
}

const LAG_CHIP: Record<
  LagSeverity,
  { tone: string; mark: string; desc: string }
> = {
  missing: { tone: "critical", mark: "✕", desc: "Missing facts" },
  critical: { tone: "critical", mark: "✕", desc: "Critical (> 6 h lag)" },
  warning: { tone: "serious", mark: "!", desc: "Delayed (> 1 h lag)" },
  healthy: { tone: "good", mark: "✓", desc: "Healthy (<= 1 h lag)" },
};

function FactLagHealthCell({
  harness,
  entry,
}: {
  harness: Harness;
  entry: HarnessFreshnessStat | undefined;
}) {
  if (!entry) {
    return (
      <td aria-label="No active rows in 24h" title="No active rows in 24h" />
    );
  }
  const severity = resolveLagSeverity(entry);
  const chip = LAG_CHIP[severity];
  const lagText = entry.missing > 0 ? "no facts" : fmtLag(entry.maxLag);
  return (
    <td>
      <details className="cell-detail">
        <summary
          aria-label={`${HARNESS_LABEL[harness]} fact lag: ${lagText} (${chip.desc})`}
        >
          <span className={`state-chip ${chip.tone}`}>
            <b aria-hidden="true">{chip.mark}</b>
            {lagText}
          </span>
        </summary>
        <dl className="turn-node-dl">
          <dt>Status</dt>
          <dd>{chip.desc}</dd>
          <dt>Lag</dt>
          <dd>
            {entry.missing > 0
              ? "Missing facts"
              : `${fmtCount(entry.maxLag)} seconds (${lagText}; max across active sources)`}
          </dd>
          <dt>Thresholds</dt>
          <dd>Healthy &lt;= 1 h · Delayed &gt; 1 h · Critical &gt; 6 h</dd>
          <dt>Sources</dt>
          <dd>{entry.sources.join(", ")}</dd>
          <dt>Missing</dt>
          <dd>{fmtCount(entry.missing)} missing-fact sources</dd>
        </dl>
      </details>
    </td>
  );
}

function PerHarnessHealthTable({
  selected,
  coverageByHarness,
  parityByHarness,
  freshnessByHarness,
  parityWindow,
}: {
  selected: readonly Harness[];
  coverageByHarness: Map<Harness, HarnessCoverageStat>;
  parityByHarness: Map<Harness, Row>;
  freshnessByHarness: Map<Harness, HarnessFreshnessStat>;
  parityWindow: string;
}) {
  const checkRows = [
    {
      key: "coverage",
      label: "Coverage cells (selected)",
      cells: selected.map((harness) => (
        <CoverageHealthCell
          key={harness}
          harness={harness}
          stat={coverageByHarness.get(harness)}
        />
      )),
    },
    {
      key: "parity",
      label: "Source parity (7d)",
      cells: selected.map((harness) => (
        <ParityHealthCell
          key={harness}
          harness={harness}
          row={parityByHarness.get(harness)}
          parityWindow={parityWindow}
        />
      )),
    },
    {
      key: "lag",
      label: "Fact lag (24h)",
      cells: selected.map((harness) => (
        <FactLagHealthCell
          key={harness}
          harness={harness}
          entry={freshnessByHarness.get(harness)}
        />
      )),
    },
  ];
  return (
    <div className="table-wrap no-scroll-trap">
      <table role="grid" aria-label="Per-harness pipeline health checks">
        <thead>
          <tr>
            <td className="matrix-row-label">Check</td>
            {selected.map((harness) => (
              <th scope="col" key={harness}>
                <HarnessName value={harness} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {checkRows.map((row) => (
            <tr key={row.key}>
              <td className="matrix-row-label">{row.label}</td>
              {row.cells}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const hostParityScopeSuffix = (hostParityAll: Row): string =>
  num(hostParityAll["calls"]) > 0
    ? ` (overall ${fmtPct(maybe(hostParityAll["fill_rate"]))}, ${fmtCount(num(hostParityAll["with_host"]))} / ${fmtCount(num(hostParityAll["calls"]))} calls across ${plural(num(hostParityAll["distinct_hosts"]), "tool-call host")})`
    : "";

function HealthChecksMap({ data }: { data: Data }) {
  const selected = useSelectedHarnesses();
  const loaderSummary = firstRow(data, "loader_summary");
  const loadersFailing = num(loaderSummary["failing"]);
  const spools = summarizeSpools(data);
  const sanitizationAll = sanitizationSummaryRow(data);
  const sanitizationViolations = num(sanitizationAll["violations"]);
  const parityWindow = String(
    firstRow(data, "parity_summary")["window_label"] ?? "Trailing 7d",
  );
  const coverageByHarness = buildCoverageByHarness(
    selected,
    rowsOf(data, "coverage"),
  );
  const parityByHarness = buildParityByHarness(rowsOf(data, "parity"));
  const freshnessByHarness = buildFreshnessByHarness(
    selected,
    rowsOf(data, "freshness"),
  );
  const keyItems = buildHealthKeyItems({
    selected,
    loadersFailing,
    spoolHealthy: spools.healthy,
    sanitizationViolations,
    coverageByHarness,
    parityByHarness,
    freshnessByHarness,
  });
  const hostParityAll = allRow(data["host_parity"]);
  const hostParityRows = buildHostParityRows(rowsOf(data, "host_parity"));

  return (
    <Section zone="map" dataQ="Q25" hideContributors>
      <Panel
        title="Pipeline health checks"
        subtitle="System checks and per-harness coverage, source parity, freshness lag, and host attribution"
        signals={[
          "pipeline.loader_refresh",
          "pipeline.coverage",
          "pipeline.freshness",
          "pipeline.parity",
          "pipeline.sanitization",
          "pipeline.host_parity",
        ]}
        source={[
          "loaders",
          "loader_summary",
          "spool_status",
          "sanitization",
          "coverage",
          "parity",
          "freshness",
          "host_parity",
        ]}
        span={12}
        zone="map"
        dataQ="Q25"
        hideContributors
        infoExtra={
          <>
            <p>
              <strong>Source parity</strong> compares raw SigNoz operation and
              token totals against loaded facts over the trailing 7 days.
            </p>
            <p>
              <strong>Fact lag</strong> measures the maximum gap between the
              latest raw SigNoz timestamp and the latest facts row across active
              sources in the last 24 hours (healthy &lt;= 1 h, delayed &gt; 1 h,
              critical &gt; 6 h); blank cells indicate no activity in that
              window.
            </p>
            <p>
              <strong>Host parity</strong> thresholds: healthy &gt;= 95%,
              degraded 50%–95%, critical &lt; 50%.
            </p>
            <p>
              <strong>Sanitization</strong> checks all-time stored rows for
              dropped forbidden keys, truncated status strings, or leaked home
              paths.
            </p>
          </>
        }
      >
        <KeyStrip items={keyItems} />

        <p className="scope">System and host checks (not harness-filtered)</p>
        <SystemChecksList
          loadersOk={num(loaderSummary["ok"])}
          loadersTotal={num(loaderSummary["total"])}
          loadersFailing={loadersFailing}
          spools={spools}
          sanitizationAll={sanitizationAll}
        />

        <p className="scope">
          Per-harness checks (blank Fact lag cell = no active rows in 24h)
        </p>
        <PerHarnessHealthTable
          selected={selected}
          coverageByHarness={coverageByHarness}
          parityByHarness={parityByHarness}
          freshnessByHarness={freshnessByHarness}
          parityWindow={parityWindow}
        />

        <p className="scope">
          Host parity: tool calls carrying host attribution
          {hostParityScopeSuffix(hostParityAll)}
        </p>
        <KeyStrip
          items={[
            {
              swatch: "var(--color-status-healthy)",
              label: "Healthy (>= 95%)",
            },
            {
              swatch: "var(--color-status-possible-break)",
              label: "Degraded (50%–95%)",
            },
            {
              swatch: "var(--color-status-stray-unexplained)",
              label: "Critical (< 50%)",
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: 0..100% scale",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="Harness"
          barHeaders={["Host parity share"]}
          columnHeaders={["With host / calls", "Hosts"]}
          rows={hostParityRows}
          empty="No host parity rows in the selected range."
        />
      </Panel>
    </Section>
  );
}

const formatJudgmentMean = (row: Row): string => {
  const avg = maybe(row["avg_confidence_or_score"]);
  if (avg === null) return "—";
  const primitive = String(row["primitive"] ?? "");
  const judgment = String(row["judgment"] ?? "");
  if (primitive === "noul") return `${fmtDecimal(avg)} (0..1 prob)`;
  if (primitive === "choice" || judgment === "sentiment") {
    return `${fmtDecimal(avg)} (0..1 conf)`;
  }
  return `${fmtDecimal(avg)} / 2 score`;
};

function JevSections({ data }: { data: Data }) {
  const jev = data["jev_decisions"]?.[0] ?? {};
  const calls = num(jev["calls"]);
  const attempts = num(jev["attempts"]);
  const failed = num(jev["failed"]);
  const v2Rows = num(jev["v2_rows"]);
  const v1Rows = num(jev["v1_rows"]);
  const totalRubricRows = v2Rows + v1Rows;
  const modernShare =
    totalRubricRows > 0 ? (100 * v2Rows) / totalRubricRows : null;
  const failures = data["jev_failures"] ?? [];

  const sortedJudgments = [...(data["jev_judgments"] ?? [])].toSorted(
    (a, b) =>
      (maybe(b["trigger_rate"]) ?? -1) - (maybe(a["trigger_rate"]) ?? -1) ||
      jevJudgmentLabel(a["judgment"]).localeCompare(
        jevJudgmentLabel(b["judgment"]),
      ),
  );

  const judgmentBarRows: TrackedBarRow[] = sortedJudgments.map((row) => {
    const key = String(row["judgment"] ?? "");
    const rate = maybe(row["trigger_rate"]);
    const cases = num(row["cases"]);
    const triggered = num(row["triggered_or_populated"]);
    const baseUnit = CORRECTION_SCOPED_JUDGMENTS.has(key)
      ? "corrections"
      : "prompts";
    return {
      key,
      label: jevJudgmentLabel(key),
      bars: [
        {
          value: rate,
          max: 100,
          color: CHART_SERIES[0],
          label: fmtPct(rate),
          title: `${fmtCount(triggered)} / ${fmtCount(cases)} ${baseUnit}`,
        },
      ],
      columns: [
        jevPrimitiveLabel(row["primitive"]),
        `${fmtCount(cases)} ${baseUnit}`,
        formatJudgmentMean(row),
      ],
      detail: [
        {
          label: "Fired or populated",
          value: `${fmtCount(triggered)} / ${fmtCount(cases)} (${fmtPct(rate)})`,
        },
        { label: "Attempts", value: fmtCount(num(row["attempts"])) },
        { label: "Modern cases", value: fmtCount(num(row["v2_cases"])) },
        { label: "Failed cases", value: fmtCount(num(row["failed_cases"])) },
      ],
    };
  });

  return (
    <>
      <Section
        title="Jev prompt classification"
        zone="summary"
        dataQ="Q26"
        hideContributors
      >
        <Panel
          title="Jev decisions"
          subtitle="Classification call volume, retry overhead, spend, and latency"
          signals={["pipeline.jev_decisions"]}
          source="jev_decisions"
          span={6}
          zone="summary"
          dataQ="Q26"
          hideContributors
        >
          <dl className="head-context">
            <div className="head-context-row">
              <dt>Calls</dt>
              <dd>{fmtCount(calls)}</dd>
            </div>
            <div className="head-context-row">
              <dt>Attempts</dt>
              <dd>{fmtCount(attempts)}</dd>
            </div>
            <div className="head-context-row">
              <dt>Retry rate</dt>
              <dd>{fmtPct(maybe(jev["retry_rate"]))}</dd>
            </div>
            <div className="head-context-row">
              <dt>Decision spend</dt>
              <dd>{fmtUsd(maybe(jev["cost_usd"]))} USD</dd>
            </div>
            <div className="head-context-row">
              <dt>Median latency</dt>
              <dd>{fmtLatencyMs(maybe(jev["p50_latency_ms"]))}</dd>
            </div>
            <div className="head-context-row">
              <dt>Tail latency</dt>
              <dd>P95 {fmtLatencyMs(maybe(jev["p95_latency_ms"]))}</dd>
            </div>
          </dl>
        </Panel>

        <Panel
          title="Jev failure and rubric audit"
          subtitle="Failed classifications and modern versus legacy rubric coverage"
          signals={["pipeline.jev_decisions"]}
          source={["jev_decisions", "jev_failures"]}
          span={6}
          zone="next"
          dataQ="Q26"
          hideContributors
        >
          <dl className="head-context">
            <div className="head-context-row">
              <dt>Failed rows</dt>
              <dd>{fmtCount(failed)} in scope</dd>
            </div>
            <div className="head-context-row">
              <dt>Rubric version mix</dt>
              <dd>
                {modernShare === null
                  ? "—"
                  : `${fmtPct(modernShare, 0)} modern (${fmtCount(v1Rows)} legacy)`}
              </dd>
            </div>
            <div className="head-context-row">
              <dt>Rubric versions</dt>
              <dd>{fmtCount(num(jev["question_versions"]))}</dd>
            </div>
          </dl>
          {failures.length > 0 && (
            <DataTable
              columns={JEV_FAILURE_COLUMNS}
              rows={failures}
              label="Jev failure reasons"
            />
          )}
        </Panel>
      </Section>

      <Section zone="jev-judgments" dataQ="Q26" hideContributors>
        <Panel
          id="jev-judgments"
          title="Jev judgment breakdown"
          subtitle="All prompt judgments across binary, choice, and score primitives"
          signals={["pipeline.jev_decisions"]}
          source="jev_judgments"
          span={12}
          zone="jev-judgments"
          dataQ="Q26"
          hideContributors
          infoExtra={
            <>
              <p>
                <strong>Binary</strong> judgments emit a 0..1 probability and
                count as fired at &gt;= 0.5.
              </p>
              <p>
                <strong>Choice</strong> judgments select a category with an
                optional 0..1 confidence (— when the rubric emits no confidence
                score).
              </p>
              <p>
                <strong>Score</strong> judgments emit a rubric score on a 0..2
                scale (Sentiment reports 0..1 confidence).
              </p>
            </>
          }
        >
          <KeyStrip
            items={[
              {
                swatch: CHART_SERIES[0],
                label:
                  "Fired or populated rate (Binary: probability >= 0.5 fires; Choice/Score: populated share)",
              },
              {
                swatch: "var(--color-raised)",
                label: "Unfilled track: 0..100% scale",
              },
              {
                glyph: "—",
                swatch: "var(--color-muted)",
                label: "No numeric mean emitted for choice judgment",
              },
            ]}
          />
          <TrackedBarList
            labelHeader="Judgment"
            barHeaders={["Fired or populated"]}
            columnHeaders={["Primitive", "Base", "Mean conf / prob / score"]}
            rows={judgmentBarRows}
            empty="No Jev judgment evaluations in the selected range."
          />
        </Panel>
      </Section>
    </>
  );
}

function LookupFold({
  summary,
  count,
  countLabel,
  dataQ,
  children,
}: {
  summary: string;
  count: number;
  countLabel?: string;
  dataQ: string;
  children: ReactNode;
}) {
  return (
    <details className="l2-fold" data-q={dataQ}>
      <summary>
        <span>{summary}</span>
        <span className="fold-count">{countLabel ?? plural(count, "row")}</span>
      </summary>
      <div className="l2-fold-body">{children}</div>
    </details>
  );
}

function RegistryExceptionsFold({ data }: { data: Data }) {
  const { errors } = useView();
  const sanitizationRows = rowsOf(data, "sanitization").filter(
    (row) => row["source"] !== "",
  );
  const strayRows = rowsOf(data, "strays");
  const unroutedRows = rowsOf(data, "unrouted");
  const unroutedSummary = firstRow(data, "unrouted_summary");
  const unroutedNames = num(unroutedSummary["names"]);
  const unroutedTotalRows = num(unroutedSummary["rows"]);
  const exclusionRows = rowsOf(data, "exclusions");
  const hiddenRows = rowsOf(data, "hidden");
  const totalCount =
    sanitizationRows.length +
    strayRows.length +
    Math.max(unroutedRows.length, unroutedNames) +
    exclusionRows.length +
    hiddenRows.length;
  const unroutedErrored = "unrouted" in errors;
  const hasUnroutedTotal = unroutedTotalRows > 0 || unroutedNames > 0;
  const unroutedEmpty = unroutedErrored
    ? "Unrouted telemetry could not be loaded."
    : hasUnroutedTotal
      ? `${fmtCount(unroutedTotalRows)} unrouted rows across ${plural(unroutedNames, "event name")} in summary (no detail rows in current view).`
      : "Every row is claimed by a route or a registered stray.";
  return (
    <LookupFold
      summary="Registry exceptions"
      count={totalCount}
      dataQ="Q25 Q27"
    >
      <p className="scope">Sanitization breakdown by stored table</p>
      <DataTable
        columns={SANITIZATION_COLUMNS}
        rows={sanitizationRows}
        empty="No sanitization rows."
        label="Sanitization"
      />
      <p className="scope">Registered strays</p>
      <DataTable
        columns={STRAY_COLUMNS}
        rows={strayRows}
        empty="No registered strays."
        label="Registered strays"
      />
      <p className="scope">
        Unrouted rows
        {unroutedTotalRows > 0
          ? ` (${fmtCount(unroutedTotalRows)} rows across ${plural(unroutedNames, "event name")})`
          : ""}
      </p>
      <DataTable
        columns={UNROUTED_COLUMNS}
        rows={unroutedRows}
        total={unroutedNames}
        empty={unroutedEmpty}
        label="Unrouted rows"
      />
      <p className="scope">Excluded signals</p>
      <DataTable
        columns={EXCLUSION_COLUMNS}
        rows={exclusionRows}
        empty="No signal is excluded: some harness produces every signal."
        label="Excluded signals"
      />
      <p className="scope">Signals hidden on this machine</p>
      <DataTable
        columns={HIDDEN_COLUMNS}
        rows={hiddenRows}
        empty="No signal is hidden: every enabled harness reaches every signal."
        label="Signals hidden on this machine"
      />
    </LookupFold>
  );
}

function ParityLookupSection({ data }: { data: Data }) {
  const loaders = rowsOf(data, "loaders");
  const spools = rowsOf(data, "spool_status");
  const freshness = rowsOf(data, "freshness");
  const parity = rowsOf(data, "parity");
  const recombination = rowsOf(data, "recombination");
  const hostParity = rowsOf(data, "host_parity");
  const hookOtel = rowsOf(data, "hook_otel_parity");
  const outputLen = rowsOf(data, "output_length_parity");
  const sidecarJudges = rowsOf(data, "sidecar_judges");
  const probeRuns = rowsOf(data, "probe_runs");

  return (
    <Section
      title="Pipeline telemetry lookup"
      zone="parity-l2"
      dataQ="Q25 Q27"
      hideContributors
    >
      <div
        style={{ gridColumn: "span 12" }}
        data-zone="parity-l2"
        data-q="Q25 Q27"
      >
        <LookupFold summary="Loaders" count={loaders.length} dataQ="Q25">
          <div id="loader-refresh">
            <DataTable
              columns={LOADER_COLUMNS}
              rows={loaders}
              empty="No loader reported."
              label="Loaders"
            />
          </div>
        </LookupFold>

        <LookupFold summary="Hook spools" count={spools.length} dataQ="Q25">
          <DataTable
            columns={SPOOL_COLUMNS}
            rows={spools}
            empty="No host reported a spool status."
            label="Hook spools"
          />
        </LookupFold>

        <LookupFold
          summary="Fact freshness"
          count={freshness.length}
          dataQ="Q25"
        >
          <DataTable
            columns={FRESHNESS_COLUMNS}
            rows={freshness}
            empty="No harness produced rows in the last day."
            label="Fact freshness"
          />
        </LookupFold>

        <LookupFold
          summary="Source parity"
          count={parity.length + recombination.length}
          countLabel={`${plural(parity.length, "harness")}, ${plural(recombination.length, "check")}`}
          dataQ="Q25 Q27"
        >
          <DataTable
            columns={SOURCE_PARITY_COLUMNS}
            rows={parity}
            empty="No source parity rows in the selected range."
            label="Source parity"
          />
          <p className="scope">
            All = Σ harnesses (direct All aggregate versus sum of per-harness
            aggregates; ignores the harness filter)
          </p>
          <DataTable
            columns={RECOMBINATION_COLUMNS}
            rows={recombination}
            empty="No recombination checks in the selected range."
            label="Recombination parity"
          />
        </LookupFold>

        <LookupFold summary="Host parity" count={hostParity.length} dataQ="Q27">
          <DataTable
            columns={HOST_PARITY_COLUMNS}
            rows={hostParity}
            empty="No host parity rows in the selected range."
            label="Host parity"
          />
        </LookupFold>

        <LookupFold
          summary="Hook vs OpenTelemetry parity"
          count={hookOtel.length}
          dataQ="Q27"
        >
          <p className="scope">
            Compares sessions observed via activity hooks against sessions
            captured via OpenTelemetry telemetry.
          </p>
          <DataTable
            columns={HOOK_OTEL_PARITY_COLUMNS}
            rows={hookOtel}
            empty="No hook or OpenTelemetry session rows in the selected range."
            label="Hook-OTel parity"
          />
        </LookupFold>

        <LookupFold
          summary="Output length parity"
          count={outputLen.length}
          dataQ="Q27"
        >
          <DataTable
            columns={OUTPUT_LENGTH_PARITY_COLUMNS}
            rows={outputLen}
            empty="No tool call output-length rows in the selected range."
            label="Output length parity"
          />
        </LookupFold>

        <LookupFold
          summary="Sidecar judges"
          count={sidecarJudges.length}
          dataQ="Q27"
        >
          <DataTable
            columns={SIDECAR_JUDGE_COLUMNS}
            rows={sidecarJudges}
            empty="No sidecar judge calls in the selected range."
            label="Sidecar judges"
          />
        </LookupFold>

        <LookupFold
          summary="Canary probes"
          count={probeRuns.length}
          dataQ="Q27"
        >
          <DataTable
            columns={PROBE_RUN_COLUMNS}
            rows={probeRuns}
            empty="No probe runs in the selected range."
            label="Canary probes"
          />
        </LookupFold>

        <RegistryExceptionsFold data={data} />
      </div>
    </Section>
  );
}

export function Pipeline({ data }: { data: Data }) {
  const status = buildStatusHeadline(data);
  return (
    <>
      <div
        className={`verdict-banner verdict-${status.tone}`}
        data-zone="head"
        data-q="Q25"
        role="status"
      >
        <div className="verdict-main">
          <span className="verdict-badge" data-state={status.tone}>
            <b aria-hidden="true">{status.mark}</b>
            {status.label}
          </span>
          <p className="verdict-headline">{status.headline}</p>
        </div>
      </div>
      <HealthChecksMap data={data} />
      <JevSections data={data} />
      <ParityLookupSection data={data} />
    </>
  );
}

export default Pipeline;
