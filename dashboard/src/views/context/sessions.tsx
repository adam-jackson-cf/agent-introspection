import { useState } from "react";
import { isHarness, type Harness, type Row } from "../../contracts";
import {
  HarnessName,
  HoverTip,
  Panel,
  Section,
  SessionLink,
  SnapshotHorizonNote,
} from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  maybe,
  num,
  orDash,
  shortTime,
} from "../../format";
import {
  CTX_COLORS,
  fmtTokensPrecise,
  humanHarnessName,
  rankSearchMatch,
} from "./model";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { HeaderWithTip } from "../../visualizations/column-tips";

type SessionSortKey =
  | "sessionId"
  | "projectBucket"
  | "harness"
  | "uncached"
  | "input"
  | "cacheRate"
  | "cacheCliffs"
  | "creation"
  | "operations";
type SortDir = "asc" | "desc";

const SESSIONS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Ranked uncached burn:</strong> bars scale against the highest
      uncached session in scope (lower uncached burn and higher cache hit rate
      are better).
    </li>
    <li>
      <strong>Inspect sessions:</strong> click View to open its turn-by-turn
      Session timeline.
    </li>
    <li>
      <strong>Expand any row (▸)</strong> for models used, cached input, output
      tokens, and UTC timestamps.
    </li>
  </ul>
);

type SessionRowItem = {
  key: string;
  harness: Harness | "";
  harnessLabel: string;
  sessionId: string;
  projectBucket: string;
  cacheCliffs: number;
  models: string;
  uncached: number;
  input: number;
  cached: number;
  creation: number;
  creationObserved: boolean;
  output: number;
  cacheRate: number | null;
  operations: number;
  firstSeen: string;
  lastSeen: string;
};

export function toSessionItems(rows: Row[]): SessionRowItem[] {
  return rows.map((row, idx) => {
    const rawHarness = String(row["harness"] ?? "").trim();
    const harness: Harness | "" = isHarness(rawHarness) ? rawHarness : "";
    const sessionId = String(row["session_id"] ?? "").trim();
    const creation = num(row["creation"]);
    return {
      key: `${rawHarness}-${sessionId}-${idx}`,
      harness,
      harnessLabel: humanHarnessName(rawHarness),
      sessionId,
      projectBucket: String(row["project_bucket"] ?? "").trim(),
      cacheCliffs: num(row["cache_cliffs"]),
      models: orDash(row["models"]),
      uncached: num(row["uncached"]),
      input: num(row["input"]),
      cached: num(row["cached"]),
      creation,
      creationObserved: creation > 0,
      output: num(row["output"]),
      cacheRate: maybe(row["cache_rate"]),
      operations: num(row["operations"]),
      firstSeen: shortTime(row["first_seen"]),
      lastSeen: shortTime(row["last_seen"]),
    };
  });
}

function nextSort(
  current: { key: SessionSortKey; dir: SortDir },
  clicked: SessionSortKey,
  defaultDir: SortDir,
): { key: SessionSortKey; dir: SortDir } {
  if (current.key !== clicked) return { key: clicked, dir: defaultDir };
  return { key: clicked, dir: current.dir === "desc" ? "asc" : "desc" };
}

function sortGlyph(active: boolean, dir: SortDir): string {
  if (!active) return "↕";
  return dir === "asc" ? "▲" : "▼";
}

function ariaSortFor(
  active: boolean,
  dir: SortDir,
): "ascending" | "descending" | "none" {
  if (!active) return "none";
  return dir === "asc" ? "ascending" : "descending";
}

