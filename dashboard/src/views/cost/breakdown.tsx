import { useState, type ReactNode } from "react";
import type { Row } from "../../contracts";
import { HoverTip, Panel, Section, ViewLink, useView } from "../../components";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  fmtTokens,
  maybe,
  plural,
} from "../../format";
import {
  CostClassDonut,
  CostTierDonut,
} from "../../visualizations/theme-donuts";
import { CostMapVisuals } from "./map-visuals";
import {
  ariaSortFor,
  BUCKET_SWATCHES,
  buildBucketDonutSlices,
  buildBucketItems,
  buildClassItems,
  buildTierItems,
  nextSortState,
  rankSearchMatch,
  resolveBucketCapInfo,
  sortGlyph,
  type BucketDonutSlice,
  type BucketSpendItem,
  type ClassSpendItem,
  type SortDir,
  type TierSpendItem,
} from "./model";

type BucketSortKey =
  | "bucket"
  | "sharePct"
  | "totalTokens"
  | "subagentShare"
  | "tokensPerClean"
  | "tasks";

type ClassSortKey =
  | "label"
  | "buckets"
  | "sharePct"
  | "totalTokens"
  | "subagentShare"
  | "tokensPerTask"
  | "tasks";

type TierSortKey =
  | "label"
  | "sharePct"
  | "totalTokens"
  | "tasks"
  | "cacheHitRate"
  | "writes5m"
  | "writes1h";

const DEFAULT_VISIBLE_BUCKETS = 10;

const BUCKET_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Part-to-whole ring:</strong> slices show 100% of selected token
      volume across project buckets; the top {BUCKET_SWATCHES.length} projects
      display in distinct colours with remaining projects grouped into one
      neutral grey Other slice.
    </li>
    <li>
      <strong>Cross-highlighted inspection:</strong> hover any ring slice or
      project row to highlight its share and exact token total; click any
      project name to filter the Cost view to that project.
    </li>
    <li>
      <strong>Expand any row (▸)</strong> for its recessed 0–100% Root vs.
      Subagent token composition bar, errored tokens, bucket class, clean tasks,
      and active days.
    </li>
    <li>
      <strong>Per clean task:</strong> hollow ◇ marks fewer than 20 structural
      clean tasks; blank cells have zero clean tasks in range.
    </li>
  </ul>
);

const CLASS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Unified 0–100% share axis:</strong> calibrated bars compare how
      selected token volume divides across bucket classes on the same 0–100%
      scale used for service tiers.
    </li>
    <li>
      <strong>Expand any row (▸)</strong> to inspect root, subagent, and errored
      token counts inside that bucket class.
    </li>
  </ul>
);

const TIER_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Unified 0–100% share axis:</strong> compares provider service
      tiers on the same 0–100% token share scale as bucket classes.
    </li>
    <li>
      <strong>Cache hit &amp; TTL writes:</strong> cache hit divides cached
      input by total input tokens (higher is better ↑); 5m and 1h cache-creation
      columns stay blank when a tier does not emit TTL splits.
    </li>
    <li>
      <strong>Expand any row (▸)</strong> to inspect input, output, cached
      input, and uncached input token counts.
    </li>
  </ul>
);

function ExpandChevron({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={open ? "spark-expand-icon is-open" : "spark-expand-icon"}
      aria-hidden="true"
    >
      <path d="M3.2 2L6.8 5L3.2 8" />
    </svg>
  );
}

