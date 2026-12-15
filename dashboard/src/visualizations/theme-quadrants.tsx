import type { Row } from "../contracts";
import { fmtCount, fmtPct, maybe, num } from "../format";
import { QuadrantScatter, type QuadrantPoint } from "./QuadrantScatter";

export function VerificationProjectsQuadrant({
  rows,
  minRateN,
}: {
  rows: Row[];
  minRateN: number;
}) {
  const points: QuadrantPoint[] = [];
  for (const row of rows) {
    const bucket = String(row["project_bucket"] ?? "");
    const rate = maybe(row["verify_rate"]);
    const edited = num(row["edited_source_tasks"]);
    const tasks = Math.max(edited, num(row["tasks"]));
    if (!bucket || rate === null || edited <= 0) continue;
    const red = num(row["abandoned_red_verify_tasks"]);
    const bypass = num(row["gate_bypasses"]);
    const riskRate = tasks > 0 ? ((red + bypass) / tasks) * 100 : 0;
    points.push({
      id: bucket,
      label: bucket,
      x: riskRate,
      y: rate,
      tasks: edited,
      lowHistory: edited < minRateN,
      detail: `${fmtCount(red)} red · ${fmtCount(bypass)} bypasses`,
    });
  }
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        ariaLabel="Project verification compliance versus guardrail risk quadrant"
        subtitle="Project verification discipline vs. abandoned-red & bypass rate"
        xAxis={{
          label: "Abandoned red + bypass rate (cleaner right →)",
          lowerRight: true,
          format: (v) => fmtPct(v),
        }}
        yAxis={{
          label: "Verified after edit (higher up ↑)",
          higherUp: true,
          min: 0,
          max: 100,
          format: (v) => fmtPct(v, 0),
        }}
        quadrants={{
          topRight: "Exemplar discipline",
          topLeft: "Verified w/ bypasses",
          bottomRight: "Low verify, low bypass",
          bottomLeft: "Needs guardrails",
        }}
      />
    </div>
  );
}

export function InstructionProjectsQuadrant({
  items,
  minRateN,
}: {
  items: {
    bucket: string;
    tasks: number;
    labelled: number;
    ignoredRate: number | null;
    missedRate: number | null;
  }[];
  minRateN: number;
}) {
  const points: QuadrantPoint[] = items
    .filter((i) => i.ignoredRate !== null && i.missedRate !== null)
    .map((i) => ({
      id: i.bucket,
      label: i.bucket,
      x: i.ignoredRate!,
      y: i.missedRate!,
      tasks: i.tasks,
      lowHistory: i.labelled < minRateN,
      detail: `${fmtCount(i.labelled)} labelled`,
    }));
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        ariaLabel="Project ignored instructions versus missed context quadrant"
        subtitle="Where projects land on ignored instructions vs. missed context"
        xAxis={{
          label: "Ignored instruction rate (cleaner right →)",
          lowerRight: true,
          format: (v) => fmtPct(v),
        }}
        yAxis={{
          label: "Missed context rate (cleaner up ↑)",
          higherUp: false,
          format: (v) => fmtPct(v),
        }}
        quadrants={{
          topRight: "Compliant",
          topLeft: "Ignores rules",
          bottomRight: "Context gaps",
          bottomLeft: "Needs instruction tuning",
        }}
      />
    </div>
  );
}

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
        }}
        yAxis={{
          label: "Cache hit rate (higher up ↑)",
          higherUp: true,
          min: 0,
          max: 100,
          format: (v) => fmtPct(v, 0),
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
        }}
        yAxis={{
          label: "Structural clean share (higher up ↑)",
          higherUp: true,
          min: 0,
          max: 100,
          format: (v) => fmtPct(v, 0),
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
      detail: `${i.harnessLabel} · ${fmtCount(i.calls)} calls`,
    }));
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        unitLabel="calls"
        ariaLabel="Tools failure rate versus failed call volume quadrant"
        subtitle="Top tools by failure rate vs. failed call volume (dot shade/size = call volume)"
        xAxis={{
          label: "Failure rate (cleaner right →)",
          lowerRight: true,
          format: (v) => fmtPct(v),
        }}
        yAxis={{
          label: "Failed calls (fewer up ↑)",
          higherUp: false,
          format: (v) => fmtCount(Math.round(v)),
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
        }}
        yAxis={{
          label: "Mean rework severity (lighter up ↑)",
          higherUp: false,
          min: 0,
          max: 2,
          format: (v) => v.toFixed(2),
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

export function SafetyProjectsQuadrant({ rows }: { rows: Row[] }) {
  const points: QuadrantPoint[] = [];
  for (const row of rows) {
    const bucket = String(row["project_bucket"] ?? "");
    const calls = num(row["tool_calls"]);
    const sessions = Math.max(1, num(row["sessions"]));
    if (!bucket || calls <= 0) continue;
    const secrets = num(row["secret_exposures"]);
    const pii = num(row["pii_exposures"]);
    const totalEvents =
      secrets + pii + num(row["tool_refusals"]) + num(row["sensitive_access"]);
    const ratePer1k = (totalEvents / calls) * 1000;
    points.push({
      id: bucket,
      label: bucket,
      x: ratePer1k,
      y: secrets + pii,
      tasks: sessions,
      lowHistory: sessions < 5,
      detail: `${fmtCount(totalEvents)} events / ${fmtCount(calls)} calls`,
    });
  }
  if (points.length === 0) return null;
  return (
    <div className="tv-visual-block">
      <QuadrantScatter
        points={points}
        unitLabel="sessions"
        ariaLabel="Project safety event rate versus secret and PII exposures quadrant"
        subtitle="Project safety event rate per 1k tool calls vs. credential & PII exposure count"
        xAxis={{
          label: "Safety events / 1k calls (cleaner right →)",
          lowerRight: true,
          format: (v) => v.toFixed(1),
        }}
        yAxis={{
          label: "Secret + PII exposures (fewer up ↑)",
          higherUp: false,
          format: (v) => fmtCount(Math.round(v)),
        }}
        quadrants={{
          topRight: "Low exposure",
          topLeft: "High rate, low leaks",
          bottomRight: "Isolated leaks",
          bottomLeft: "Priority hygiene",
        }}
      />
    </div>
  );
}
