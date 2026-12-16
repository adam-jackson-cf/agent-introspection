import { useState } from "react";
import type { Harness, Row, WindowMode } from "../../contracts";
import { displayHarnessLabel, HoverTip, Panel } from "../../components";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  compareNullableNumber,
  fmtCount,
  maybe,
  num,
  orDash,
  plural,
  windowBaselineLabels,
} from "../../format";
import {
  ariaSortFor,
  fmtFinePct,
  fmtSignedPp,
  nextSort,
  sortGlyph,
  type SortDir,
} from "./metrics";

type DriftSortKey =
  "model" | "status" | "errorShift" | "toolFailShift" | "recentTasks";

type DriftItem = {
  key: string;
  harness: Harness | "";
  harnessName: string;
  model: string;
  recentTasks: number;
  priorTasks: number;
  recentErrorRate: number | null;
  priorErrorRate: number | null;
  errorShift: number | null;
  recentToolFailRate: number | null;
  priorToolFailRate: number | null;
  toolFailShift: number | null;
  driftAlert: boolean;
};

const driftGuide = (wl: ReturnType<typeof windowBaselineLabels>) => (
  <ul className="popover-bullets">
    <li>
      <strong>Drift alert rule:</strong> flags a harness · model cohort when
      both recent and prior windows have ≥ 20 tasks and either task error rate
      or tool failure rate rises by ≥ +3.0 pp and ≥ 1.5× over the prior window.
    </li>
    <li>
      <strong>Minimum history:</strong> evaluates cohorts with ≥ 10 tasks in
      both {wl.recentShort.toLowerCase()} and the {wl.priorBaseline}.
    </li>
    <li>
      <strong>Lower is better ↓:</strong> negative shifts indicate fewer errors
      or tool failures than the prior baseline.
    </li>
  </ul>
);

function diffNullable(
  recent: number | null,
  prior: number | null,
): number | null {
  if (recent === null || prior === null) return null;
  return recent - prior;
}

export function toDriftItems(rows: Row[]): DriftItem[] {
  return rows.map((row, idx) => {
    const rawH = String(row["harness"] ?? "").trim();
    const recentErrorRate = maybe(row["recent_error_rate"]);
    const priorErrorRate = maybe(row["prior_error_rate"]);
    const recentToolFailRate = maybe(row["recent_tool_fail_rate"]);
    const priorToolFailRate = maybe(row["prior_tool_fail_rate"]);
    return {
      key: `${rawH}-${String(row["model"] ?? "")}-${idx}`,
      harness: rawH as Harness | "",
      harnessName: rawH ? displayHarnessLabel(rawH as Harness) : "—",
      model: orDash(row["model"]),
      recentTasks: num(row["recent_tasks"]),
      priorTasks: num(row["prior_tasks"]),
      recentErrorRate,
      priorErrorRate,
      errorShift: diffNullable(recentErrorRate, priorErrorRate),
      recentToolFailRate,
      priorToolFailRate,
      toolFailShift: diffNullable(recentToolFailRate, priorToolFailRate),
      driftAlert: num(row["drift_alert"]) === 1,
    };
  });
}

const DRIFT_COMPARATORS: Record<
  DriftSortKey,
  (a: DriftItem, b: DriftItem, dir: SortDir) => number
> = {
  model: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.model.localeCompare(b.model),
  status: (a, b, dir) =>
    compareNullableNumber(a.driftAlert ? 1 : 0, b.driftAlert ? 1 : 0, dir),
  errorShift: (a, b, dir) =>
    compareNullableNumber(a.errorShift, b.errorShift, dir),
  toolFailShift: (a, b, dir) =>
    compareNullableNumber(a.toolFailShift, b.toolFailShift, dir),
  recentTasks: (a, b, dir) =>
    compareNullableNumber(a.recentTasks, b.recentTasks, dir),
};

export function sortDriftItems(
  items: DriftItem[],
  sort: { key: DriftSortKey; dir: SortDir },
): DriftItem[] {
  const cmp = DRIFT_COMPARATORS[sort.key];
  return items.toSorted((a, b) => {
    const primary = cmp(a, b, sort.dir);
    if (primary !== 0) return primary;
    return compareNullableNumber(a.recentTasks, b.recentTasks, "desc");
  });
}

