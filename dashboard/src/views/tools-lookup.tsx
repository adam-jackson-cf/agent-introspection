import { useState, type KeyboardEvent } from "react";
import type { Row } from "../contracts";
import {
  HarnessName,
  HoverTip,
  Panel,
  Section,
  SessionLink,
  ViewLink,
  useView,
} from "../components";
import {
  bucketClassLabel,
  errorCategoryLabel,
  fmtCount,
  fmtPct,
  maybe,
  num,
  shortTime,
  shortUuid7,
  toolNameLabel,
} from "../format";
import {
  categoryColor,
  nextSortState,
  niceHarnessName,
  totalRowsOf,
  type SortDir,
} from "./tools-helpers";
import { SortTh } from "./tools-sort";

export type LookupSubTab = "signatures" | "loops" | "hosts";
const LOOKUP_SUBTABS: readonly LookupSubTab[] = [
  "signatures",
  "loops",
  "hosts",
];
const PAGE_LIMIT = 10;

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
}: {
  harness: unknown;
  session: unknown;
}) {
  const id = String(session ?? "").trim();
  if (!id) return null;
  return (
    <SessionLink harness={harness} session={id} showCopy>
      {`Session ${shortUuid7(id)}`}
    </SessionLink>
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

function SignaturesTable({ rows, showAll }: { rows: Row[]; showAll: boolean }) {
  const [sort, setSort] = useState<{ key: SigSortKey; dir: SortDir }>({
    key: "occurrences",
    dir: "desc",
  });
  const onSort = (key: SigSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));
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
      <table className="tools-lookup-table" aria-label="Recurring signatures">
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
              <td>
                <HarnessName value={item.harness} />
              </td>
              <td title={item.rawTool}>{item.toolLabel}</td>
              <td>
                <span className="tools-cat-name-wrap">
                  <span
                    className="tools-swatch"
                    style={{ background: categoryColor(item.rawCat) }}
                    aria-hidden="true"
                  />
                  <span>{item.catLabel}</span>
                </span>
              </td>
              <td>
                <span className="tools-cell-trunc" title={item.signature}>
                  {item.signature}
                </span>
              </td>
              <td className="tools-num">{fmtCount(item.occurrences)}</td>
              <td className="tools-num">{fmtCount(item.tasks)}</td>
              <td className="tools-num">{fmtCount(item.sessions)}</td>
              <td>
                <SessionCell
                  harness={item.harness}
                  session={item.exampleSession}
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
  return a.attempts - b.attempts || a.failed - b.failed;
}

function LoopsTable({ rows, showAll }: { rows: Row[]; showAll: boolean }) {
  const [sort, setSort] = useState<{ key: LoopSortKey; dir: SortDir }>({
    key: "longestRun",
    dir: "desc",
  });
  const onSort = (key: LoopSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));
  const factor = sort.dir === "desc" ? -1 : 1;
  const items = rows.map(toLoopItem);
  const hasCommand = items.some((item) => item.command !== "");
  const sorted = items.toSorted((a, b) => compareLoop(a, b, sort.key) * factor);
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

function compareHost(a: HostItem, b: HostItem, key: HostSortKey): number {
  if (key === "hostLabel") return a.hostLabel.localeCompare(b.hostLabel);
  if (key === "project") return a.project.localeCompare(b.project);
  if (key === "bucketClass") return a.bucketClass.localeCompare(b.bucketClass);
  const av = a[key] ?? -1;
  const bv = b[key] ?? -1;
  return av - bv;
}

function HostNameCell({ item }: { item: HostItem }) {
  if (!item.unattributed) {
    return <span className="bucket-key">{item.hostLabel}</span>;
  }
  return (
    <HoverTip
      align="left"
      underline
      tip="Tool or policy-block events without a recorded host_name attribute."
    >
      <span className="bucket-key" tabIndex={0}>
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
  const factor = sort.dir === "desc" ? -1 : 1;
  const sorted = rows
    .map((row, idx) => toHostItem(row, idx, minRateN))
    .toSorted((a, b) => compareHost(a, b, sort.key) * factor);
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
              <td>{item.bucketClass}</td>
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
              <td className="tools-num">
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

function filterLookupRows(rows: Row[], query: string, keys: string[]): Row[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) =>
    keys.some((k) =>
      String(row[k] ?? "")
        .toLowerCase()
        .includes(needle),
    ),
  );
}

function filterHostRows(rows: Row[], hostFilter: string, query: string): Row[] {
  const byHost = hostFilter
    ? rows.filter((row) => {
        const raw = String(row["host_name"] ?? "").trim();
        const key = !raw || raw === "unknown" ? "unknown" : raw;
        return key === hostFilter;
      })
    : rows;
  return filterLookupRows(byHost, query, [
    "host_name",
    "project_bucket",
    "bucket_class",
  ]);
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

function ActiveLookupTable({
  subTab,
  filteredSigs,
  filteredLoops,
  filteredHosts,
  showAll,
}: {
  subTab: LookupSubTab;
  filteredSigs: Row[];
  filteredLoops: Row[];
  filteredHosts: Row[];
  showAll: boolean;
}) {
  if (subTab === "signatures") {
    return <SignaturesTable rows={filteredSigs} showAll={showAll} />;
  }
  if (subTab === "loops") {
    return <LoopsTable rows={filteredLoops} showAll={showAll} />;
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

export function ToolsLookupSection({
  data,
  initialSubTab = "signatures",
}: {
  data: Record<string, Row[]>;
  initialSubTab?: LookupSubTab | undefined;
}) {
  const [subTab, setSubTab] = useState<LookupSubTab>(initialSubTab);
  const [query, setQuery] = useState("");
  const [hostFilter, setHostFilter] = useState("");
  const [showAll, setShowAll] = useState(false);

  const signatures = data["signatures"] ?? [];
  const repeated = data["repeated_calls"] ?? [];
  const envByHost = data["env_by_host"] ?? [];

  const sigTotal = totalRowsOf(signatures);
  const repTotal = totalRowsOf(repeated);
  const hostTotal = totalRowsOf(envByHost);
  const hostOptions = distinctHosts(envByHost);

  const filteredSigs = filterLookupRows(signatures, query, [
    "harness",
    "tool",
    "error_category",
    "signature",
  ]);
  const filteredLoops = filterLookupRows(repeated, query, [
    "harness",
    "tool",
    "command",
    "example_session",
  ]);
  const filteredHosts = filterHostRows(envByHost, hostFilter, query);

  const cfg = SUBTAB_CONFIG[subTab];
  const hasSearch = query.trim().length > 0 || hostFilter !== "";
  const effectiveAll = showAll || hasSearch;
  const active = {
    signatures: {
      rows: filteredSigs,
      loaded: signatures.length,
      total: sigTotal,
    },
    loops: { rows: filteredLoops, loaded: repeated.length, total: repTotal },
    hosts: { rows: filteredHosts, loaded: envByHost.length, total: hostTotal },
  }[subTab];
  const shownCount = effectiveAll
    ? active.rows.length
    : Math.min(PAGE_LIMIT, active.rows.length);

  const switchSubTab = (next: LookupSubTab) => {
    setSubTab(next);
    setQuery("");
    setHostFilter("");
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
              {fmtCount(sigTotal)}).
            </li>
            <li>
              <strong>Repeated call loops:</strong> identical consecutive tool
              calls (longest run ≥ 2) within a single task, excluding polling
              waits (top 25 loaded of {fmtCount(repTotal)}).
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
            <div className="tools-toolbar-right">
              {subTab === "hosts" && (
                <HostSelectFilter
                  options={hostOptions}
                  value={hostFilter}
                  onChange={setHostFilter}
                />
              )}
              <input
                type="search"
                className="tools-search-input"
                aria-label={cfg.ariaLabel}
                placeholder={cfg.placeholder}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </div>

          <ActiveLookupTable
            subTab={subTab}
            filteredSigs={filteredSigs}
            filteredLoops={filteredLoops}
            filteredHosts={filteredHosts}
            showAll={effectiveAll}
          />

          <LookupFooterBar
            subTab={subTab}
            shown={shownCount}
            filtered={active.rows.length}
            loaded={active.loaded}
            total={active.total}
            canToggle={!hasSearch && active.rows.length > PAGE_LIMIT}
            showAll={showAll}
            onToggle={() => setShowAll((prev) => !prev)}
          />
        </div>
      </Panel>
    </Section>
  );
}
