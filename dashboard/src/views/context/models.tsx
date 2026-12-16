import { useState } from "react";
import { isHarness, type Harness, type Row } from "../../contracts";
import { HoverTip, Panel, Section, ViewLink } from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  maybe,
  num,
  orDash,
  plural,
} from "../../format";
import { ContextModelsQuadrant } from "../../visualizations/theme-quadrants";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  aggregateUncachedMix,
  CTX_COLORS,
  fmtTokensPrecise,
  humanHarnessName,
  isRowCacheWritesObserved,
  medianOf,
  niceRateCeiling,
  rankSearchMatch,
  type TokenMixSlice,
} from "./model";

type ModelCohort = "all" | "high_volume";
type ModelSortKey =
  | "model"
  | "hitRate"
  | "cliffRate"
  | "tasks"
  | "inputTokens"
  | "cacheWrites"
  | "compactions"
  | "rereads";
type MixMode = "harness" | "model";
type MixSortKey =
  "label" | "sharePct" | "uncachedTokens" | "cacheWrites" | "hitRate";
type SortDir = "asc" | "desc";

const MODELS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Shared comparison scales:</strong> compare cache hit rate (0–100%,
      higher is better ↑) and cache cliff rate (lower is better ↓) across every
      harness · model cohort.
    </li>
    <li>
      <strong>Medians &amp; low-sample honesty:</strong> vertical black ticks
      mark active-view medians; muted bars with ◇ flag cohorts with fewer than
      20 root tasks. Switch to <strong>≥ 20 tasks</strong> to exclude small
      cohorts and tighten the cliff axis.
    </li>
    <li>
      <strong>Expand any row (▸)</strong> for cached/uncached tokens, 5m vs. 1h
      cache-write TTL splits, explicit vs. inferred compactions, and a direct
      harness filter link.
    </li>
  </ul>
);

const MIX_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>100% uncached token composition:</strong> hover any donut slice or
      table row to cross-highlight where uncached prompt tokens originate.
    </li>
    <li>
      <strong>Switch grouping:</strong> toggle between{" "}
      <strong>By harness</strong> and <strong>By model</strong> in the panel
      header.
    </li>
    <li>
      <strong>Write tokens &amp; TTL:</strong> shows observed cache-creation
      tokens; hover any figure for its 5m vs. 1h TTL breakdown. Blank cells
      indicate harnesses that do not emit cache-creation telemetry.
    </li>
  </ul>
);

type ModelRowItem = {
  key: string;
  harness: Harness | "";
  harnessLabel: string;
  model: string;
  tasks: number;
  inputTokens: number;
  cachedTokens: number;
  uncachedTokens: number;
  hitRate: number | null;
  cliffTasks: number;
  cliffRate: number | null;
  writesObserved: boolean;
  cacheWrites: number;
  writes5m: number;
  writes1h: number;
  totalCompactions: number;
  explicitCompactions: number;
  inferredCompactions: number;
  rereads: number;
};

function toModelItems(
  rows: Row[],
  registryUnsupported: boolean,
): ModelRowItem[] {
  return rows.map((row, idx) => {
    const rawHarness = String(row["harness"] ?? "").trim();
    const harness: Harness | "" = isHarness(rawHarness) ? rawHarness : "";
    const model = orDash(row["model"]);
    const tasks = num(row["tasks"]);
    const inputTokens = num(row["input_tokens"]);
    const writesObserved = isRowCacheWritesObserved(row, registryUnsupported);
    return {
      key: `${rawHarness}-${model}-${idx}`,
      harness,
      harnessLabel: humanHarnessName(rawHarness),
      model,
      tasks,
      inputTokens,
      cachedTokens: num(row["cached_input"]),
      uncachedTokens: num(row["uncached_input"]),
      hitRate: inputTokens > 0 ? maybe(row["cache_hit_rate"]) : null,
      cliffTasks: num(row["cache_cliff_tasks"]),
      cliffRate: tasks > 0 ? maybe(row["cache_cliff_rate"]) : null,
      writesObserved,
      cacheWrites: writesObserved ? num(row["cache_creation_input"]) : 0,
      writes5m: writesObserved ? num(row["cache_creation_5m_tokens"]) : 0,
      writes1h: writesObserved ? num(row["cache_creation_1h_tokens"]) : 0,
      totalCompactions: num(row["total_compactions"]),
      explicitCompactions: num(row["explicit_compactions"]),
      inferredCompactions: num(row["inferred_compactions"]),
      rereads: num(row["duplicate_exact_rereads"]),
    };
  });
}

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

