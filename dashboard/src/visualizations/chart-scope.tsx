import { Children, isValidElement, type ReactNode } from "react";
import type { Row } from "../contracts";
import { fmtCount, maybe } from "../format";

export type TaskScope = {
  filtered: number;
  unfiltered: number | null;
};

function sumRowField(rows: Row[] | undefined, field: string): number | null {
  if (!rows || rows.length === 0) return null;
  let total = 0;
  let found = false;
  for (const row of rows) {
    const val = maybe(row[field]);
    if (val !== null) {
      total += val;
      found = true;
    }
  }
  return found ? Math.max(0, Math.round(total)) : null;
}

function kpiTasks(rows: Row[] | undefined): number | null {
  if (!rows || rows.length === 0) return null;
  const all = rows.find((r) => String(r["harness"] ?? "") === "");
  const allTasks = all ? maybe(all["tasks"]) : null;
  if (allTasks !== null) return Math.max(0, Math.round(allTasks));
  return sumRowField(rows, "tasks");
}

function firstSumField(
  data: Record<string, Row[]>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const summed = sumRowField(data[key], "tasks");
    if (summed !== null) return summed;
  }
  return null;
}

function summaryTasks(data: Record<string, Row[]>): number | null {
  const summary = data["summary"]?.[0] ?? data["verdict"]?.[0];
  const sumTasks = summary ? maybe(summary["tasks"]) : null;
  return sumTasks !== null ? Math.max(0, Math.round(sumTasks)) : null;
}

function filteredTasksFromData(data: Record<string, Row[]>): number | null {
  const fromKpi = kpiTasks(data["kpi"]);
  if (fromKpi !== null) return fromKpi;
  if (Array.isArray(data["daily"])) {
    return sumRowField(data["daily"], "tasks") ?? 0;
  }
  return (
    firstSumField(data, ["by_harness", "by_bucket", "by_project"]) ??
    summaryTasks(data)
  );
}

function unfilteredTasksFromData(data: Record<string, Row[]>): number | null {
  const scopeRow = data["scope_totals"]?.[0] ?? data["trend"]?.[0];
  const raw = scopeRow ? maybe(scopeRow["unfiltered_tasks"]) : null;
  return raw !== null ? Math.max(0, Math.round(raw)) : null;
}

export function extractViewTaskScope(
  data: Record<string, Row[]> | undefined,
): TaskScope | undefined {
  if (!data) return undefined;
  const filtered = filteredTasksFromData(data);
  const unfiltered = unfilteredTasksFromData(data);
  if (filtered === null && unfiltered === null) return undefined;
  return {
    filtered: filtered ?? unfiltered ?? 0,
    unfiltered,
  };
}

export function formatTaskScope(
  filtered: number,
  unfiltered?: number | null,
): string {
  const safeFiltered = Math.max(0, Math.round(filtered));
  const safeUnfiltered =
    unfiltered !== null && unfiltered !== undefined
      ? Math.max(0, Math.round(unfiltered))
      : null;
  if (safeUnfiltered !== null && safeUnfiltered > 0) {
    return `${fmtCount(safeFiltered)} of ${fmtCount(safeUnfiltered)} tasks`;
  }
  return `${fmtCount(safeFiltered)} tasks`;
}

export function TaskScopeBadge({
  scope,
  className,
}: {
  scope: TaskScope;
  className?: string | undefined;
}) {
  const text = formatTaskScope(scope.filtered, scope.unfiltered);
  return (
    <span
      className={
        className ? `chart-scope-badge ${className}` : "chart-scope-badge"
      }
    >
      <span className="chart-scope-prefix">Scope:</span>{" "}
      <strong className="chart-scope-val">{text}</strong>
    </span>
  );
}

export function hasScopeBadgeNode(
  node: ReactNode,
  chartScopeComponent: unknown,
): boolean {
  return Children.toArray(node).some((child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return false;
    if (child.type === chartScopeComponent || child.type === TaskScopeBadge) {
      return true;
    }
    return child.props.children
      ? hasScopeBadgeNode(child.props.children, chartScopeComponent)
      : false;
  });
}
