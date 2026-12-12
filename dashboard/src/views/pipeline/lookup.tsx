import { useState, type ReactNode } from "react";
import { isViewId, type Row } from "../../contracts";
import { HoverTip, Panel, Section, useView, ViewLink } from "../../components";
import {
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtSeconds,
  fmtUsd,
  maybe,
  num,
  orDash,
  plural,
  recombinationCheckLabel,
  sentenceCase,
  shortTime,
} from "../../format";
import {
  displayHarnessName,
  firstRow,
  fmtLag,
  fmtPreciseTokens,
  fmtProbeRuns,
  humanizeHarnessList,
  humanLoaderView,
  humanScheduleState,
  LOOKUP_SUBTABS,
  rowsOf,
  spoolDeliveryCounts,
  spoolDeliveryStatus,
  type LookupSubTab,
  type PipelineData,
} from "./model";
import { StatusBadge } from "./highlights";

const LOOKUP_INFO = (
  <ul className="popover-bullets">
    <li>
      <strong>Six telemetry ledgers:</strong> switch sub-tabs in the panel
      header to inspect loaders, hook spools, freshness streams, parity tables,
      sidecar judges &amp; canary probes, or registry exceptions.
    </li>
    <li>
      <strong>Every column sorts:</strong> click any column header to toggle
      ascending/descending sort order; active sort columns highlight with an
      arrow.
    </li>
  </ul>
);

type LookupCol = {
  key: string;
  label: string;
  numeric?: boolean;
  tip?: string;
  sortValue?: (row: Row) => string | number;
  render?: (row: Row) => ReactNode;
};

type SortSpec = { key: string; desc: boolean } | null;

function rawSortVal(row: Row, col: LookupCol): string | number {
  if (col.sortValue) return col.sortValue(row);
  const v = row[col.key];
  if (v == null || v === "") return col.numeric ? -Infinity : "";
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return v;
  if (col.numeric) {
    const parsed = Number(v);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  }
  return String(v);
}

function compareLookupRows(
  a: Row,
  b: Row,
  col: LookupCol,
  desc: boolean,
): number {
  const va = rawSortVal(a, col);
  const vb = rawSortVal(b, col);
  const dir = desc ? -1 : 1;
  if (typeof va === "number" && typeof vb === "number") {
    return (va - vb) * dir;
  }
  return String(va).localeCompare(String(vb)) * dir;
}

function defaultCellText(row: Row, col: LookupCol): ReactNode {
  const v = row[col.key];
  if (v == null || v === "") return "—";
  if (col.numeric && typeof v === "number") return fmtCount(v);
  return String(v);
}

function sortMetaFor(
  sort: SortSpec,
  key: string,
): { aria: "ascending" | "descending" | "none"; glyph: string } {
  if (sort?.key !== key) return { aria: "none", glyph: "⇅" };
  return sort.desc
    ? { aria: "descending", glyph: "▼" }
    : { aria: "ascending", glyph: "▲" };
}

function sortRowsBySpec(
  rows: Row[],
  columns: LookupCol[],
  sort: SortSpec,
): Row[] {
  if (!sort) return rows;
  const activeCol = columns.find((c) => c.key === sort.key);
  if (!activeCol) return rows;
  return rows.toSorted((a, b) => compareLookupRows(a, b, activeCol, sort.desc));
}

function renderHeaderContent(
  col: LookupCol,
  meta: { aria: "ascending" | "descending" | "none"; glyph: string },
  onToggle: () => void,
) {
  if (!col.tip) {
    return (
      <button type="button" className="pl-sort-btn" onClick={onToggle}>
        <span>{col.label}</span>
        <span className="pl-sort-mark" aria-hidden="true">
          {meta.glyph}
        </span>
      </button>
    );
  }
  return (
    <span className="pl-th-wrap">
      <HoverTip align={col.numeric ? "right" : "left"} underline tip={col.tip}>
        <span tabIndex={0}>{col.label}</span>
      </HoverTip>
      <button
        type="button"
        className="pl-sort-btn"
        aria-label={`Sort by ${col.label}`}
        onClick={onToggle}
      >
        <span className="pl-sort-mark" aria-hidden="true">
          {meta.glyph}
        </span>
      </button>
    </span>
  );
}

function renderLookupCell(row: Row, col: LookupCol): ReactNode {
  return col.render ? col.render(row) : defaultCellText(row, col);
}

