import { useState, type KeyboardEvent, type ReactNode } from "react";
import {
  DEFAULT_BUCKET_CLASS,
  type Filters,
  type Harness,
  type Row,
} from "../../contracts";
import {
  displayHarnessLabel,
  failedSources,
  HarnessName,
  HoverTip,
  notApplicable,
  NotApplicableNotice,
  Panel,
  PanelError,
  Section,
  SessionLink,
  unavailableDataset,
  UnavailableCoverageNotice,
  useView,
} from "../../components";
import {
  allRow,
  bucketClassLabel,
  compareNullableNumber,
  fmtCount,
  fmtMs,
  fmtPct,
  fmtSeconds,
  humanLabel,
  maybe,
  num,
  orDash,
  shortTime,
  toolNameLabel,
  VERIFICATION_LABEL,
} from "../../format";

export type AuditSubTab =
  | "abandoned"
  | "bypasses"
  | "denials"
  | "kinds"
  | "hooks"
  | "decisions";

type AuditRenderContext = {
  minRateN: number;
  totalTaskDurationSec: number;
};

export type AuditColumn = {
  key: string;
  label: string;
  numeric?: boolean;
  wrap?: boolean;
  tip?: ReactNode;
  sortValue?: (row: Row) => string | number | null;
  render?: (row: Row, ctx: AuditRenderContext) => ReactNode;
};

type AuditTableSpec = {
  id: AuditSubTab;
  label: string;
  source: string;
  dataKey: string;
  defaultSortKey: string;
  defaultSortDir: "asc" | "desc";
  columns: AuditColumn[];
  tableLabel: string;
  empty: string;
  noun: string;
  poolNote: string;
  lowSampleNote?: (rows: Row[], minRateN: number) => string;
};

const PAGE_LIMIT = 15;

const compactClassLabel = (value: unknown): string => {
  const raw = String(value ?? "");
  if (raw === "code_repo") return "Code repo";
  if (raw === "config_tooling") return "Config & tooling";
  return bucketClassLabel(value);
};

const compactUtcTime = (value: unknown): string => {
  const full = shortTime(value);
  return /^\d{4}-\d{2}-\d{2}/.test(full) ? full.slice(5) : full;
};

const AUDIT_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Six audit tables:</strong> switch sub-tabs to inspect abandoned
      red sessions, gate bypass calls, policy denials, verification command
      kinds, lifecycle hooks, or approval decisions.
    </li>
    <li>
      <strong>Sort &amp; inspect:</strong> click any column header to sort; the
      active sort column shows ↑ or ↓. Click abbreviated session IDs to open
      turn-by-turn traces or copy the full ID.
    </li>
    <li>
      <strong>Row folding:</strong> tables with more than {PAGE_LIMIT} rows show
      the top {PAGE_LIMIT} first with a toggle to reveal all rows.
    </li>
  </ul>
);

const AUDIT_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Root vs. all tool calls:</strong> Abandoned red sessions cover
      root tasks (excluding delegated subagents); Gate bypasses and Policy
      denials cover all tool calls including subagent calls.
    </li>
    <li>
      <strong>Server row caps:</strong> Abandoned red caps at 30 recent
      sessions, Gate bypasses at 25 recent calls, Policy denials at 30 groups,
      Lifecycle hooks at 50 hooks, and Approval decisions at 40 groups; total
      matching rows are disclosed above each table.
    </li>
  </ul>
);

const harnessDisplay = (value: unknown): string =>
  displayHarnessLabel(String(value ?? "") as Harness);

const verificationKindDisplay = (value: unknown): string =>
  VERIFICATION_LABEL[String(value)] ?? humanLabel(value);

const renderHarnessCell = (row: Row) => (
  <span className="verif-cell-clip" title={harnessDisplay(row["harness"])}>
    <HarnessName value={row["harness"]} />
  </span>
);

const renderTimeCell = (value: unknown) => {
  const full = shortTime(value);
  return <span title={full}>{compactUtcTime(value)}</span>;
};

