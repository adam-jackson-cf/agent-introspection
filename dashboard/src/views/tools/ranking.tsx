import { useState } from "react";
import type { Filters, Row } from "../../contracts";
import {
  HarnessName,
  HoverTip,
  isPlainClick,
  Panel,
  Section,
  useView,
} from "../../components";
import {
  allRow,
  compareNullableNumber,
  fmtCount,
  fmtMs,
  fmtPct,
  maybe,
  num,
  shortTime,
  toolNameLabel,
} from "../../format";
import { ToolsRankingQuadrant } from "../../visualizations/theme-quadrants";
import {
  fmtTinyPct,
  formatMcpScope,
  formatMcpServerLabel,
  formatMcpTransport,
  harnessSwatchColor,
  nextSortState,
  niceFineRateMax,
  niceHarnessName,
  niceScaleCeiling,
  totalRowsOf,
  type SortDir,
} from "./model";
import { SortHeader, SortTh } from "./sort";

type RankLens = "volume" | "rate";
type ToolSortKey = "label" | "failed" | "failureRate" | "calls" | "p95";
type McpConnSortKey =
  | "harness"
  | "serverLabel"
  | "transportLabel"
  | "scopeLabel"
  | "events"
  | "failed"
  | "failureRate"
  | "p50"
  | "p95"
  | "lastError"
  | "lastSeenRaw";

type RankedToolItem = {
  key: string;
  rawName: string;
  label: string;
  harness: string;
  harnessLabel: string;
  swatch: string;
  failed: number;
  explicit: number;
  calls: number;
  failedTasks: number;
  failureRate: number;
  rateText: string;
  p95: number | null;
  thin: boolean;
  distinctTools: number | null;
  topToolLabel: string;
  toolBreakdown: string;
};

type McpConnItem = {
  key: string;
  harness: string;
  harnessLabel: string;
  rawServer: string;
  serverLabel: string;
  transportLabel: string;
  scopeLabel: string;
  events: number;
  failed: number;
  failureRate: number | null;
  p50: number | null;
  p95: number | null;
  lastError: string;
  lastSeenRaw: string;
  lastSeenText: string;
  thin: boolean;
};

const TOOLS_RANK_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Switch lenses:</strong> toggle between{" "}
      <strong>By failed calls</strong> (total volume of errors) and{" "}
      <strong>By failure rate</strong> (error probability per explicit call,
      with vertical scope baseline tick).
    </li>
    <li>
      <strong>Expand any row (▸):</strong> opens a recessed detail tray with raw
      tool identifier, affected tasks, and explicit outcome coverage.
    </li>
    <li>
      <strong>Low-sample caution:</strong> hatched bars and muted percentages
      mark tools with fewer than 20 explicit calls.
    </li>
  </ul>
);

const MCP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>MCP tool failures:</strong> switch between{" "}
      <strong>By failed calls</strong> and <strong>By failure rate</strong>, or
      filter servers by name/harness (expand ▸ to see per-tool breakdown and
      jump to recurring signatures).
    </li>
    <li>
      <strong>MCP connections:</strong> tracks server handshake attempts,
      failure rates, and P50/P95 connection latency.
    </li>
  </ul>
);

function mcpFields(row: Row, rawTool: string, isMcp: boolean) {
  if (!isMcp) {
    return { distinctTools: null, topToolLabel: "", toolBreakdown: "" };
  }
  return {
    distinctTools: maybe(row["distinct_tools"] ?? row["tools"]),
    topToolLabel: rawTool ? toolNameLabel(rawTool) : "",
    toolBreakdown: String(row["tool_breakdown"] ?? "").trim(),
  };
}

