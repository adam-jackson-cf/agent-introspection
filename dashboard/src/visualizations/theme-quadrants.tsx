import { fmtCount, fmtPct } from "../format";
import { QuadrantScatter, type QuadrantPoint } from "./QuadrantScatter";

export function ContextModelsQuadrant({
  items,
  minRateN,
}: {
  items: {
    key: string;
    model: string;
    harnessLabel: string;
    tasks: number;
    hitRate: number | null;
    cliffRate: number | null;
  }[];
  minRateN: number;
}) {
  const points: QuadrantPoint[] = items
    .filter((i) => i.hitRate !== null && i.cliffRate !== null)
    .map((i) => ({
      id: i.key,
      label: i.model,
      x: i.cliffRate!,
      y: i.hitRate!,
      tasks: i.tasks,
      lowHistory: i.tasks < minRateN,
      detail: i.harnessLabel,
    }));
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        ariaLabel="Model cache hit rate versus cache cliff incidence quadrant"
        subtitle="Model cohorts by prompt cache hit rate vs. cache cliff incidence"
        xAxis={{
          label: "Cache cliff rate (cleaner right →)",
          lowerRight: true,
          format: (v) => fmtPct(v),
          readoutFormat: (v) => `${fmtPct(v)} cache cliffs`,
        }}
        yAxis={{
          label: "Cache hit rate (higher up ↑)",
          higherUp: true,
          min: 0,
          max: 100,
          format: (v) => fmtPct(v, 0),
          readoutFormat: (v) => `${fmtPct(v, 0)} cache hit`,
        }}
        quadrants={{
          topRight: "Stable cache",
          topLeft: "High hit, high cliffs",
          bottomRight: "Low cliffs, low hit",
          bottomLeft: "Cache churn",
        }}
      />
    </div>
  );
}

export function ModelsCohortsQuadrant({
  items,
  minRateN,
}: {
  items: {
    key: string;
    model: string;
    effortName: string;
    tasks: number;
    errorRate: number | null;
    cleanRate: number | null;
  }[];
  minRateN: number;
}) {
  const points: QuadrantPoint[] = items
    .filter((i) => i.errorRate !== null && i.cleanRate !== null)
    .map((i) => ({
      id: i.key,
      label:
        i.effortName && i.effortName !== "—"
          ? `${i.model} (${i.effortName})`
          : i.model,
      x: i.errorRate!,
      y: i.cleanRate!,
      tasks: i.tasks,
      lowHistory: i.tasks < minRateN,
    }));
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        ariaLabel="Model cohorts error rate versus structural clean share quadrant"
        subtitle="Model & effort cohorts by task error rate vs. structural clean share"
        xAxis={{
          label: "Task error rate (cleaner right →)",
          lowerRight: true,
          format: (v) => fmtPct(v),
          readoutFormat: (v) => `${fmtPct(v)} task errors`,
        }}
        yAxis={{
          label: "Structural clean share (higher up ↑)",
          higherUp: true,
          min: 0,
          max: 100,
          format: (v) => fmtPct(v, 0),
          readoutFormat: (v) => `${fmtPct(v, 0)} clean`,
        }}
        quadrants={{
          topRight: "Clean & reliable",
          topLeft: "Clean w/ errors",
          bottomRight: "Low error, low clean",
          bottomLeft: "Needs review",
        }}
      />
    </div>
  );
}

export function ToolsRankingQuadrant({
  items,
}: {
  items: {
    key: string;
    label: string;
    harnessLabel: string;
    calls: number;
    failed: number;
    failureRate: number;
    thin: boolean;
  }[];
}) {
  const points: QuadrantPoint[] = items
    .filter((i) => i.calls > 0)
    .slice(0, 14)
    .map((i) => ({
      id: i.key,
      label: i.label,
      x: i.failureRate,
      y: i.failed,
      tasks: i.calls,
      lowHistory: i.thin,
      detail: i.harnessLabel,
    }));
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        unitLabel="tool calls"
        ariaLabel="Tools failure rate versus failed call volume quadrant"
        subtitle="Top tools by failure rate vs. failed call volume (dot shade/size = tool calls)"
        xAxis={{
          label: "Failure rate (cleaner right →)",
          lowerRight: true,
          format: (v) => fmtPct(v),
          readoutFormat: (v) => `${fmtPct(v)} fail`,
        }}
        yAxis={{
          label: "Failed calls (fewer up ↑)",
          higherUp: false,
          format: (v) => fmtCount(Math.round(v)),
          readoutFormat: (v) => `${fmtCount(Math.round(v))} failed`,
        }}
        quadrants={{
          topRight: "Reliable tools",
          topLeft: "High rate, low volume",
          bottomRight: "Volume-driven fails",
          bottomLeft: "Priority fix",
        }}
      />
    </div>
  );
}

export function FrictionKindsQuadrant({
  items,
  minRateN,
}: {
  items: {
    key: string;
    label: string;
    tasks: number;
    sharePct: number;
    severity: number | null;
  }[];
  minRateN: number;
}) {
  const points: QuadrantPoint[] = items
    .filter((i) => i.severity !== null)
    .map((i) => ({
      id: i.key,
      label: i.label,
      x: i.sharePct,
      y: i.severity!,
      tasks: i.tasks,
      lowHistory: i.tasks < minRateN,
    }));
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        ariaLabel="Correction kinds frequency versus rework severity quadrant"
        subtitle="Correction kinds by frequency share vs. mean rework severity (0–2)"
        xAxis={{
          label: "Share of corrections (rarer right →)",
          lowerRight: true,
          format: (v) => fmtPct(v),
          readoutFormat: (v) => `${fmtPct(v)} share`,
        }}
        yAxis={{
          label: "Mean rework severity (lighter up ↑)",
          higherUp: false,
          min: 0,
          max: 2,
          format: (v) => v.toFixed(2),
          readoutFormat: (v) => `${v.toFixed(2)} severity`,
        }}
        quadrants={{
          topRight: "Rare & minor",
          topLeft: "Frequent tweaks",
          bottomRight: "Rare but costly",
          bottomLeft: "High-impact rework",
        }}
      />
    </div>
  );
}