function SortHeadCell<K extends string>({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
  tip,
}: {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
  tip?: ReactNode;
}) {
  const active = sort.key === colKey;
  const btnCls = [
    "cost-sort-btn",
    numeric ? "cost-sort-btn-right" : "",
    active ? "active" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const button = (
    <button type="button" className={btnCls} onClick={onClick}>
      <span>{label}</span>
      <span className="cost-sort-glyph" aria-hidden="true">
        {sortGlyph(active, sort.dir)}
      </span>
    </button>
  );
  return (
    <div
      className={numeric ? "cost-col-head-num" : undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <HeaderWithTip label={label} tip={tip} align={numeric ? "right" : "left"}>
        {button}
      </HeaderWithTip>
    </div>
  );
}

function BucketDonut({
  slices,
  capInfo,
  activeSliceKey,
  onHover,
}: {
  slices: BucketDonutSlice[];
  capInfo: ReturnType<typeof resolveBucketCapInfo>;
  activeSliceKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = activeSliceKey
    ? slices.find((s) => s.key === activeSliceKey)
    : undefined;
  const centerTop = active
    ? fmtTokens(active.tokens)
    : fmtTokens(capInfo.loadedTokens);
  const centerLabel = active
    ? active.label
    : capInfo.isCapped
      ? `Top ${fmtCount(capInfo.loadedCount)} projects`
      : plural(capInfo.loadedCount, "project");
  const centerShare = active
    ? fmtPct(active.sharePct)
    : capInfo.isCapped
      ? capInfo.totalServerRows > capInfo.loadedCount
        ? `${fmtPct(capInfo.loadedSharePct)} · of ${fmtCount(capInfo.totalServerRows)}`
        : `share of top ${fmtCount(capInfo.loadedCount)}`
      : "100% of volume";

  return (
    <div className="cost-donut-rail">
      <div className="aa-donut-wrap">
        <svg
          className="aa-donut-svg"
          viewBox="0 0 212 212"
          role="img"
          aria-label={`Project bucket token share (${centerTop} tokens)`}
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
            const isMatch =
              activeSliceKey !== null && slice.key === activeSliceKey;
            const dimmed = activeSliceKey !== null && !isMatch;
            return (
              <circle
                key={slice.key}
                cx={106}
                cy={106}
                r={radius}
                fill="none"
                stroke={slice.color}
                strokeWidth={isMatch ? stroke + 4 : stroke}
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
        <div className="aa-donut-center cost-donut-center" aria-live="polite">
          <strong>{centerTop}</strong>
          <span className="cost-donut-label">{centerLabel}</span>
          <span className="cost-donut-share">{centerShare}</span>
        </div>
      </div>
    </div>
  );
}

export function compareBuckets(
  a: BucketSpendItem,
  b: BucketSpendItem,
  sort: { key: BucketSortKey; dir: SortDir },
): number {
  if (sort.key === "bucket") {
    const mult = sort.dir === "asc" ? 1 : -1;
    return a.bucket.localeCompare(b.bucket) * mult;
  }
  return compareNullableNumber(a[sort.key], b[sort.key], sort.dir);
}

function BucketRowDrawer({ item }: { item: BucketSpendItem }) {
  const rootPct =
    item.totalTokens > 0 ? (item.rootTokens / item.totalTokens) * 100 : 0;
  const subPct =
    item.totalTokens > 0 ? (item.subagentTokens / item.totalTokens) * 100 : 0;
  const errPct =
    item.totalTokens > 0 ? (item.erroredTokens / item.totalTokens) * 100 : 0;

  return (
    <div className="cost-drawer">
      <div className="cost-drawer-bar">
        <div className="cost-drawer-bar-head">
          <div className="aa-dot-legend">
            <span>
              <i style={{ background: "var(--color-text-2)" }} />
              Root {fmtPct(rootPct)} ({fmtTokens(item.rootTokens)})
            </span>
            <span>
              <i style={{ background: "var(--color-theme-models)" }} />
              Subagent {fmtPct(subPct)} ({fmtTokens(item.subagentTokens)})
            </span>
          </div>
          <span className="cost-drawer-scale">0–100% of bucket tokens</span>
        </div>
        <div className="cost-drawer-track" aria-hidden="true">
          <span className="aa-scale-tick" style={{ left: "50%" }} />
          <div className="cost-drawer-track-fill">
            <span
              className="aa-whole-comp-seg"
              style={{
                width: `${Math.max(0, rootPct)}%`,
                background: "var(--color-text-2)",
              }}
            />
            {subPct > 0 && (
              <span
                className="aa-whole-comp-seg"
                style={{
                  width: `${Math.max(0, subPct)}%`,
                  background: "var(--color-theme-models)",
                }}
              />
            )}
          </div>
        </div>
      </div>
      <dl className="cost-drawer-dl cost-drawer-dl-5">
        <div className="cost-drawer-item">
          <dt>Bucket class</dt>
          <dd>{item.bucketClassLabel}</dd>
        </div>
        <div className="cost-drawer-item">
          <dt>Errored tokens</dt>
          <dd>
            {fmtTokens(item.erroredTokens)} ({fmtPct(errPct)})
          </dd>
        </div>
        <div className="cost-drawer-item">
          <dt>Tokens / root task</dt>
          <dd>
            {item.tokensPerTask !== null ? fmtTokens(item.tokensPerTask) : ""}
          </dd>
        </div>
        <div className="cost-drawer-item">
          <dt>Structural clean tasks</dt>
          <dd>{fmtCount(item.cleanTasks)}</dd>
        </div>
        <div className="cost-drawer-item">
          <dt>Active days</dt>
          <dd>{fmtCount(item.activeDays)}</dd>
        </div>
      </dl>
    </div>
  );
}

function BucketRowView({
  item,
  active,
  open,
  minRateN,
  onToggle,
  onHover,
}: {
  item: BucketSpendItem;
  active: boolean;
  open: boolean;
  minRateN: number;
  onToggle: () => void;
  onHover: (sliceKey: string | null) => void;
}) {
  const cleanTip = item.lowCleanSample
    ? `${fmtTokens(item.tokensPerClean)} tokens / clean task (${fmtCount(item.cleanTasks)} clean tasks; low sample < ${minRateN}).`
    : `${fmtTokens(item.tokensPerClean)} tokens / clean task across ${fmtCount(item.cleanTasks)} clean tasks.`;

  return (
    <div className={open ? "cost-row-wrap is-open" : "cost-row-wrap"}>
      <div
        className={active ? "cost-bucket-row active" : "cost-bucket-row"}
        role="row"
        onMouseEnter={() => onHover(item.sliceKey)}
        onMouseLeave={() => onHover(null)}
      >
        <div role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={open}
            aria-label={`Toggle token breakdown for ${item.bucket}`}
            onClick={onToggle}
          >
            <ExpandChevron open={open} />
          </button>
        </div>
        <div className="cost-name-cell" role="cell">
          <span
            className="cost-swatch"
            style={{ background: item.color }}
            aria-hidden="true"
          />
          <ViewLink
            view="cost"
            filterPatch={{ project_bucket: item.bucket }}
            ariaLabel={`Filter Cost to ${item.bucket}`}
          >
            {item.bucket}
          </ViewLink>
        </div>
        <div className="cost-num" role="cell">
          {fmtPct(item.sharePct)}
        </div>
        <div className="cost-num cost-num-strong" role="cell">
          {fmtTokens(item.totalTokens)}
        </div>
        <div className="cost-num" role="cell">
          <HoverTip
            align="right"
            tip={`${fmtTokens(item.subagentTokens)} subagent tokens of ${fmtTokens(item.totalTokens)} total tokens.`}
          >
            <span>{fmtPct(item.subagentShare)}</span>
          </HoverTip>
        </div>
        <div className="cost-num" role="cell">
          {item.tokensPerClean !== null ? (
            <HoverTip align="right" tip={cleanTip}>
              <span className={item.lowCleanSample ? "cost-muted-num" : ""}>
                {fmtTokens(item.tokensPerClean)}
                {item.lowCleanSample && (
                  <span className="cost-low-mark" aria-label="low sample">
                    ◇
                  </span>
                )}
              </span>
            </HoverTip>
          ) : null}
        </div>
        <div className="cost-num" role="cell">
          {fmtCount(item.tasks)}
        </div>
      </div>
      {open && <BucketRowDrawer item={item} />}
    </div>
  );
}

function filterAndSortBuckets(
  items: BucketSpendItem[],
  query: string,
  sort: { key: BucketSortKey; dir: SortDir },
): BucketSpendItem[] {
  if (!query.trim()) {
    return items.toSorted((a, b) => compareBuckets(a, b, sort));
  }
  return items
    .map((item) => ({
      item,
      score: rankSearchMatch(query, item.bucket, [item.bucketClassLabel]),
    }))
    .filter((entry) => entry.score > 0)
    .toSorted(
      (a, b) => b.score - a.score || compareBuckets(a.item, b.item, sort),
    )
    .map((entry) => entry.item);
}

function BucketPanelFooter({
  hasLowClean,
  otherCount,
  capInfo,
  minRateN,
  showToggle,
  showAll,
  totalFiltered,
  onToggle,
}: {
  hasLowClean: boolean;
  otherCount: number;
  capInfo: ReturnType<typeof resolveBucketCapInfo>;
  minRateN: number;
  showToggle: boolean;
  showAll: boolean;
  totalFiltered: number;
  onToggle: () => void;
}) {
  const otherText = capInfo.isCapped
    ? `Other (${otherCount} of top ${fmtCount(capInfo.loadedCount)} grouped; ${fmtCount(capInfo.totalServerRows)} total in range)`
    : `Other (${otherCount} projects grouped in ring)`;
  return (
    <div className="cost-panel-foot">
      <div className="aa-dot-legend">
        {otherCount > 0 && (
          <span>
            <i style={{ background: "var(--color-axis)" }} />
            {otherText}
          </span>
        )}
        <span>
          {hasLowClean
            ? `◇ Low sample (< ${minRateN} clean tasks) · Blank Per clean = 0 clean tasks`
            : "Blank Per clean = 0 structural clean tasks"}
        </span>
      </div>
      {showToggle && (
        <button type="button" className="cost-more-btn" onClick={onToggle}>
          {showAll
            ? `Show top ${DEFAULT_VISIBLE_BUCKETS}`
            : `Show all ${fmtCount(totalFiltered)} projects`}
        </button>
      )}
    </div>
  );
}

const otherProjectCount = (slices: BucketDonutSlice[]): number =>
  slices.find((s) => s.key === "__other__")?.projectCount ?? 0;

function ProjectBucketsPanel({
  rows,
  scopeTotalTokens,
}: {
  rows: Row[];
  scopeTotalTokens: number | null;
}) {
  const { minRateN } = useView();
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [hoverSlice, setHoverSlice] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: BucketSortKey; dir: SortDir }>({
    key: "totalTokens",
    dir: "desc",
  });

  const items = buildBucketItems(rows, minRateN);
  const slices = buildBucketDonutSlices(items);
  const otherCount = otherProjectCount(slices);
  const capInfo = resolveBucketCapInfo(items, scopeTotalTokens);
  const filtered = filterAndSortBuckets(items, query, sort);
  const hasQuery = query.trim().length > 0;
  const visible =
    showAll || hasQuery ? filtered : filtered.slice(0, DEFAULT_VISIBLE_BUCKETS);
  const countSuffix =
    capInfo.totalServerRows > items.length
      ? ` (${fmtCount(capInfo.totalServerRows)} total in range)`
      : "";
  const onSort = (key: BucketSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <Panel
      id="cost-breakdown"
      title="Token volume by project bucket"
      titleTip="Share of total tokens (input + output) across project buckets in scope, with subagent share and structural clean-task efficiency."
      source="by_bucket"
      signals={["cost.trace_spend", "cost.errored_spend"]}
      span={12}
      zone="breakdown"
      dataQ="Q23"
      hideContributors
      chartGuide={BUCKET_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Scope:</strong> root tasks and their delegated subagents in
            the selected UTC range and filters.
          </li>
          <li>
            <strong>Per clean task:</strong> divides structural clean tokens by
            structural clean tasks; blank when zero clean tasks occurred.
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">
          No project bucket token volume in the selected range.
        </p>
      ) : (
        <>
          <div className="cost-panel-controls">
            <div className="cost-panel-inputs">
              <input
                type="search"
                className="cost-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search project buckets..."
                aria-label="Search project buckets"
              />
            </div>
            <span className="cost-scope-count">
              Showing {fmtCount(visible.length)} of {fmtCount(filtered.length)}{" "}
              projects{countSuffix}
            </span>
          </div>

          <div className="cost-donut-layout">
            <BucketDonut
              slices={slices}
              capInfo={capInfo}
              activeSliceKey={hoverSlice}
              onHover={setHoverSlice}
            />
            <div
              className="aa-drag-table"
              role="table"
              aria-label="Project bucket token volume"
            >
              <div className="cost-bucket-head" role="row">
                <div role="columnheader" aria-label="Expand" />
                <SortHeadCell
                  label="Project bucket"
                  colKey="bucket"
                  sort={sort}
                  onClick={() => onSort("bucket", "asc")}
                />
                <SortHeadCell
                  label="Share"
                  colKey="sharePct"
                  sort={sort}
                  numeric
                  onClick={() => onSort("sharePct")}
                />
                <SortHeadCell
                  label="Tokens"
                  colKey="totalTokens"
                  sort={sort}
                  numeric
                  onClick={() => onSort("totalTokens")}
                />
                <SortHeadCell
                  label="Subagent"
                  colKey="subagentShare"
                  sort={sort}
                  numeric
                  onClick={() => onSort("subagentShare")}
                  tip="Share of the project's total tokens consumed by delegated subagents."
                />
                <SortHeadCell
                  label="Per clean"
                  colKey="tokensPerClean"
                  sort={sort}
                  numeric
                  onClick={() => onSort("tokensPerClean")}
                  tip={`Average tokens per structural clean task. Hollow ◇ marks < ${minRateN} clean tasks; blank = 0 clean tasks.`}
                />
                <SortHeadCell
                  label="Tasks"
                  colKey="tasks"
                  sort={sort}
                  numeric
                  onClick={() => onSort("tasks")}
                />
              </div>
              {visible.length === 0 ? (
                <p className="empty">
                  No project buckets match &ldquo;{query}&rdquo;.
                </p>
              ) : (
                visible.map((item) => (
                  <BucketRowView
                    key={item.key}
                    item={item}
                    active={hoverSlice === item.sliceKey}
                    open={openKey === item.key}
                    minRateN={minRateN}
                    onToggle={() =>
                      setOpenKey((cur) => (cur === item.key ? null : item.key))
                    }
                    onHover={setHoverSlice}
                  />
                ))
              )}
            </div>
          </div>

          <BucketPanelFooter
            hasLowClean={visible.some((item) => item.lowCleanSample)}
            otherCount={otherCount}
            capInfo={capInfo}
            minRateN={minRateN}
            showToggle={!hasQuery && filtered.length > DEFAULT_VISIBLE_BUCKETS}
            showAll={showAll}
            totalFiltered={filtered.length}
            onToggle={() => setShowAll((prev) => !prev)}
          />
        </>
      )}
    </Panel>
  );
}

function ShareAxisHeader() {
  return (
    <span className="aa-axis-head">
      <span className="aa-axis-mark" style={{ left: "0%" }}>
        0%
      </span>
      <span className="aa-axis-mark aa-axis-mid" style={{ left: "50%" }}>
        50%
      </span>
      <span className="aa-axis-mark aa-axis-end" style={{ right: "0%" }}>
        100% share
      </span>
    </span>
  );
}

export function compareClasses(
  a: ClassSpendItem,
  b: ClassSpendItem,
  sort: { key: ClassSortKey; dir: SortDir },
): number {
  if (sort.key === "label") {
    const mult = sort.dir === "asc" ? 1 : -1;
    return a.label.localeCompare(b.label) * mult;
  }
  return compareNullableNumber(a[sort.key], b[sort.key], sort.dir);
}

function BucketClassesPanel({ rows }: { rows: Row[] }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: ClassSortKey; dir: SortDir }>({
    key: "totalTokens",
    dir: "desc",
  });
  const items = buildClassItems(rows);
  const sorted = items.toSorted((a, b) => compareClasses(a, b, sort));
  const totalTokens = items.reduce((s, item) => s + item.totalTokens, 0);
  const onSort = (key: ClassSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <Panel
      title="Token volume by bucket class"
      titleTip="Rollup token share across bucket classes on a unified 0–100% scale, paired with subagent share and average tokens per root task."
      source="by_class"
      signals={["cost.trace_spend", "cost.errored_spend"]}
      span={12}
      zone="breakdown"
      dataQ="Q23"
      hideContributors
      chartGuide={CLASS_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Scope:</strong> all root tasks and subagent tokens in the
            active category and project filters ({fmtTokens(totalTokens)}{" "}
            tokens).
          </li>
          <li>
            <strong>Unified scale:</strong> tracks measure 0–100% of total
            selected tokens.
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">
          No bucket-class token volume in the selected range.
        </p>
      ) : (
        <div className="cost-comp-block">
          <CostClassDonut items={sorted} />
          <div
            className="aa-drag-table"
            role="table"
            aria-label="Bucket class token volume"
          >
            <div className="cost-class-head" role="row">
              <div role="columnheader" aria-label="Expand" />
              <SortHeadCell
                label="Bucket class"
                colKey="label"
                sort={sort}
                onClick={() => onSort("label", "asc")}
              />
              <SortHeadCell
                label="Buckets"
                colKey="buckets"
                sort={sort}
                numeric
                onClick={() => onSort("buckets")}
              />
              <SortHeadCell
                label="Share"
                colKey="sharePct"
                sort={sort}
                numeric
                onClick={() => onSort("sharePct")}
              />
              <div role="columnheader">
                <ShareAxisHeader />
              </div>
              <SortHeadCell
                label="Tokens"
                colKey="totalTokens"
                sort={sort}
                numeric
                onClick={() => onSort("totalTokens")}
              />
              <SortHeadCell
                label="Subagent"
                colKey="subagentShare"
                sort={sort}
                numeric
                onClick={() => onSort("subagentShare")}
              />
              <SortHeadCell
                label="Per task"
                colKey="tokensPerTask"
                sort={sort}
                numeric
                onClick={() => onSort("tokensPerTask")}
              />
              <SortHeadCell
                label="Tasks"
                colKey="tasks"
                sort={sort}
                numeric
                onClick={() => onSort("tasks")}
              />
            </div>

            {sorted.map((item) => {
              const open = openKey === item.key;
              return (
                <div
                  key={item.key}
                  className={open ? "cost-row-wrap is-open" : "cost-row-wrap"}
                >
                  <div className="cost-class-row" role="row">
                    <div role="cell">
                      <button
                        type="button"
                        className="spark-expand-btn"
                        aria-expanded={open}
                        aria-label={`Toggle token breakdown for ${item.label}`}
                        onClick={() =>
                          setOpenKey((cur) =>
                            cur === item.key ? null : item.key,
                          )
                        }
                      >
                        <ExpandChevron open={open} />
                      </button>
                    </div>
                    <div className="cost-name-cell" role="cell">
                      <span
                        className="cost-swatch"
                        style={{ background: item.color }}
                        aria-hidden="true"
                      />
                      <span className="cost-name-label">{item.label}</span>
                    </div>
                    <div className="cost-num" role="cell">
                      {fmtCount(item.buckets)}
                    </div>
                    <div className="cost-num" role="cell">
                      {fmtPct(item.sharePct)}
                    </div>
                    <div className="cost-bar-host" role="cell">
                      <HoverTip
                        align="center"
                        tip={`${item.label}: ${fmtPct(item.sharePct)} (${fmtTokens(item.totalTokens)} tokens)`}
                      >
                        <div className="aa-scale-track">
                          <span
                            className="aa-scale-tick"
                            style={{ left: "50%" }}
                          />
                          <span
                            className="aa-scale-bar"
                            style={{
                              width: `${Math.min(100, Math.max(0, item.sharePct))}%`,
                              background: item.color,
                            }}
                          />
                        </div>
                      </HoverTip>
                    </div>
                    <div className="cost-num cost-num-strong" role="cell">
                      {fmtTokens(item.totalTokens)}
                    </div>
                    <div className="cost-num" role="cell">
                      {fmtPct(item.subagentShare)}
                    </div>
                    <div className="cost-num" role="cell">
                      {item.tokensPerTask !== null
                        ? fmtTokens(item.tokensPerTask)
                        : ""}
                    </div>
                    <div className="cost-num" role="cell">
                      {fmtCount(item.tasks)}
                    </div>
                  </div>
                  {open && (
                    <div className="cost-drawer">
                      <dl className="cost-drawer-dl cost-drawer-dl-3">
                        <div className="cost-drawer-item">
                          <dt>Root tokens</dt>
                          <dd>{fmtTokens(item.rootTokens)}</dd>
                        </div>
                        <div className="cost-drawer-item">
                          <dt>Subagent tokens</dt>
                          <dd>{fmtTokens(item.subagentTokens)}</dd>
                        </div>
                        <div className="cost-drawer-item">
                          <dt>Errored tokens</dt>
                          <dd>{fmtTokens(item.erroredTokens)}</dd>
                        </div>
                      </dl>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="cost-panel-foot">
            <span>
              Unified bar scale: 0–100% of scope tokens (
              {fmtTokens(totalTokens)} tokens)
            </span>
            <span>Expand ▸ for root, subagent, and errored tokens</span>
          </div>
        </div>
      )}
    </Panel>
  );
}

export function compareTiers(
  a: TierSpendItem,
  b: TierSpendItem,
  sort: { key: TierSortKey; dir: SortDir },
): number {
  if (sort.key === "label") {
    const mult = sort.dir === "asc" ? 1 : -1;
    return a.label.localeCompare(b.label) * mult;
  }
  return compareNullableNumber(a[sort.key], b[sort.key], sort.dir);
}

function ServiceTiersPanel({ rows }: { rows: Row[] }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: TierSortKey; dir: SortDir }>({
    key: "totalTokens",
    dir: "desc",
  });
  const items = buildTierItems(rows);
  const sorted = items.toSorted((a, b) => compareTiers(a, b, sort));
  const totalTokens = items.reduce((s, item) => s + item.totalTokens, 0);
  const onSort = (key: TierSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <Panel
      title="Token volume by service tier"
      titleTip="Provider service tier token share (0–100% unified scale), root task count, prompt cache hit rate, and cache TTL write breakdown."
      source="by_tier_ttl"
      signals={["cost.trace_spend"]}
      span={12}
      zone="breakdown"
      dataQ="Q23"
      hideContributors
      chartGuide={TIER_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Service tiers:</strong> provider service tier reported on
            model calls (Standard/Normal default queue, Priority faster queue,
            Flex/Batch discounted tiers).
          </li>
          <li>
            <strong>Cache TTL splits:</strong> blank 5m/1h write cells indicate
            providers or tiers that do not emit cache-creation TTL telemetry.
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">
          No service-tier token volume rows in the selected range.
        </p>
      ) : (
        <div className="cost-comp-block">
          <CostTierDonut items={sorted} />
          <div
            className="aa-drag-table"
            role="table"
            aria-label="Service tier token volume"
          >
            <div className="cost-tier-head" role="row">
              <div role="columnheader" aria-label="Expand" />
              <SortHeadCell
                label="Service tier"
                colKey="label"
                sort={sort}
                onClick={() => onSort("label", "asc")}
              />
              <SortHeadCell
                label="Share"
                colKey="sharePct"
                sort={sort}
                numeric
                onClick={() => onSort("sharePct")}
              />
              <div role="columnheader">
                <ShareAxisHeader />
              </div>
              <SortHeadCell
                label="Tokens"
                colKey="totalTokens"
                sort={sort}
                numeric
                onClick={() => onSort("totalTokens")}
              />
              <SortHeadCell
                label="Tasks"
                colKey="tasks"
                sort={sort}
                numeric
                onClick={() => onSort("tasks")}
              />
              <SortHeadCell
                label="Cache hit"
                colKey="cacheHitRate"
                sort={sort}
                numeric
                onClick={() => onSort("cacheHitRate")}
                tip="Cached input tokens divided by total input tokens for this tier. Higher is better ↑."
              />
              <SortHeadCell
                label="5m writes"
                colKey="writes5m"
                sort={sort}
                numeric
                onClick={() => onSort("writes5m")}
                tip="Prompt-cache creation tokens with 5-minute TTL. Blank when not emitted by the provider."
              />
              <SortHeadCell
                label="1h writes"
                colKey="writes1h"
                sort={sort}
                numeric
                onClick={() => onSort("writes1h")}
                tip="Prompt-cache creation tokens with 1-hour TTL. Blank when not emitted by the provider."
              />
            </div>

            {sorted.map((item) => {
              const open = openKey === item.key;
              return (
                <div
                  key={item.key}
                  className={open ? "cost-row-wrap is-open" : "cost-row-wrap"}
                >
                  <div className="cost-tier-row" role="row">
                    <div role="cell">
                      <button
                        type="button"
                        className="spark-expand-btn"
                        aria-expanded={open}
                        aria-label={`Toggle token breakdown for ${item.label}`}
                        onClick={() =>
                          setOpenKey((cur) =>
                            cur === item.key ? null : item.key,
                          )
                        }
                      >
                        <ExpandChevron open={open} />
                      </button>
                    </div>
                    <div className="cost-name-cell" role="cell">
                      <span
                        className="cost-swatch"
                        style={{ background: item.color }}
                        aria-hidden="true"
                      />
                      <span className="cost-name-label">{item.label}</span>
                    </div>
                    <div className="cost-num" role="cell">
                      {fmtPct(item.sharePct)}
                    </div>
                    <div className="cost-bar-host" role="cell">
                      <HoverTip
                        align="center"
                        tip={`${item.label}: ${fmtPct(item.sharePct)} (${fmtTokens(item.totalTokens)} tokens)`}
                      >
                        <div className="aa-scale-track">
                          <span
                            className="aa-scale-tick"
                            style={{ left: "50%" }}
                          />
                          <span
                            className="aa-scale-bar"
                            style={{
                              width: `${Math.min(100, Math.max(0, item.sharePct))}%`,
                              background: item.color,
                            }}
                          />
                        </div>
                      </HoverTip>
                    </div>
                    <div className="cost-num cost-num-strong" role="cell">
                      {fmtTokens(item.totalTokens)}
                    </div>
                    <div className="cost-num" role="cell">
                      {fmtCount(item.tasks)}
                    </div>
                    <div className="cost-num" role="cell">
                      <HoverTip
                        align="right"
                        tip={`${fmtTokens(item.cachedInput)} cached of ${fmtTokens(item.inputTokens)} input tokens.`}
                      >
                        <span>{fmtPct(item.cacheHitRate)}</span>
                      </HoverTip>
                    </div>
                    <div className="cost-num" role="cell">
                      {item.writes5m !== null ? fmtTokens(item.writes5m) : ""}
                    </div>
                    <div className="cost-num" role="cell">
                      {item.writes1h !== null ? fmtTokens(item.writes1h) : ""}
                    </div>
                  </div>
                  {open && (
                    <div className="cost-drawer">
                      <dl className="cost-drawer-dl">
                        <div className="cost-drawer-item">
                          <dt>Input tokens</dt>
                          <dd>{fmtTokens(item.inputTokens)}</dd>
                        </div>
                        <div className="cost-drawer-item">
                          <dt>Output tokens</dt>
                          <dd>{fmtTokens(item.outputTokens)}</dd>
                        </div>
                        <div className="cost-drawer-item">
                          <dt>Cached input</dt>
                          <dd>{fmtTokens(item.cachedInput)}</dd>
                        </div>
                        <div className="cost-drawer-item">
                          <dt>Uncached input</dt>
                          <dd>
                            {fmtTokens(
                              Math.max(0, item.inputTokens - item.cachedInput),
                            )}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="cost-panel-foot">
            <span>
              Unified bar scale: 0–100% of scope tokens (
              {fmtTokens(totalTokens)} tokens) · Blank 5m/1h = TTL split not
              emitted
            </span>
            <span>Higher cache hit is better ↑</span>
          </div>
        </div>
      )}
    </Panel>
  );
}

export function CostBreakdownSection({
  data,
}: {
  data: Record<string, Row[]>;
}) {
  const scopeTotalTokens = maybe(data["kpi"]?.[0]?.["total_tokens"]);
  return (
    <Section zone="breakdown" dataQ="Q23" hideContributors>
      <CostMapVisuals rows={data["by_bucket"] ?? []} />
      <ProjectBucketsPanel
        rows={data["by_bucket"] ?? []}
        scopeTotalTokens={scopeTotalTokens}
      />
      <BucketClassesPanel rows={data["by_class"] ?? []} />
      <ServiceTiersPanel rows={data["by_tier_ttl"] ?? []} />
    </Section>
  );
}