function SortHeadCell({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
  hideClass = "",
}: {
  label: string;
  colKey: SessionSortKey;
  sort: { key: SessionSortKey; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
  hideClass?: string;
}) {
  const active = sort.key === colKey;
  const wrapCls = [numeric ? "ctx-col-head-num" : "", hideClass]
    .filter(Boolean)
    .join(" ");
  const btnCls = ["ctx-sort-btn", numeric ? "num" : "", active ? "active" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={wrapCls || undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <HeaderWithTip label={label} align={numeric ? "right" : "left"}>
        <button type="button" className={btnCls} onClick={onClick}>
          {label}
          <span className="ctx-sort-glyph" aria-hidden="true">
            {sortGlyph(active, sort.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </div>
  );
}

function SessionRowDrawer({ item }: { item: SessionRowItem }) {
  return (
    <div className="ctx-row-drawer">
      <dl className="ctx-drawer-dl">
        <div className="ctx-drawer-item">
          <dt>Models</dt>
          <dd>{item.models}</dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>Cached input</dt>
          <dd>{fmtTokensPrecise(item.cached)} tokens</dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>Output tokens</dt>
          <dd>{fmtTokensPrecise(item.output)} tokens</dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>First seen (UTC)</dt>
          <dd>{item.firstSeen}</dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>Last seen (UTC)</dt>
          <dd>{item.lastSeen}</dd>
        </div>
      </dl>
    </div>
  );
}

function SessionLookupRow({
  item,
  maxUncached,
  expanded,
  onToggle,
}: {
  item: SessionRowItem;
  maxUncached: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const barPct =
    maxUncached > 0
      ? Math.min(100, Math.max(0, (item.uncached / maxUncached) * 100))
      : 0;
  const barTip = `${fmtTokensPrecise(item.uncached)} uncached input out of ${fmtTokensPrecise(item.input)} total input (${fmtPct(item.cacheRate)} cache hit)`;
  return (
    <div
      className={expanded ? "ctx-row-wrap is-expanded" : "ctx-row-wrap"}
      role="rowgroup"
    >
      <div className="ctx-sessions-row" role="row">
        <div className="ctx-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} details for session ${item.sessionId}`}
            onClick={onToggle}
          >
            <ExpandChevron open={expanded} />
          </button>
          <span
            className="bucket-key ctx-session-project"
            title={orDash(item.projectBucket)}
          >
            {orDash(item.projectBucket)}
          </span>
        </div>

        <div
          className="ctx-hide-narrow ctx-session-harness"
          role="cell"
          title={item.harnessLabel}
        >
          <HarnessName value={item.harness} />
        </div>

        <div className="ctx-bar-host" role="cell">
          <HoverTip align="right" tip={barTip}>
            <div className="ctx-bar-cell" tabIndex={0}>
              <div className="ctx-bar-track" aria-hidden="true">
                {barPct > 0 && (
                  <span
                    className="ctx-bar-fill"
                    style={{
                      width: `${barPct}%`,
                      background: CTX_COLORS.freshUncached,
                    }}
                  />
                )}
              </div>
              <span className="ctx-bar-val">
                {fmtTokensPrecise(item.uncached)}
              </span>
            </div>
          </HoverTip>
        </div>

        <div className="ctx-num-cell" role="cell">
          {fmtTokensPrecise(item.input)}
        </div>

        <div className="ctx-num-cell ctx-num-cell-strong" role="cell">
          {item.cacheRate !== null ? fmtPct(item.cacheRate) : ""}
        </div>

        <div className="ctx-num-cell ctx-hide-narrow" role="cell">
          {fmtCount(item.cacheCliffs)}
        </div>

        <div
          className="ctx-num-cell ctx-hide-narrow"
          role="cell"
          aria-label={
            item.creationObserved ? undefined : "Cache writes not emitted"
          }
        >
          {item.creationObserved ? fmtTokensPrecise(item.creation) : ""}
        </div>

        <div className="ctx-num-cell ctx-hide-narrow" role="cell">
          {fmtCount(item.operations)}
        </div>

        <div className="ctx-num-cell" role="cell">
          <SessionLink
            harness={item.harness}
            session={item.sessionId}
            tab="usage"
            showCopy
          />
        </div>
      </div>
      {expanded && <SessionRowDrawer item={item} />}
    </div>
  );
}

const SESSION_COMPARATORS: Record<
  SessionSortKey,
  (a: SessionRowItem, b: SessionRowItem, dir: SortDir) => number
> = {
  sessionId: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.sessionId.localeCompare(b.sessionId),
  projectBucket: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.projectBucket.localeCompare(b.projectBucket),
  harness: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.harnessLabel.localeCompare(b.harnessLabel),
  uncached: (a, b, dir) => compareNullableNumber(a.uncached, b.uncached, dir),
  input: (a, b, dir) => compareNullableNumber(a.input, b.input, dir),
  cacheRate: (a, b, dir) =>
    compareNullableNumber(a.cacheRate, b.cacheRate, dir),
  cacheCliffs: (a, b, dir) =>
    compareNullableNumber(a.cacheCliffs, b.cacheCliffs, dir),
  creation: (a, b, dir) =>
    compareNullableNumber(
      a.creationObserved ? a.creation : null,
      b.creationObserved ? b.creation : null,
      dir,
    ),
  operations: (a, b, dir) =>
    compareNullableNumber(a.operations, b.operations, dir),
};

export function filterAndSortSessions(
  items: SessionRowItem[],
  query: string,
  harnessFilter: string,
  sort: { key: SessionSortKey; dir: SortDir },
): SessionRowItem[] {
  const trimmed = query.trim();
  const matched = items
    .filter((item) => !harnessFilter || item.harness === harnessFilter)
    .map((item) => ({
      item,
      rank: rankSearchMatch(
        trimmed,
        item.sessionId,
        `${item.projectBucket} ${item.harnessLabel} ${item.models}`,
      ),
    }))
    .filter((entry) => entry.rank >= 0);

  const compare = SESSION_COMPARATORS[sort.key];
  return matched
    .toSorted((a, b) =>
      trimmed && b.rank !== a.rank
        ? b.rank - a.rank
        : compare(a.item, b.item, sort.dir),
    )
    .map((entry) => entry.item);
}

export function ContextSessionsTab({
  uncachedSessions,
  rangeText,
}: {
  uncachedSessions: Row[];
  rangeText: string;
}) {
  const [search, setSearch] = useState("");
  const [harnessFilter, setHarnessFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SessionSortKey; dir: SortDir }>({
    key: "uncached",
    dir: "desc",
  });

  const items = toSessionItems(uncachedSessions);
  const presentHarnesses = [
    ...new Set(items.map((item) => item.harness).filter(Boolean)),
  ];
  const filtered = filterAndSortSessions(items, search, harnessFilter, sort);
  const visible = showAll ? filtered : filtered.slice(0, 10);
  const maxUncached = Math.max(1, ...items.map((item) => item.uncached));

  return (
    <Section zone="breakdown" dataQ="Q18" hideContributors>
      <Panel
        title="Top uncached sessions"
        titleTip="Sessions burning the most uncached prompt input tokens in the selected range; open any session ID to inspect turns."
        source="uncached_sessions"
        signals={[]}
        span={12}
        zone="breakdown"
        dataQ="Q18"
        hideContributors
        chartGuide={SESSIONS_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>All-session usage scope:</strong> queries raw usage events
              in {rangeText} across matching sessions (including delegated
              subagents), capped at the top 20 by uncached input tokens.
            </li>
            <li>
              <strong>Write tokens column:</strong> shows observed
              cache-creation tokens; blank cells belong to harnesses that do not
              emit cache-creation counts.
            </li>
          </ul>
        }
      >
        <SnapshotHorizonNote
          dataset="uncached_sessions"
          subject="Top uncached sessions"
        />
        {items.length === 0 ? (
          <p className="empty">
            No usage-active sessions in the selected range.
          </p>
        ) : (
          <>
            <div className="ctx-list-controls">
              <div className="ctx-list-inputs">
                <input
                  type="search"
                  className="ctx-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Search ${fmtCount(items.length)} sessions by ID or model…`}
                  aria-label="Search uncached sessions"
                />
                {presentHarnesses.length > 1 && (
                  <select
                    className="ctx-select"
                    value={harnessFilter}
                    onChange={(e) => setHarnessFilter(e.target.value)}
                    aria-label="Filter sessions by harness"
                  >
                    <option value="">
                      All harnesses ({fmtCount(presentHarnesses.length)})
                    </option>
                    {presentHarnesses.map((h) => (
                      <option key={h} value={h}>
                        {humanHarnessName(h)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <span className="ctx-scope-note">
                Showing {fmtCount(visible.length)} of{" "}
                {fmtCount(filtered.length)}
              </span>
            </div>

            <div className="aa-dot-legend">
              <span>
                <i style={{ background: CTX_COLORS.freshUncached }} />
                Uncached input (0–{fmtTokensPrecise(maxUncached)} tokens; full
                track = top session, lower is better ↓)
              </span>
            </div>

            <div className="ctx-sessions-scroll">
              <div
                className="ctx-list ctx-sessions-list"
                role="table"
                aria-label="Top uncached sessions"
              >
                <div className="ctx-sessions-head" role="row">
                  <SortHeadCell
                    label="Project"
                    colKey="projectBucket"
                    sort={sort}
                    onClick={() =>
                      setSort((s) => nextSort(s, "projectBucket", "asc"))
                    }
                  />
                  <SortHeadCell
                    label="Harness"
                    colKey="harness"
                    sort={sort}
                    hideClass="ctx-hide-narrow"
                    onClick={() =>
                      setSort((s) => nextSort(s, "harness", "asc"))
                    }
                  />
                  <SortHeadCell
                    label="Uncached tokens"
                    colKey="uncached"
                    sort={sort}
                    onClick={() =>
                      setSort((s) => nextSort(s, "uncached", "desc"))
                    }
                  />
                  <SortHeadCell
                    label="Input tokens"
                    colKey="input"
                    sort={sort}
                    numeric
                    onClick={() => setSort((s) => nextSort(s, "input", "desc"))}
                  />
                  <SortHeadCell
                    label="Cache hit"
                    colKey="cacheRate"
                    sort={sort}
                    numeric
                    onClick={() =>
                      setSort((s) => nextSort(s, "cacheRate", "desc"))
                    }
                  />
                  <SortHeadCell
                    label="Cliffs"
                    colKey="cacheCliffs"
                    sort={sort}
                    numeric
                    hideClass="ctx-hide-narrow"
                    onClick={() =>
                      setSort((s) => nextSort(s, "cacheCliffs", "desc"))
                    }
                  />
                  <SortHeadCell
                    label="Write tokens"
                    colKey="creation"
                    sort={sort}
                    numeric
                    hideClass="ctx-hide-narrow"
                    onClick={() =>
                      setSort((s) => nextSort(s, "creation", "desc"))
                    }
                  />
                  <SortHeadCell
                    label="Usage calls"
                    colKey="operations"
                    sort={sort}
                    numeric
                    hideClass="ctx-hide-narrow"
                    onClick={() =>
                      setSort((s) => nextSort(s, "operations", "desc"))
                    }
                  />
                  <SortHeadCell
                    label="Session"
                    colKey="sessionId"
                    sort={sort}
                    numeric
                    onClick={() =>
                      setSort((s) => nextSort(s, "sessionId", "asc"))
                    }
                  />
                </div>

                {visible.length === 0 ? (
                  <p className="empty">
                    No uncached sessions match your filter.
                  </p>
                ) : (
                  visible.map((item) => (
                    <SessionLookupRow
                      key={item.key}
                      item={item}
                      maxUncached={maxUncached}
                      expanded={expandedKey === item.key}
                      onToggle={() =>
                        setExpandedKey((prev) =>
                          prev === item.key ? null : item.key,
                        )
                      }
                    />
                  ))
                )}
              </div>
            </div>

            <div className="ctx-panel-foot">
              <span>
                Top {fmtCount(items.length)} filtered usage sessions (incl.
                subagents). Blank Write tokens = harness does not emit
                cache-creation tokens.
              </span>
              {filtered.length > 10 && (
                <button
                  type="button"
                  className="ctx-more-btn"
                  onClick={() => setShowAll((prev) => !prev)}
                >
                  {showAll
                    ? "Show top 10"
                    : `Show all ${fmtCount(filtered.length)} sessions`}
                </button>
              )}
            </div>
          </>
        )}
      </Panel>
    </Section>
  );
}