const HOOK_COLUMNS: AuditColumn[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => harnessDisplay(row["harness"]),
    render: renderHarnessCell,
  },
  {
    key: "hook_name",
    label: "Hook",
    render: (row) => (
      <span className="bucket-key" title={String(row["hook_name"] ?? "")}>
        {orDash(row["hook_name"])}
      </span>
    ),
  },
  {
    key: "hook_event",
    label: "Event",
    sortValue: (row) => humanLabel(row["hook_event"]),
    render: (row) => humanLabel(row["hook_event"]),
  },
  { key: "calls", label: "Calls", numeric: true },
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
  { key: "blocks", label: "Blocks", numeric: true },
  { key: "errors", label: "Errors", numeric: true },
  { key: "cancels", label: "Cancels", numeric: true },
  {
    key: "context_chars",
    label: "Context chars",
    numeric: true,
    render: (row) => fmtCount(maybe(row["context_chars"])),
  },
];

const POLICY_DENIAL_COLUMNS: AuditColumn[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => harnessDisplay(row["harness"]),
    render: renderHarnessCell,
  },
  {
    key: "tool",
    label: "Tool",
    sortValue: (row) => toolNameLabel(row["tool"]),
    render: (row) => (
      <span title={String(row["tool"] ?? "")}>
        {toolNameLabel(row["tool"])}
      </span>
    ),
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => (
      <span className="bucket-key" title={String(row["project_bucket"] ?? "")}>
        {orDash(row["project_bucket"])}
      </span>
    ),
  },
  {
    key: "bucket_class",
    label: "Class",
    sortValue: (row) => compactClassLabel(row["bucket_class"]),
    render: (row) => compactClassLabel(row["bucket_class"]),
  },
  { key: "denied", label: "Denied", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => renderTimeCell(row["last_seen"]),
  },
];

const DECISION_COLUMNS: AuditColumn[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => harnessDisplay(row["harness"]),
    render: renderHarnessCell,
  },
  {
    key: "decision",
    label: "Decision",
    sortValue: (row) => humanLabel(row["decision"]),
    render: (row) => humanLabel(row["decision"]),
  },
  {
    key: "source",
    label: "Source",
    sortValue: (row) => humanLabel(row["source"]),
    render: (row) => humanLabel(row["source"]),
  },
  { key: "n", label: "Decisions", numeric: true },
];

const BYPASS_COLUMNS: AuditColumn[] = [
  {
    key: "at",
    label: "At (UTC)",
    render: (row) => renderTimeCell(row["at"]),
  },
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => harnessDisplay(row["harness"]),
    render: renderHarnessCell,
  },
  {
    key: "session_id",
    label: "Session",
    render: (row) => (
      <SessionLink
        harness={row["harness"]}
        session={row["session_id"]}
        tab="calls"
        from="verification"
        outcome={
          String(row["outcome"] ?? "").toLowerCase() === "failed"
            ? "failed"
            : undefined
        }
        showCopy
      />
    ),
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => (
      <span className="bucket-key" title={String(row["project_bucket"] ?? "")}>
        {orDash(row["project_bucket"])}
      </span>
    ),
  },
  {
    key: "command",
    label: "Command",
    wrap: true,
    render: (row) => orDash(String(row["command"] ?? "").trim()),
  },
  {
    key: "outcome",
    label: "Outcome",
    sortValue: (row) => humanLabel(row["outcome"]),
    render: (row) => humanLabel(row["outcome"]),
  },
];

const positiveDuration = (row: Row): number | null => {
  const sec = maybe(row["total_duration_s"]);
  return sec !== null && sec > 0 ? sec : null;
};

