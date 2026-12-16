import { useEffect, useState } from "react";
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
import {
  buildInstructionRadarSpokes,
  type InstructionProjectDatum,
} from "./map-model";

export type { InstructionProjectDatum } from "./map-model";

const INSTR_MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Instruction Map:</strong> plots projects with labelled
      follow-up prompts using <strong>cleaner compliance up and right</strong>.
      Dashed lines mark active medians; dot shade and size scale with{" "}
      <strong>task volume</strong>.
    </li>
    <li>
      <strong>Top-right quadrant:</strong> compliant projects;{" "}
      <strong>bottom-left</strong> flags projects needing instruction tuning.
    </li>
    <li>
      <strong>Click any dot</strong> to inspect its 5-pillar instruction radar
      below against the active median.
    </li>
  </ul>
);

const INSTR_RADAR_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>5-axis instruction profile:</strong> compares the selected project
      (solid polygon) against the active-filter median (dashed ring) on a 0–100
      scale (outward = stronger adherence &amp; coverage).
    </li>
    <li>
      <strong>Hover or click any vertex</strong> for observed values and delta
      versus median.
    </li>
  </ul>
);

function instrRadarMeta(projectCount: number, isAllMode: boolean) {
  if (isAllMode) {
    return {
      baselineLabel: "Active median",
      stageTitle: "All projects median · 0–100 (pick a project to compare)",
    };
  }
  if (projectCount > 1) {
    return {
      baselineLabel: "Active median",
      stageTitle: "Selected project vs instruction median · 0–100",
    };
  }
  return {
    baselineLabel: "Single project",
    stageTitle: "Single-project scope · select All projects for peer median",
  };
}

export function InstructionMapVisuals({
  items,
  minRateN,
}: {
  items: InstructionProjectDatum[];
  minRateN: number;
}) {
  const { filters, viewHref, navigate } = useView();
  const points: QuadrantPoint[] = items
    .filter((i) => i.ignoredRate !== null && i.missedRate !== null)
    .map((i) => ({
      id: i.bucket,
      label: i.bucket,
      x: i.ignoredRate!,
      y: i.missedRate!,
      tasks: i.tasks,
      lowHistory: i.labelled < minRateN,
      detail: `${fmtCount(i.labelled)} labelled prompts`,
    }));

  const scopedProject = filters.project_bucket ?? "";
  const [selectedId, setSelectedId] = useState<string>(() => scopedProject);
  const sel = resolveRadarProjectSelection({
    items,
    getId: (i) => i.bucket,
    selectedId,
    globalProjectFilter: filters.project_bucket,
  });
  useEffect(() => {
    setSelectedId(scopedProject);
  }, [scopedProject]);
  useEffect(() => {
    if (selectedId !== "" && !items.some((i) => i.bucket === selectedId)) {
      setSelectedId("");
    }
  }, [items, selectedId]);

  const baseSpokes = buildInstructionRadarSpokes(sel.anchor, items);
  const spokes = sel.isAllMode
    ? toAllProjectsMedianSpokes(baseSpokes)
    : baseSpokes;
  const radarMeta = instrRadarMeta(items.length, sel.isAllMode);
  const emptyHint =
    points.length === 0
      ? "No projects with labelled follow-up prompts in the active scope."
      : undefined;

  const projectPicker = (
    <RadarProjectSelect
      projects={items.map((i) => ({
        id: i.bucket,
        label: i.bucket,
        count: i.tasks,
        unit: "tasks",
      }))}
      selectedId={sel.selectedId}
      globalProjectFilter={filters.project_bucket}
      onSelectLocal={setSelectedId}
      onClearGlobalProject={() => {
        const next = { ...filters, project_bucket: undefined };
        navigate(viewHref("instruction", next), next);
      }}
    />
  );

  return (
    <>
      <Panel
        id="instr-map-quadrant"
        title="Instruction map"
        titleTip="Compare ignored instructions against missed context across projects. Click any dot to inspect its 5-pillar radar below."
        source="by_bucket"
        signals={["instruction.loads", "instruction.ignored"]}
        span={12}
        zone="breakdown"
        dataQ="Q9"
        hideContributors
        chartGuide={INSTR_MAP_GUIDE}
      >
        <QuadrantScatter
          points={points}
          selectedId={sel.selected?.bucket}
          onSelect={setSelectedId}
          ariaLabel="Project ignored instructions versus missed context quadrant"
          subtitle="Where projects land on ignored instructions vs. missed context"
          emptyHint={emptyHint}
          xAxis={{
            label: "Ignored instruction rate (cleaner right →)",
            lowerRight: true,
            format: (v) => fmtPct(v),
            readoutFormat: (v) => `${fmtPct(v)} ignored`,
          }}
          yAxis={{
            label: "Missed context rate (cleaner up ↑)",
            higherUp: false,
            format: (v) => fmtPct(v),
            readoutFormat: (v) => `${fmtPct(v)} missed context`,
          }}
          quadrants={{
            topRight: "Compliant",
            topLeft: "Ignores rules",
            bottomRight: "Context gaps",
            bottomLeft: "Needs instruction tuning",
          }}
        />
      </Panel>
      <Panel
        id="instr-map-radar"
        title="Project vs median"
        titleTip="5-axis instruction profile for the selected project against the active-filter median (0–100, outward = stronger adherence)."
        source="by_bucket"
        signals={["instruction.loads", "instruction.ignored"]}
        span={12}
        zone="breakdown"
        dataQ="Q9"
        hideContributors
        chartGuide={INSTR_RADAR_GUIDE}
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
