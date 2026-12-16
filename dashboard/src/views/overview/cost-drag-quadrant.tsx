import type { Row } from "../../contracts";
import { fmtCount, fmtPct, fmtTokens, maybe, num } from "../../format";
import { SubTabContextBar } from "../../subtab-header";
import {
  QuadrantScatter,
  type QuadrantPoint,
} from "../../visualizations/QuadrantScatter";

function toCostDragPoints(projectRows: Row[]): QuadrantPoint[] {
  const points: QuadrantPoint[] = [];
  for (const row of projectRows) {
    const bucket = String(row["project_bucket"] ?? "");
    const tasks = num(row["tasks"]);
    if (!bucket || tasks <= 0) continue;
    const totalTokens = num(row["total_tokens"]);
    const tokensPerTask = maybe(row["tokens_per_task"]) ?? totalTokens / tasks;
    const dur = num(row["duration_seconds"]);
    const rec = num(row["failure_recovery_seconds"] ?? row["recovery_seconds"]);
    const recShare =
      maybe(row["recovery_share_pct"]) ?? (dur > 0 ? (rec / dur) * 100 : 0);
    points.push({
      id: bucket,
      label: bucket,
      x: tokensPerTask,
      y: recShare,
      tasks,
      lowHistory: tasks < 10,
      detail: `${fmtTokens(totalTokens)} total`,
    });
  }
  return points;
}

export function CostDragQuadrant({ projectRows }: { projectRows: Row[] }) {
  const points = toCostDragPoints(projectRows);
  const activePoints = points.filter((p) => p.tasks >= 5);
  const plotted = activePoints.length >= 3 ? activePoints : points;
  const omitted = points.length - plotted.length;
  const summary = `Per-task token intensity vs. failure recovery share across ${fmtCount(plotted.length)} ${plotted.length === 1 ? "project" : "projects"}`;
  const footer =
    omitted > 0 ? (
      <span>
        {fmtCount(omitted)} low-volume (&lt; 5 tasks){" "}
        {omitted === 1 ? "project" : "projects"} omitted for readability
      </span>
    ) : undefined;

  return (
    <div className="aa-drag-block">
      <SubTabContextBar summary={summary} />
      <QuadrantScatter
        points={plotted}
        ariaLabel="Project token intensity versus recovery drag quadrant"
        subtitle="Where projects land by per-task token intensity vs. recovery time share"
        footer={footer}
        xAxis={{
          label: "Tokens per task (leaner right →)",
          lowerRight: true,
          format: (v) => fmtTokens(v),
          readoutFormat: (v) => `${fmtTokens(v)}/task`,
        }}
        yAxis={{
          label: "Recovery time share (cleaner up ↑)",
          higherUp: false,
          format: (v) => fmtPct(v),
          readoutFormat: (v) => `${fmtPct(v)} recovery time`,
        }}
        quadrants={{
          topRight: "Lean & smooth",
          topLeft: "Token-heavy",
          bottomRight: "Rework drag",
          bottomLeft: "High cost & rework",
        }}
      />
    </div>
  );
}
