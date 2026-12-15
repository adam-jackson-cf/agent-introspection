import { useEffect, useState } from "react";
import { Panel, useView, ViewLink } from "../../components";
import { fmtCount, fmtPct } from "../../format";
import { ComparisonRadar } from "../../visualizations/ComparisonRadar";
import {
  QuadrantScatter,
  type QuadrantPoint,
} from "../../visualizations/QuadrantScatter";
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
      Dashed lines mark active medians; dot shade and size scale with tasks.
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

function buildInstructionFilterAction(
  selectedBucket: string | undefined,
  activeBucket: string | undefined,
) {
  if (!selectedBucket) return undefined;
  const filteredToSelected = activeBucket === selectedBucket;
  return (
    <ViewLink
      view="instruction"
      filterPatch={{
        project_bucket: filteredToSelected ? undefined : selectedBucket,
      }}
      ariaLabel={
        filteredToSelected
          ? "Clear project filter to compare all projects"
          : `Filter Instruction to ${selectedBucket}`
      }
    >
      {filteredToSelected
        ? "Compare all projects"
        : `Filter to ${selectedBucket} →`}
    </ViewLink>
  );
}

function instrRadarMeta(projectCount: number) {
  if (projectCount > 1) {
    return {
      baselineLabel: "Active median",
      stageTitle: "Selected project vs instruction median · 0–100",
    };
  }
  return {
    baselineLabel: "Single project",
    stageTitle:
      "Single-project scope · click Compare all projects for peer median",
  };
}

function resolveInstructionSelection(
  items: InstructionProjectDatum[],
  points: QuadrantPoint[],
  selectedId: string,
  filterBucket: string | undefined,
) {
  const firstPoint = points[0];
  const firstItem = items[0];
  const defaultId = firstPoint
    ? firstPoint.id
    : firstItem
      ? firstItem.bucket
      : "";
  const selected = items.find((i) => i.bucket === selectedId) ?? firstItem;
  const selectedBucket = selected ? selected.bucket : undefined;
  return {
    defaultId,
    selected,
    selectedBucket,
    subjectLabel: selectedBucket ?? filterBucket ?? "Active scope",
    emptyHint:
      points.length === 0
        ? "No projects with labelled follow-up prompts in the active scope."
        : undefined,
  };
}

export function InstructionMapVisuals({
  items,
  minRateN,
}: {
  items: InstructionProjectDatum[];
  minRateN: number;
}) {
  const { filters } = useView();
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

  const [selectedId, setSelectedId] = useState<string>(
    () => points[0]?.id ?? items[0]?.bucket ?? "",
  );
  const sel = resolveInstructionSelection(
    items,
    points,
    selectedId,
    filters.project_bucket,
  );

  useEffect(() => {
    if (!items.some((i) => i.bucket === selectedId)) {
      setSelectedId(sel.defaultId);
    }
  }, [sel.defaultId, items, selectedId]);

  const spokes = buildInstructionRadarSpokes(sel.selected, items);
  const filterAction = buildInstructionFilterAction(
    sel.selectedBucket,
    filters.project_bucket,
  );
  const radarMeta = instrRadarMeta(items.length);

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
          selectedId={sel.selectedBucket}
          onSelect={setSelectedId}
          ariaLabel="Project ignored instructions versus missed context quadrant"
          subtitle="Where projects land on ignored instructions vs. missed context (click any dot to inspect below)"
          emptyHint={sel.emptyHint}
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
        headerAction={filterAction}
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
