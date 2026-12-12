import { HARNESSES, type Harness, type Row } from "../../contracts";
import {
  fmtCount,
  HARNESS_LABEL,
  maybe,
  num,
  plural,
  sentenceCase,
} from "../../format";

export type PipelineData = Record<string, Row[]>;

export type PipelineTab = "health" | "jev" | "ingest" | "lookup";

export type LookupSubTab =
  | "loaders"
  | "spools"
  | "freshness"
  | "parity"
  | "judges"
  | "registry";

export const PIPELINE_TABS: readonly { id: PipelineTab; label: string }[] = [
  { id: "health", label: "Health checks" },
  { id: "jev", label: "Jev classifier" },
  { id: "ingest", label: "Daily ingest" },
  { id: "lookup", label: "Telemetry lookup" },
];

export const LOOKUP_SUBTABS: readonly { id: LookupSubTab; label: string }[] = [
  { id: "loaders", label: "Loaders" },
  { id: "spools", label: "Hook spools" },
  { id: "freshness", label: "Freshness" },
  { id: "parity", label: "Parity" },
  { id: "judges", label: "Judges & probes" },
  { id: "registry", label: "Drift & rules" },
];

export const UNEXPLAINED_COVERAGE_STATES = new Set([
  "stray (unexplained)",
  "possible break",
  "not in use, rows present",
]);

export const FACT_LAG_WARN_SECONDS = 3600;
export const FACT_LAG_CRITICAL_SECONDS = 21_600;
export const HOST_PARITY_GOOD_PCT = 95;
export const HOST_PARITY_WARN_PCT = 50;

export type LagSeverity = "missing" | "critical" | "warning" | "healthy";

export const rowsOf = (data: PipelineData, key: string): Row[] =>
  data[key] ?? [];

export const firstRow = (data: PipelineData, key: string): Row =>
  rowsOf(data, key)[0] ?? {};

export const displayHarnessName = (value: unknown): string => {
  const key = String(value ?? "").trim();
  if (!key) return "All harnesses";
  if (key === "oh-my-pi" || key === "omp") return "Oh-My-Pi";
  if (key === "agent-introspection") return "Agent introspection";
  if (key === "unresolved") return "Unresolved hook";
  return (HARNESS_LABEL as Record<string, string>)[key] ?? sentenceCase(key);
};

export const humanizeHarnessList = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  return raw
    .split(/,\s*/)
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === "omp" || lower === "oh-my-pi") return "Oh-My-Pi";
      return (HARNESS_LABEL as Record<string, string>)[part] ?? part;
    })
    .join(", ");
};

export const harnessOrderRank = (value: unknown): number => {
  const idx = (HARNESSES as readonly string[]).indexOf(String(value ?? ""));
  return idx === -1 ? HARNESSES.length : idx;
};

const LOADER_VIEW_LABELS: Record<string, string> = {
  load_hook_events: "Load hook events",
  load_logs: "Load logs",
  load_spans: "Load spans",
  refresh_daily_anchor_rollups_history: "Daily anchor rollups (history)",
  refresh_daily_anchor_rollups_today: "Daily anchor rollups (today)",
  refresh_delegation_topology_history: "Delegation topology (history)",
  refresh_delegation_topology_recent: "Delegation topology (recent)",
  refresh_hook_executions_history: "Hook executions (history)",
  refresh_hook_executions_recent: "Hook executions (recent)",
  refresh_model_call_attempts_history: "Model call attempts (history)",
  refresh_model_call_attempts_recent: "Model call attempts (recent)",
  refresh_model_calls_history: "Model calls (history)",
  refresh_model_calls_recent: "Model calls (recent)",
  refresh_task_diagnostics_history: "Task diagnostics (history)",
  refresh_task_diagnostics_recent: "Task diagnostics (recent)",
  refresh_task_outcomes_history: "Task outcomes (history)",
  refresh_task_outcomes_recent: "Task outcomes (recent)",
  refresh_tool_calls_history: "Tool calls (history)",
  refresh_tool_calls_recent: "Tool calls (recent)",
  refresh_usage_events_history: "Usage events (history)",
  refresh_usage_events_recent: "Usage events (recent)",
  refresh_user_signals_history: "User signals (history)",
  refresh_user_signals_recent: "User signals (recent)",
  refresh_sidecar_judges: "Sidecar judges",
};

