import { useState } from "react";
import type { Row } from "../../contracts";
import { Panel } from "../../components";
import { fmtCount } from "../../format";
import {
  buildErrorClusterItems,
  nextSortState,
  type ErrorClusterItem,
  type SortDir,
} from "./model";
import { SortTh } from "./sort";

type ClusterSortKey =
  | "representative"
  | "categoryLabel"
  | "topCommand"
  | "calls"
  | "tasks"
  | "shareRate";

const CLUSTERS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Normalized failure clusters:</strong> groups repeated failed tool
      calls (at least 2 occurrences, <code>outcome = &apos;failed&apos;</code>)
      by normalized signature hash and category across all calls.
    </li>
    <li>
      <strong>Full error preview:</strong> hover or focus any row to inspect the
      untruncated representative error string, top triggering command, affected
      harnesses, and last-seen timestamp.
    </li>
  </ul>
);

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

function ClusterHoverPreview({ item }: { item: ErrorClusterItem | null }) {
  if (!item) {
    return (
      <div className="tools-cluster-preview is-idle" aria-live="polite">
        Hover or focus any row to inspect the full cluster representative,
        harnesses, and last seen time.
      </div>
    );
  }
  return (
    <div className="tools-cluster-preview" aria-live="polite">
      <div className="tools-cluster-preview-meta">
        <span className="tools-cat-name-wrap">
          <span
            className="tools-swatch"
            style={{ background: item.categoryColor }}
            aria-hidden="true"
          />
          <strong>{item.categoryLabel}</strong>
        </span>
        {item.topCommand && <span>Command: {item.topCommand}</span>}
        <span>
          {fmtCount(item.calls)} calls · {fmtCount(item.tasks)} tasks (
          {item.shareText})
        </span>
        {item.harnessesList.length > 0 && (
          <span>Harnesses: {item.harnessesList.join(", ")}</span>
        )}
        {item.lastSeen && <span>Last seen: {item.lastSeen} UTC</span>}
      </div>
      <div className="tools-cluster-preview-rep">{item.representative}</div>
    </div>
  );
}

export function ErrorClustersPanel({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState<{ key: ClusterSortKey; dir: SortDir }>({
    key: "calls",
    dir: "desc",
  });
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const items = buildErrorClusterItems(rows);
  if (items.length === 0) return null;

  const factor = sort.dir === "desc" ? -1 : 1;
  const sorted = items.toSorted(
    (a, b) => compareClusters(a, b, sort.key) * factor,
  );
  const onSort = (key: ClusterSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));
  const totalCalls = items.reduce((sum, item) => sum + item.calls, 0);
  const hovered = hoveredKey
    ? (sorted.find((item) => item.key === hoveredKey) ?? null)
    : null;

  return (
    <Panel
      title="Recurring error clusters"
      titleTip="Grouped recurring tool failure clusters (≥ 2 failed calls, outcome = 'failed' only) ranked by call volume. Hover any row to inspect the full error signature."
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
      <ClusterHoverPreview item={hovered} />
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
              <tr
                key={item.key}
                className={
                  hoveredKey === item.key
                    ? "tools-cluster-row is-hot"
                    : "tools-cluster-row"
                }
                tabIndex={0}
                onMouseEnter={() => setHoveredKey(item.key)}
                onMouseLeave={() => setHoveredKey(null)}
                onFocus={() => setHoveredKey(item.key)}
                onBlur={() => setHoveredKey(null)}
              >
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