function toToolItem(
  row: Row,
  minRateN: number,
  isMcp: boolean,
): RankedToolItem {
  const harness = String(row["harness"] ?? "");
  const serverName = String(row["mcp_server_name"] ?? "");
  const rawTool = String(row["top_tool"] ?? row["tool"] ?? "");
  const rawName = isMcp ? serverName || rawTool : rawTool;
  const failed = num(row["failed"]);
  const explicit = num(row["explicit"]);
  const rate = maybe(row["failure_rate"]);
  return {
    key: `${harness}-${serverName}-${rawTool}`,
    rawName,
    label: toolNameLabel(rawName),
    harness,
    harnessLabel: niceHarnessName(harness),
    swatch: harnessSwatchColor(harness),
    failed,
    explicit,
    calls: num(row["calls"]),
    failedTasks: num(row["failed_tasks"]),
    failureRate: rate ?? 0,
    rateText: fmtTinyPct(rate, failed),
    p95: maybe(row["p95_duration_ms"]),
    thin: explicit < minRateN,
    ...mcpFields(row, rawTool, isMcp),
  };
}

function sortTools(
  items: RankedToolItem[],
  sort: { key: ToolSortKey; dir: SortDir },
): RankedToolItem[] {
  const factor = sort.dir === "desc" ? -1 : 1;
  return items.toSorted((a, b) => {
    if (sort.key === "label") return a.label.localeCompare(b.label) * factor;
    if (sort.key === "p95")
      return compareNullableNumber(a.p95, b.p95, sort.dir);
    return (a[sort.key] - b[sort.key]) * factor;
  });
}

function outcomeCoverageText(item: RankedToolItem): string {
  if (item.calls <= 0) return "0 explicit";
  const pct = Math.min(100, (item.explicit / item.calls) * 100);
  return `${fmtPct(pct)} (${fmtCount(item.explicit)} explicit)`;
}

export function buildSignaturesHref(
  viewHref: (id: "tools", next?: Filters) => string,
  filters: Filters,
  toolQuery: string,
): string {
  const [noHash = "", hash = ""] = viewHref("tools", filters).split("#", 2);
  const [path = "", existing = ""] = noHash.split("?", 2);
  const params = new URLSearchParams(existing);
  params.set("tab", "lookup");
  const trimmed = toolQuery.trim();
  if (trimmed) params.set("q", trimmed);
  else params.delete("q");
  const qs = params.toString();
  return `${qs ? `${path}?${qs}` : path}${hash ? `#${hash}` : ""}`;
}

export function openLookupRoute(
  href: string,
  filters: Filters,
  navigate: (url: string, next: Filters, replace?: boolean) => void,
): void {
  navigate(href, filters);
  if (typeof window === "undefined") return;
  const Pop = typeof PopStateEvent === "function" ? PopStateEvent : Event;
  window.dispatchEvent(new Pop("popstate"));
  if (typeof document === "undefined" || !window.requestAnimationFrame) return;
  window.requestAnimationFrame(() => {
    const btn = document.getElementById("tools-tab-lookup");
    if (btn?.isConnected && btn.getAttribute("aria-selected") !== "true")
      btn.click();
  });
}

function ViewSignaturesLink({ item }: { item: RankedToolItem }) {
  const { filters, viewHref, navigate } = useView();
  const query = item.rawName || item.label;
  if (!query) return null;
  const href = buildSignaturesHref(viewHref, filters, query);
  return (
    <div className="tools-drawer-actions">
      <a
        className="view-link"
        href={href}
        aria-label={`View recurring signatures for ${item.label}`}
        onClick={(event) => {
          if (!isPlainClick(event)) return;
          event.preventDefault();
          openLookupRoute(href, filters, navigate);
        }}
      >
        View signatures →
      </a>
    </div>
  );
}

