import { useState } from "react";
import { isHarness, type Row } from "../../contracts";
import { HoverTip, Panel, Section, ViewLink, useView } from "../../components";
import {
  allRow,
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  maybe,
  num,
} from "../../format";
import {
  buildCategoryItems,
  buildDonutSlices,
  buildErrorClusterItems,
  formatPoolDisclosure,
  harnessSwatchColor,
  nextSortState,
  niceFineRateMax,
  niceHarnessName,
  type CategoryRowItem,
  type DonutSlice,
  type ErrorClusterItem,
  type SortDir,
} from "./model";
import { SortHeader, SortTh } from "./sort";

type CatSortKey =
  "label" | "shareRate" | "failures" | "tasks" | "harnessesCount";
type HarnessSortKey =
  | "label"
  | "failureRate"
  | "envRate"
  | "burstRate"
  | "recoverySec"
  | "tasks"
  | "toolCalls";

type ClusterSortKey =
  | "representative"
  | "categoryLabel"
  | "topCommand"
  | "calls"
  | "tasks"
  | "shareRate";

const CATEGORY_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Part-to-whole ring:</strong> slices show 100% of classified failed
      tool calls (<code>outcome = &apos;failed&apos;</code> only; policy-blocked
      refusals are tracked under Guardrails); up to 7 top categories are shown
      directly with remaining categories grouped into one neutral segment.
    </li>
    <li>
      <strong>Linked inspection:</strong> hover any ring slice or table row to
      cross-highlight its share and exact call count; hover any category name
      for its rule definition.
    </li>
    <li>
      <strong>Sorting:</strong> click any column header to rank categories by
      share, failed calls, affected tasks, or harness breadth.
    </li>
  </ul>
);

const CLUSTERS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Normalized failure clusters:</strong> groups repeated failed tool
      calls (at least 2 occurrences, <code>outcome = &apos;failed&apos;</code>)
      by normalized signature hash and category across all calls.
    </li>
    <li>
      <strong>Top command:</strong> highlights the most frequent CLI command or
      tool triggering each recurring error pattern.
    </li>
  </ul>
);

const HARNESS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Shared calibrated scales:</strong> compares explicit tool failure
      rate and environment failure rate across harnesses on unified axes (lower
      is better).
    </li>
    <li>
      <strong>Vertical tick (|):</strong> marks the overall active-scope rate so
      harnesses above or below baseline stand out immediately.
    </li>
    <li>
      <strong>Hatched bars:</strong> indicate low-sample harnesses (fewer than
      20 root tasks or 20 explicit calls); click any harness name to filter the
      Tools view.
    </li>
  </ul>
);