export const humanLoaderView = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  if (raw in LOADER_VIEW_LABELS) return LOADER_VIEW_LABELS[raw]!;
  const scoped = raw.match(/^refresh_(.+)_(history|recent|today)$/);
  if (scoped) {
    return `${sentenceCase(scoped[1]!)} (${scoped[2]})`;
  }
  return sentenceCase(raw);
};

const SCHEDULE_LABELS: Record<string, string> = {
  Scheduled: "Scheduled",
  Running: "Running",
  WaitingForDependencies: "Waiting for dependencies",
  Disabled: "Disabled",
  WaitingToRetry: "Waiting to retry",
};

export const humanScheduleState = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  if (raw in SCHEDULE_LABELS) return SCHEDULE_LABELS[raw]!;
  return sentenceCase(raw.replace(/([a-z])([A-Z])/g, "$1 $2"));
};

export const fmtPreciseTokens = (value: number): string => {
  const abs = Math.abs(value);
  const sign = value < 0 ? "−" : "";
  if (abs >= 1_000_000_000)
    return `${sign}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  return `${sign}${fmtCount(abs)}`;
};

export const dailyRowKey = (row: Row): string =>
  String(row["harness_key"] || row["harness"] || "unresolved");

export function dailyByHarness(rows: Row[]): Map<string, Row> {
  const daily = new Map<string, Row>();
  for (const row of rows) {
    const day = String(row["day"]);
    const entry = daily.get(day) ?? { day };
    entry[dailyRowKey(row)] = row["n"];
    daily.set(day, entry);
  }
  return daily;
}

export const fmtLatencyMs = (value: number | null): string => {
  if (value === null) return "—";
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${Math.round(value)} ms`;
};