function lookupWrapProps(dense: boolean, label: string) {
  if (!dense) return { className: "pl-table-wrap" };
  return {
    className: "pl-table-wrap pl-table-wrap-scroll",
    tabIndex: 0,
    role: "region" as const,
    "aria-label": label,
  };
}

function PipelineSortTable({
  columns,
  rows,
  label,
  empty = "No rows in the selected range.",
  defaultSort = null,
  defaultOrderNote,
  dense = false,
}: {
  columns: LookupCol[];
  rows: Row[];
  label: string;
  empty?: string;
  defaultSort?: SortSpec;
  defaultOrderNote?: string;
  dense?: boolean;
}) {
  const [sort, setSort] = useState<SortSpec>(defaultSort);

  const toggleSort = (col: LookupCol) =>
    setSort((cur) =>
      cur?.key === col.key
        ? { key: col.key, desc: !cur.desc }
        : { key: col.key, desc: Boolean(col.numeric) },
    );

  const sorted = sortRowsBySpec(rows, columns, sort);
  if (sorted.length === 0) return <p className="empty">{empty}</p>;

  return (
    <>
      {defaultOrderNote && sort === null && (
        <div className="pl-key-bar">
          <span className="pl-key-meta">{defaultOrderNote}</span>
        </div>
      )}
      <div {...lookupWrapProps(dense, label)}>
        <table
          className={dense ? "pl-table pl-table-dense" : "pl-table"}
          aria-label={label}
        >
          <thead>
            <tr>
              {columns.map((col) => {
                const meta = sortMetaFor(sort, col.key);
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={col.numeric ? "pl-th-num" : undefined}
                    aria-sort={meta.aria}
                  >
                    {renderHeaderContent(col, meta, () => toggleSort(col))}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, idx) => (
              <tr className="pl-row" key={idx}>
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={col.numeric ? "pl-td-num" : undefined}
                  >
                    {renderLookupCell(row, col)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const dash = (value: unknown, render: (n: number) => string) =>
  value == null ? "—" : render(num(value));

function LoaderHealthBadge({ row }: { row: Row }) {
  const label = String(row["status_label"] ?? row["status"] ?? "—");
  if (num(row["refresh_error"]) === 1) {
    return <StatusBadge tone="critical" mark="✕" label="Refresh error" />;
  }
  if (num(row["stale"]) === 1 || label.toLowerCase() === "overdue") {
    return <StatusBadge tone="warning" mark="!" label={label} />;
  }
  return <StatusBadge tone="good" mark="✓" label={label} />;
}

function LoaderError({ row }: { row: Row }) {
  if (num(row["refresh_error"]) !== 1) return "—";
  const summary = String(
    row["error_summary"] ?? row["status_label"] ?? "Error",
  );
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

const LOADER_COLUMNS: LookupCol[] = [
  {
    key: "view",
    label: "View",
    sortValue: (row) => humanLoaderView(row["view"]),
    render: (row) => {
      const raw = String(row["view"] ?? "");
      return (
        <span data-view={raw} title={raw}>
          {humanLoaderView(raw)}
        </span>
      );
    },
  },
  {
    key: "status_label",
    label: "Health",
    sortValue: (row) =>
      num(row["refresh_error"]) === 1 ? 0 : num(row["stale"]) === 1 ? 1 : 2,
    render: (row) => <LoaderHealthBadge row={row} />,
  },
  {
    key: "status",
    label: "Schedule",
    sortValue: (row) => humanScheduleState(row["status"]),
    render: (row) => humanScheduleState(row["status"]),
  },
  {
    key: "error_summary",
    label: "Error",
    sortValue: (row) =>
      num(row["refresh_error"]) === 1 ? String(row["error_summary"] ?? "") : "",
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

const SPOOL_COLUMNS: LookupCol[] = [
  {
    key: "host",
    label: "Host",
    render: (row) => {
      const host = String(row["host"] ?? "").trim();
      return (
        <span className="pl-cell-truncate" title={host || undefined}>
          {host || "—"}
        </span>
      );
    },
  },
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
    sortValue: (row) => spoolDeliveryStatus(row),
    render: (row) => {
      const status = spoolDeliveryStatus(row);
      return <span title={status}>{status}</span>;
    },
  },
  {
    key: "last_error_class",
    label: "Last error",
    render: (row) => {
      const text = sentenceCase(String(row["last_error_class"] ?? ""));
      return <span title={text !== "—" ? text : undefined}>{text}</span>;
    },
  },
  {
    key: "cli_version",
    label: "CLI version",
    render: (row) => {
      const ver = String(row["cli_version"] ?? "").trim();
      return (
        <span className="pl-cell-truncate pl-cell-ver" title={ver || undefined}>
          {ver || "—"}
        </span>
      );
    },
  },
  {
    key: "age_seconds",
    label: "Reported",
    numeric: true,
    render: (row) => `${fmtSeconds(num(row["age_seconds"]))} ago`,
  },
];

const FRESHNESS_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
  },
  {
    key: "source",
    label: "Source",
    render: (row) => sentenceCase(String(row["source"] ?? "")),
  },
  {
    key: "source_latest",
    label: "SigNoz latest (UTC)",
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

function formatInputDelta(row: Row): string {
  const raw = num(row["raw_input"]);
  const fact = num(row["fact_input"]);
  const diff = fact - raw;
  if (diff === 0) return "0";
  const pct = raw > 0 ? (100 * diff) / raw : 0;
  const sign = diff > 0 ? "+" : "";
  return `${sign}${fmtPreciseTokens(diff)} (${sign}${pct.toFixed(2)}%)`;
}

const SOURCE_PARITY_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
  },
  {
    key: "raw_operations",
    label: "Raw ops",
    numeric: true,
    render: (row) => num(row["raw_operations"]).toLocaleString("en-US"),
  },
  {
    key: "fact_operations",
    label: "Fact ops",
    numeric: true,
    render: (row) => num(row["fact_operations"]).toLocaleString("en-US"),
  },
  {
    key: "raw_input",
    label: "Raw input",
    numeric: true,
    render: (row) => fmtPreciseTokens(num(row["raw_input"])),
  },
  {
    key: "fact_input",
    label: "Fact input",
    numeric: true,
    render: (row) => fmtPreciseTokens(num(row["fact_input"])),
  },
  {
    key: "input_delta",
    label: "Input Δ",
    numeric: true,
    sortValue: (row) => num(row["fact_input"]) - num(row["raw_input"]),
    render: (row) => {
      const text = formatInputDelta(row);
      return <span title={text}>{text}</span>;
    },
  },
  {
    key: "raw_cached",
    label: "Raw cached",
    numeric: true,
    render: (row) => fmtPreciseTokens(num(row["raw_cached"])),
  },
  {
    key: "fact_cached",
    label: "Fact cached",
    numeric: true,
    render: (row) => fmtPreciseTokens(num(row["fact_cached"])),
  },
  {
    key: "raw_output",
    label: "Raw output",
    numeric: true,
    render: (row) => fmtPreciseTokens(num(row["raw_output"])),
  },
  {
    key: "fact_output",
    label: "Fact output",
    numeric: true,
    render: (row) => fmtPreciseTokens(num(row["fact_output"])),
  },
  {
    key: "ok",
    label: "Match",
    sortValue: (row) => (num(row["ok"]) === 1 ? 1 : 0),
    render: (row) => {
      const ok = num(row["ok"]) === 1;
      return (
        <StatusBadge
          tone={ok ? "good" : "warning"}
          mark={ok ? "✓" : "!"}
          label={ok ? "Match" : "Differs"}
        />
      );
    },
  },
];

const RECOMBINATION_COLUMNS: LookupCol[] = [
  {
    key: "check",
    label: "Fact",
    sortValue: (row) => recombinationCheckLabel(row["check"]),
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
    sortValue: (row) => (row["ok"] ? 1 : 0),
    render: (row) => {
      const ok = Boolean(row["ok"]);
      return (
        <StatusBadge
          tone={ok ? "good" : "warning"}
          mark={ok ? "✓" : "!"}
          label={ok ? "Match" : "Differs"}
        />
      );
    },
  },
];

const HOST_PARITY_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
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

const USAGE_TO_TASK_PARITY_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
  },
  {
    key: "usage_tokens",
    label: "Usage tokens",
    numeric: true,
    tip: "Total input + output tokens in usage_events_snapshot for the selected range.",
    render: (row) => fmtPreciseTokens(num(row["usage_tokens"])),
  },
  {
    key: "task_tokens",
    label: "Task tokens",
    numeric: true,
    tip: "Total input + output tokens linked to tasks in task_diagnostics_snapshot.",
    render: (row) => fmtPreciseTokens(num(row["task_tokens"])),
  },
  {
    key: "unlinked_tokens",
    label: "Unlinked tokens",
    numeric: true,
    tip: "Usage tokens from sessions or turns without a closed task-boundary span.",
    render: (row) => fmtPreciseTokens(num(row["unlinked_tokens"])),
  },
  {
    key: "unlinked_pct",
    label: "Unlinked %",
    numeric: true,
    render: (row) => fmtPct(maybe(row["unlinked_pct"])),
  },
  {
    key: "task_sessions",
    label: "Sessions (task / usage)",
    numeric: true,
    sortValue: (row) => num(row["usage_sessions"]) - num(row["task_sessions"]),
    render: (row) =>
      `${fmtCount(num(row["task_sessions"]))} / ${fmtCount(num(row["usage_sessions"]))}`,
  },
];

const HOOK_OTEL_PARITY_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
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
    tip: "Union of hook and OpenTelemetry sessions for hook-capable harnesses (hook + OTel − matched).",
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
    key: "hook_only_sessions",
    label: "Hook only",
    numeric: true,
    tip: "Sessions emitting activity hooks with zero OpenTelemetry telemetry — indicates missing OTel export and potential token loss.",
    render: (row) => {
      if (row["hook_only_sessions"] == null) return "—";
      const sessions = num(row["hook_only_sessions"]);
      const events = num(row["hook_only_events"]);
      return events > 0
        ? `${fmtCount(sessions)} (${fmtCount(events)} events)`
        : fmtCount(sessions);
    },
  },
  {
    key: "otel_only_sessions",
    label: "OTel only",
    numeric: true,
    tip: "Sessions captured by OpenTelemetry without activity hooks.",
    render: (row) =>
      row["otel_only_sessions"] == null
        ? "—"
        : fmtCount(num(row["otel_only_sessions"])),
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

const OUTPUT_LENGTH_PARITY_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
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
    tip: "Share of all tool calls with null output length.",
    render: (row) => fmtPct(maybe(row["null_rate"])),
  },
  {
    key: "populated_calls",
    label: "Populated",
    numeric: true,
    tip: "Tool calls with non-null output length (denominator for Truncated %).",
    render: (row) => fmtCount(num(row["populated_calls"])),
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
    tip: "Share of populated (non-null) tool calls with output length ≥ 2,086 bytes.",
    render: (row) => fmtPct(maybe(row["truncation_rate"])),
  },
];

const SIDECAR_JUDGE_COLUMNS: LookupCol[] = [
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
    render: (row) => fmtPct(maybe(row["fire_rate"])),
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

const PROBE_RUN_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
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
    render: (row) => fmtPct(maybe(row["pass_rate"])),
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

const STRAY_COLUMNS: LookupCol[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => displayHarnessName(row["harness"]),
    render: (row) => displayHarnessName(row["harness"]),
  },
  {
    key: "source",
    label: "Source",
    render: (row) => sentenceCase(String(row["source"] ?? "")),
  },
  { key: "reason", label: "Explanation" },
];

const UNROUTED_COLUMNS: LookupCol[] = [
  {
    key: "active_7d",
    label: "Recency",
    tip: "Active (7d) indicates rows seen in the last 7 days (potential live producer drift or missing route); Historical indicates older rows that have stopped arriving.",
    sortValue: (row) => num(row["active_7d"]),
    render: (row) =>
      num(row["active_7d"]) === 1 ? (
        <StatusBadge tone="warning" mark="!" label="Active (7d)" />
      ) : (
        <StatusBadge tone="neutral" mark="·" label="Historical" />
      ),
  },
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) =>
      row["harness"] ? displayHarnessName(row["harness"]) : "Unresolved hook",
    render: (row) =>
      row["harness"] ? displayHarnessName(row["harness"]) : "Unresolved hook",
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
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => (row["last_seen"] ? shortTime(row["last_seen"]) : "—"),
  },
  { key: "n", label: "Rows", numeric: true },
];