const KIND_COLUMNS: AuditColumn[] = [
  {
    key: "kind",
    label: "Verification kind",
    sortValue: (row) => verificationKindDisplay(row["kind"]),
    render: (row) => {
      const label = verificationKindDisplay(row["kind"]);
      return (
        <span className="verif-kind-name" title={label}>
          {label}
        </span>
      );
    },
  },
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => harnessDisplay(row["harness"]),
    render: renderHarnessCell,
  },
  { key: "runs", label: "Runs", numeric: true },
  { key: "failed", label: "Failed", numeric: true },
  {
    key: "failed_rate",
    label: "Failed rate",
    numeric: true,
    sortValue: (row) =>
      num(row["explicit"]) > 0 ? maybe(row["failed_rate"]) : null,
    render: (row, { minRateN }) => {
      const rate = maybe(row["failed_rate"]);
      const explicit = num(row["explicit"]);
      if (rate === null || explicit <= 0) return "";
      const low = explicit < minRateN;
      return (
        <HoverTip
          align="right"
          tip={`${fmtCount(num(row["failed"]))} failed of ${fmtCount(explicit)} explicit runs${low ? ` (low sample: < ${minRateN})` : ""}.`}
        >
          <span className={low ? "verif-rate-main is-low" : "verif-rate-main"}>
            {fmtPct(rate)}
            {low && (
              <span className="verif-low-mark" aria-label="low sample">
                ◇
              </span>
            )}
          </span>
        </HoverTip>
      );
    },
  },
  {
    key: "p50_ms",
    label: "P50",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p50_ms"])),
  },
  {
    key: "p95_ms",
    label: "P95",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p95_ms"])),
  },
  {
    key: "total_duration_s",
    label: "Total duration",
    numeric: true,
    tip: "Cumulative wall-clock execution time for this verification kind in the selected range.",
    sortValue: positiveDuration,
    render: (row) => {
      const sec = positiveDuration(row);
      return sec !== null ? fmtSeconds(sec) : "—";
    },
  },
  {
    key: "task_time_share_pct",
    label: "% of task time",
    numeric: true,
    tip: "Verification kind total duration divided by total task wall-clock duration in the active scope.",
    sortValue: positiveDuration,
    render: (row, { totalTaskDurationSec }) => {
      const sec = positiveDuration(row);
      if (sec === null || totalTaskDurationSec <= 0) return "—";
      const pct = Math.min(100, (sec / totalTaskDurationSec) * 100);
      return fmtPct(pct);
    },
  },
  {
    key: "caught",
    label: "Caught",
    numeric: true,
    tip: "Tasks where this verification kind failed at least once and later passed in the same task (catching a defect before completion).",
  },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => renderTimeCell(row["last_seen"]),
  },
];

const ABANDONED_COLUMNS: AuditColumn[] = [
  {
    key: "harness",
    label: "Harness",
    sortValue: (row) => harnessDisplay(row["harness"]),
    render: renderHarnessCell,
  },
  {
    key: "session_id",
    label: "Session",
    render: (row) => (
      <SessionLink
        harness={row["harness"]}
        session={row["session_id"]}
        tab="calls"
        from="verification"
        outcome="failed"
        showCopy
      />
    ),
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => (
      <span className="bucket-key" title={String(row["project_bucket"] ?? "")}>
        {orDash(row["project_bucket"])}
      </span>
    ),
  },
  {
    key: "bucket_class",
    label: "Class",
    sortValue: (row) => compactClassLabel(row["bucket_class"]),
    render: (row) => compactClassLabel(row["bucket_class"]),
  },
  { key: "edit_calls", label: "Edits", numeric: true },
  { key: "verify_calls", label: "Verify", numeric: true },
  { key: "failed_tool_calls", label: "Failed", numeric: true },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => renderTimeCell(row["started"]),
  },
];

const AUDIT_SPECS: readonly AuditTableSpec[] = [
  {
    id: "abandoned",
    label: "Abandoned red",
    source: "abandoned_tasks",
    dataKey: "abandoned_tasks",
    defaultSortKey: "started",
    defaultSortDir: "desc",
    columns: ABANDONED_COLUMNS,
    tableLabel: "Abandoned red sessions",
    empty: "No abandoned red verification tasks in the selected range.",
    noun: "abandoned red sessions",
    poolNote: "root tasks in selected range",
  },
  {
    id: "bypasses",
    label: "Gate bypasses",
    source: "bypass_calls",
    dataKey: "bypass_calls",
    defaultSortKey: "at",
    defaultSortDir: "desc",
    columns: BYPASS_COLUMNS,
    tableLabel: "Gate bypasses",
    empty: "No quality-gate bypass commands in the selected range.",
    noun: "gate bypass calls",
    poolNote: "all tool calls incl. subagent",
  },
  {
    id: "denials",
    label: "Policy denials",
    source: "policy_denials",
    dataKey: "policy_denials",
    defaultSortKey: "denied",
    defaultSortDir: "desc",
    columns: POLICY_DENIAL_COLUMNS,
    tableLabel: "Policy denials",
    empty: "No policy-blocked tool calls in the selected range.",
    noun: "policy denial groups",
    poolNote: "all tool calls incl. subagent/unattributed",
  },
  {
    id: "kinds",
    label: "Verification kinds",
    source: "verification_kinds",
    dataKey: "verification_kinds",
    defaultSortKey: "runs",
    defaultSortDir: "desc",
    columns: KIND_COLUMNS,
    tableLabel: "Verification kinds",
    empty: "No verification commands recorded in the selected range.",
    noun: "verification kind groups",
    poolNote: "verifiable shell calls in selected range",
    lowSampleNote: (rows, minRateN) =>
      rows.some((r) => num(r["explicit"]) > 0 && num(r["explicit"]) < minRateN)
        ? `◇ Low sample (< ${minRateN} explicit runs)`
        : "",
  },
  {
    id: "hooks",
    label: "Lifecycle hooks",
    source: "hook_executions",
    dataKey: "hook_executions",
    defaultSortKey: "calls",
    defaultSortDir: "desc",
    columns: HOOK_COLUMNS,
    tableLabel: "Lifecycle hooks",
    empty: "No lifecycle hook executions in the selected range.",
    noun: "lifecycle hooks",
    poolNote: "hook executions in selected range",
  },
  {
    id: "decisions",
    label: "Approval decisions",
    source: "decisions",
    dataKey: "decisions",
    defaultSortKey: "n",
    defaultSortDir: "desc",
    columns: DECISION_COLUMNS,
    tableLabel: "Approval decisions",
    empty: "No tool approval decisions in the selected range.",
    noun: "approval decision groups",
    poolNote: "tool decision signals in selected range",
  },
];