function SortHeadCell<K extends string>({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
  hideClass = "",
}: {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir };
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

function pctOf(value: number, max: number): number {
  return max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
}

function ModelRateBar({
  rate,
  max,
  median,
  color,
  lowSample,
  tip,
  emptyLabel,
}: {
  rate: number | null;
  max: number;
  median: number | null;
  color: string;
  lowSample: boolean;
  tip: string;
  emptyLabel: string;
}) {
  if (rate === null) {
    return <div className="ctx-unmeasured" aria-label={emptyLabel} />;
  }
  const widthPct = pctOf(rate, max);
  const medLeft = median !== null ? pctOf(median, max) : null;
  return (
    <HoverTip align="right" tip={tip}>
      <div className="ctx-bar-cell" tabIndex={0}>
        <div className="ctx-bar-track" aria-hidden="true">
          {widthPct > 0 && (
            <span
              className={
                lowSample ? "ctx-bar-fill ctx-bar-fill-muted" : "ctx-bar-fill"
              }
              style={{ width: `${widthPct}%`, background: color }}
            />
          )}
          {medLeft !== null && (
            <span className="ctx-bar-med" style={{ left: `${medLeft}%` }} />
          )}
        </div>
        <span
          className={
            lowSample ? "ctx-bar-val ctx-bar-val-muted" : "ctx-bar-val"
          }
        >
          {lowSample && <i className="ctx-low-diamond" aria-hidden="true" />}
          {fmtPct(rate)}
        </span>
      </div>
    </HoverTip>
  );
}

function ModelRowDrawer({ item }: { item: ModelRowItem }) {
  const ttlEmitted =
    item.writesObserved && (item.writes5m > 0 || item.writes1h > 0);
  const uncachedShare =
    item.inputTokens > 0
      ? (item.uncachedTokens / item.inputTokens) * 100
      : null;
  return (
    <div className="ctx-row-drawer">
      <dl className="ctx-drawer-dl">
        <div className="ctx-drawer-item">
          <dt>Cached input</dt>
          <dd>
            {item.inputTokens > 0
              ? `${fmtTokensPrecise(item.cachedTokens)} tokens`
              : "0 tokens"}
          </dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>Uncached input</dt>
          <dd>
            {item.inputTokens > 0
              ? `${fmtTokensPrecise(item.uncachedTokens)} tokens (${fmtPct(uncachedShare)})`
              : "0 tokens"}
          </dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>5m TTL writes</dt>
          <dd>
            {ttlEmitted
              ? `${fmtTokensPrecise(item.writes5m)} tokens`
              : "Not emitted"}
          </dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>1h TTL writes</dt>
          <dd>
            {ttlEmitted
              ? `${fmtTokensPrecise(item.writes1h)} tokens`
              : "Not emitted"}
          </dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>Explicit compactions</dt>
          <dd>{fmtCount(item.explicitCompactions)}</dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>Inferred compactions</dt>
          <dd>{fmtCount(item.inferredCompactions)}</dd>
        </div>
        <div className="ctx-drawer-item">
          <dt>Cache cliff tasks</dt>
          <dd>
            {fmtCount(item.cliffTasks)} / {fmtCount(item.tasks)}
          </dd>
        </div>
      </dl>
      {item.harness && (
        <div className="ctx-drawer-action">
          <ViewLink
            view="context"
            filterPatch={{ harness: item.harness }}
            ariaLabel={`Filter Context to ${item.harnessLabel}`}
          >
            Filter to {item.harnessLabel} →
          </ViewLink>
        </div>
      )}
    </div>
  );
}

function modelRowTips(
  item: ModelRowItem,
  lowSample: boolean,
  minRateN: number,
) {
  const lowNote = lowSample ? ` · low sample (< ${minRateN} tasks)` : "";
  return {
    hitTip:
      item.hitRate !== null
        ? `Cache hit: ${fmtPct(item.hitRate)} (${fmtTokensPrecise(item.cachedTokens)} / ${fmtTokensPrecise(item.inputTokens)} input tokens)${lowNote}`
        : "Cache hit rate unmeasured (0 input tokens)",
    cliffTip:
      item.cliffRate !== null
        ? `Cache cliff: ${fmtPct(item.cliffRate)} (${fmtCount(item.cliffTasks)} / ${plural(item.tasks, "task")})${lowNote}`
        : "Cache cliff rate unmeasured",
    compTip: `${fmtCount(item.explicitCompactions)} explicit, ${fmtCount(item.inferredCompactions)} inferred compactions`,
  };
}

function ModelComparisonRow({
  item,
  cliffMax,
  medianHit,
  medianCliff,
  minRateN,
  expanded,
  onToggle,
}: {
  item: ModelRowItem;
  cliffMax: number;
  medianHit: number | null;
  medianCliff: number | null;
  minRateN: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const lowSample = item.tasks < minRateN;
  const { hitTip, cliffTip, compTip } = modelRowTips(item, lowSample, minRateN);

  return (
    <div
      className={expanded ? "ctx-row-wrap is-expanded" : "ctx-row-wrap"}
      role="rowgroup"
    >
      <div className="ctx-models-row" role="row">
        <div className="ctx-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} details for ${item.harnessLabel} ${item.model}`}
            onClick={onToggle}
          >
            <ExpandChevron open={expanded} />
          </button>
          <div className="ctx-model-stack">
            <HoverTip align="left" tip={`${item.harnessLabel} · ${item.model}`}>
              <span className="ctx-model-name" tabIndex={0}>
                {item.model}
              </span>
            </HoverTip>
            <span className="ctx-model-harness">{item.harnessLabel}</span>
          </div>
        </div>

        <div className="ctx-bar-host" role="cell">
          <ModelRateBar
            rate={item.hitRate}
            max={100}
            median={medianHit}
            color={CTX_COLORS.cacheHit}
            lowSample={lowSample}
            tip={hitTip}
            emptyLabel="Cache hit unmeasured (0 input tokens)"
          />
        </div>

        <div className="ctx-bar-host" role="cell">
          <ModelRateBar
            rate={item.cliffRate}
            max={cliffMax}
            median={medianCliff}
            color={CTX_COLORS.cliff}
            lowSample={lowSample}
            tip={cliffTip}
            emptyLabel="Cache cliff unmeasured"
          />
        </div>

        <div className="ctx-num-cell" role="cell">
          {fmtCount(item.tasks)}
        </div>

        <div className="ctx-num-cell ctx-hide-narrow" role="cell">
          {item.inputTokens > 0 ? fmtTokensPrecise(item.inputTokens) : ""}
        </div>

        <div
          className="ctx-num-cell ctx-hide-narrow"
          role="cell"
          aria-label={
            item.writesObserved
              ? undefined
              : "Cache writes not emitted by harness"
          }
        >
          {item.writesObserved ? fmtTokensPrecise(item.cacheWrites) : ""}
        </div>

        <div className="ctx-num-cell ctx-hide-narrow" role="cell">
          {item.totalCompactions > 0 ? (
            <HoverTip align="right" underline tip={compTip}>
              <span tabIndex={0}>{fmtCount(item.totalCompactions)}</span>
            </HoverTip>
          ) : (
            fmtCount(0)
          )}
        </div>

        <div className="ctx-num-cell ctx-hide-narrow" role="cell">
          {fmtCount(item.rereads)}
        </div>
      </div>
      {expanded && <ModelRowDrawer item={item} />}
    </div>
  );
}

const MODEL_COMPARATORS: Record<
  ModelSortKey,
  (a: ModelRowItem, b: ModelRowItem, dir: SortDir) => number
> = {
  model: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.model.localeCompare(b.model),
  hitRate: (a, b, dir) => compareNullableNumber(a.hitRate, b.hitRate, dir),
  cliffRate: (a, b, dir) =>
    compareNullableNumber(a.cliffRate, b.cliffRate, dir),
  tasks: (a, b, dir) => compareNullableNumber(a.tasks, b.tasks, dir),
  inputTokens: (a, b, dir) =>
    compareNullableNumber(a.inputTokens, b.inputTokens, dir),
  cacheWrites: (a, b, dir) =>
    compareNullableNumber(
      a.writesObserved ? a.cacheWrites : null,
      b.writesObserved ? b.cacheWrites : null,
      dir,
    ),
  compactions: (a, b, dir) =>
    compareNullableNumber(a.totalCompactions, b.totalCompactions, dir),
  rereads: (a, b, dir) => compareNullableNumber(a.rereads, b.rereads, dir),
};

function filterAndSortModels(opts: {
  items: ModelRowItem[];
  cohort: ModelCohort;
  harnessFilter: string;
  query: string;
  sort: { key: ModelSortKey; dir: SortDir };
  minRateN: number;
}): ModelRowItem[] {
  const { items, cohort, harnessFilter, query, sort, minRateN } = opts;
  const trimmed = query.trim();
  const matched = items
    .filter((item) => cohort === "all" || item.tasks >= minRateN)
    .filter((item) => !harnessFilter || item.harness === harnessFilter)
    .map((item) => ({
      item,
      rank: rankSearchMatch(trimmed, item.model, item.harnessLabel),
    }))
    .filter((entry) => entry.rank >= 0);

  const compare = MODEL_COMPARATORS[sort.key];
  return matched
    .toSorted((a, b) =>
      trimmed && b.rank !== a.rank
        ? b.rank - a.rank
        : compare(a.item, b.item, sort.dir),
    )
    .map((entry) => entry.item);
}

function ModelComparisonTableHead({
  sort,
  onSort,
}: {
  sort: { key: ModelSortKey; dir: SortDir };
  onSort: (key: ModelSortKey, defaultDir: SortDir) => void;
}) {
  return (
    <div className="ctx-models-head" role="row">
      <SortHeadCell
        label="Model"
        colKey="model"
        sort={sort}
        onClick={() => onSort("model", "asc")}
      />
      <SortHeadCell
        label="Cache hit"
        colKey="hitRate"
        sort={sort}
        onClick={() => onSort("hitRate", "desc")}
      />
      <SortHeadCell
        label="Cache cliff"
        colKey="cliffRate"
        sort={sort}
        onClick={() => onSort("cliffRate", "desc")}
      />
      <SortHeadCell
        label="Tasks"
        colKey="tasks"
        sort={sort}
        numeric
        onClick={() => onSort("tasks", "desc")}
      />
      <SortHeadCell
        label="Input tokens"
        colKey="inputTokens"
        sort={sort}
        numeric
        hideClass="ctx-hide-narrow"
        onClick={() => onSort("inputTokens", "desc")}
      />
      <SortHeadCell
        label="Write tokens"
        colKey="cacheWrites"
        sort={sort}
        numeric
        hideClass="ctx-hide-narrow"
        onClick={() => onSort("cacheWrites", "desc")}
      />
      <SortHeadCell
        label="Compactions"
        colKey="compactions"
        sort={sort}
        numeric
        hideClass="ctx-hide-narrow"
        onClick={() => onSort("compactions", "desc")}
      />
      <SortHeadCell
        label="File re-reads"
        colKey="rereads"
        sort={sort}
        numeric
        hideClass="ctx-hide-narrow"
        onClick={() => onSort("rereads", "desc")}
      />
    </div>
  );
}

function ModelComparisonControls({
  totalCount,
  visibleCount,
  filteredCount,
  presentHarnesses,
  search,
  harnessFilter,
  onSearch,
  onHarness,
}: {
  totalCount: number;
  visibleCount: number;
  filteredCount: number;
  presentHarnesses: Harness[];
  search: string;
  harnessFilter: string;
  onSearch: (v: string) => void;
  onHarness: (v: string) => void;
}) {
  return (
    <div className="ctx-list-controls">
      <div className="ctx-list-inputs">
        <input
          type="search"
          className="ctx-search"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder={`Search ${fmtCount(totalCount)} model cohorts…`}
          aria-label="Search model cohorts"
        />
        {presentHarnesses.length > 1 && (
          <select
            className="ctx-select"
            value={harnessFilter}
            onChange={(e) => onHarness(e.target.value)}
            aria-label="Filter models by harness"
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
        Showing {fmtCount(visibleCount)} of {fmtCount(filteredCount)}
      </span>
    </div>
  );
}

function ModelComparisonLegend({
  cliffMax,
  medianHit,
  medianCliff,
  hasLowSample,
  minRateN,
}: {
  cliffMax: number;
  medianHit: number | null;
  medianCliff: number | null;
  hasLowSample: boolean;
  minRateN: number;
}) {
  const medParts = [
    medianHit !== null ? `Hit ${fmtPct(medianHit)}` : "",
    medianCliff !== null ? `Cliff ${fmtPct(medianCliff)}` : "",
  ].filter(Boolean);
  return (
    <div className="aa-dot-legend">
      <span>
        <i style={{ background: CTX_COLORS.cacheHit }} />
        Cache hit (0–100%, higher is better ↑)
      </span>
      <span>
        <i style={{ background: CTX_COLORS.cliff }} />
        Cache cliff (0–{cliffMax}%, lower is better ↓)
      </span>
      {medParts.length > 0 && (
        <span>
          <span className="ctx-legend-med" aria-hidden="true" />
          Active median ({medParts.join(", ")})
        </span>
      )}
      {hasLowSample && (
        <span>
          <i className="key-hollow-diamond" aria-hidden="true" />
          Low sample (&lt; {minRateN} tasks)
        </span>
      )}
    </div>
  );
}

function ModelComparisonPanel({
  byModel,
  registryUnsupported,
  minRateN,
}: {
  byModel: Row[];
  registryUnsupported: boolean;
  minRateN: number;
}) {
  const [cohort, setCohort] = useState<ModelCohort>("all");
  const [harnessFilter, setHarnessFilter] = useState("");
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: ModelSortKey; dir: SortDir }>({
    key: "inputTokens",
    dir: "desc",
  });

  const items = toModelItems(byModel, registryUnsupported);
  const presentHarnesses = [
    ...new Set(
      items.map((item) => item.harness).filter((h): h is Harness => h !== ""),
    ),
  ];
  const filtered = filterAndSortModels({
    items,
    cohort,
    harnessFilter,
    query: search,
    sort,
    minRateN,
  });
  const visible = showAll ? filtered : filtered.slice(0, 10);
  const hasLowSample = visible.some((item) => item.tasks < minRateN);

  const cliffMax = niceRateCeiling(
    filtered.map((item) => item.cliffRate ?? 0),
    15,
    1,
  );
  const medianHit = medianOf(
    filtered.map((item) => item.hitRate).filter((v): v is number => v !== null),
  );
  const medianCliff = medianOf(
    filtered
      .map((item) => item.cliffRate)
      .filter((v): v is number => v !== null),
  );
  const handleSort = (key: ModelSortKey, defaultDir: SortDir) =>
    setSort((s) => nextSort(s, key, defaultDir));

  return (
    <Panel
      id="context-models"
      title="Model cache comparison"
      titleTip="Compare cache hit rate, cache cliff incidence, write volume, compactions, and duplicate re-reads across harness and model cohorts."
      source="by_model"
      signals={[]}
      span={12}
      zone="breakdown"
      dataQ="Q17"
      hideContributors
      chartGuide={MODELS_GUIDE}
      headerAction={
        <div className="ctx-seg" role="group" aria-label="Model volume filter">
          <button
            type="button"
            className={cohort === "all" ? "ctx-seg-btn active" : "ctx-seg-btn"}
            data-label="All models"
            aria-pressed={cohort === "all"}
            onClick={() => setCohort("all")}
          >
            All models
          </button>
          <button
            type="button"
            className={
              cohort === "high_volume" ? "ctx-seg-btn active" : "ctx-seg-btn"
            }
            data-label={`≥ ${minRateN} tasks`}
            aria-pressed={cohort === "high_volume"}
            onClick={() => setCohort("high_volume")}
          >
            ≥ {minRateN} tasks
          </button>
        </div>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Root-task rollup scope:</strong> compares cohorts within the
            selected UTC window and active project filter so repo mix stays
            matched.
          </li>
          <li>
            <strong>≥ {minRateN} tasks filter:</strong> excludes low-sample
            cohorts so tiny samples do not stretch the cache cliff axis.
          </li>
          <li>
            <strong>Blank values:</strong> Write tokens render blank when a
            harness does not emit cache-creation tokens; Cache hit renders blank
            when input tokens are zero.
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">No model cache rows in the selected range.</p>
      ) : (
        <>
          <ContextModelsQuadrant items={filtered} minRateN={minRateN} />
          <ModelComparisonControls
            totalCount={items.length}
            visibleCount={visible.length}
            filteredCount={filtered.length}
            presentHarnesses={presentHarnesses}
            search={search}
            harnessFilter={harnessFilter}
            onSearch={setSearch}
            onHarness={setHarnessFilter}
          />
          <ModelComparisonLegend
            cliffMax={cliffMax}
            medianHit={medianHit}
            medianCliff={medianCliff}
            hasLowSample={hasLowSample}
            minRateN={minRateN}
          />
          <div
            className="ctx-list"
            role="table"
            aria-label="Model cache comparison"
          >
            <ModelComparisonTableHead sort={sort} onSort={handleSort} />
            {visible.length === 0 ? (
              <p className="empty">No model cohorts match your filter.</p>
            ) : (
              visible.map((item) => (
                <ModelComparisonRow
                  key={item.key}
                  item={item}
                  cliffMax={cliffMax}
                  medianHit={medianHit}
                  medianCliff={medianCliff}
                  minRateN={minRateN}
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
          <div className="ctx-panel-foot">
            <span>
              Blank Write tokens = not emitted; blank Cache hit = 0 input
              tokens. Expand any row for TTL &amp; compaction splits.
            </span>
            {filtered.length > 10 && (
              <button
                type="button"
                className="ctx-more-btn"
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll
                  ? "Show top 10"
                  : `Show all ${fmtCount(filtered.length)} models`}
              </button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

function UncachedDonut({
  slices,
  distinctCount,
  totalUncached,
  mode,
  activeKey,
  onHover,
}: {
  slices: TokenMixSlice[];
  distinctCount: number;
  totalUncached: number;
  mode: MixMode;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = slices.find((s) => s.key === activeKey);
  const centerTop = active
    ? fmtTokensPrecise(active.uncachedTokens)
    : fmtTokensPrecise(totalUncached);
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.sharePct, 1)}`
    : mode === "harness"
      ? plural(distinctCount, "harness", "harnesses")
      : plural(distinctCount, "model");

  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Uncached input composition (${centerTop} tokens)`}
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

const MIX_COMPARATORS: Record<
  MixSortKey,
  (a: TokenMixSlice, b: TokenMixSlice, dir: SortDir) => number
> = {
  label: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.label.localeCompare(b.label),
  sharePct: (a, b, dir) => compareNullableNumber(a.sharePct, b.sharePct, dir),
  uncachedTokens: (a, b, dir) =>
    compareNullableNumber(a.uncachedTokens, b.uncachedTokens, dir),
  cacheWrites: (a, b, dir) =>
    compareNullableNumber(
      a.writesObserved ? a.cacheWrites : null,
      b.writesObserved ? b.cacheWrites : null,
      dir,
    ),
  hitRate: (a, b, dir) => compareNullableNumber(a.hitRate, b.hitRate, dir),
};

export function sortMixSlices(
  slices: TokenMixSlice[],
  sort: { key: MixSortKey; dir: SortDir },
): TokenMixSlice[] {
  const compare = MIX_COMPARATORS[sort.key];
  return slices.toSorted((a, b) => {
    if (a.key === "__other__" && b.key !== "__other__") return 1;
    if (b.key === "__other__" && a.key !== "__other__") return -1;
    return compare(a, b, sort.dir);
  });
}

function MixWriteTip({ slice }: { slice: TokenMixSlice }) {
  const hasTtl =
    slice.writesObserved && (slice.writes5m > 0 || slice.writes1h > 0);
  if (!hasTtl) {
    return (
      <span>
        {fmtTokensPrecise(slice.cacheWrites)} write tokens (no 5m vs. 1h TTL
        split recorded).
      </span>
    );
  }
  const unsplit = Math.max(
    0,
    slice.cacheWrites - slice.writes5m - slice.writes1h,
  );
  return (
    <dl className="ctx-tip-dl">
      <div>
        <dt>5m TTL</dt>
        <dd>{fmtTokensPrecise(slice.writes5m)} tokens</dd>
      </div>
      <div>
        <dt>1h TTL</dt>
        <dd>{fmtTokensPrecise(slice.writes1h)} tokens</dd>
      </div>
      {unsplit > 0 && (
        <div>
          <dt>No TTL split</dt>
          <dd>{fmtTokensPrecise(unsplit)} tokens</dd>
        </div>
      )}
    </dl>
  );
}

function MixTableRow({
  slice,
  active,
  onHover,
}: {
  slice: TokenMixSlice;
  active: boolean;
  onHover: (key: string | null) => void;
}) {
  return (
    <div
      role="row"
      className={active ? "ctx-mix-row active" : "ctx-mix-row"}
      onMouseEnter={() => onHover(slice.key)}
      onMouseLeave={() => onHover(null)}
    >
      <div className="ctx-mix-kind" role="cell">
        <span className="ctx-mix-kind-top">
          <span
            className="ctx-swatch ctx-swatch-sm"
            style={{ background: slice.color }}
            aria-hidden="true"
          />
          <span>{slice.label}</span>
        </span>
        {slice.harnessesNote ? (
          <HoverTip align="left" underline tip={slice.harnessesNote}>
            <span className="ctx-mix-kind-sub" tabIndex={0}>
              {slice.subLabel}
            </span>
          </HoverTip>
        ) : (
          <span className="ctx-mix-kind-sub">{slice.subLabel}</span>
        )}
      </div>
      <div className="ctx-mix-cell-num" role="cell">
        {fmtPct(slice.sharePct)}
      </div>
      <div className="ctx-mix-cell-num" role="cell">
        {fmtTokensPrecise(slice.uncachedTokens)}
      </div>
      <div
        className="ctx-mix-cell-num"
        role="cell"
        aria-label={
          slice.writesObserved ? undefined : "Cache writes not emitted"
        }
      >
        {slice.writesObserved && (
          <HoverTip align="right" underline tip={<MixWriteTip slice={slice} />}>
            <span tabIndex={0}>{fmtTokensPrecise(slice.cacheWrites)}</span>
          </HoverTip>
        )}
      </div>
      <div className="ctx-mix-cell-num" role="cell">
        {slice.hitRate !== null ? fmtPct(slice.hitRate) : ""}
      </div>
    </div>
  );
}

function UncachedMixPanel({
  kpiRows,
  byModel,
  registryUnsupported,
}: {
  kpiRows: Row[];
  byModel: Row[];
  registryUnsupported: boolean;
}) {
  const [mode, setMode] = useState<MixMode>("harness");
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: MixSortKey; dir: SortDir }>({
    key: "uncachedTokens",
    dir: "desc",
  });

  const { slices, distinctCount, totalUncached, totalInput, omittedTasks } =
    aggregateUncachedMix({
      kpiRows,
      byModel,
      mode,
      registryUnsupported,
    });
  const sorted = sortMixSlices(slices, sort);
  const switchMode = (next: MixMode) => {
    setMode(next);
    setHoverKey(null);
  };

  return (
    <Panel
      title="Uncached input and write mix"
      titleTip="100% composition of uncached prompt input tokens across harnesses or models, paired with observed cache-write TTL splits and cache hit rates."
      source={mode === "harness" ? "kpi" : "by_model"}
      signals={[]}
      span={12}
      zone="breakdown"
      dataQ="Q17"
      hideContributors
      chartGuide={MIX_GUIDE}
      headerAction={
        <div className="ctx-seg" role="group" aria-label="Group uncached mix">
          <button
            type="button"
            className={
              mode === "harness" ? "ctx-seg-btn active" : "ctx-seg-btn"
            }
            data-label="By harness"
            aria-pressed={mode === "harness"}
            onClick={() => switchMode("harness")}
          >
            By harness
          </button>
          <button
            type="button"
            className={mode === "model" ? "ctx-seg-btn active" : "ctx-seg-btn"}
            data-label="By model"
            aria-pressed={mode === "model"}
            onClick={() => switchMode("model")}
          >
            By model
          </button>
        </div>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Uncached share of total input:</strong>{" "}
            {fmtTokensPrecise(totalUncached)} uncached out of{" "}
            {fmtTokensPrecise(totalInput)} total root-task input tokens in
            scope.
          </li>
          <li>
            <strong>TTL breakdown:</strong> hover any Write tokens value to view
            5-minute vs. 1-hour cache-creation lifetimes where emitted; blank
            cells mean cache writes are not emitted by that harness.
          </li>
        </ul>
      }
    >
      {sorted.length === 0 ? (
        <p className="empty">No uncached input tokens in the selected range.</p>
      ) : (
        <>
          <div className="ctx-mix-layout">
            <UncachedDonut
              slices={slices}
              distinctCount={distinctCount}
              totalUncached={totalUncached}
              mode={mode}
              activeKey={hoverKey}
              onHover={setHoverKey}
            />
            <div
              className="aa-drag-table"
              role="table"
              aria-label="Uncached input breakdown"
            >
              <div className="ctx-mix-head" role="row">
                <SortHeadCell
                  label={mode === "harness" ? "Harness" : "Model"}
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
                  label="Uncached tokens"
                  colKey="uncachedTokens"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "uncachedTokens", "desc"))
                  }
                />
                <SortHeadCell
                  label="Write tokens"
                  colKey="cacheWrites"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "cacheWrites", "desc"))
                  }
                />
                <SortHeadCell
                  label="Cache hit"
                  colKey="hitRate"
                  sort={sort}
                  numeric
                  onClick={() => setSort((s) => nextSort(s, "hitRate", "desc"))}
                />
              </div>
              {sorted.map((slice) => (
                <MixTableRow
                  key={slice.key}
                  slice={slice}
                  active={hoverKey === slice.key}
                  onHover={setHoverKey}
                />
              ))}
            </div>
          </div>
          <div className="ctx-panel-foot">
            <span>
              {fmtTokensPrecise(totalUncached)} uncached tokens out of{" "}
              {fmtTokensPrecise(totalInput)} total root-task input tokens. Hover
              Write tokens for 5m / 1h TTL splits; blank = not emitted.
              {mode === "model" && omittedTasks > 0
                ? ` ${plural(omittedTasks, "task")} omitted (zero input tokens or unset model).`
                : ""}
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

export function ContextModelsTab({
  kpiRows,
  byModel,
  registryUnsupported,
  minRateN,
}: {
  kpiRows: Row[];
  byModel: Row[];
  registryUnsupported: boolean;
  minRateN: number;
}) {
  return (
    <Section zone="breakdown" dataQ="Q17" hideContributors>
      <ModelComparisonPanel
        byModel={byModel}
        registryUnsupported={registryUnsupported}
        minRateN={minRateN}
      />
      <UncachedMixPanel
        kpiRows={kpiRows}
        byModel={byModel}
        registryUnsupported={registryUnsupported}
      />
    </Section>
  );
}
