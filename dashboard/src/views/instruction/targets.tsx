import { useState } from "react";
import type { Row } from "../../contracts";
import { HoverTip, Panel, Section } from "../../components";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  formatHarnesses,
  loadKindLabel,
  maybe,
  num,
  orDash,
  plural,
  shortTime,
} from "../../format";
import {
  aggregateLoadMix,
  INSTR_COLORS,
  loadKindColor,
  rankSearchMatch,
  type MixSlice,
} from "./model";

type MixMode = "kind" | "harness";
type MixSortKey = "label" | "sharePct" | "loads" | "contextChars" | "topDriver";
type TargetSortKey = "target" | "loads" | "chars" | "sessions";
type SortDir = "asc" | "desc";

const MIX_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>100% load composition:</strong> hover any donut slice or table row
      to cross-highlight its exact share, load count, and primary driver.
    </li>
    <li>
      <strong>Switch grouping:</strong> toggle between{" "}
      <strong>By load kind</strong> and <strong>By harness</strong> in the panel
      header.
    </li>
    <li>
      <strong>Context size:</strong> shows total characters loaded where emitted
      by the harness; blank cells indicate harnesses that record load events
      without emitting character lengths.
    </li>
  </ul>
);

const TARGETS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Ranked calibrated bars:</strong> compare raw load frequency and
      measured context character volume on shared scales across top targets.
    </li>
    <li>
      <strong>Expand any row (▸)</strong> to inspect average size per load,
      contributing harnesses, last seen timestamp, and full path (when
      truncated).
    </li>
    <li>
      <strong>Filter &amp; sort:</strong> search by filename or path, filter by
      load kind, or click any column header to re-rank.
    </li>
  </ul>
);

function nextSort<K extends string>(
  current: { key: K; dir: SortDir },
  clicked: K,
  defaultDir: SortDir,
): { key: K; dir: SortDir } {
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

function MixDonut({
  slices,
  totalLoads,
  mode,
  activeKey,
  onHover,
}: {
  slices: MixSlice[];
  totalLoads: number;
  mode: MixMode;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = slices.find((s) => s.key === activeKey);
  const centerTop = active ? fmtCount(active.loads) : fmtCount(totalLoads);
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.sharePct, 0)}`
    : mode === "kind"
      ? `${plural(slices.length, "load kind")}`
      : `${plural(slices.length, "harness", "harnesses")}`;

  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Instruction load mix (${centerTop} raw load events)`}
      >
        <circle
          cx={106}
          cy={106}
          r={radius}
          fill="none"
          stroke="var(--color-raised)"
          strokeWidth={stroke}
        />
        {slices.map((slice) => {
          const frac = slice.sharePct / 100;
          const dash = Math.max(1.5, frac * circ - 1.4);
          const dashOffset = -offset;
          offset += frac * circ;
          const dimmed = activeKey !== null && activeKey !== slice.key;
          return (
            <circle
              key={slice.key}
              cx={106}
              cy={106}
              r={radius}
              fill="none"
              stroke={slice.color}
              strokeWidth={activeKey === slice.key ? stroke + 4 : stroke}
              strokeDasharray={`${dash} ${circ}`}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 106 106)"
              opacity={dimmed ? 0.28 : 1}
              className="aa-donut-slice"
              onMouseEnter={() => onHover(slice.key)}
              onMouseLeave={() => onHover(null)}
            />
          );
        })}
      </svg>
      <div className="aa-donut-center" aria-live="polite">
        <strong>{centerTop}</strong>
        <span>{centerSub}</span>
      </div>
    </div>
  );
}

export function sortMixSlices(
  slices: MixSlice[],
  sort: { key: MixSortKey; dir: SortDir },
): MixSlice[] {
  const mult = sort.dir === "asc" ? 1 : -1;
  return slices.toSorted((a, b) => {
    if (sort.key === "label") return mult * a.label.localeCompare(b.label);
    if (sort.key === "topDriver") {
      return mult * a.topDriver.localeCompare(b.topDriver);
    }
    if (sort.key === "contextChars") {
      const diff = compareNullableNumber(
        a.contextChars > 0 ? a.contextChars : null,
        b.contextChars > 0 ? b.contextChars : null,
        sort.dir,
      );
      return diff !== 0 ? diff : b.loads - a.loads;
    }
    return mult * (a[sort.key] - b[sort.key]);
  });
}