const SPEC_BY_ID = new Map(AUDIT_SPECS.map((s) => [s.id, s]));

function rowCountSummary(rows: Row[], noun: string, poolNote: string): string {
  const shown = rows.length;
  const total = rows[0] ? num(rows[0]["total_rows"]) : 0;
  if (shown === 0) return `0 ${noun} · ${poolNote}`;
  if (total > shown) {
    return `Latest ${fmtCount(shown)} of ${fmtCount(total)} ${noun} · ${poolNote}`;
  }
  return `${fmtCount(shown)} ${noun} · ${poolNote}`;
}

const auditNumericValue = (row: Row, col: AuditColumn): number | null =>
  maybe(col.sortValue ? col.sortValue(row) : row[col.key]);

const auditTextValue = (row: Row, col: AuditColumn): string =>
  String((col.sortValue ? col.sortValue(row) : row[col.key]) ?? "");

export function compareAuditRows(
  a: Row,
  b: Row,
  col: AuditColumn,
  dir: "asc" | "desc",
): number {
  if (col.numeric) {
    return compareNullableNumber(
      auditNumericValue(a, col),
      auditNumericValue(b, col),
      dir,
    );
  }
  const mult = dir === "asc" ? 1 : -1;
  return auditTextValue(a, col).localeCompare(auditTextValue(b, col)) * mult;
}

export function sortAuditRowsForSubTab(
  subTab: AuditSubTab,
  rows: Row[],
  sortKey: string,
  dir: "asc" | "desc",
): Row[] {
  const spec = SPEC_BY_ID.get(subTab);
  const col = spec?.columns.find((c) => c.key === sortKey);
  if (!col) return rows;
  return rows.toSorted((a, b) => compareAuditRows(a, b, col, dir));
}

function renderAuditCell(
  col: AuditColumn,
  row: Row,
  ctx: AuditRenderContext,
): ReactNode {
  if (col.render) return col.render(row, ctx);
  if (col.numeric) return fmtCount(maybe(row[col.key]));
  return orDash(row[col.key]);
}

const cellClass = (col: AuditColumn): string | undefined => {
  if (col.numeric) return "num";
  if (col.wrap) return "verif-cell-wrap";
  return undefined;
};

function AuditTableHead({
  columns,
  sortKey,
  sortDir,
  onToggle,
}: {
  columns: AuditColumn[];
  sortKey: string;
  sortDir: "asc" | "desc";
  onToggle: (col: AuditColumn) => void;
}) {
  return (
    <thead>
      <tr>
        {columns.map((col) => {
          const isActive = sortKey === col.key;
          const glyph = isActive ? (sortDir === "asc" ? "↑" : "↓") : "↕";
          const ariaSort = isActive
            ? sortDir === "asc"
              ? "ascending"
              : "descending"
            : "none";
          return (
            <th
              key={col.key}
              scope="col"
              className={col.numeric ? "num" : undefined}
              aria-sort={ariaSort}
            >
              <button
                type="button"
                className={
                  isActive ? "spark-sort-btn active" : "spark-sort-btn"
                }
                onClick={() => onToggle(col)}
              >
                {col.tip ? (
                  <HoverTip align="right" underline tip={col.tip}>
                    <span>{col.label}</span>
                  </HoverTip>
                ) : (
                  <span>{col.label}</span>
                )}
                <span className="spark-sort-mark" aria-hidden="true">
                  {glyph}
                </span>
              </button>
            </th>
          );
        })}
      </tr>
    </thead>
  );
}