function SignalView({ view }: { view: string }) {
  const { registry } = useView();
  const title =
    registry.signals.find((entry) => entry.view === view)?.view_title ?? view;
  return isViewId(view) ? <ViewLink view={view}>{title}</ViewLink> : title;
}

const EXCLUSION_COLUMNS: LookupCol[] = [
  { key: "title", label: "Signal" },
  {
    key: "view",
    label: "View",
    render: (row) => <SignalView view={String(row["view"])} />,
  },
  {
    key: "missing",
    label: "Missing for",
    sortValue: (row) => humanizeHarnessList(row["missing"]),
    render: (row) => humanizeHarnessList(row["missing"]),
  },
  { key: "reason", label: "Reason" },
];

const HIDDEN_COLUMNS: LookupCol[] = [
  { key: "title", label: "Signal" },
  {
    key: "view",
    label: "View",
    render: (row) => <SignalView view={String(row["view"])} />,
  },
  {
    key: "missing",
    label: "Not emitted by",
    sortValue: (row) => humanizeHarnessList(row["missing"]),
    render: (row) => humanizeHarnessList(row["missing"]),
  },
  { key: "note", label: "Why" },
];

function ParityTablesBlock({ data }: { data: PipelineData }) {
  const parity = rowsOf(data, "parity");
  const usageToTask = rowsOf(data, "usage_to_task_parity");
  const recombination = rowsOf(data, "recombination");
  const hostParity = rowsOf(data, "host_parity");
  const hookOtel = rowsOf(data, "hook_otel_parity");
  const outputLen = rowsOf(data, "output_length_parity");

  return (
    <div className="pl-lookup-stack">
      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Source parity (raw SigNoz vs. loaded facts)</h4>
          <span className="pl-lookup-note">
            {plural(parity.length, "harness", "harnesses")} · trailing 7d window
            capped to usage-snapshot watermark
          </span>
        </div>
        <PipelineSortTable
          columns={SOURCE_PARITY_COLUMNS}
          rows={parity}
          defaultSort={{ key: "harness", desc: false }}
          dense
          empty="No source parity rows in the selected range."
          label="Source parity"
        />
      </div>

      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Usage-to-task token attribution</h4>
          <span className="pl-lookup-note">
            Tokens in usage_events_snapshot linked to tasks in
            task_diagnostics_snapshot (selected window)
          </span>
        </div>
        <PipelineSortTable
          columns={USAGE_TO_TASK_PARITY_COLUMNS}
          rows={usageToTask}
          defaultSort={{ key: "unlinked_tokens", desc: true }}
          dense
          empty="No usage-to-task attribution rows in the selected range."
          label="Usage-to-task token attribution"
        />
      </div>

      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Recombination (All = Σ harnesses)</h4>
          <span className="pl-lookup-note">
            Direct All aggregate versus sum of per-harness aggregates (ignores
            the harness filter)
          </span>
        </div>
        <PipelineSortTable
          columns={RECOMBINATION_COLUMNS}
          rows={recombination}
          defaultSort={{ key: "check", desc: false }}
          empty="No recombination checks in the selected range."
          label="Recombination parity"
        />
      </div>

      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Hook vs OpenTelemetry session parity</h4>
          <span className="pl-lookup-note">
            Compares sessions observed via activity hooks against sessions
            captured via OpenTelemetry
          </span>
        </div>
        <PipelineSortTable
          columns={HOOK_OTEL_PARITY_COLUMNS}
          rows={hookOtel}
          defaultSort={{ key: "harness", desc: false }}
          empty="No hook or OpenTelemetry session rows in the selected range."
          label="Hook-OTel parity"
        />
      </div>

      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Host parity</h4>
          <span className="pl-lookup-note">
            Selected-window tool calls (populated via logs and hooks; distinct
            from raw OTel span host.name checks in doctor)
          </span>
        </div>
        <PipelineSortTable
          columns={HOST_PARITY_COLUMNS}
          rows={hostParity}
          defaultSort={{ key: "calls", desc: true }}
          empty="No host parity rows in the selected range."
          label="Host parity"
        />
      </div>

      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Output length parity</h4>
          <span className="pl-lookup-note">
            Null % of all calls; truncated % of populated (non-null) calls ≥
            2,086 bytes
          </span>
        </div>
        <PipelineSortTable
          columns={OUTPUT_LENGTH_PARITY_COLUMNS}
          rows={outputLen}
          defaultSort={{ key: "calls", desc: true }}
          empty="No tool call output-length rows in the selected range."
          label="Output length parity"
        />
      </div>
    </div>
  );
}