export const fmtLag = (seconds: number): string => {
  if (seconds <= 0) return "0 s";
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 7200) return `${(seconds / 60).toFixed(1)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
};

export const fmtCompactUtcRange = (
  startIso: string,
  endIso: string,
): string => {
  const startDay = startIso.slice(0, 10);
  const endMs = Date.parse(endIso);
  const endDay = Number.isFinite(endMs)
    ? new Date(endMs - 1000).toISOString().slice(0, 10)
    : endIso.slice(0, 10);
  if (!startDay || !endDay) return "Selected window";
  return startDay.slice(0, 4) === endDay.slice(0, 4)
    ? `${startDay}..${endDay.slice(5)} UTC`
    : `${startDay}..${endDay} UTC`;
};

export const fmtShortIsoDay = (iso: string): string => {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
};

export const sanitizationSummaryRow = (data: PipelineData): Row =>
  rowsOf(data, "sanitization").find((row) => row["source"] === "") ?? {};

export function resolveLagSeverity(entry: {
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

const LAG_SEVERITY_RANK: Record<LagSeverity, number> = {
  missing: 3,
  critical: 2,
  warning: 1,
  healthy: 0,
};

export function rowLagSeverity(row: Row): LagSeverity {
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

export interface HarnessCoverageStat {
  unexplained: number;
  healthy: number;
  applicable: number;
  noEvents: number;
  total: number;
}

export interface HarnessFreshnessStat {
  maxLag: number;
  missing: number;
  sources: string[];
  rows: Row[];
  worstStatus: LagSeverity;
}

export interface SpoolSummaryInfo {
  reporting: number;
  unknown: number;
  maxAge: number | null;
  pending: number;
  rejected: number;
  exceptions: number;
  healthy: boolean;
}

export function summarizeSpools(data: PipelineData): SpoolSummaryInfo {
  const spoolSummary = firstRow(data, "spool_summary");
  const reportingSpools = rowsOf(data, "spool_status").filter(
    (row) => row["state"] !== "unknown",
  );
  const exceptions = rowsOf(data, "spool_exceptions").length;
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
    exceptions,
    healthy: exceptions === 0,
  };
}

export const EXCLUDED_COVERAGE_STATES = new Set([
  "not applicable",
  "not in use",
  "not emitted",
]);

export function buildCoverageByHarness(
  selected: readonly Harness[],
  coverageRows: Row[],
): Map<Harness, HarnessCoverageStat> {
  const map = new Map<Harness, HarnessCoverageStat>();
  for (const harness of selected) {
    const rows = coverageRows.filter((row) => row["harness"] === harness);
    let healthy = 0;
    let applicable = 0;
    let unexplained = 0;
    let noEvents = 0;
    for (const row of rows) {
      const state = String(row["state"] ?? "");
      if (!EXCLUDED_COVERAGE_STATES.has(state)) applicable += 1;
      if (state === "healthy") healthy += 1;
      if (UNEXPLAINED_COVERAGE_STATES.has(state)) unexplained += 1;
      if (state === "no events" || state === "idle") noEvents += 1;
    }
    map.set(harness, {
      total: rows.length,
      healthy,
      applicable,
      unexplained,
      noEvents,
    });
  }
  return map;
}

export function buildParityByHarness(parityRows: Row[]): Map<Harness, Row> {
  const map = new Map<Harness, Row>();
  for (const row of parityRows) {
    const key = String(row["harness"] ?? "");
    if (key) map.set(key as Harness, row);
  }
  return map;
}

export function buildFreshnessByHarness(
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
      rows,
      worstStatus,
    });
  }
  return map;
}

export function hostParityTone(
  rate: number | null,
  serverStatus?: unknown,
): "healthy" | "warning" | "critical" | "neutral" {
  const status = String(serverStatus ?? "");
  if (status === "critical") return "critical";
  if (status === "warning") return "warning";
  if (status === "healthy") return "healthy";
  if (rate === null) return "neutral";
  if (rate >= HOST_PARITY_GOOD_PCT) return "healthy";
  if (rate >= HOST_PARITY_WARN_PCT) return "warning";
  return "critical";
}

export const deliveryFraction = (received: unknown, sent: unknown): string =>
  received == null || sent == null
    ? "—"
    : `${fmtCount(num(received))} / ${fmtCount(num(sent))}`;

export const spoolDeliveryCounts = (row: Row): string => {
  const base = deliveryFraction(row["hooks_received"], row["hooks_sent"]);
  if (base === "—") return base;
  return row["hooks_loaded"] == null
    ? base
    : `${base} (${fmtCount(num(row["hooks_loaded"]))} loaded)`;
};

const SPOOL_GAP_STAGE_LABELS: Record<string, string> = {
  facts_store: "Facts store load gap",
  signoz: "Records lost after send",
  signoz_and_facts: "Lost after send & facts gap",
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

const spoolGapStatus = (row: Row): string | null => {
  const stage = String(row["delivery_gap_stage"] ?? "").trim();
  if (SPOOL_GAP_STAGE_LABELS[stage]) return SPOOL_GAP_STAGE_LABELS[stage]!;
  if (num(row["delivery_gap"]) === 1) return "Records lost after send";
  if (num(row["load_gap"]) === 1 || num(row["facts_gap"]) === 1) {
    return "Missing in facts store";
  }
  return hasSpoolLoadLag(row) ? "Behind in facts store" : null;
};

export const spoolDeliveryStatus = (row: Row): string => {
  const explicit = String(row["delivery_status"] ?? "").trim();
  if (explicit !== "") return sentenceCase(explicit);
  const gap = spoolGapStatus(row);
  if (gap !== null) return gap;
  if (missingSpoolEvidence(row)) return "Unknown";
  return row["hooks_loaded"] == null
    ? "Unknown (facts check unavailable)"
    : "OK";
};

export const fmtProbeRuns = (row: Row): string => {
  const runs = num(row["runs"]);
  const execErrors = num(row["exec_errors"]);
  if (execErrors <= 0) return fmtCount(runs);
  const completed =
    maybe(row["completed_runs"]) ?? Math.max(0, runs - execErrors);
  return `${fmtCount(completed)} / ${fmtCount(runs)} (${plural(execErrors, "exec error")})`;
};

export type VerdictSummary = {
  tone: "healthy" | "warning" | "critical";
  mark: string;
  label: string;
  headline: string;
};

const SERVER_TONE_MAP: Record<
  string,
  { tone: "healthy" | "warning" | "critical"; mark: string; label: string }
> = {
  worsening: { tone: "critical", mark: "✕", label: "Inspect" },
  episodic: { tone: "warning", mark: "!", label: "Degraded" },
  improving: { tone: "healthy", mark: "✓", label: "Healthy" },
};

function verdictFromServerRow(row: Row): VerdictSummary | null {
  const headline = typeof row["headline"] === "string" ? row["headline"] : "";
  if (!headline) return null;
  const spec =
    SERVER_TONE_MAP[String(row["tone"] ?? "")] ?? SERVER_TONE_MAP["improving"]!;
  return {
    tone: spec.tone,
    mark: typeof row["mark"] === "string" ? row["mark"] : spec.mark,
    label: typeof row["label"] === "string" ? row["label"] : spec.label,
    headline,
  };
}

export function resolveServerVerdict(data: PipelineData): VerdictSummary {
  const fromServer = verdictFromServerRow(firstRow(data, "verdict"));
  if (fromServer) return fromServer;
  const hasCritical =
    num(firstRow(data, "loader_summary")["failing"]) > 0 ||
    num(firstRow(data, "coverage_summary")["unexplained"]) > 0 ||
    num(sanitizationSummaryRow(data)["violations"]) > 0;
  if (hasCritical) {
    return {
      tone: "critical",
      mark: "✕",
      label: "Inspect",
      headline:
        "Inspect active pipeline findings before trusting affected metrics.",
    };
  }
  if (rowsOf(data, "parity").some((r) => num(r["ok"]) !== 1)) {
    return {
      tone: "warning",
      mark: "!",
      label: "Degraded",
      headline:
        "Inspect source parity mismatch before trusting affected metrics.",
    };
  }
  return {
    tone: "healthy",
    mark: "✓",
    label: "Healthy",
    headline:
      "Pipeline loaders, hook spools, sanitization, coverage, and source parity checks are healthy.",
  };
}

export function summarizeLoaderIssues(data: PipelineData): {
  failing: number;
  errorCount: number;
  overdueOnly: number;
  actionLabel: string;
} {
  const loaders = rowsOf(data, "loaders");
  const summaryFailing = num(firstRow(data, "loader_summary")["failing"]);
  const errorCount = loaders.filter(
    (r) => num(r["refresh_error"]) === 1,
  ).length;
  const overdueOnly = loaders.filter(
    (r) => num(r["stale"]) === 1 && num(r["refresh_error"]) !== 1,
  ).length;
  const failing = summaryFailing || errorCount + overdueOnly;
  if (failing === 0) {
    return {
      failing: 0,
      errorCount: 0,
      overdueOnly: 0,
      actionLabel: "Loader tables →",
    };
  }
  if (errorCount > 0 && overdueOnly > 0) {
    return {
      failing,
      errorCount,
      overdueOnly,
      actionLabel: `${errorCount} failing, ${overdueOnly} overdue →`,
    };
  }
  if (errorCount > 0) {
    return {
      failing,
      errorCount,
      overdueOnly,
      actionLabel: `${plural(errorCount, "failing loader")} →`,
    };
  }
  return {
    failing,
    errorCount,
    overdueOnly,
    actionLabel: `${plural(failing, "overdue loader")} →`,
  };
}

export function summarizeDailyIngest(rows: Row[]): {
  totalRows: number;
  activeDays: number;
  avgPerDay: number | null;
  peakDay: string;
  peakRows: number;
} {
  const byDay = new Map<string, number>();
  let totalRows = 0;
  for (const row of rows) {
    const day = String(row["day"] ?? "");
    const n = Math.max(0, num(row["n"]));
    if (!day) continue;
    totalRows += n;
    byDay.set(day, (byDay.get(day) ?? 0) + n);
  }
  let peakDay = "";
  let peakRows = 0;
  for (const [day, count] of byDay) {
    if (count > peakRows) {
      peakRows = count;
      peakDay = day;
    }
  }
  const activeDays = byDay.size;
  return {
    totalRows,
    activeDays,
    avgPerDay: activeDays > 0 ? totalRows / activeDays : null,
    peakDay,
    peakRows,
  };
}