function ToolRowDrawer(props: { item: RankedToolItem; isMcp: boolean }) {
  const { item, isMcp } = props;
  const nameLabel = isMcp ? "Server identifier" : "Raw tool name";
  const rows: [string, string, string?][] = [
    [nameLabel, item.rawName || "—", item.rawName],
    ["Affected tasks", `${fmtCount(item.failedTasks)} tasks`],
    ["Outcome coverage", outcomeCoverageText(item)],
  ];
  if (isMcp) {
    if (item.distinctTools !== null)
      rows.push(["Distinct tools", fmtCount(item.distinctTools)]);
    if (item.topToolLabel) rows.push(["Top failing tool", item.topToolLabel]);
    if (item.toolBreakdown)
      rows.push(["Per-tool breakdown", item.toolBreakdown, item.toolBreakdown]);
  }
  return (
    <div className="tools-drawer">
      <dl className="tools-drawer-dl">
        {rows.map(([dt, dd, title]) => (
          <div key={dt} className="tools-drawer-item">
            <dt>{dt}</dt>
            <dd title={title}>{dd}</dd>
          </div>
        ))}
      </dl>
      <ViewSignaturesLink item={item} />
    </div>
  );
}

function calcPct(val: number, max: number): number {
  return max > 0 ? Math.min(100, (val / max) * 100) : 0;
}

function ToolBarCell({
  item,
  lens,
  barMax,
  baselineRate,
}: {
  item: RankedToolItem;
  lens: RankLens;
  barMax: number;
  baselineRate: number | null;
}) {
  const isRate = lens === "rate";
  const pct = calcPct(isRate ? item.failureRate : item.failed, barMax);
  const refPct =
    isRate && baselineRate !== null ? calcPct(baselineRate, barMax) : null;
  const thinBar = isRate && item.thin;
  const barText = isRate ? item.rateText : fmtCount(item.failed);
  const barTip = `${item.label} (${item.harnessLabel}): ${fmtCount(item.failed)} failed of ${fmtCount(item.explicit)} explicit calls (${item.rateText}).`;

  return (
    <div className="tools-bar-wrap">
      <HoverTip align="center" tip={barTip}>
        <div className="tools-bar-cell" tabIndex={0}>
          <div className="tools-bar-track" aria-hidden="true">
            <span
              className={
                thinBar
                  ? "tools-bar-fill tools-bar-fill-thin"
                  : "tools-bar-fill"
              }
              style={{
                width: `${pct.toFixed(1)}%`,
                background: thinBar ? undefined : "var(--color-theme-tools)",
              }}
            />
            {refPct !== null && (
              <span
                className="tools-bar-ref"
                style={{ left: `${refPct.toFixed(1)}%` }}
              />
            )}
          </div>
          <span
            className={thinBar ? "tools-bar-val muted-rate" : "tools-bar-val"}
          >
            {barText}
          </span>
        </div>
      </HoverTip>
    </div>
  );
}