function unroutedSummaryNote(
  totalRows: number,
  names: number,
  activeNames: number,
  activeRows: number,
  shown: number,
): string {
  if (totalRows <= 0) {
    return "0 unclaimed streams — every span, log, and hook matches a signal route or known benign rule.";
  }
  const activePart =
    activeNames > 0
      ? `${plural(activeNames, "active stream")} in last 7d (${fmtCount(activeRows)} rows) · `
      : "0 active in last 7d (historical only) · ";
  return `${activePart}${fmtCount(totalRows)} total rows across ${plural(names, "name")} (top ${fmtCount(shown)})`;
}

function RegistryExceptionsBlock({ data }: { data: PipelineData }) {
  const { errors } = useView();
  const strayRows = rowsOf(data, "strays");
  const unroutedRows = rowsOf(data, "unrouted");
  const unroutedSummary = firstRow(data, "unrouted_summary");
  const unroutedNames = num(unroutedSummary["names"]);
  const unroutedTotalRows = num(unroutedSummary["rows"]);
  const activeNames = num(unroutedSummary["active_names"]);
  const activeRows = num(unroutedSummary["active_rows"]);
  const exclusionRows = rowsOf(data, "exclusions");
  const hiddenRows = rowsOf(data, "hidden");
  const distinctHidden = new Set(
    hiddenRows.map((r) => String(r["signal"] ?? r["title"] ?? "")),
  ).size;
  const unroutedErrored = "unrouted" in errors;
  const hasUnroutedTotal = unroutedTotalRows > 0 || unroutedNames > 0;
  const unroutedEmpty = unroutedErrored
    ? "Unclaimed telemetry could not be loaded."
    : hasUnroutedTotal
      ? `${fmtCount(unroutedTotalRows)} unclaimed rows across ${plural(unroutedNames, "event name")} in summary (no detail rows in current view).`
      : "Every row is claimed by a signal route or a known benign rule.";

  return (
    <div className="pl-lookup-stack">
      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Unclaimed telemetry (potential drift)</h4>
          <span className="pl-lookup-note">
            {unroutedSummaryNote(
              unroutedTotalRows,
              unroutedNames,
              activeNames,
              activeRows,
              unroutedRows.length,
            )}
          </span>
        </div>
        <p className="pl-lookup-desc">
          Spans, logs, or hook events in the facts store not matched by any
          signal route or known benign rule. Active items (last 7d) usually
          indicate a producer rename, new telemetry, or a missing route.
        </p>
        <PipelineSortTable
          columns={UNROUTED_COLUMNS}
          rows={unroutedRows}
          defaultSort={{ key: "active_7d", desc: true }}
          empty={unroutedEmpty}
          label="Unclaimed telemetry"
        />
      </div>

      <details className="pl-lookup-collapse">
        <summary className="pl-lookup-collapse-summary">
          <span>Known benign &amp; historical rules</span>
          <span className="pl-lookup-note">
            {plural(strayRows.length, "rule")} · auxiliary lifecycle &amp;
            pre-allowlist streams intentionally excluded from drift alerts
          </span>
        </summary>
        <div className="pl-lookup-collapse-body">
          <PipelineSortTable
            columns={STRAY_COLUMNS}
            rows={strayRows}
            defaultSort={{ key: "harness", desc: false }}
            empty="No known benign rules registered."
            label="Known benign and historical rules"
          />
        </div>
      </details>

      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Excluded signals</h4>
          <span className="pl-lookup-note">
            {plural(exclusionRows.length, "signal")}
          </span>
        </div>
        <PipelineSortTable
          columns={EXCLUSION_COLUMNS}
          rows={exclusionRows}
          defaultSort={{ key: "title", desc: false }}
          empty="No signal is excluded: some harness produces every signal."
          label="Excluded signals"
        />
      </div>

      <div className="pl-lookup-block">
        <div className="pl-lookup-block-head">
          <h4>Signals hidden on this machine</h4>
          <span className="pl-lookup-note">
            {plural(distinctHidden, "signal")} ({fmtCount(hiddenRows.length)}{" "}
            harness entries)
          </span>
        </div>
        <PipelineSortTable
          columns={HIDDEN_COLUMNS}
          rows={hiddenRows}
          defaultSort={{ key: "title", desc: false }}
          empty="No signal is hidden: at least one enabled harness emits every per-harness signal."
          label="Signals hidden on this machine"
        />
      </div>
    </div>
  );
}