function AuditTableFoot({
  total,
  visibleCount,
  lowNote,
  expanded,
  onToggle,
}: {
  total: number;
  visibleCount: number;
  lowNote: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (total <= PAGE_LIMIT && !lowNote) return null;
  const remaining = total - visibleCount;
  return (
    <div className="verif-audit-foot">
      <span>
        {lowNote ||
          `Showing ${fmtCount(visibleCount)} of ${fmtCount(total)} rows`}
      </span>
      {total > PAGE_LIMIT && (
        <button type="button" className="verif-more-btn" onClick={onToggle}>
          {expanded
            ? `Show first ${PAGE_LIMIT} rows`
            : `Show the other ${fmtCount(remaining)} rows`}
        </button>
      )}
    </div>
  );
}

function AuditTableBody({
  spec,
  rows,
  totalTaskDurationSec,
}: {
  spec: AuditTableSpec;
  rows: Row[];
  totalTaskDurationSec: number;
}) {
  const { minRateN } = useView();
  const [sortKey, setSortKey] = useState(spec.defaultSortKey);
  const [sortDir, setSortDir] = useState<"asc" | "desc">(spec.defaultSortDir);
  const [expanded, setExpanded] = useState(false);

  if (rows.length === 0) {
    return <p className="empty">{spec.empty}</p>;
  }

  const activeCol =
    spec.columns.find((c) => c.key === sortKey) ?? spec.columns[0]!;
  const sorted = rows.toSorted((a, b) =>
    compareAuditRows(a, b, activeCol, sortDir),
  );
  const visible = expanded ? sorted : sorted.slice(0, PAGE_LIMIT);
  const lowNote = spec.lowSampleNote?.(visible, minRateN) ?? "";
  const renderCtx: AuditRenderContext = { minRateN, totalTaskDurationSec };

  const toggleSort = (col: AuditColumn) => {
    if (sortKey === col.key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
      return;
    }
    setSortKey(col.key);
    setSortDir(col.numeric ? "desc" : "asc");
  };

  const tableClass =
    spec.columns.length >= 10
      ? "verif-audit-table verif-audit-table-dense"
      : "verif-audit-table";

  return (
    <>
      <div
        className="verif-audit-table-wrap"
        tabIndex={0}
        role="region"
        aria-label={spec.tableLabel}
      >
        <table className={tableClass} aria-label={spec.tableLabel}>
          <AuditTableHead
            columns={spec.columns}
            sortKey={sortKey}
            sortDir={sortDir}
            onToggle={toggleSort}
          />
          <tbody>
            {visible.map((row, idx) => (
              <tr key={`${spec.id}-${idx}`}>
                {spec.columns.map((col) => (
                  <td key={col.key} className={cellClass(col)}>
                    {renderAuditCell(col, row, renderCtx)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <AuditTableFoot
        total={rows.length}
        visibleCount={visible.length}
        lowNote={lowNote}
        expanded={expanded}
        onToggle={() => setExpanded((prev) => !prev)}
      />
    </>
  );
}

function AuditSubTabContent({
  subTab,
  spec,
  rows,
  totalTaskDurationSec,
}: {
  subTab: AuditSubTab;
  spec: AuditTableSpec;
  rows: Row[];
  totalTaskDurationSec: number;
}) {
  const view = useView();
  const policyMissing =
    subTab === "denials" ? notApplicable(view, ["guard.policy_blocked"]) : null;
  if (policyMissing) return <NotApplicableNotice entries={policyMissing} />;
  const failed = failedSources(view.errors, spec.source);
  if (failed.length > 0) return <PanelError messages={failed} />;
  const unavailable = unavailableDataset(view, spec.source);
  if (unavailable)
    return <UnavailableCoverageNotice unavailable={unavailable} />;
  return (
    <AuditTableBody
      key={spec.id}
      spec={spec}
      rows={rows}
      totalTaskDurationSec={totalTaskDurationSec}
    />
  );
}

export function isGuardrailsScopeNarrowed(filters: Filters): boolean {
  return (
    filters.bucket_class !== "all" ||
    !filters.include_unattributed ||
    Boolean(filters.project_bucket)
  );
}

export function describeActiveGuardrailScope(filters: Filters): string {
  const parts: string[] = [];
  const cls = filters.bucket_class ?? DEFAULT_BUCKET_CLASS;
  if (filters.project_bucket) {
    parts.push(`project ${filters.project_bucket}`);
  } else if (cls !== "all") {
    parts.push(bucketClassLabel(cls));
  } else {
    parts.push("all categories");
  }
  if (!filters.include_unattributed) {
    parts.push("excluding unattributed");
  }
  return parts.join(", ");
}

function GuardrailsComplianceScopeBanner() {
  const { filters, viewHref, navigate } = useView();
  if (!isGuardrailsScopeNarrowed(filters)) return null;
  const scopeLabel = describeActiveGuardrailScope(filters);
  const expandScope = () => {
    const next: Filters = {
      ...filters,
      bucket_class: "all",
      include_unattributed: true,
      project_bucket: undefined,
    };
    navigate(viewHref("verification", next), next);
  };
  return (
    <div
      className="coverage-caveat-strip"
      role="status"
      aria-label="Guardrail compliance scope notice"
    >
      <span className="coverage-caveat-label">Compliance scope</span>
      <span>
        Scope narrowed to {scopeLabel} — unattributed or non-code-gen guardrail
        events may be hidden.
      </span>
      <button type="button" className="verif-more-btn" onClick={expandScope}>
        Include all categories &amp; unattributed
      </button>
    </div>
  );
}

export function VerificationGuardrailsSection({
  data,
  initialSubTab = "abandoned",
}: {
  data: Record<string, Row[]>;
  initialSubTab?: AuditSubTab | undefined;
}) {
  const view = useView();
  const [subTab, setSubTab] = useState<AuditSubTab>(initialSubTab);
  const spec = SPEC_BY_ID.get(subTab) ?? AUDIT_SPECS[0]!;
  const rows = data[spec.dataKey] ?? [];
  const totalTaskDurationSec = num(
    allRow(data["kpi"] ?? [])["duration_seconds"],
  );
  const showMeta =
    failedSources(view.errors, spec.source).length === 0 &&
    unavailableDataset(view, spec.source) === null &&
    !(subTab === "denials" && notApplicable(view, ["guard.policy_blocked"]));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = AUDIT_SPECS.findIndex((t) => t.id === subTab);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      setSubTab(AUDIT_SPECS[(idx + 1) % AUDIT_SPECS.length]!.id);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setSubTab(
        AUDIT_SPECS[(idx - 1 + AUDIT_SPECS.length) % AUDIT_SPECS.length]!.id,
      );
    }
  };

  return (
    <Section zone="breakdown" dataQ="Q6" hideContributors>
      <Panel
        title="Guardrails and audit tables"
        titleTip="Inspect abandoned red sessions, gate bypass calls, policy denials, verification kinds, lifecycle hooks, and approval decisions."
        signals={[
          "guard.gate_bypass",
          "guard.policy_blocked",
          "verification.abandoned_red",
        ]}
        span={12}
        zone="breakdown"
        dataQ="Q6"
        hideContributors
        chartGuide={AUDIT_GUIDE}
        infoExtra={AUDIT_DATA_NOTE}
      >
        <GuardrailsComplianceScopeBanner />
        <div className="verif-audit-bar">
          <div
            className="aa-subtabs"
            role="tablist"
            aria-label="Guardrail audit tables"
            onKeyDown={onKeyDown}
          >
            {AUDIT_SPECS.map((tab) => {
              const selected = subTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  data-label={tab.label}
                  className={selected ? "aa-subtab active" : "aa-subtab"}
                  onClick={() => setSubTab(tab.id)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
          {showMeta && (
            <span className="verif-audit-meta">
              {rowCountSummary(rows, spec.noun, spec.poolNote)}
            </span>
          )}
        </div>
        <AuditSubTabContent
          subTab={subTab}
          spec={spec}
          rows={rows}
          totalTaskDurationSec={totalTaskDurationSec}
        />
      </Panel>
    </Section>
  );
}
