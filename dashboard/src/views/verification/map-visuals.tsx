import { useEffect, useState } from "react";
import type { Row } from "../../contracts";
import { Panel, useView, ViewLink } from "../../components";
import { fmtCount, fmtPct } from "../../format";
import { ComparisonRadar } from "../../visualizations/ComparisonRadar";
import {
  QuadrantScatter,
  type QuadrantPoint,
} from "../../visualizations/QuadrantScatter";
import { buildVerifRadarSpokes, toVerifProjectStats } from "./map-model";

const VERIF_MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Verification Map:</strong> plots projects with source
      edits using <strong>better discipline up and right</strong>. Dashed lines
      mark active medians; dot shade and size scale with edited tasks.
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

function buildVerifFilterAction(
  selectedBucket: string | undefined,
  activeBucket: string | undefined,
) {
  if (!selectedBucket) return undefined;
  const filteredToSelected = activeBucket === selectedBucket;
  return (
    <ViewLink
      view="verification"
      filterPatch={{
        project_bucket: filteredToSelected ? undefined : selectedBucket,
      }}
      ariaLabel={
        filteredToSelected
          ? "Clear project filter to compare all projects"
          : `Filter Verification to ${selectedBucket}`
      }
    >
      {filteredToSelected
        ? "Compare all projects"
        : `Filter to ${selectedBucket} →`}
    </ViewLink>
  );
}

function verifRadarMeta(projectCount: number) {
  if (projectCount > 1) {
    return {
      baselineLabel: "Active median",
      stageTitle: "Selected project vs verification median · 0–100",
    };
  }
  return {
    baselineLabel: "Single project",
    stageTitle:
      "Single-project scope · click Compare all projects for peer median",
  };
}

function resolveVerifSelection(
  stats: ReturnType<typeof toVerifProjectStats>,
  points: QuadrantPoint[],
  selectedId: string,
  filterBucket: string | undefined,
) {
  const firstPoint = points[0];
  const firstStat = stats[0];
  const defaultId = firstPoint
    ? firstPoint.id
    : firstStat
      ? firstStat.bucket
      : "";
  const selected = stats.find((s) => s.bucket === selectedId) ?? firstStat;
  const selectedBucket = selected ? selected.bucket : undefined;
  return {
    defaultId,
    selected,
    selectedBucket,
    subjectLabel: selectedBucket ?? filterBucket ?? "Active scope",
    emptyHint:
      points.length === 0
        ? "No projects with source-editing tasks in the active scope."
        : undefined,
  };
}

export function VerificationMapVisuals({
  rows,
  minRateN,
}: {
  rows: Row[];
  minRateN: number;
}) {
  const { filters } = useView();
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

  const [selectedId, setSelectedId] = useState<string>(
    () => points[0]?.id ?? stats[0]?.bucket ?? "",
  );
  const sel = resolveVerifSelection(
    stats,
    points,
    selectedId,
    filters.project_bucket,
  );

  useEffect(() => {
    if (!stats.some((s) => s.bucket === selectedId)) {
      setSelectedId(sel.defaultId);
    }
  }, [sel.defaultId, selectedId, stats]);

  const spokes = buildVerifRadarSpokes(sel.selected, stats);
  const filterAction = buildVerifFilterAction(
    sel.selectedBucket,
    filters.project_bucket,
  );
  const radarMeta = verifRadarMeta(stats.length);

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
          selectedId={sel.selectedBucket}
          onSelect={setSelectedId}
          ariaLabel="Project verification compliance versus guardrail risk quadrant"
          subtitle="Project verification discipline vs. abandoned-red & bypass rate (click any dot to inspect below)"
          emptyHint={sel.emptyHint}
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