export function PipelineLookupTab({
  data,
  subTab,
  onSelectSubTab,
}: {
  data: PipelineData;
  subTab: LookupSubTab;
  onSelectSubTab: (next: LookupSubTab) => void;
}) {
  const loaders = rowsOf(data, "loaders").toSorted(
    (a, b) =>
      num(b["refresh_error"]) - num(a["refresh_error"]) ||
      num(b["stale"]) - num(a["stale"]) ||
      String(a["view"]).localeCompare(String(b["view"])),
  );
  const spools = rowsOf(data, "spool_status");
  const freshness = rowsOf(data, "freshness");
  const sidecarJudges = rowsOf(data, "sidecar_judges");
  const probeRuns = rowsOf(data, "probe_runs");

  const headerControl = (
    <div
      className="aa-segmented pl-panel-segmented"
      role="tablist"
      aria-label="Telemetry lookup tables"
    >
      {LOOKUP_SUBTABS.map((item) => {
        const active = subTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={active ? "aa-seg-btn active" : "aa-seg-btn"}
            onClick={() => onSelectSubTab(item.id)}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );

  return (
    <Section zone="parity-l2" dataQ="Q25 Q27" hideContributors>
      <Panel
        title="Pipeline telemetry lookup"
        signals={[
          "pipeline.loader_refresh",
          "pipeline.freshness",
          "pipeline.parity",
          "pipeline.sidecar_judges",
        ]}
        source={[
          "loaders",
          "spool_status",
          "freshness",
          "parity",
          "usage_to_task_parity",
          "recombination",
          "host_parity",
          "hook_otel_parity",
          "output_length_parity",
          "sidecar_judges",
          "probe_runs",
        ]}
        span={12}
        zone="parity-l2"
        dataQ="Q25 Q27"
        hideContributors
        headerAction={headerControl}
        infoExtra={LOOKUP_INFO}
      >
        {subTab === "loaders" && (
          <div id="loader-refresh">
            <PipelineSortTable
              columns={LOADER_COLUMNS}
              rows={loaders}
              defaultOrderNote={`${plural(loaders.length, "loader")} · order: failing and overdue first`}
              empty="No loader reported."
              label="Loaders"
            />
          </div>
        )}

        {subTab === "spools" && (
          <PipelineSortTable
            columns={SPOOL_COLUMNS}
            rows={spools}
            defaultSort={{ key: "host", desc: false }}
            dense
            empty="No host reported a spool status."
            label="Hook spools"
          />
        )}

        {subTab === "freshness" && (
          <PipelineSortTable
            columns={FRESHNESS_COLUMNS}
            rows={freshness}
            defaultSort={{ key: "harness", desc: false }}
            empty="No harness produced rows in the last day."
            label="Fact freshness"
          />
        )}

        {subTab === "parity" && <ParityTablesBlock data={data} />}

        {subTab === "judges" && (
          <div className="pl-lookup-stack">
            <div className="pl-lookup-block">
              <div className="pl-lookup-block-head">
                <h4>Sidecar judges</h4>
                <span className="pl-lookup-note">
                  Call volume, fire rate, total time, and spend in selected
                  window
                </span>
              </div>
              <PipelineSortTable
                columns={SIDECAR_JUDGE_COLUMNS}
                rows={sidecarJudges}
                defaultSort={{ key: "calls", desc: true }}
                empty="No sidecar judge calls in the selected range."
                label="Sidecar judges"
              />
            </div>

            <div className="pl-lookup-block">
              <div className="pl-lookup-block-head">
                <h4>Canary probes</h4>
                <span className="pl-lookup-note">
                  Synthetic verification probe runs in selected window
                </span>
              </div>
              <PipelineSortTable
                columns={PROBE_RUN_COLUMNS}
                rows={probeRuns}
                defaultSort={{ key: "runs", desc: true }}
                empty="No probe runs in the selected range."
                label="Canary probes"
              />
            </div>
          </div>
        )}

        {subTab === "registry" && <RegistryExceptionsBlock data={data} />}
      </Panel>
    </Section>
  );
}
