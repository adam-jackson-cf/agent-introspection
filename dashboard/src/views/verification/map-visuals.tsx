import { useEffect, useState } from "react";
import type { Row } from "../../contracts";
import { Panel, useView } from "../../components";
import { fmtCount, fmtPct } from "../../format";
import { ComparisonRadar } from "../../visualizations/ComparisonRadar";
import {
  QuadrantScatter,
  type QuadrantPoint,
} from "../../visualizations/QuadrantScatter";
import {
  RadarProjectSelect,
  resolveRadarProjectSelection,
  toAllProjectsMedianSpokes,
} from "../../visualizations/radar-picker";
import { buildVerifRadarSpokes, toVerifProjectStats } from "./map-model";

const VERIF_MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Verification Map:</strong> plots projects with source
      edits using <strong>better discipline up and right</strong>. Dashed lines
      mark active medians; dot shade and size scale with{" "}
      <strong>edited tasks</strong> (source-editing subset of tasks).
    </li>
    <li>
      <strong>Top-right quadrant:</strong> exemplar verification discipline;{" "}
      <strong>bottom-left</strong> flags projects needing stronger guardrails.
    </li>
    <li>
      <strong>Click any dot</strong> to inspect its 5-pillar verification radar
      below against the active median.
    </li>
  </ul>
);

const VERIF_RADAR_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>5-axis verification profile:</strong> compares the selected
      project (solid polygon) against the active-filter median (dashed ring) on
      a 0–100 scale (outward = stronger discipline).
    </li>
    <li>
      <strong>Hover or click any vertex</strong> for observed values and delta
      versus median.
    </li>
  </ul>
);

function verifRadarMeta(projectCount: number, isAllMode: boolean) {
  if (isAllMode) {
    return {
      baselineLabel: "Active median",
      stageTitle: "All projects median · 0–100 (pick a project to compare)",
    };
  }
  if (projectCount > 1) {
    return {
      baselineLabel: "Active median",
      stageTitle: "Selected project vs verification median · 0–100",
    };
  }
  return {
    baselineLabel: "Single project",
    stageTitle: "Single-project scope · select All projects for peer median",
  };
}

export function VerificationMapVisuals({
  rows,
  minRateN,
}: {
  rows: Row[];
  minRateN: number;
}) {
  const { filters, viewHref, navigate } = useView();
  const stats = toVerifProjectStats(rows);
  const points: QuadrantPoint[] = stats
    .filter((s) => s.verifyRate !== null && s.edited > 0)
    .map((s) => ({
      id: s.bucket,
      label: s.bucket,
      x: s.riskRate,
      y: s.verifyRate!,
      tasks: s.edited,
      lowHistory: s.edited < minRateN,
      detail: `${fmtCount(s.abandonedCount)} red · ${fmtCount(s.bypassCount)} bypasses`,
    }));

  const scopedProject = filters.project_bucket ?? "";
  const [selectedId, setSelectedId] = useState<string>(() => scopedProject);
  const sel = resolveRadarProjectSelection({
    items: stats,
    getId: (s) => s.bucket,
    selectedId,
    globalProjectFilter: filters.project_bucket,
  });
  useEffect(() => {
    setSelectedId(scopedProject);
  }, [scopedProject]);
  useEffect(() => {
    if (selectedId !== "" && !stats.some((s) => s.bucket === selectedId)) {
      setSelectedId("");
    }
  }, [selectedId, stats]);

  const baseSpokes = buildVerifRadarSpokes(sel.anchor, stats);
  const spokes = sel.isAllMode
    ? toAllProjectsMedianSpokes(baseSpokes)
    : baseSpokes;
  const radarMeta = verifRadarMeta(stats.length, sel.isAllMode);
  const emptyHint =
    points.length === 0
      ? "No projects with source-editing tasks in the active scope."
      : undefined;

  const projectPicker = (
    <RadarProjectSelect
      projects={stats.map((s) => ({
        id: s.bucket,
        label: s.bucket,
        count: s.tasks,
        unit: "tasks",
      }))}
      selectedId={sel.selectedId}
      globalProjectFilter={filters.project_bucket}
      onSelectLocal={setSelectedId}
      onClearGlobalProject={() => {
        const next = { ...filters, project_bucket: undefined };
        navigate(viewHref("verification", next), next);
      }}
    />
  );

  return (
    <>
      <Panel
        id="verif-map-quadrant"
        title="Verification map"
        titleTip="Compare project verification compliance against abandoned-red and gate-bypass risk. Click any dot to inspect its 5-pillar radar below."
        source="by_project"
        signals={[
          "verification.depth",
          "verification.abandoned_red",
          "guard.gate_bypass",
        ]}
        span={12}
        zone="breakdown"
        dataQ="Q4 Q6"
        hideContributors
        chartGuide={VERIF_MAP_GUIDE}
      >
        <QuadrantScatter
          points={points}
          selectedId={sel.selected?.bucket}
          onSelect={setSelectedId}
          unitLabel="edited tasks"
          ariaLabel="Project verification compliance versus guardrail risk quadrant"
          subtitle="Project verification discipline vs. abandoned-red & bypass rate"
          emptyHint={emptyHint}
          xAxis={{
            label: "Abandoned red + bypass rate (cleaner right →)",
            lowerRight: true,
            format: (v) => fmtPct(v),
            readoutFormat: (v) => `${fmtPct(v)} red/bypass`,
          }}
          yAxis={{
            label: "Verified after edit (higher up ↑)",
            higherUp: true,
            min: 0,
            max: 100,
            format: (v) => fmtPct(v, 0),
            readoutFormat: (v) => `${fmtPct(v, 0)} verified`,
          }}
          quadrants={{
            topRight: "Exemplar discipline",
            topLeft: "Verified w/ bypasses",
            bottomRight: "Low verify, low bypass",
            bottomLeft: "Needs guardrails",
          }}
        />
      </Panel>
      <Panel
        id="verif-map-radar"
        title="Project vs median"
        titleTip="5-axis verification profile for the selected project against the active-filter median (0–100, outward = stronger discipline)."
        source="by_project"
        signals={[
          "verification.depth",
          "verification.abandoned_red",
          "guard.gate_bypass",
        ]}
        span={12}
        zone="breakdown"
        dataQ="Q4 Q6"
        hideContributors
        chartGuide={VERIF_RADAR_GUIDE}
        headerAction={projectPicker}
      >
        <ComparisonRadar
          spokes={spokes}
          subjectLabel={sel.subjectLabel}
          baselineLabel={radarMeta.baselineLabel}
          stageTitle={radarMeta.stageTitle}
        />
      </Panel>
    </>
  );
}