function SortHeadCell<K extends string>({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
}: {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
}) {
  const active = sort.key === colKey;
  const cls = ["instr-sort-btn", numeric ? "num" : "", active ? "active" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={numeric ? "instr-col-head-num" : undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <HeaderWithTip label={label} align={numeric ? "right" : "left"}>
        <button type="button" className={cls} onClick={onClick}>
          {label}
          <span className="instr-sort-glyph" aria-hidden="true">
            {sortGlyph(active, sort.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </div>
  );
}

function LoadMixPanel({
  loadsByKind,
  rootLoadsTotal,
}: {
  loadsByKind: Row[];
  rootLoadsTotal: number;
}) {
  const [mode, setMode] = useState<MixMode>("kind");
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: MixSortKey; dir: SortDir }>({
    key: "loads",
    dir: "desc",
  });
  const { slices, totalLoads } = aggregateLoadMix(loadsByKind, mode);
  const sorted = sortMixSlices(slices, sort);
  const switchMode = (next: MixMode) => {
    setMode(next);
    setHoverKey(null);
  };

  return (
    <Panel
      id="instr-load-mix"
      title="Instruction load mix"
      titleTip="100% composition of raw instruction, skill, plugin, and hook load events across all sessions in scope."
      source="loads_by_kind"
      signals={["instruction.loads"]}
      span={12}
      zone="breakdown"
      dataQ="Q8"
      hideContributors
      chartGuide={MIX_GUIDE}
      headerAction={
        <div className="instr-seg" role="group" aria-label="Group load mix">
          <button
            type="button"
            className={
              mode === "kind" ? "instr-seg-btn active" : "instr-seg-btn"
            }
            data-label="By load kind"
            aria-pressed={mode === "kind"}
            onClick={() => switchMode("kind")}
          >
            By load kind
          </button>
          <button
            type="button"
            className={
              mode === "harness" ? "instr-seg-btn active" : "instr-seg-btn"
            }
            data-label="By harness"
            aria-pressed={mode === "harness"}
            onClick={() => switchMode("harness")}
          >
            By harness
          </button>
        </div>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>All-session scope:</strong> counts every skill, plugin,
            hook, and instruction file load event (including subagent sessions),
            totaling <strong>{fmtCount(totalLoads)}</strong> raw events vs.{" "}
            <strong>{fmtCount(rootLoadsTotal)}</strong> root-task load calls.
          </li>
          <li>
            <strong>Character lengths:</strong> some harnesses log activations
            without character length; those cells render blank rather than zero.
          </li>
        </ul>
      }
    >
      {sorted.length === 0 ? (
        <p className="empty">
          No instruction, skill, or hook load events in the selected range.
        </p>
      ) : (
        <>
          <div className="instr-mix-layout">
            <MixDonut
              slices={slices}
              totalLoads={totalLoads}
              mode={mode}
              activeKey={hoverKey}
              onHover={setHoverKey}
            />
            <div
              className="aa-drag-table"
              role="table"
              aria-label="Instruction load breakdown"
            >
              <div className="instr-mix-head" role="row">
                <SortHeadCell
                  label={mode === "kind" ? "Load kind" : "Harness"}
                  colKey="label"
                  sort={sort}
                  onClick={() => setSort((s) => nextSort(s, "label", "asc"))}
                />
                <SortHeadCell
                  label="Share"
                  colKey="sharePct"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "sharePct", "desc"))
                  }
                />
                <SortHeadCell
                  label="Loads"
                  colKey="loads"
                  sort={sort}
                  numeric
                  onClick={() => setSort((s) => nextSort(s, "loads", "desc"))}
                />
                <SortHeadCell
                  label="Context size"
                  colKey="contextChars"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "contextChars", "desc"))
                  }
                />
                <SortHeadCell
                  label={mode === "kind" ? "Top harness" : "Top kind"}
                  colKey="topDriver"
                  sort={sort}
                  onClick={() =>
                    setSort((s) => nextSort(s, "topDriver", "asc"))
                  }
                />
              </div>
              {sorted.map((slice) => (
                <div
                  key={slice.key}
                  role="row"
                  className={
                    hoverKey === slice.key
                      ? "instr-mix-row active"
                      : "instr-mix-row"
                  }
                  onMouseEnter={() => setHoverKey(slice.key)}
                  onMouseLeave={() => setHoverKey(null)}
                >
                  <div className="instr-mix-kind" role="cell">
                    <HoverTip align="left" tip={slice.desc}>
                      <span className="instr-mix-kind-top" tabIndex={0}>
                        <span
                          className="instr-swatch instr-swatch-sm"
                          style={{ background: slice.color }}
                          aria-hidden="true"
                        />
                        <span>{slice.label}</span>
                      </span>
                    </HoverTip>
                    <span className="instr-mix-kind-sub">
                      {plural(slice.uniqueTargets, "target")} ·{" "}
                      {plural(slice.sessions, "session")}
                    </span>
                  </div>
                  <div className="instr-mix-cell-num" role="cell">
                    {fmtPct(slice.sharePct)}
                  </div>
                  <div className="instr-mix-cell-num" role="cell">
                    {fmtCount(slice.loads)}
                  </div>
                  <div
                    className="instr-mix-cell-num"
                    role="cell"
                    aria-label={
                      slice.contextChars > 0
                        ? undefined
                        : "Character size not emitted"
                    }
                  >
                    {slice.contextChars > 0
                      ? `${fmtCount(slice.contextChars)} chars`
                      : ""}
                  </div>
                  <div className="instr-mix-top-driver" role="cell">
                    {slice.topDriver}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="instr-panel-foot">
            <span>
              {fmtCount(totalLoads)} raw load events across all sessions
              (including subagents); root-task rollups record{" "}
              {fmtCount(rootLoadsTotal)} load calls. Blank context size =
              harness does not emit character length.
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

type TargetItem = {
  key: string;
  loadKind: string;
  kindLabel: string;
  kindColor: string;
  targetName: string;
  loads: number;
  sessions: number;
  contextChars: number;
  charsEmittedLoads: number;
  avgChars: number | null;
  harnesses: string;
  lastSeen: string;
};

export function toTargetItems(rows: Row[]): TargetItem[] {
  return rows.map((row, idx) => {
    const loadKind = String(row["load_kind"] ?? "");
    const targetName = orDash(row["target_name"]);
    const contextChars = num(row["context_chars"]);
    return {
      key: `${loadKind}-${targetName}-${idx}`,
      loadKind,
      kindLabel: loadKindLabel(loadKind),
      kindColor: loadKindColor(loadKind, idx),
      targetName,
      loads: num(row["loads"]),
      sessions: num(row["sessions"]),
      contextChars,
      charsEmittedLoads: num(row["chars_emitted_loads"]),
      avgChars: contextChars > 0 ? maybe(row["avg_context_chars"]) : null,
      harnesses: formatHarnesses(row["harnesses"]),
      lastSeen: shortTime(row["last_seen"]),
    };
  });
}

export function filterAndSortTargets(
  items: TargetItem[],
  query: string,
  kindFilter: string,
  sort: { key: TargetSortKey; dir: SortDir },
): TargetItem[] {
  const trimmed = query.trim();
  const matched = items
    .filter((item) => !kindFilter || item.loadKind === kindFilter)
    .map((item) => ({
      item,
      rank: rankSearchMatch(
        trimmed,
        item.targetName,
        `${item.kindLabel} ${item.harnesses}`,
      ),
    }))
    .filter((entry) => entry.rank >= 0);

  const mult = sort.dir === "asc" ? 1 : -1;
  return matched
    .toSorted((a, b) => {
      if (trimmed && b.rank !== a.rank) return b.rank - a.rank;
      if (sort.key === "target") {
        return mult * a.item.targetName.localeCompare(b.item.targetName);
      }
      if (sort.key === "chars") {
        const diff = compareNullableNumber(
          a.item.contextChars > 0 ? a.item.contextChars : null,
          b.item.contextChars > 0 ? b.item.contextChars : null,
          sort.dir,
        );
        return diff !== 0 ? diff : b.item.loads - a.item.loads;
      }
      if (sort.key === "sessions") {
        return mult * (a.item.sessions - b.item.sessions);
      }
      return mult * (a.item.loads - b.item.loads);
    })
    .map((entry) => entry.item);
}

function TargetDrawer({ item }: { item: TargetItem }) {
  const showFullPath = item.targetName.length > 36;
  return (
    <div className="instr-row-drawer">
      <dl className="instr-drawer-dl">
        {showFullPath && (
          <div className="instr-drawer-item">
            <dt>Full path</dt>
            <dd>{item.targetName}</dd>
          </div>
        )}
        <div className="instr-drawer-item">
          <dt>Avg size / load</dt>
          <dd>
            {item.avgChars !== null
              ? `${fmtCount(item.avgChars)} chars${item.charsEmittedLoads > 0 && item.charsEmittedLoads < item.loads ? ` (${fmtCount(item.charsEmittedLoads)} of ${fmtCount(item.loads)} loads emitted)` : ""}`
              : "Not emitted"}
          </dd>
        </div>
        <div className="instr-drawer-item">
          <dt>Harnesses</dt>
          <dd>{item.harnesses}</dd>
        </div>
        <div className="instr-drawer-item">
          <dt>Last seen (UTC)</dt>
          <dd>{item.lastSeen}</dd>
        </div>
      </dl>
    </div>
  );
}

function pctBar(value: number, max: number): number {
  return max > 0 ? Math.min(100, (value / max) * 100) : 0;
}

function TargetBarRow({
  item,
  maxLoads,
  maxChars,
  expanded,
  onToggle,
}: {
  item: TargetItem;
  maxLoads: number;
  maxChars: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const loadWidth = pctBar(item.loads, maxLoads);
  const charWidth =
    item.contextChars > 0 ? pctBar(item.contextChars, maxChars) : 0;
  return (
    <div
      className={expanded ? "instr-row-wrap is-expanded" : "instr-row-wrap"}
      role="rowgroup"
    >
      <div className="instr-targets-row" role="row">
        <div className="instr-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} details for ${item.targetName}`}
            onClick={onToggle}
          >
            <ExpandChevron open={expanded} />
          </button>
          <div className="instr-target-stack">
            <HoverTip align="left" tip={item.targetName}>
              <span className="instr-target-path" tabIndex={0}>
                {item.targetName}
              </span>
            </HoverTip>
            <span className="instr-target-kind">{item.kindLabel}</span>
          </div>
        </div>
        <div className="instr-bar-cell" role="cell">
          <div className="instr-bar-track" aria-hidden="true">
            <span
              className="instr-bar-fill"
              style={{ width: `${loadWidth}%`, background: INSTR_COLORS.loads }}
            />
          </div>
          <span className="instr-bar-val">{fmtCount(item.loads)}</span>
        </div>
        <div
          className="instr-bar-cell"
          role="cell"
          aria-label={
            item.contextChars > 0 ? undefined : "Character size not emitted"
          }
        >
          {item.contextChars > 0 && (
            <>
              <div className="instr-bar-track" aria-hidden="true">
                <span
                  className="instr-bar-fill"
                  style={{
                    width: `${charWidth}%`,
                    background: INSTR_COLORS.chars,
                  }}
                />
              </div>
              <span className="instr-bar-val">
                {fmtCount(item.contextChars)}
              </span>
            </>
          )}
        </div>
        <div className="instr-num-cell" role="cell">
          {fmtCount(item.sessions)}
        </div>
      </div>
      {expanded && <TargetDrawer item={item} />}
    </div>
  );
}

function TopTargetsPanel({ topTargets }: { topTargets: Row[] }) {
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: TargetSortKey; dir: SortDir }>({
    key: "loads",
    dir: "desc",
  });

  const items = toTargetItems(topTargets);
  const totalInScope = num(topTargets[0]?.["total_rows"]) || items.length;
  const presentKinds = [...new Set(items.map((item) => item.loadKind))];
  const filtered = filterAndSortTargets(items, search, kindFilter, sort);
  const visible = showAll ? filtered : filtered.slice(0, 10);
  const maxLoads = Math.max(1, ...items.map((item) => item.loads));
  const rawMaxChars = Math.max(0, ...items.map((item) => item.contextChars));
  const hasEmittedChars = rawMaxChars > 0;
  const maxChars = Math.max(1, rawMaxChars);

  return (
    <Panel
      title="Top loaded targets"
      titleTip="Most repeatedly loaded skill, AGENTS, CLAUDE, hook, plugin, and reference files ranked by load count and context size."
      source="top_targets"
      signals={["instruction.loads"]}
      span={12}
      zone="breakdown"
      dataQ="Q8"
      hideContributors
      chartGuide={TARGETS_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>All-session scope:</strong> ranks raw target load events
            across all sessions (including subagent runs).
          </li>
          <li>
            <strong>Ranking cap:</strong> query returns the top{" "}
            {fmtCount(items.length)} of {fmtCount(totalInScope)} unique targets
            by load count.
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">
          No named instruction targets in the selected range.
        </p>
      ) : (
        <>
          <div className="instr-list-controls">
            <div className="instr-list-inputs">
              <input
                type="search"
                className="instr-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${fmtCount(items.length)} loaded targets…`}
                aria-label="Search loaded targets"
              />
              <select
                className="instr-select"
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value)}
                aria-label="Filter targets by load kind"
              >
                <option value="">
                  All kinds ({fmtCount(presentKinds.length)})
                </option>
                {presentKinds.map((kind) => (
                  <option key={kind} value={kind}>
                    {loadKindLabel(kind)}
                  </option>
                ))}
              </select>
            </div>
            <span className="instr-scope-note">
              Showing {fmtCount(visible.length)} of {fmtCount(filtered.length)}
            </span>
          </div>

          <div className="aa-dot-legend">
            <span>
              <i style={{ background: INSTR_COLORS.loads }} />
              Loads (0–{fmtCount(maxLoads)})
            </span>
            {hasEmittedChars && (
              <span>
                <i style={{ background: INSTR_COLORS.chars }} />
                Context size (0–{fmtCount(maxChars)} chars)
              </span>
            )}
            <span>
              <i style={{ background: "var(--color-raised)" }} />
              Unfilled track = scale max
            </span>
          </div>

          <div
            className="instr-targets-list"
            role="table"
            aria-label="Top loaded instruction targets"
          >
            <div className="instr-targets-head" role="row">
              <SortHeadCell
                label="Target"
                colKey="target"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "target", "asc"))}
              />
              <SortHeadCell
                label="Loads"
                colKey="loads"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "loads", "desc"))}
              />
              <SortHeadCell
                label="Context size"
                colKey="chars"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "chars", "desc"))}
              />
              <SortHeadCell
                label="Sessions"
                colKey="sessions"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "sessions", "desc"))}
              />
            </div>
            {visible.length === 0 ? (
              <p className="empty">No loaded targets match your filter.</p>
            ) : (
              visible.map((item) => (
                <TargetBarRow
                  key={item.key}
                  item={item}
                  maxLoads={maxLoads}
                  maxChars={maxChars}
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

          <div className="instr-panel-foot">
            <span>
              {totalInScope > items.length
                ? `Top ${fmtCount(items.length)} of ${fmtCount(totalInScope)} targets in scope (ranked by raw loads). Blank context size = not emitted by harness.`
                : `${fmtCount(items.length)} targets in scope. Blank context size = not emitted by harness.`}
            </span>
            {filtered.length > 10 && (
              <button
                type="button"
                className="instr-more-btn"
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll
                  ? "Show top 10"
                  : `Show all ${fmtCount(filtered.length)} targets`}
              </button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

export function InstructionTargetsTab({
  loadsByKind,
  topTargets,
  rootLoadsTotal,
}: {
  loadsByKind: Row[];
  topTargets: Row[];
  rootLoadsTotal: number;
}) {
  return (
    <Section zone="breakdown" dataQ="Q8" hideContributors>
      <LoadMixPanel loadsByKind={loadsByKind} rootLoadsTotal={rootLoadsTotal} />
      <TopTargetsPanel topTargets={topTargets} />
    </Section>
  );
}
