import { useEffect, useState, type KeyboardEvent } from "react";
import type { Row, ViewId } from "../../contracts";
import {
  HarnessName,
  HoverTip,
  Panel,
  Section,
  SessionLink,
  ViewLink,
  useView,
} from "../../components";
import {
  bucketClassLabel,
  compareNullableNumber,
  errorCategoryLabel,
  fmtCount,
  fmtPct,
  maybe,
  num,
  shortTime,
  shortUuid7,
  toolNameLabel,
} from "../../format";
import {
  categoryColor,
  nextSortState,
  niceHarnessName,
  totalRowsOf,
  type SortDir,
} from "./model";
import { SortTh } from "./sort";

export type LookupSubTab = "signatures" | "loops" | "hosts";
export type LoopScope = "failed_only" | "all";
const LOOKUP_SUBTABS: readonly LookupSubTab[] = [
  "signatures",
  "loops",
  "hosts",
];
const PAGE_LIMIT = 10;

export function readInitialLookupQuery(
  override?: string,
  search?: string,
): string {
  if (override !== undefined) return override;
  const raw =
    search ?? (typeof window === "undefined" ? "" : window.location.search);
  return (new URLSearchParams(raw).get("q") ?? "").trim();
}

function syncLookupQueryUrl(query: string) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const trimmed = query.trim();
  if (trimmed) url.searchParams.set("q", trimmed);
  else url.searchParams.delete("q");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

type SigSortKey =
  | "harness"
  | "tool"
  | "category"
  | "signature"
  | "occurrences"
  | "tasks"
  | "sessions"
  | "exampleSession";

type LoopSortKey =
  | "harness"
  | "exampleSession"
  | "tool"
  | "command"
  | "attempts"
  | "longestRun"
  | "failed"
  | "startedRaw";

type HostSortKey =
  | "hostLabel"
  | "project"
  | "bucketClass"
  | "calls"
  | "envFail"
  | "envRate"
  | "sandbox"
  | "envMissing"
  | "pathNotFound"
  | "timeoutOom"
  | "buildCompile"
  | "hostDenied";

const LOOKUP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Recurring signatures:</strong> normalized failure messages ranked
      by occurrences across all calls; click any session link to inspect the
      full trace.
    </li>
    <li>
      <strong>Repeated call loops:</strong> consecutive identical tool calls
      (longest run ≥ 2) inside a single task, excluding polling wait calls.
    </li>
    <li>
      <strong>Workspace environments:</strong> environment, sandbox, and build
      failures grouped by host and project; click any project to scope Tools to
      that repo.
    </li>
  </ul>
);

function displayHostName(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s || s === "unknown") return "Unattributed host";
  return s;
}

function SessionCell({
  harness,
  session,
  tab,
  from,
  outcome,
}: {
  harness: unknown;
  session: unknown;
  tab?: string | undefined;
  from?: ViewId | undefined;
  outcome?: string | undefined;
}) {
  const id = String(session ?? "").trim();
  if (!id) return null;
  return (
    <SessionLink
      harness={harness}
      session={id}
      tab={tab}
      from={from}
      outcome={outcome}
      showCopy
    >
      {`Session ${shortUuid7(id)}`}
    </SessionLink>
  );
}

function CopySignatureButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="copy-id"
      aria-label="Copy full signature"
      onClick={(event) => {
        event.stopPropagation();
        navigator.clipboard?.writeText(value).catch(() => undefined);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function SignatureCell({
  signature,
  expanded,
  onToggle,
}: {
  signature: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  if (!signature) return null;
  return (
    <div className="tools-sig-cell">
      <span
        className={expanded ? "tools-sig-text is-expanded" : "tools-sig-text"}
        title={expanded ? undefined : signature}
      >
        {signature}
      </span>
      <span className="tools-sig-actions">
        <button
          type="button"
          className="tools-sig-btn"
          aria-expanded={expanded}
          aria-label={
            expanded ? "Collapse full signature" : "Expand full signature"
          }
          onClick={onToggle}
        >
          {expanded ? "Collapse" : "Expand"}
        </button>
        <CopySignatureButton value={signature} />
      </span>
    </div>
  );
}

type SigItem = {
  key: string;
  harness: string;
  harnessLabel: string;
  rawTool: string;
  toolLabel: string;
  rawCat: string;
  catLabel: string;
  signature: string;
  occurrences: number;
  tasks: number;
  sessions: number;
  exampleSession: string;
};

function toSigItem(row: Row, idx: number): SigItem {
  const harness = String(row["harness"] ?? "");
  const rawTool = String(row["tool"] ?? "");
  const rawCat = String(row["error_category"] ?? "");
  const signature = String(row["signature"] ?? "").trim();
  return {
    key: `${harness}-${rawTool}-${idx}`,
    harness,
    harnessLabel: niceHarnessName(harness),
    rawTool,
    toolLabel: toolNameLabel(rawTool),
    rawCat,
    catLabel: errorCategoryLabel(rawCat),
    signature,
    occurrences: num(row["occurrences"]),
    tasks: num(row["tasks"]),
    sessions: num(row["sessions"]),
    exampleSession: String(row["example_session"] ?? "").trim(),
  };
}

function compareSig(a: SigItem, b: SigItem, key: SigSortKey): number {
  if (key === "harness") return a.harnessLabel.localeCompare(b.harnessLabel);
  if (key === "tool") return a.toolLabel.localeCompare(b.toolLabel);
  if (key === "category") return a.catLabel.localeCompare(b.catLabel);
  if (key === "signature") return a.signature.localeCompare(b.signature);
  if (key === "exampleSession") {
    return a.exampleSession.localeCompare(b.exampleSession);
  }
  return a[key] - b[key];
}

function SignaturesTable({
  rows,
  showAll,
  initialExpandedKeys = [],
}: {
  rows: Row[];
  showAll: boolean;
  initialExpandedKeys?: readonly string[] | undefined;
}) {
  const [sort, setSort] = useState<{ key: SigSortKey; dir: SortDir }>({
    key: "occurrences",
    dir: "desc",
  });
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(
    () => new Set(initialExpandedKeys),
  );
  const onSort = (key: SigSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));
  const toggleSignature = (key: string) =>
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const factor = sort.dir === "desc" ? -1 : 1;
  const sorted = rows
    .map(toSigItem)
    .toSorted((a, b) => compareSig(a, b, sort.key) * factor);
  const visible = showAll ? sorted : sorted.slice(0, PAGE_LIMIT);

  if (visible.length === 0) {
    return (
      <p className="empty">
        No matching failure signatures in the selected range.
      </p>
    );
  }

  return (
    <div className="tools-table-wrap">
      <table
        className="tools-lookup-table tools-sig-table"
        aria-label="Recurring signatures"
      >
        <thead>
          <tr>
            <SortTh
              label="Harness"
              colKey="harness"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
            <SortTh
              label="Tool"
              colKey="tool"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
            <SortTh
              label="Category"
              colKey="category"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
            <SortTh
              label="Signature"
              colKey="signature"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
            <SortTh
              label="Count"
              colKey="occurrences"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="Tasks"
              colKey="tasks"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="Sessions"
              colKey="sessions"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="Example session"
              colKey="exampleSession"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
          </tr>
        </thead>
        <tbody>
          {visible.map((item) => (
            <tr key={item.key}>
              <td title={item.harnessLabel}>
                <span className="tools-sig-harness">
                  <HarnessName value={item.harness} />
                </span>
              </td>
              <td title={`${item.toolLabel} (${item.rawTool})`}>
                <span className="tools-sig-tool">{item.toolLabel}</span>
              </td>
              <td title={item.catLabel}>
                <span className="tools-cat-name-wrap tools-sig-cat">
                  <span
                    className="tools-swatch"
                    style={{ background: categoryColor(item.rawCat) }}
                    aria-hidden="true"
                  />
                  <span className="tools-sig-cat-text">{item.catLabel}</span>
                </span>
              </td>
              <td className="tools-sig-td">
                <SignatureCell
                  signature={item.signature}
                  expanded={expandedKeys.has(item.key)}
                  onToggle={() => toggleSignature(item.key)}
                />
              </td>
              <td className="tools-num">{fmtCount(item.occurrences)}</td>
              <td className="tools-num">{fmtCount(item.tasks)}</td>
              <td
                className="tools-num"
                title={`${fmtCount(item.sessions)} sessions`}
              >
                {fmtCount(item.sessions)}
              </td>
              <td
                className="tools-sig-session-td"
                title={item.exampleSession || undefined}
              >
                <SessionCell
                  harness={item.harness}
                  session={item.exampleSession}
                  tab="calls"
                  from="tools"
                  outcome="failed"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type LoopItem = {
  key: string;
  harness: string;
  harnessLabel: string;
  exampleSession: string;
  rawTool: string;
  toolLabel: string;
  command: string;
  attempts: number;
  longestRun: number;
  failed: number;
  startedRaw: string;
  startedText: string;
};

function toLoopItem(row: Row, idx: number): LoopItem {
  const harness = String(row["harness"] ?? "");
  const rawTool = String(row["tool"] ?? "");
  const startedRaw = String(row["started"] ?? "");
  return {
    key: `${harness}-${rawTool}-${startedRaw}-${idx}`,
    harness,
    harnessLabel: niceHarnessName(harness),
    exampleSession: String(row["example_session"] ?? "").trim(),
    rawTool,
    toolLabel: toolNameLabel(rawTool),
    command: String(row["command"] ?? "").trim(),
    attempts: num(row["attempts"]),
    longestRun: num(row["longest_run"]),
    failed: num(row["failed"]),
    startedRaw,
    startedText: shortTime(startedRaw),
  };
}

export function resolveLoopScope(
  rows: Row[],
  requested: LoopScope,
): {
  effectiveScope: LoopScope;
  failingCount: number;
  scopedRows: Row[];
} {
  const failing = rows.filter((row) => num(row["failed"]) > 0);
  const failingCount = failing.length;
  const effectiveScope: LoopScope = failingCount > 0 ? requested : "all";
  return {
    effectiveScope,
    failingCount,
    scopedRows: effectiveScope === "failed_only" ? failing : rows,
  };
}

function compareLoop(a: LoopItem, b: LoopItem, key: LoopSortKey): number {
  if (key === "harness") return a.harnessLabel.localeCompare(b.harnessLabel);
  if (key === "exampleSession") {
    return a.exampleSession.localeCompare(b.exampleSession);
  }
  if (key === "tool") return a.toolLabel.localeCompare(b.toolLabel);
  if (key === "command") return a.command.localeCompare(b.command);
  if (key === "startedRaw") return a.startedRaw.localeCompare(b.startedRaw);
  const diff = a[key] - b[key];
  if (diff !== 0) return diff;
  return (
    a.failed - b.failed ||
    a.longestRun - b.longestRun ||
    a.attempts - b.attempts
  );
}

export function sortLoopRows(
  rows: Row[],
  sort: { key: LoopSortKey; dir: SortDir } = { key: "failed", dir: "desc" },
): LoopItem[] {
  const factor = sort.dir === "desc" ? -1 : 1;
  return rows
    .map(toLoopItem)
    .toSorted((a, b) => compareLoop(a, b, sort.key) * factor);
}

function LoopsTable({
  rows,
  showAll,
  fallbackNote,
}: {
  rows: Row[];
  showAll: boolean;
  fallbackNote?: string | undefined;
}) {
  const [sort, setSort] = useState<{ key: LoopSortKey; dir: SortDir }>({
    key: "failed",
    dir: "desc",
  });
  const onSort = (key: LoopSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));
  const sorted = sortLoopRows(rows, sort);
  const hasCommand = sorted.some((item) => item.command !== "");
  const visible = showAll ? sorted : sorted.slice(0, PAGE_LIMIT);

  if (visible.length === 0) {
    return (
      <p className="empty">
        No matching consecutive repeated tool call loops (longest run ≥ 2) in
        the selected range.
      </p>
    );
  }

  return (
    <>
      {fallbackNote && (
        <p className="tools-loop-fallback-note" role="status">
          {fallbackNote}
        </p>
      )}
      <div className="tools-table-wrap">
        <table className="tools-lookup-table" aria-label="Repeated call loops">
          <thead>
            <tr>
              <SortTh
                label="Harness"
                colKey="harness"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              <SortTh
                label="Session"
                colKey="exampleSession"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              <SortTh
                label="Tool"
                colKey="tool"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              {hasCommand && (
                <SortTh
                  label="Command"
                  colKey="command"
                  sort={sort}
                  onSort={onSort}
                  defaultDir="asc"
                />
              )}
              <SortTh
                label="Attempts"
                colKey="attempts"
                sort={sort}
                onSort={onSort}
                align="right"
                tip="Total invocations of this repeated tool pattern inside the task, including non-consecutive retries."
              />
              <SortTh
                label="Longest run"
                colKey="longestRun"
                sort={sort}
                onSort={onSort}
                align="right"
                tip="Longest consecutive streak of identical tool calls (≥ 2); loops can occur even with 0 failed calls."
              />
              <SortTh
                label="Failed"
                colKey="failed"
                sort={sort}
                onSort={onSort}
                align="right"
              />
              <SortTh
                label="Started (UTC)"
                colKey="startedRaw"
                sort={sort}
                onSort={onSort}
              />
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr key={item.key}>
                <td>
                  <HarnessName value={item.harness} />
                </td>
                <td>
                  <SessionCell
                    harness={item.harness}
                    session={item.exampleSession}
                    tab="calls"
                    from="tools"
                    outcome={item.failed > 0 ? "failed" : undefined}
                  />
                </td>
                <td title={item.rawTool}>{item.toolLabel}</td>
                {hasCommand && (
                  <td>
                    {item.command ? (
                      <span className="tools-cell-trunc" title={item.command}>
                        {item.command}
                      </span>
                    ) : (
                      ""
                    )}
                  </td>
                )}
                <td className="tools-num">{fmtCount(item.attempts)}</td>
                <td className="tools-num">{fmtCount(item.longestRun)}</td>
                <td className="tools-num">{fmtCount(item.failed)}</td>
                <td>{item.startedText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

type HostItem = {
  key: string;
  rawHost: string;
  hostLabel: string;
  unattributed: boolean;
  project: string;
  bucketClass: string;
  calls: number;
  envFail: number;
  envRate: number | null;
  thin: boolean;
  sandbox: number;
  envMissing: number;
  pathNotFound: number;
  timeoutOom: number;
  buildCompile: number;
  hostDenied: number;
  hostOutcomes: number;
};

function toHostItem(row: Row, idx: number, minRateN: number): HostItem {
  const rawHost = String(row["host_name"] ?? "").trim();
  const unattributed = !rawHost || rawHost === "unknown";
  const calls = num(row["tool_calls"]);
  return {
    key: `${rawHost || "unknown"}-${String(row["project_bucket"] ?? "")}-${idx}`,
    rawHost: unattributed ? "unknown" : rawHost,
    hostLabel: displayHostName(rawHost),
    unattributed,
    project: String(row["project_bucket"] ?? "").trim(),
    bucketClass: bucketClassLabel(row["bucket_class"]),
    calls,
    envFail: num(row["env_failures"]),
    envRate: maybe(row["env_failure_rate"]),
    thin: calls < minRateN,
    sandbox: num(row["permission_sandbox"]),
    envMissing: num(row["env_missing"]),
    pathNotFound: num(row["path_not_found"]),
    timeoutOom: num(row["timeout_oom"]),
    buildCompile: num(row["build_compile"]),
    hostDenied: num(row["host_sandbox_denied"]),
    hostOutcomes: num(row["host_sandbox_outcomes"]),
  };
}

function compareHost(
  a: HostItem,
  b: HostItem,
  key: HostSortKey,
  dir: SortDir,
): number {
  const factor = dir === "desc" ? -1 : 1;
  if (key === "hostLabel")
    return a.hostLabel.localeCompare(b.hostLabel) * factor;
  if (key === "project") return a.project.localeCompare(b.project) * factor;
  if (key === "bucketClass")
    return a.bucketClass.localeCompare(b.bucketClass) * factor;
  return compareNullableNumber(a[key], b[key], dir);
}

function HostNameCell({ item }: { item: HostItem }) {
  if (!item.unattributed) {
    return (
      <span className="bucket-key tools-host-name" title={item.hostLabel}>
        {item.hostLabel}
      </span>
    );
  }
  return (
    <HoverTip
      align="left"
      underline
      tip="Tool or policy-block events without a recorded host_name attribute."
    >
      <span
        className="bucket-key tools-host-name"
        title={item.hostLabel}
        tabIndex={0}
      >
        {item.hostLabel}
      </span>
    </HoverTip>
  );
}

function HostProjectCell({ project }: { project: string }) {
  if (!project) return null;
  return (
    <ViewLink
      view="tools"
      filterPatch={{ project_bucket: project }}
      ariaLabel={`Filter Tools to ${project}`}
    >
      <span className="tools-host-project" title={project}>
        {project}
      </span>
    </ViewLink>
  );
}

function HostsTable({ rows, showAll }: { rows: Row[]; showAll: boolean }) {
  const { minRateN } = useView();
  const [sort, setSort] = useState<{ key: HostSortKey; dir: SortDir }>({
    key: "envFail",
    dir: "desc",
  });
  const onSort = (key: HostSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));
  const sorted = rows
    .map((row, idx) => toHostItem(row, idx, minRateN))
    .toSorted((a, b) => compareHost(a, b, sort.key, sort.dir));
  const visible = showAll ? sorted : sorted.slice(0, PAGE_LIMIT);

  if (visible.length === 0) {
    return (
      <p className="empty">
        No matching environment, build, or sandbox failures in the selected
        range.
      </p>
    );
  }

  return (
    <div className="tools-table-wrap">
      <table
        className="tools-lookup-table tools-hosts-table"
        aria-label="Environment failures by host"
      >
        <thead>
          <tr>
            <SortTh
              label="Host"
              colKey="hostLabel"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
            <SortTh
              label="Project"
              colKey="project"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
            <SortTh
              label="Class"
              colKey="bucketClass"
              sort={sort}
              onSort={onSort}
              defaultDir="asc"
            />
            <SortTh
              label="Calls"
              colKey="calls"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="Env fail"
              colKey="envFail"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="Env rate"
              colKey="envRate"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="Sandbox"
              colKey="sandbox"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="No env"
              colKey="envMissing"
              sort={sort}
              onSort={onSort}
              align="right"
              tip="Missing packages, binaries, virtualenvs, or environment variables."
            />
            <SortTh
              label="No path"
              colKey="pathNotFound"
              sort={sort}
              onSort={onSort}
              align="right"
              tip="Missing files or directories referenced by tool calls."
            />
            <SortTh
              label="Timeout"
              colKey="timeoutOom"
              sort={sort}
              onSort={onSort}
              align="right"
              tip="Commands aborted by timeout limits or out-of-memory kills."
            />
            <SortTh
              label="Build"
              colKey="buildCompile"
              sort={sort}
              onSort={onSort}
              align="right"
            />
            <SortTh
              label="Denied / checks"
              colKey="hostDenied"
              sort={sort}
              onSort={onSort}
              align="right"
              tip="Host sandbox denials out of evaluated host sandbox policy checks."
            />
          </tr>
        </thead>
        <tbody>
          {visible.map((item) => (
            <tr key={item.key}>
              <td>
                <HostNameCell item={item} />
              </td>
              <td>
                <HostProjectCell project={item.project} />
              </td>
              <td>
                <span className="tools-host-class" title={item.bucketClass}>
                  {item.bucketClass}
                </span>
              </td>
              <td className="tools-num">{fmtCount(item.calls)}</td>
              <td className="tools-num">{fmtCount(item.envFail)}</td>
              <td
                className={
                  item.thin ? "tools-num tools-muted-rate" : "tools-num"
                }
              >
                {fmtPct(item.envRate)}
              </td>
              <td className="tools-num">{fmtCount(item.sandbox)}</td>
              <td className="tools-num">{fmtCount(item.envMissing)}</td>
              <td className="tools-num">{fmtCount(item.pathNotFound)}</td>
              <td className="tools-num">{fmtCount(item.timeoutOom)}</td>
              <td className="tools-num">{fmtCount(item.buildCompile)}</td>
              <td
                className="tools-num"
                title={
                  item.hostOutcomes > 0
                    ? `${fmtCount(item.hostDenied)} denied of ${fmtCount(item.hostOutcomes)} host sandbox policy checks`
                    : undefined
                }
              >
                {item.hostOutcomes > 0
                  ? `${fmtCount(item.hostDenied)} / ${fmtCount(item.hostOutcomes)}`
                  : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function distinctHosts(rows: Row[]): { key: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const row of rows) {
    const raw = String(row["host_name"] ?? "").trim();
    const key = !raw || raw === "unknown" ? "unknown" : raw;
    if (!seen.has(key)) seen.set(key, displayHostName(key));
  }
  return [...seen.entries()]
    .map(([key, label]) => ({ key, label }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

function filterRowsByCandidates(
  rows: Row[],
  query: string,
  candidatesOf: (row: Row) => string[],
): Row[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) =>
    candidatesOf(row).some((text) => text.toLowerCase().includes(needle)),
  );
}

function signatureSearchCandidates(row: Row): string[] {
  const harness = String(row["harness"] ?? "");
  const tool = String(row["tool"] ?? "");
  const category = String(row["error_category"] ?? "");
  return [
    harness,
    niceHarnessName(harness),
    tool,
    toolNameLabel(tool),
    category,
    errorCategoryLabel(category),
    String(row["signature"] ?? ""),
    String(row["example_session"] ?? ""),
  ];
}

function loopSearchCandidates(row: Row): string[] {
  const harness = String(row["harness"] ?? "");
  const tool = String(row["tool"] ?? "");
  return [
    harness,
    niceHarnessName(harness),
    tool,
    toolNameLabel(tool),
    String(row["command"] ?? ""),
    String(row["example_session"] ?? ""),
  ];
}

function hostSearchCandidates(row: Row): string[] {
  const rawHost = String(row["host_name"] ?? "");
  const rawClass = String(row["bucket_class"] ?? "");
  return [
    rawHost,
    displayHostName(rawHost),
    String(row["project_bucket"] ?? ""),
    rawClass,
    bucketClassLabel(rawClass),
  ];
}

function filterHostRows(rows: Row[], hostFilter: string, query: string): Row[] {
  const byHost = hostFilter
    ? rows.filter((row) => {
        const raw = String(row["host_name"] ?? "").trim();
        const key = !raw || raw === "unknown" ? "unknown" : raw;
        return key === hostFilter;
      })
    : rows;
  return filterRowsByCandidates(byHost, query, hostSearchCandidates);
}

function LookupSubTabs({
  active,
  onSelect,
}: {
  active: LookupSubTab;
  onSelect: (tab: LookupSubTab) => void;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = LOOKUP_SUBTABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      onSelect(LOOKUP_SUBTABS[(idx + 1) % LOOKUP_SUBTABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      onSelect(
        LOOKUP_SUBTABS[
          (idx - 1 + LOOKUP_SUBTABS.length) % LOOKUP_SUBTABS.length
        ]!,
      );
    }
  };
  const items: { id: LookupSubTab; label: string }[] = [
    { id: "signatures", label: "Recurring signatures" },
    { id: "loops", label: "Repeated call loops" },
    { id: "hosts", label: "Workspace environments" },
  ];
  return (
    <div
      className="aa-subtabs"
      role="tablist"
      aria-label="Diagnostic lookup tables"
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={active === item.id}
          tabIndex={active === item.id ? 0 : -1}
          data-label={item.label}
          className={active === item.id ? "aa-subtab active" : "aa-subtab"}
          onClick={() => onSelect(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

const SUBTAB_CONFIG: Record<
  LookupSubTab,
  {
    source: string;
    ariaLabel: string;
    placeholder: string;
  }
> = {
  signatures: {
    source: "signatures",
    ariaLabel: "Search recurring signatures",
    placeholder: "Search signatures…",
  },
  loops: {
    source: "repeated_calls",
    ariaLabel: "Search repeated call loops",
    placeholder: "Search loops…",
  },
  hosts: {
    source: "env_by_host",
    ariaLabel: "Search hosts or projects",
    placeholder: "Search host or project…",
  },
};

function lookupDisclosureText(opts: {
  subTab: LookupSubTab;
  shown: number;
  filtered: number;
  loaded: number;
  total: number;
}): string {
  const { subTab, shown, loaded, total } = opts;
  const cap = loaded < total ? ` (top ${fmtCount(loaded)} loaded)` : "";
  if (subTab === "signatures") {
    return `Showing ${fmtCount(shown)} of ${fmtCount(total)} distinct signatures · all calls incl. subagents${cap}`;
  }
  if (subTab === "loops") {
    return `Showing ${fmtCount(shown)} of ${fmtCount(total)} consecutive loops · all calls incl. subagents${cap}`;
  }
  return `Showing ${fmtCount(shown)} of ${fmtCount(total)} host-project rows · all calls incl. subagents${cap}`;
}

function HostSelectFilter({
  options,
  value,
  onChange,
}: {
  options: { key: string; label: string }[];
  value: string;
  onChange: (next: string) => void;
}) {
  if (options.length <= 1) return null;
  return (
    <select
      className="tools-select"
      aria-label="Filter by host"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">All hosts ({options.length})</option>
      {options.map((h) => (
        <option key={h.key} value={h.key}>
          {h.label}
        </option>
      ))}
    </select>
  );
}

function LoopScopeToggle({
  scope,
  onSelect,
}: {
  scope: LoopScope;
  onSelect: (next: LoopScope) => void;
}) {
  return (
    <div
      className="aa-segmented tools-panel-lens"
      role="group"
      aria-label="Repeated call loop filter"
    >
      <button
        type="button"
        className={scope === "failed_only" ? "aa-seg-btn active" : "aa-seg-btn"}
        aria-pressed={scope === "failed_only"}
        onClick={() => onSelect("failed_only")}
      >
        Failed loops only
      </button>
      <button
        type="button"
        className={scope === "all" ? "aa-seg-btn active" : "aa-seg-btn"}
        aria-pressed={scope === "all"}
        onClick={() => onSelect("all")}
      >
        All loops (incl. 0-failed)
      </button>
    </div>
  );
}

function ActiveLookupTable({
  subTab,
  filteredSigs,
  filteredLoops,
  filteredHosts,
  showAll,
  loopFallbackNote,
  initialExpandedSignatures,
}: {
  subTab: LookupSubTab;
  filteredSigs: Row[];
  filteredLoops: Row[];
  filteredHosts: Row[];
  showAll: boolean;
  loopFallbackNote?: string | undefined;
  initialExpandedSignatures?: readonly string[] | undefined;
}) {
  if (subTab === "signatures") {
    return (
      <SignaturesTable
        rows={filteredSigs}
        showAll={showAll}
        initialExpandedKeys={initialExpandedSignatures}
      />
    );
  }
  if (subTab === "loops") {
    return (
      <LoopsTable
        rows={filteredLoops}
        showAll={showAll}
        fallbackNote={loopFallbackNote}
      />
    );
  }
  return <HostsTable rows={filteredHosts} showAll={showAll} />;
}

function LookupFooterBar({
  subTab,
  shown,
  filtered,
  loaded,
  total,
  canToggle,
  showAll,
  onToggle,
}: {
  subTab: LookupSubTab;
  shown: number;
  filtered: number;
  loaded: number;
  total: number;
  canToggle: boolean;
  showAll: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="tools-footer-bar">
      <span>
        {lookupDisclosureText({ subTab, shown, filtered, loaded, total })}
      </span>
      {canToggle && (
        <button type="button" className="pm-inline-switch" onClick={onToggle}>
          {showAll
            ? `Show top ${PAGE_LIMIT}`
            : `Show all ${fmtCount(filtered)} loaded`}
        </button>
      )}
    </div>
  );
}

function buildLookupState(args: {
  data: Record<string, Row[]>;
  subTab: LookupSubTab;
  query: string;
  hostFilter: string;
  loopScope: LoopScope;
}) {
  const { data, subTab, query, hostFilter, loopScope } = args;
  const signatures = data["signatures"] ?? [];
  const repeated = data["repeated_calls"] ?? [];
  const envByHost = data["env_by_host"] ?? [];
  const sigTotal = totalRowsOf(signatures);
  const repTotal = totalRowsOf(repeated);
  const hostTotal = totalRowsOf(envByHost);
  const loopView = resolveLoopScope(repeated, loopScope);
  const loopFallbackNote =
    repeated.length > 0 && loopView.failingCount === 0
      ? `No failing loops in the selected range — showing all ${fmtCount(repeated.length)} loops (incl. 0-failed).`
      : undefined;
  const filteredSigs = filterRowsByCandidates(
    signatures,
    query,
    signatureSearchCandidates,
  );
  const filteredLoops = filterRowsByCandidates(
    loopView.scopedRows,
    query,
    loopSearchCandidates,
  );
  const filteredHosts = filterHostRows(envByHost, hostFilter, query);
  const active = {
    signatures: {
      rows: filteredSigs,
      loaded: signatures.length,
      total: sigTotal,
    },
    loops: { rows: filteredLoops, loaded: repeated.length, total: repTotal },
    hosts: { rows: filteredHosts, loaded: envByHost.length, total: hostTotal },
  }[subTab];
  return {
    sigTotal,
    repTotal,
    hostOptions: distinctHosts(envByHost),
    effectiveLoopScope: loopView.effectiveScope,
    failingLoopCount: loopView.failingCount,
    loopFallbackNote,
    filteredSigs,
    filteredLoops,
    filteredHosts,
    active,
  };
}

function LookupToolbarControls({
  subTab,
  failingLoopCount,
  effectiveLoopScope,
  onLoopScopeChange,
  hostOptions,
  hostFilter,
  onHostFilterChange,
  query,
  onQueryChange,
  ariaLabel,
  placeholder,
}: {
  subTab: LookupSubTab;
  failingLoopCount: number;
  effectiveLoopScope: LoopScope;
  onLoopScopeChange: (next: LoopScope) => void;
  hostOptions: { key: string; label: string }[];
  hostFilter: string;
  onHostFilterChange: (next: string) => void;
  query: string;
  onQueryChange: (next: string) => void;
  ariaLabel: string;
  placeholder: string;
}) {
  return (
    <div className="tools-toolbar-right">
      {subTab === "loops" && failingLoopCount > 0 && (
        <LoopScopeToggle
          scope={effectiveLoopScope}
          onSelect={onLoopScopeChange}
        />
      )}
      {subTab === "hosts" && (
        <HostSelectFilter
          options={hostOptions}
          value={hostFilter}
          onChange={onHostFilterChange}
        />
      )}
      <input
        type="search"
        className="tools-search-input"
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
      />
    </div>
  );
}

export function ToolsLookupSection({
  data,
  initialSubTab = "signatures",
  initialLoopScope = "failed_only",
  initialQuery,
  initialExpandedSignatures,
}: {
  data: Record<string, Row[]>;
  initialSubTab?: LookupSubTab | undefined;
  initialLoopScope?: LoopScope | undefined;
  initialQuery?: string | undefined;
  initialExpandedSignatures?: readonly string[] | undefined;
}) {
  const [subTab, setSubTab] = useState<LookupSubTab>(initialSubTab);
  const [query, setQuery] = useState(() =>
    readInitialLookupQuery(initialQuery),
  );
  useEffect(() => {
    if (typeof window === "undefined" || initialQuery !== undefined) return;
    const onPopState = () => setQuery(readInitialLookupQuery());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [initialQuery]);
  const [hostFilter, setHostFilter] = useState("");
  const [loopScope, setLoopScope] = useState<LoopScope>(initialLoopScope);
  const [showAll, setShowAll] = useState(false);

  const state = buildLookupState({
    data,
    subTab,
    query,
    hostFilter,
    loopScope,
  });
  const cfg = SUBTAB_CONFIG[subTab];
  const hasSearch = query.trim().length > 0 || hostFilter !== "";
  const effectiveAll = showAll || hasSearch;
  const shownCount = effectiveAll
    ? state.active.rows.length
    : Math.min(PAGE_LIMIT, state.active.rows.length);

  const updateQuery = (next: string) => {
    setQuery(next);
    syncLookupQueryUrl(next);
  };

  const switchSubTab = (next: LookupSubTab) => {
    setSubTab(next);
    updateQuery("");
    setHostFilter("");
    setLoopScope("failed_only");
    setShowAll(false);
  };

  return (
    <Section zone="breakdown" dataQ="Q12" hideContributors>
      <Panel
        title="Signatures & workspace environments"
        titleTip="Inspect exact recurring error messages, repeated identical call loops, and per-host workspace blockers in the selected window."
        source={cfg.source}
        signals={["tools.failure_rate", "tools.env_failures"]}
        span={12}
        zone="breakdown"
        dataQ="Q12"
        hideContributors
        chartGuide={LOOKUP_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Recurring signatures:</strong> normalized failure messages
              grouped by harness, tool, and signature hash (top 30 loaded of{" "}
              {fmtCount(state.sigTotal)}).
            </li>
            <li>
              <strong>Repeated call loops:</strong> identical consecutive tool
              calls (longest run ≥ 2) within a single task, excluding polling
              waits (top 25 loaded of {fmtCount(state.repTotal)}).
            </li>
            <li>
              <strong>Workspace environments:</strong> host × project rows with
              permission/sandbox, missing env, missing path, timeout/OOM, or
              build failures across all calls including subagents.
            </li>
          </ul>
        }
      >
        <div className="aa-drag-block">
          <div className="tools-panel-toolbar">
            <LookupSubTabs active={subTab} onSelect={switchSubTab} />
            <LookupToolbarControls
              subTab={subTab}
              failingLoopCount={state.failingLoopCount}
              effectiveLoopScope={state.effectiveLoopScope}
              onLoopScopeChange={setLoopScope}
              hostOptions={state.hostOptions}
              hostFilter={hostFilter}
              onHostFilterChange={setHostFilter}
              query={query}
              onQueryChange={updateQuery}
              ariaLabel={cfg.ariaLabel}
              placeholder={cfg.placeholder}
            />
          </div>

          <ActiveLookupTable
            subTab={subTab}
            filteredSigs={state.filteredSigs}
            filteredLoops={state.filteredLoops}
            filteredHosts={state.filteredHosts}
            showAll={effectiveAll}
            loopFallbackNote={state.loopFallbackNote}
            initialExpandedSignatures={initialExpandedSignatures}
          />

          <LookupFooterBar
            subTab={subTab}
            shown={shownCount}
            filtered={state.active.rows.length}
            loaded={state.active.loaded}
            total={state.active.total}
            canToggle={!hasSearch && state.active.rows.length > PAGE_LIMIT}
            showAll={showAll}
            onToggle={() => setShowAll((prev) => !prev)}
          />
        </div>
      </Panel>
    </Section>
  );
}