function DriftSortCell({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
}: {
  label: string;
  colKey: DriftSortKey;
  sort: { key: DriftSortKey; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
}) {
  const active = sort.key === colKey;
  const cls = ["models-sort-btn", numeric ? "num" : "", active ? "active" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={numeric ? "models-col-head-num" : undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <HeaderWithTip label={label} align={numeric ? "right" : "left"}>
        <button type="button" className={cls} onClick={onClick}>
          {label}
          <span className="models-sort-glyph" aria-hidden="true">
            {sortGlyph(active, sort.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </div>
  );
}

function shiftToneClass(shift: number | null): string {
  if (shift === null || Math.abs(shift) < 0.25) return "models-drift-flat";
  return shift > 0 ? "models-drift-bad" : "models-drift-good";
}

function DriftRateCell({
  recent,
  prior,
  shift,
}: {
  recent: number | null;
  prior: number | null;
  shift: number | null;
}) {
  if (recent === null && prior === null) {
    return <div className="models-num-cell" role="cell" />;
  }
  return (
    <div className="models-mix-cell-stack" role="cell">
      <span className="models-mix-cell-main">
        {fmtFinePct(recent)} vs {fmtFinePct(prior)}
      </span>
      {shift !== null && (
        <span className={`models-mix-cell-sub ${shiftToneClass(shift)}`}>
          {fmtSignedPp(shift)}
        </span>
      )}
    </div>
  );
}

export function ModelDriftPanel({
  rows,
  windowMode,
}: {
  rows: Row[];
  windowMode: WindowMode;
}) {
  const [sort, setSort] = useState<{ key: DriftSortKey; dir: SortDir }>({
    key: "status",
    dir: "desc",
  });
  const items = sortDriftItems(toDriftItems(rows), sort);
  if (items.length === 0) return null;

  const baseline = windowBaselineLabels(windowMode);
  const alertCount = items.filter((item) => item.driftAlert).length;

  return (
    <Panel
      title="Model reliability drift"
      titleTip={`Compares ${baseline.recentShort.toLowerCase()} task error and tool-failure rates against the ${baseline.priorBaseline} per harness and model, flagging active drift alerts.`}
      source="model_drift"
      signals={["task.count", "tools.failure_rate"]}
      span={12}
      zone="breakdown"
      dataQ="Q14"
      hideContributors
      chartGuide={driftGuide(baseline)}
      headerAction={
        <span
          className={
            alertCount > 0
              ? "trend-chip trend-chip-compact trend-worsening_emerging"
              : "trend-chip trend-chip-compact trend-persistent_flat"
          }
          data-state={alertCount > 0 ? "worsening_emerging" : "persistent_flat"}
        >
          <span className="trend-dot" aria-hidden="true" />
          {alertCount > 0
            ? `${plural(alertCount, "drift alert")}`
            : "No active alerts"}
        </span>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Comparison window:</strong> {baseline.compareLong} over
            clean root-task rollups (≥ 10 tasks per window; alerts require ≥ 20
            tasks per window).
          </li>
          <li>
            <strong>Alert threshold:</strong> ≥ +3.0 pp and ≥ 1.5× increase in
            either root task error rate or tool failure rate.
          </li>
        </ul>
      }
    >
      <div
        className="models-list"
        role="table"
        aria-label="Model reliability drift alerts"
      >
        <div className="models-list-head models-drift-head" role="row">
          <DriftSortCell
            label="Model"
            colKey="model"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "model", "asc"))}
          />
          <DriftSortCell
            label="Status"
            colKey="status"
            sort={sort}
            onClick={() => setSort((s) => nextSort(s, "status", "desc"))}
          />
          <DriftSortCell
            label="Task error (recent vs prior)"
            colKey="errorShift"
            sort={sort}
            numeric
            onClick={() => setSort((s) => nextSort(s, "errorShift", "desc"))}
          />
          <DriftSortCell
            label="Tool fail (recent vs prior)"
            colKey="toolFailShift"
            sort={sort}
            numeric
            onClick={() => setSort((s) => nextSort(s, "toolFailShift", "desc"))}
          />
          <DriftSortCell
            label="Tasks (recent / prior)"
            colKey="recentTasks"
            sort={sort}
            numeric
            onClick={() => setSort((s) => nextSort(s, "recentTasks", "desc"))}
          />
        </div>
        {items.map((item) => (
          <div
            key={item.key}
            className={
              item.driftAlert
                ? "models-list-row models-drift-row is-alert"
                : "models-list-row models-drift-row"
            }
            role="row"
          >
            <div className="models-entity-stack" role="cell">
              <span className="models-entity-primary" title={item.model}>
                {item.model}
              </span>
              <span className="models-entity-sub" title={item.harnessName}>
                {item.harnessName}
              </span>
            </div>
            <div role="cell">
              {item.driftAlert ? (
                <HoverTip
                  align="left"
                  tip={`Active drift alert: ≥ +3.0 pp and ≥ 1.5× rise in task error or tool failure rate over the ${baseline.priorBaseline}.`}
                >
                  <span
                    className="trend-chip trend-chip-compact trend-worsening_emerging"
                    data-state="worsening_emerging"
                    tabIndex={0}
                  >
                    <span className="trend-dot" aria-hidden="true" />
                    Drift alert
                  </span>
                </HoverTip>
              ) : (
                <span
                  className="trend-chip trend-chip-compact trend-persistent_flat"
                  data-state="persistent_flat"
                >
                  <span className="trend-dot" aria-hidden="true" />
                  Stable
                </span>
              )}
            </div>
            <DriftRateCell
              recent={item.recentErrorRate}
              prior={item.priorErrorRate}
              shift={item.errorShift}
            />
            <DriftRateCell
              recent={item.recentToolFailRate}
              prior={item.priorToolFailRate}
              shift={item.toolFailShift}
            />
            <div className="models-num-cell" role="cell">
              {fmtCount(item.recentTasks)} / {fmtCount(item.priorTasks)}
            </div>
          </div>
        ))}
      </div>
      <div className="models-panel-foot">
        <span>
          {plural(items.length, "model cohort")} evaluated (
          {baseline.compareShort}; {plural(alertCount, "active drift alert")}).
        </span>
      </div>
    </Panel>
  );
}