function ErrorCategoryDonut({
  slices,
  totalFailures,
  activeCatKey,
  onHover,
}: {
  slices: DonutSlice[];
  totalFailures: number;
  activeCatKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const activeSlice = activeCatKey
    ? slices.find((s) => s.key === activeCatKey)
    : undefined;
  const centerTop = activeSlice
    ? fmtCount(activeSlice.failures)
    : fmtCount(totalFailures);
  const centerLabel = activeSlice ? activeSlice.label : "classified calls";
  const centerShare = activeSlice ? fmtPct(activeSlice.sharePct) : null;
  const ariaSummary = activeSlice
    ? `${centerTop} ${centerLabel} (${centerShare})`
    : `${centerTop} ${centerLabel}`;

  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Error category breakdown (${ariaSummary})`}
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
          const isMatch = activeCatKey !== null && slice.key === activeCatKey;
          const dimmed = activeCatKey !== null && !isMatch;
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
      <div className="aa-donut-center tools-donut-center" aria-live="polite">
        <strong>{centerTop}</strong>
        <span className="tools-donut-label">{centerLabel}</span>
        {centerShare && (
          <span className="tools-donut-share">{centerShare}</span>
        )}
      </div>
    </div>
  );
}

export function sortCategories(
  items: CategoryRowItem[],
  sort: { key: CatSortKey; dir: SortDir },
): CategoryRowItem[] {
  const factor = sort.dir === "desc" ? -1 : 1;
  return items.toSorted((a, b) => {
    if (a.isTail !== b.isTail) return a.isTail ? 1 : -1;
    if (sort.key === "label") return a.label.localeCompare(b.label) * factor;
    return (a[sort.key] - b[sort.key]) * factor;
  });
}

function CategoryRow({
  item,
  active,
  onHover,
}: {
  item: CategoryRowItem;
  active: boolean;
  onHover: (key: string | null) => void;
}) {
  const harnessListText = item.harnessesList.join(", ");
  const harnessTip = item.lastSeen
    ? `Harnesses: ${harnessListText}. Last seen: ${item.lastSeen} UTC.`
    : `Harnesses: ${harnessListText}.`;

  return (
    <div
      className={active ? "tools-cat-row active" : "tools-cat-row"}
      role="row"
      onMouseEnter={() => onHover(item.key)}
      onMouseLeave={() => onHover(null)}
    >
      <div className="tools-cat-name-wrap" role="cell">
        <span
          className="tools-swatch"
          style={{ background: item.color }}
          aria-hidden="true"
        />
        <HoverTip align="left" underline tip={item.description}>
          <span className="tools-cat-name" tabIndex={0}>
            {item.label}
          </span>
        </HoverTip>
      </div>
      <div className="tools-num" role="cell">
        <strong>{item.shareText}</strong>
      </div>
      <div className="tools-num" role="cell">
        {fmtCount(item.failures)}
      </div>
      <div className="tools-num" role="cell">
        {fmtCount(item.tasks)}
      </div>
      <div className="tools-cat-harnesses" role="cell">
        {item.harnessesList.length > 0 ? (
          <HoverTip
            align="right"
            underline={item.harnessesList.length > 1}
            tip={harnessTip}
          >
            <span tabIndex={0}>{item.harnessesSummary}</span>
          </HoverTip>
        ) : (
          ""
        )}
      </div>
    </div>
  );
}

function CategoryTable({
  items,
  hoverKey,
  sort,
  onHover,
  onSort,
}: {
  items: CategoryRowItem[];
  hoverKey: string | null;
  sort: { key: CatSortKey; dir: SortDir };
  onHover: (key: string | null) => void;
  onSort: (key: CatSortKey, defaultDir?: SortDir) => void;
}) {
  return (
    <div
      className="aa-drag-table"
      role="table"
      aria-label="Error categories ranked by share"
    >
      <div className="tools-cat-head" role="row">
        <SortHeader
          label="Category"
          colKey="label"
          sort={sort}
          onSort={onSort}
          defaultDir="asc"
        />
        <SortHeader
          label="Share"
          colKey="shareRate"
          sort={sort}
          onSort={onSort}
          align="right"
        />
        <SortHeader
          label="Failed"
          colKey="failures"
          sort={sort}
          onSort={onSort}
          align="right"
        />
        <SortHeader
          label="Tasks"
          colKey="tasks"
          sort={sort}
          onSort={onSort}
          align="right"
        />
        <SortHeader
          label="Harnesses"
          colKey="harnessesCount"
          sort={sort}
          onSort={onSort}
        />
      </div>
      {items.map((item) => (
        <CategoryRow
          key={item.key}
          item={item}
          active={hoverKey === item.key}
          onHover={onHover}
        />
      ))}
    </div>
  );
}

function ErrorCategoryPanel({ rows }: { rows: Row[] }) {
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: CatSortKey; dir: SortDir }>({
    key: "failures",
    dir: "desc",
  });
  const { items, totalFailures } = buildCategoryItems(rows);
  const slices = buildDonutSlices(items);
  const sorted = sortCategories(items, sort);
  const toggleSort = (key: CatSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <Panel
      id="tools-error-share"
      title="Error category share"
      titleTip="Share of classified failed tool calls (outcome = 'failed' only, including subagent calls; policy-blocked refusals are tracked under Guardrails) by deterministic error category."
      source="error_categories"
      signals={["tools.error_category"]}
      span={12}
      zone="breakdown"
      dataQ="Q11"
      hideContributors
      chartGuide={CATEGORY_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Call pool:</strong> classified failed tool calls (
            <code>outcome = &apos;failed&apos;</code> only) in the selected
            range, including delegated subagent calls. Policy-blocked refusals
            are excluded here and tracked under Guardrails.
          </li>
          <li>
            <strong>Other error:</strong> failures not matching a dedicated
            category rule (generic non-zero shell exits, lock errors, or
            malformed arguments). Inspect{" "}
            <strong>Recurring error clusters</strong> below or{" "}
            <strong>Signatures &amp; hosts</strong> for raw messages.
          </li>
          <li>
            <strong>Task counts:</strong> a single task can trigger multiple
            error categories, so task counts are non-additive across rows.
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">
          No classified tool errors in the selected range.
        </p>
      ) : (
        <div className="aa-drag-block">
          <div className="tools-panel-toolbar">
            <span className="aa-drag-sub">
              {formatPoolDisclosure(totalFailures)}
            </span>
          </div>
          <div className="aa-work-layout">
            <ErrorCategoryDonut
              slices={slices}
              totalFailures={totalFailures}
              activeCatKey={hoverKey}
              onHover={setHoverKey}
            />
            <CategoryTable
              items={sorted}
              hoverKey={hoverKey}
              sort={sort}
              onHover={setHoverKey}
              onSort={toggleSort}
            />
          </div>
        </div>
      )}
    </Panel>
  );
}

function compareClusters(
  a: ErrorClusterItem,
  b: ErrorClusterItem,
  key: ClusterSortKey,
): number {
  if (key === "representative") {
    return a.representative.localeCompare(b.representative);
  }
  if (key === "categoryLabel") {
    return a.categoryLabel.localeCompare(b.categoryLabel);
  }
  if (key === "topCommand") return a.topCommand.localeCompare(b.topCommand);
  return a[key] - b[key];
}

function ErrorClustersPanel({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState<{ key: ClusterSortKey; dir: SortDir }>({
    key: "calls",
    dir: "desc",
  });
  const items = buildErrorClusterItems(rows);
  if (items.length === 0) return null;
  const factor = sort.dir === "desc" ? -1 : 1;
  const sorted = items.toSorted(
    (a, b) => compareClusters(a, b, sort.key) * factor,
  );
  const onSort = (key: ClusterSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));
  const totalCalls = items.reduce((sum, item) => sum + item.calls, 0);

  return (
    <Panel
      title="Recurring error clusters"
      titleTip="Grouped recurring tool failure clusters (≥ 2 failed calls, outcome = 'failed' only) ranked by call volume."
      source="error_clusters"
      signals={["tools.error_category"]}
      span={12}
      zone="breakdown"
      dataQ="Q11"
      hideContributors
      chartGuide={CLUSTERS_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Cluster pool:</strong> top {fmtCount(items.length)}{" "}
            recurring failure clusters ({fmtCount(totalCalls)} failed calls,{" "}
            <code>outcome = &apos;failed&apos;</code> only, incl. subagents).
          </li>
          <li>
            <strong>Share:</strong> share of clustered recurring failed calls in
            the selected range.
          </li>
        </ul>
      }
    >
      <div className="tools-table-wrap">
        <table
          className="tools-lookup-table tools-clusters-table"
          aria-label="Recurring error clusters"
        >
          <thead>
            <tr>
              <SortTh
                label="Cluster representative"
                colKey="representative"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              <SortTh
                label="Category"
                colKey="categoryLabel"
                sort={sort}
                onSort={onSort}
                defaultDir="asc"
              />
              <SortTh
                label="Top command"
                colKey="topCommand"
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
                label="Tasks"
                colKey="tasks"
                sort={sort}
                onSort={onSort}
                align="right"
              />
              <SortTh
                label="Share"
                colKey="shareRate"
                sort={sort}
                onSort={onSort}
                align="right"
              />
            </tr>
          </thead>
          <tbody>
            {sorted.map((item) => (
              <tr key={item.key}>
                <td className="tools-cluster-rep-td">
                  <span
                    className="tools-cluster-rep"
                    title={item.representative}
                  >
                    {item.representative}
                  </span>
                </td>
                <td>
                  <span className="tools-cat-name-wrap">
                    <span
                      className="tools-swatch"
                      style={{ background: item.categoryColor }}
                      aria-hidden="true"
                    />
                    <span title={item.categoryLabel}>{item.categoryLabel}</span>
                  </span>
                </td>
                <td>
                  <span
                    className="tools-cluster-cmd"
                    title={item.topCommand || undefined}
                  >
                    {item.topCommand || "—"}
                  </span>
                </td>
                <td className="tools-num">{fmtCount(item.calls)}</td>
                <td className="tools-num">{fmtCount(item.tasks)}</td>
                <td className="tools-num">{item.shareText}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

type HarnessScoreItem = {
  harness: string;
  label: string;
  color: string;
  tasks: number;
  toolCalls: number;
  explicit: number;
  failed: number;
  failureRate: number;
  envCalls: number;
  envTasks: number;
  envRate: number;
  envTaskRate: number | null;
  burstRate: number;
  burstTasks: number;
  recoverySec: number;
  recoveryTok: number;
  thin: boolean;
};

function buildHarnessItems(
  kpiRows: Row[],
  minRateN: number,
): HarnessScoreItem[] {
  return kpiRows
    .filter((row) => String(row["harness"] ?? "").trim() !== "")
    .map((row) => {
      const harness = String(row["harness"] ?? "");
      const tasks = num(row["tasks"]);
      const toolCalls = num(row["tool_calls"]);
      const explicit = maybe(row["explicit_outcome_calls"]) ?? toolCalls;
      const envTasks = num(row["env_failure_tasks"]);
      const envTaskRate =
        maybe(row["env_failure_task_rate"]) ??
        (tasks > 0 ? (envTasks / tasks) * 100 : null);
      return {
        harness,
        label: niceHarnessName(harness),
        color: harnessSwatchColor(harness),
        tasks,
        toolCalls,
        explicit,
        failed: num(row["failed_tool_calls"]),
        failureRate: maybe(row["failure_rate"]) ?? 0,
        envCalls: num(row["env_failure_calls"]),
        envTasks,
        envRate: maybe(row["env_failure_rate"]) ?? 0,
        envTaskRate,
        burstRate: maybe(row["error_burst_rate"]) ?? 0,
        burstTasks: num(row["error_burst_tasks"]),
        recoverySec: num(row["failure_recovery_seconds"]),
        recoveryTok: num(row["failure_recovery_tokens"]),
        thin: explicit < minRateN || tasks < minRateN,
      };
    });
}

function sortHarnesses(
  items: HarnessScoreItem[],
  sort: { key: HarnessSortKey; dir: SortDir },
): HarnessScoreItem[] {
  const factor = sort.dir === "desc" ? -1 : 1;
  return items.toSorted((a, b) => {
    if (sort.key === "label") return a.label.localeCompare(b.label) * factor;
    return (a[sort.key] - b[sort.key]) * factor;
  });
}

function CalibratedRateBar({
  value,
  max,
  color,
  baseline,
  thin,
  tip,
}: {
  value: number;
  max: number;
  color: string;
  baseline: number | null;
  thin: boolean;
  tip: string;
}) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const refPct =
    baseline !== null && max > 0 ? Math.min(100, (baseline / max) * 100) : null;
  return (
    <div className="tools-bar-wrap">
      <HoverTip align="center" tip={tip}>
        <div className="tools-bar-cell" tabIndex={0}>
          <div className="tools-bar-track" aria-hidden="true">
            <span
              className={
                thin ? "tools-bar-fill tools-bar-fill-thin" : "tools-bar-fill"
              }
              style={{
                width: `${pct.toFixed(1)}%`,
                background: thin ? undefined : color,
              }}
            />
            {refPct !== null && (
              <span
                className="tools-bar-ref"
                style={{ left: `${refPct.toFixed(1)}%` }}
              />
            )}
          </div>
          <span className={thin ? "tools-bar-val muted-rate" : "tools-bar-val"}>
            {fmtPct(value)}
          </span>
        </div>
      </HoverTip>
    </div>
  );
}

function HarnessScoreRow({
  item,
  failMax,
  envMax,
  overallFail,
  overallEnv,
}: {
  item: HarnessScoreItem;
  failMax: number;
  envMax: number;
  overallFail: number | null;
  overallEnv: number | null;
}) {
  const patch = isHarness(item.harness) ? { harness: item.harness } : undefined;
  return (
    <div className="tools-harness-row" role="row">
      <div className="tools-cat-name-wrap" role="cell">
        <span
          className="tools-swatch"
          style={{ background: item.color }}
          aria-hidden="true"
        />
        {patch ? (
          <ViewLink
            view="tools"
            filterPatch={patch}
            ariaLabel={`Filter Tools to ${item.label}`}
          >
            {item.label}
          </ViewLink>
        ) : (
          <span>{item.label}</span>
        )}
      </div>
      <div role="cell">
        <CalibratedRateBar
          value={item.failureRate}
          max={failMax}
          color="var(--color-theme-tools)"
          baseline={overallFail}
          thin={item.thin}
          tip={`${item.label}: ${fmtCount(item.failed)} failed of ${fmtCount(item.explicit)} explicit root calls across ${fmtCount(item.tasks)} tasks (${fmtPct(item.failureRate)}). Scope baseline: ${fmtPct(overallFail)}.`}
        />
      </div>
      <div role="cell">
        <CalibratedRateBar
          value={item.envRate}
          max={envMax}
          color="var(--color-cat-3)"
          baseline={overallEnv}
          thin={item.thin}
          tip={`${item.label}: ${fmtCount(item.envCalls)} environment failures of ${fmtCount(item.explicit)} explicit root calls (${fmtPct(item.envRate)} call rate; ${item.envTaskRate !== null ? `${fmtPct(item.envTaskRate)} of tasks` : `${fmtCount(item.envTasks)} tasks`}). Scope baseline: ${fmtPct(overallEnv)}.`}
        />
      </div>
      <div
        className={item.thin ? "tools-num muted-rate" : "tools-num"}
        role="cell"
      >
        <HoverTip
          align="right"
          tip={`${fmtCount(item.burstTasks)} error-burst tasks of ${fmtCount(item.tasks)} clean interactive root tasks.`}
        >
          <span>{fmtPct(item.burstRate)}</span>
        </HoverTip>
      </div>
      <div className="tools-num" role="cell">
        <HoverTip
          align="right"
          tip={`${fmtSeconds(item.recoverySec)} total wall time and ${fmtTokens(item.recoveryTok)} tokens spent recovering after failed calls.`}
        >
          <span>{fmtSeconds(item.recoverySec)}</span>
        </HoverTip>
      </div>
      <div
        className={item.thin ? "tools-num muted-rate" : "tools-num"}
        role="cell"
      >
        {fmtCount(item.tasks)}
      </div>
      <div className="tools-num" role="cell">
        {fmtCount(item.toolCalls)}
      </div>
    </div>
  );
}

function HarnessScoreTable({
  items,
  sort,
  failMax,
  envMax,
  overallFail,
  overallEnv,
  onSort,
}: {
  items: HarnessScoreItem[];
  sort: { key: HarnessSortKey; dir: SortDir };
  failMax: number;
  envMax: number;
  overallFail: number | null;
  overallEnv: number | null;
  onSort: (key: HarnessSortKey, defaultDir?: SortDir) => void;
}) {
  return (
    <div
      className="aa-drag-table"
      role="table"
      aria-label="Tool reliability comparison by harness"
    >
      <div className="tools-harness-head" role="row">
        <SortHeader
          label="Harness"
          colKey="label"
          sort={sort}
          onSort={onSort}
          defaultDir="asc"
        />
        <SortHeader
          label={`Tool fail (0–${failMax}%)`}
          colKey="failureRate"
          sort={sort}
          onSort={onSort}
        />
        <SortHeader
          label={`Env fail (0–${envMax}%)`}
          colKey="envRate"
          sort={sort}
          onSort={onSort}
          tip="Call-level environment failure rate over explicit root calls (excluding policy-blocked). Hover a bar for task-level share (Overview Environment failures)."
        />
        <SortHeader
          label="Burst tasks"
          colKey="burstRate"
          sort={sort}
          onSort={onSort}
          align="right"
          tip="Share of clean interactive root tasks hitting repeated tool failures in a single turn."
        />
        <SortHeader
          label="Total recovery"
          colKey="recoverySec"
          sort={sort}
          onSort={onSort}
          align="right"
          tip="Cumulative wall time spent recovering after failed tool calls across the window."
        />
        <SortHeader
          label="Root tasks"
          colKey="tasks"
          sort={sort}
          onSort={onSort}
          align="right"
        />
        <SortHeader
          label="Root calls"
          colKey="toolCalls"
          sort={sort}
          onSort={onSort}
          align="right"
        />
      </div>
      {items.map((item) => (
        <HarnessScoreRow
          key={item.harness}
          item={item}
          failMax={failMax}
          envMax={envMax}
          overallFail={overallFail}
          overallEnv={overallEnv}
        />
      ))}
    </div>
  );
}

function ceilingWithBaseline(
  vals: number[],
  baseline: number | null,
  minCeiling: number,
): number {
  return niceFineRateMax(
    baseline !== null ? [...vals, baseline] : vals,
    minCeiling,
  );
}

function HarnessScorecardPanel({ kpiRows }: { kpiRows: Row[] }) {
  const { minRateN } = useView();
  const [sort, setSort] = useState<{ key: HarnessSortKey; dir: SortDir }>({
    key: "failureRate",
    dir: "desc",
  });
  const overall = allRow(kpiRows);
  const overallFail = maybe(overall["failure_rate"]);
  const overallEnv = maybe(overall["env_failure_rate"]);
  const items = buildHarnessItems(kpiRows, minRateN);
  const sorted = sortHarnesses(items, sort);
  const failMax = ceilingWithBaseline(
    items.map((x) => x.failureRate),
    overallFail,
    4,
  );
  const envMax = ceilingWithBaseline(
    items.map((x) => x.envRate),
    overallEnv,
    2,
  );
  const toggleSort = (key: HarnessSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <Panel
      title="Reliability by harness"
      titleTip="Compare explicit tool failure rate, environment failure rate, burst task share, and total recovery time across enabled harnesses on shared scales. Lower is better."
      source="kpi"
      signals={["tools.failure_rate", "tools.env_failures"]}
      span={12}
      zone="breakdown"
      dataQ="Q10 Q11"
      hideContributors
      chartGuide={HARNESS_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Scope:</strong> clean interactive root tasks in the selected
            UTC range.
          </li>
          <li>
            <strong>Baseline tick (|):</strong> overall active-scope rate (
            {fmtPct(overallFail)} tool fail, {fmtPct(overallEnv)} env fail).
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">No harness telemetry in the selected range.</p>
      ) : (
        <div className="aa-drag-block">
          <div className="tools-panel-toolbar">
            <div className="aa-dot-legend">
              <span>
                <span className="pm-head-med-mark" aria-hidden="true" />
                Scope baseline ({fmtPct(overallFail)} tool ·{" "}
                {fmtPct(overallEnv)} env)
              </span>
              {items.some((x) => x.thin) && (
                <span>
                  <span className="tools-key-hatched" aria-hidden="true" />
                  Low sample (&lt; {minRateN} tasks or calls; hatched / muted)
                </span>
              )}
            </div>
            <span className="aa-drag-sub">
              Root calls · lower rates are better ↓
            </span>
          </div>
          <HarnessScoreTable
            items={sorted}
            sort={sort}
            failMax={failMax}
            envMax={envMax}
            overallFail={overallFail}
            overallEnv={overallEnv}
            onSort={toggleSort}
          />
        </div>
      )}
    </Panel>
  );
}

export function ToolsBreakdownSection({
  errorCategories,
  errorClusters = [],
  kpiRows,
}: {
  errorCategories: Row[];
  errorClusters?: Row[] | undefined;
  kpiRows: Row[];
}) {
  return (
    <Section zone="breakdown" dataQ="Q11" hideContributors>
      <ErrorCategoryPanel rows={errorCategories} />
      <ErrorClustersPanel rows={errorClusters} />
      <HarnessScorecardPanel kpiRows={kpiRows} />
    </Section>
  );
}