function RankedToolRow({
  item,
  lens,
  barMax,
  baselineRate,
  isMcp,
  open,
  onToggle,
}: {
  item: RankedToolItem;
  lens: RankLens;
  barMax: number;
  baselineRate: number | null;
  isMcp: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const secondaryText =
    lens === "volume" ? item.rateText : fmtCount(item.failed);
  const secondaryMuted = lens === "volume" && item.thin;

  return (
    <div
      className={open ? "tools-rank-wrap is-open" : "tools-rank-wrap"}
      role="rowgroup"
    >
      <div className="tools-rank-row" role="row">
        <div role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={open}
            aria-label={`Inspect details for ${item.label} (${item.harnessLabel})`}
            onClick={onToggle}
          >
            <span
              className={
                open ? "spark-expand-icon is-open" : "spark-expand-icon"
              }
              aria-hidden="true"
            >
              ▸
            </span>
          </button>
        </div>
        <div className="tools-rank-tool" role="cell">
          <span
            className="tools-swatch"
            style={{ background: item.swatch }}
            aria-hidden="true"
          />
          <div className="tools-rank-tool-text">
            <span className="tools-rank-tool-name" title={item.rawName}>
              {item.label}
            </span>
            <span className="tools-rank-tool-harness">{item.harnessLabel}</span>
          </div>
        </div>
        <div role="cell">
          <ToolBarCell
            item={item}
            lens={lens}
            barMax={barMax}
            baselineRate={baselineRate}
          />
        </div>
        <div
          className={secondaryMuted ? "tools-num muted-rate" : "tools-num"}
          role="cell"
        >
          {secondaryText}
        </div>
        <div className="tools-num" role="cell">
          {fmtCount(item.calls)}
        </div>
        <div className="tools-num" role="cell">
          {fmtMs(item.p95)}
        </div>
      </div>
      {open && <ToolRowDrawer item={item} isMcp={isMcp} />}
    </div>
  );
}

function computeBarMax(
  items: RankedToolItem[],
  lens: RankLens,
  baselineRate: number | null,
): number {
  if (lens === "volume") {
    return niceScaleCeiling(Math.max(1, ...items.map((x) => x.failed)), 5);
  }
  const vals = items.map((x) => x.failureRate);
  return niceFineRateMax(
    baselineRate !== null ? [...vals, baselineRate] : vals,
    5,
  );
}

function RankedToolList({
  items,
  lens,
  sort,
  baselineRate,
  isMcp,
  onSort,
  initialExpandedKeys = [],
}: {
  items: RankedToolItem[];
  lens: RankLens;
  sort: { key: ToolSortKey; dir: SortDir };
  baselineRate: number | null;
  isMcp: boolean;
  onSort: (key: ToolSortKey, defaultDir?: SortDir) => void;
  initialExpandedKeys?: readonly string[] | undefined;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set(initialExpandedKeys),
  );
  const toggleRow = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const barMax = computeBarMax(items, lens, baselineRate);
  const primarySortKey: ToolSortKey =
    lens === "volume" ? "failed" : "failureRate";
  const secondarySortKey: ToolSortKey =
    lens === "volume" ? "failureRate" : "failed";

  return (
    <div
      className="aa-drag-table"
      role="table"
      aria-label={
        isMcp ? "MCP servers ranked by failures" : "Tools ranked by failures"
      }
    >
      <div className="tools-rank-head" role="row">
        <div role="columnheader" aria-label="Expand" />
        <SortHeader
          label={isMcp ? "MCP server" : "Tool"}
          colKey="label"
          sort={sort}
          onSort={onSort}
          defaultDir="asc"
        />
        <SortHeader
          label={
            lens === "volume"
              ? `Failed calls (0–${fmtCount(barMax)})`
              : `Failure rate (0–${barMax}%)`
          }
          colKey={primarySortKey}
          sort={sort}
          onSort={onSort}
        />
        <SortHeader
          label={lens === "volume" ? "Fail rate" : "Failed"}
          colKey={secondarySortKey}
          sort={sort}
          onSort={onSort}
          align="right"
          tip={
            lens === "volume"
              ? "Failed calls divided by explicit-outcome calls (succeeded, failed, or aborted)."
              : "Count of failed tool calls in the selected range."
          }
        />
        <SortHeader
          label="Calls"
          colKey="calls"
          sort={sort}
          onSort={onSort}
          align="right"
        />
        <SortHeader
          label="P95 latency"
          colKey="p95"
          sort={sort}
          onSort={onSort}
          align="right"
          tip="95th percentile execution duration across timed tool calls."
        />
      </div>
      {items.map((item) => (
        <RankedToolRow
          key={item.key}
          item={item}
          lens={lens}
          barMax={barMax}
          baselineRate={baselineRate}
          isMcp={isMcp}
          open={expanded.has(item.key)}
          onToggle={() => toggleRow(item.key)}
        />
      ))}
    </div>
  );
}

function filterStandardTools(
  allItems: RankedToolItem[],
  query: string,
  showAll: boolean,
): RankedToolItem[] {
  const needle = query.trim().toLowerCase();
  const matched = needle
    ? allItems.filter(
        (item) =>
          item.label.toLowerCase().includes(needle) ||
          item.rawName.toLowerCase().includes(needle) ||
          item.harnessLabel.toLowerCase().includes(needle),
      )
    : allItems;
  if (needle || showAll) return matched;
  return matched.some((x) => x.failed > 0)
    ? matched.filter((x) => x.failed > 0)
    : matched;
}

function StandardToolsFooter({
  visibleCount,
  loadedCount,
  totalServerRows,
  canToggle,
  showAll,
  onToggle,
}: {
  visibleCount: number;
  loadedCount: number;
  totalServerRows: number;
  canToggle: boolean;
  showAll: boolean;
  onToggle: () => void;
}) {
  const capNote =
    loadedCount < totalServerRows
      ? ` (top ${fmtCount(loadedCount)} loaded by failures)`
      : "";
  return (
    <div className="tools-footer-bar">
      <span>
        Showing {fmtCount(visibleCount)} of {fmtCount(totalServerRows)}{" "}
        tool-harness pairs · all calls incl. subagents{capNote}
      </span>
      {canToggle && (
        <button type="button" className="pm-inline-switch" onClick={onToggle}>
          {showAll
            ? "Show top 12 failing"
            : `Show all ${fmtCount(loadedCount)} loaded`}
        </button>
      )}
    </div>
  );
}

function ToolLensToggle({
  lens,
  onSwitch,
}: {
  lens: RankLens;
  onSwitch: (next: RankLens) => void;
}) {
  return (
    <div
      className="aa-segmented tools-panel-lens"
      role="group"
      aria-label="Tool ranking lens"
    >
      <button
        type="button"
        className={lens === "volume" ? "aa-seg-btn active" : "aa-seg-btn"}
        aria-pressed={lens === "volume"}
        onClick={() => onSwitch("volume")}
      >
        By failed calls
      </button>
      <button
        type="button"
        className={lens === "rate" ? "aa-seg-btn active" : "aa-seg-btn"}
        aria-pressed={lens === "rate"}
        onClick={() => onSwitch("rate")}
      >
        By failure rate
      </button>
    </div>
  );
}

function StandardToolsLegend({
  lens,
  baselineRate,
  hasThinRate,
  minRateN,
}: {
  lens: RankLens;
  baselineRate: number | null;
  hasThinRate: boolean;
  minRateN: number;
}) {
  return (
    <div className="aa-dot-legend">
      {lens === "rate" && baselineRate !== null && (
        <span>
          <span className="pm-head-med-mark" aria-hidden="true" />
          Scope baseline ({fmtPct(baselineRate)})
        </span>
      )}
      {hasThinRate && (
        <span>
          <span className="tools-key-hatched" aria-hidden="true" />
          Low sample (&lt; {minRateN} calls)
        </span>
      )}
      <span>Lower is better ↓</span>
    </div>
  );
}

function StandardToolsPanel({
  byTool,
  baselineRate,
  initialExpandedKeys,
}: {
  byTool: Row[];
  baselineRate: number | null;
  initialExpandedKeys?: readonly string[] | undefined;
}) {
  const { minRateN } = useView();
  const [lens, setLens] = useState<RankLens>("volume");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [sort, setSort] = useState<{ key: ToolSortKey; dir: SortDir }>({
    key: "failed",
    dir: "desc",
  });

  const nonMcpRows = byTool.filter(
    (row) => String(row["mcp_server_name"] ?? "").trim() === "",
  );
  const totalServerRows = totalRowsOf(nonMcpRows);
  const allItems = nonMcpRows.map((row) => toToolItem(row, minRateN, false));
  const sorted = sortTools(filterStandardTools(allItems, query, showAll), sort);
  const hasSearch = query.trim().length > 0;
  const visible = showAll || hasSearch ? sorted : sorted.slice(0, 12);
  const hasThinRate = lens === "rate" && visible.some((x) => x.thin);

  const switchLens = (next: RankLens) => {
    setLens(next);
    setSort({ key: next === "volume" ? "failed" : "failureRate", dir: "desc" });
  };
  const onSort = (key: ToolSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <Panel
      title="Top failing tools"
      titleTip="Standard non-MCP tools across all calls (including subagents), ranked by failed call volume or explicit failure rate. Lower is better."
      source="by_tool"
      signals={["tools.failure_rate", "tools.calls"]}
      span={12}
      zone="breakdown"
      dataQ="Q11"
      hideContributors
      headerAction={<ToolLensToggle lens={lens} onSwitch={switchLens} />}
      chartGuide={TOOLS_RANK_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Call pool:</strong> all non-MCP tool calls in range,
            including delegated subagent calls (top {fmtCount(allItems.length)}{" "}
            loaded of {fmtCount(totalServerRows)} total tool-harness pairs).
          </li>
          <li>
            <strong>Failure rate base:</strong> explicit outcomes only
            (succeeded, failed, aborted); P95 covers timed calls.
          </li>
        </ul>
      }
    >
      {allItems.length === 0 ? (
        <p className="empty">No standard tool calls in the selected range.</p>
      ) : (
        <div className="aa-drag-block">
          <div className="tools-panel-toolbar">
            <input
              type="search"
              className="tools-search-input"
              aria-label="Filter tools by name or harness"
              placeholder="Filter tools or harness…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <StandardToolsLegend
              lens={lens}
              baselineRate={baselineRate}
              hasThinRate={hasThinRate}
              minRateN={minRateN}
            />
          </div>
          {visible.length === 0 ? (
            <p className="empty">No tools match &ldquo;{query}&rdquo;.</p>
          ) : (
            <>
              <ToolsRankingQuadrant items={sorted} />
              <RankedToolList
                items={visible}
                lens={lens}
                sort={sort}
                baselineRate={baselineRate}
                isMcp={false}
                onSort={onSort}
                initialExpandedKeys={initialExpandedKeys}
              />
            </>
          )}
          <StandardToolsFooter
            visibleCount={visible.length}
            loadedCount={allItems.length}
            totalServerRows={totalServerRows}
            canToggle={!hasSearch && sorted.length > 12}
            showAll={showAll}
            onToggle={() => setShowAll((prev) => !prev)}
          />
        </div>
      )}
    </Panel>
  );
}

function toMcpConnItem(row: Row, idx: number, minRateN: number): McpConnItem {
  const harness = String(row["harness"] ?? "");
  const rawServer = String(row["server_name"] ?? "");
  const rawTransport = row["transport_type"];
  const rawScope = row["server_scope"];
  const events = num(row["events"]);
  const lastSeenRaw = String(row["last_seen"] ?? "");
  return {
    key: `${harness}-${rawServer}-${String(rawTransport ?? "")}-${idx}`,
    harness,
    harnessLabel: niceHarnessName(harness),
    rawServer,
    serverLabel: formatMcpServerLabel(rawServer, rawTransport, rawScope),
    transportLabel: formatMcpTransport(rawTransport),
    scopeLabel: formatMcpScope(rawScope),
    events,
    failed: num(row["failed"]),
    failureRate: maybe(row["failure_rate"]),
    p50: maybe(row["p50_duration_ms"]),
    p95: maybe(row["p95_duration_ms"]),
    lastError: String(row["last_error_code"] ?? "").trim(),
    lastSeenRaw,
    lastSeenText: shortTime(lastSeenRaw),
    thin: events < minRateN,
  };
}

function compareMcpConn(
  a: McpConnItem,
  b: McpConnItem,
  key: McpConnSortKey,
  dir: SortDir,
): number {
  const factor = dir === "desc" ? -1 : 1;
  if (key === "harness")
    return a.harnessLabel.localeCompare(b.harnessLabel) * factor;
  if (key === "serverLabel")
    return a.serverLabel.localeCompare(b.serverLabel) * factor;
  if (key === "transportLabel")
    return a.transportLabel.localeCompare(b.transportLabel) * factor;
  if (key === "scopeLabel")
    return a.scopeLabel.localeCompare(b.scopeLabel) * factor;
  if (key === "lastError")
    return a.lastError.localeCompare(b.lastError) * factor;
  if (key === "lastSeenRaw")
    return a.lastSeenRaw.localeCompare(b.lastSeenRaw) * factor;
  return compareNullableNumber(a[key], b[key], dir);
}

function McpConnectionsTable({ rows }: { rows: Row[] }) {
  const { minRateN } = useView();
  const [sort, setSort] = useState<{ key: McpConnSortKey; dir: SortDir }>({
    key: "failed",
    dir: "desc",
  });
  const onSort = (key: McpConnSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  const items = rows.map((row, idx) => toMcpConnItem(row, idx, minRateN));
  const hasLastError = items.some((item) => item.lastError !== "");
  const sorted = items.toSorted((a, b) =>
    compareMcpConn(a, b, sort.key, sort.dir),
  );

  if (sorted.length === 0) {
    return (
      <p className="empty">
        No MCP server connection events in the selected range.
      </p>
    );
  }

  return (
    <div className="aa-drag-block">
      <div className="tools-panel-toolbar">
        <span className="aa-drag-sub">
          Server connection handshakes · all sessions incl. subagents
        </span>
        <span className="aa-drag-sub">Lower is better ↓</span>
      </div>
      <div className="tools-table-wrap">
        <table
          className="tools-lookup-table tools-hosts-table"
          aria-label="MCP server connections"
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
                label="MCP server"
                colKey="serverLabel"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              <SortTh
                label="Transport"
                colKey="transportLabel"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              <SortTh
                label="Scope"
                colKey="scopeLabel"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              <SortTh
                label="Attempts"
                colKey="events"
                sort={sort}
                onSort={onSort}
                align="right"
              />
              <SortTh
                label="Failed"
                colKey="failed"
                sort={sort}
                onSort={onSort}
                align="right"
              />
              <SortTh
                label="Fail rate"
                colKey="failureRate"
                sort={sort}
                onSort={onSort}
                align="right"
              />
              <SortTh
                label="P50 latency"
                colKey="p50"
                sort={sort}
                onSort={onSort}
                align="right"
              />
              <SortTh
                label="P95 latency"
                colKey="p95"
                sort={sort}
                onSort={onSort}
                align="right"
              />
              {hasLastError && (
                <SortTh
                  label="Last error"
                  colKey="lastError"
                  sort={sort}
                  onSort={onSort}
                  defaultDir="asc"
                />
              )}
              <SortTh
                label="Last seen (UTC)"
                colKey="lastSeenRaw"
                sort={sort}
                onSort={onSort}
                align="right"
              />
            </tr>
          </thead>
          <tbody>
            {sorted.map((item) => (
              <tr key={item.key}>
                <td>
                  <HarnessName value={item.harness} />
                </td>
                <td title={item.rawServer}>{item.serverLabel}</td>
                <td>{item.transportLabel}</td>
                <td>{item.scopeLabel}</td>
                <td className="tools-num">{fmtCount(item.events)}</td>
                <td className="tools-num">{fmtCount(item.failed)}</td>
                <td
                  className={
                    item.thin ? "tools-num tools-muted-rate" : "tools-num"
                  }
                >
                  {fmtPct(item.failureRate)}
                </td>
                <td className="tools-num">{fmtMs(item.p50)}</td>
                <td className="tools-num">{fmtMs(item.p95)}</td>
                {hasLastError && <td>{item.lastError}</td>}
                <td className="tools-num">{item.lastSeenText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function filterMcpTools(
  allItems: RankedToolItem[],
  query: string,
): RankedToolItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return allItems;
  return allItems.filter(
    (item) =>
      item.label.toLowerCase().includes(needle) ||
      item.rawName.toLowerCase().includes(needle) ||
      item.harnessLabel.toLowerCase().includes(needle) ||
      item.topToolLabel.toLowerCase().includes(needle) ||
      item.toolBreakdown.toLowerCase().includes(needle),
  );
}

function McpPanel({
  byMcpTool,
  mcpConnections,
  baselineRate,
  initialLens = "volume",
  initialExpandedKeys,
}: {
  byMcpTool: Row[];
  mcpConnections: Row[];
  baselineRate: number | null;
  initialLens?: RankLens | undefined;
  initialExpandedKeys?: readonly string[] | undefined;
}) {
  const { minRateN } = useView();
  const [lens, setLens] = useState<RankLens>(initialLens);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: ToolSortKey; dir: SortDir }>({
    key: initialLens === "volume" ? "failed" : "failureRate",
    dir: "desc",
  });
  const allItems = byMcpTool.map((row) => toToolItem(row, minRateN, true));
  const mcpItems = sortTools(filterMcpTools(allItems, query), sort);
  const hasThinRate = lens === "rate" && mcpItems.some((x) => x.thin);
  const connTotal = totalRowsOf(mcpConnections);
  const switchLens = (next: RankLens) => {
    setLens(next);
    setSort({ key: next === "volume" ? "failed" : "failureRate", dir: "desc" });
  };
  const onSort = (key: ToolSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <>
      <Panel
        title="Top failing MCP servers"
        titleTip="MCP servers ranked by failed tool calls or explicit failure rate in the selected range. Expand any row for per-tool breakdown."
        source={["by_mcp_tool", "by_tool"]}
        signals={["tools.failure_rate", "tools.calls"]}
        span={12}
        zone="breakdown"
        dataQ="Q11"
        hideContributors
        headerAction={<ToolLensToggle lens={lens} onSwitch={switchLens} />}
        chartGuide={MCP_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              Aggregates MCP tool calls by harness and server name across the
              selected range, including subagent calls.
            </li>
          </ul>
        }
      >
        {allItems.length === 0 ? (
          <p className="empty">
            No MCP server tool calls in the selected range.
          </p>
        ) : (
          <div className="aa-drag-block">
            <div className="tools-panel-toolbar">
              <input
                type="search"
                className="tools-search-input"
                aria-label="Filter MCP servers by name or harness"
                placeholder="Filter MCP servers or harness…"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <StandardToolsLegend
                lens={lens}
                baselineRate={baselineRate}
                hasThinRate={hasThinRate}
                minRateN={minRateN}
              />
            </div>
            {mcpItems.length === 0 ? (
              <p className="empty">
                No MCP servers match &ldquo;{query}&rdquo;.
              </p>
            ) : (
              <RankedToolList
                items={mcpItems}
                lens={lens}
                sort={sort}
                baselineRate={baselineRate}
                isMcp
                onSort={onSort}
                initialExpandedKeys={initialExpandedKeys}
              />
            )}
          </div>
        )}
      </Panel>

      <Panel
        title="MCP server connections"
        titleTip="Connection handshake attempts, failure rates, and latency by MCP server and transport."
        source="mcp_connections"
        signals={["tools.failure_rate"]}
        span={12}
        zone="breakdown"
        dataQ="Q12"
        hideContributors
        chartGuide={MCP_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              Derived from <code>mcp_server_connection</code> logs in the
              selected window ({fmtCount(mcpConnections.length)} of{" "}
              {fmtCount(connTotal)} server-transport groups).
            </li>
          </ul>
        }
      >
        <McpConnectionsTable rows={mcpConnections} />
      </Panel>
    </>
  );
}

export function ToolsRankingSection({
  data,
  initialExpandedKeys,
  initialMcpLens,
}: {
  data: Record<string, Row[]>;
  initialExpandedKeys?: readonly string[] | undefined;
  initialMcpLens?: RankLens | undefined;
}) {
  const byTool = data["by_tool"] ?? [];
  const byMcpTool =
    data["by_mcp_tool"] ??
    byTool.filter((row) => String(row["mcp_server_name"] ?? "").trim() !== "");
  const mcpConnections = data["mcp_connections"] ?? [];
  const kpi = allRow(data["kpi"]);
  const baselineRate = maybe(kpi["failure_rate"]);

  return (
    <Section zone="breakdown" dataQ="Q11 Q12" hideContributors>
      <StandardToolsPanel
        byTool={byTool}
        baselineRate={baselineRate}
        initialExpandedKeys={initialExpandedKeys}
      />
      <McpPanel
        byMcpTool={byMcpTool}
        mcpConnections={mcpConnections}
        baselineRate={baselineRate}
        initialLens={initialMcpLens}
        initialExpandedKeys={initialExpandedKeys}
      />
    </Section>
  );
}
