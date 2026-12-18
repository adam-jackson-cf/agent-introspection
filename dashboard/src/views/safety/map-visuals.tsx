import { useEffect, useState } from "react";
import type { Row, SignalSupport } from "../../contracts";
import { Panel, useView } from "../../components";
import { fmtCount } from "../../format";
import { ComparisonRadar } from "../../visualizations/ComparisonRadar";
import { DonutBreakdown } from "../../visualizations/DonutBreakdown";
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
  buildSafetyMixSlices,
  buildSafetyRadarSpokes,
  toSafetyProjectStats,
} from "./map-model";

const SAFETY_MIX_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Exposure family share:</strong> breaks down all safety events in
      scope across secrets, fixture warnings, PII/email, tool refusals, and
      sensitive file access.
    </li>
    <li>
      <strong>Hover any slice or row</strong> to inspect exact counts and share
      of total events.
    </li>
  </ul>
);

const SAFETY_MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Safety Map:</strong> plots projects with recorded tool
      calls using <strong>fewer exposures up and right</strong>. Dashed lines
      mark active medians; dot shade and size scale with{" "}
      <strong>task volume</strong> (matching the top-right scope counter), while
      density is normalized per 1,000 tool calls (actions executed inside
      tasks).
    </li>
    <li>
      <strong>Scale, labels &amp; zoom:</strong> <strong>Spread</strong>{" "}
      (default) uses a non-linear axis scale so dense clusters stay readable
      alongside extreme outliers; switch to <strong>Linear</strong> for raw
      spacing, toggle <strong>Key / All</strong> labels, or use{" "}
      <strong>+/−</strong> (or drag across the plot) to zoom.
    </li>
    <li>
      <strong>Click any dot</strong> to inspect its 5-pillar safety profile
      below against the active median.
    </li>
  </ul>
);

const SAFETY_RADAR_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>5-axis safety profile:</strong> compares the selected project
      (solid polygon) against the active-filter median (dashed ring) on a 0–100
      scale (outward = fewer exposures &amp; cleaner sessions).
    </li>
    <li>
      <strong>Hover or click any vertex</strong> for observed rates (per 1k tool
      calls) and delta versus median.
    </li>
  </ul>
);

function resolveMixSource(summary: Row | undefined, byProject: Row[]): Row[] {
  return summary && Object.keys(summary).length > 0 ? [summary] : byProject;
}

function safetyRadarMeta(projectCount: number, isAllMode: boolean) {
  if (isAllMode) {
    return {
      baselineLabel: "Active median",
      stageTitle: "All projects median · 0–100 (pick a project to compare)",
    };
  }
  if (projectCount > 1) {
    return {
      baselineLabel: "Active median",
      stageTitle: "Selected project vs safety median · 0–100",
    };
  }
  return {
    baselineLabel: "Single project",
    stageTitle: "Single-project scope · select All projects for peer median",
  };
}

export function SafetyMapVisuals({
  byProject,
  summary,
  toolRefusalsMissing,
  panelSignals,
}: {
  byProject: Row[];
  summary?: Row | undefined;
  toolRefusalsMissing: SignalSupport[] | null;
  panelSignals: string[];
}) {
  const { filters, viewHref, navigate } = useView();
  const stats = toSafetyProjectStats(byProject);
  const { slices, total } = buildSafetyMixSlices(
    resolveMixSource(summary, byProject),
    toolRefusalsMissing,
  );
  const points: QuadrantPoint[] = stats.map((s) => ({
    id: s.bucket,
    label: s.bucket,
    x: s.ratePer1k,
    y: s.secrets + s.pii,
    tasks: s.tasks,
    lowHistory: s.tasks < 5,
    detail: s.secrets > 0 ? `${fmtCount(s.secrets)} secrets` : undefined,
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

  const baseSpokes = buildSafetyRadarSpokes(
    sel.anchor,
    stats,
    toolRefusalsMissing,
  );
  const spokes = sel.isAllMode
    ? toAllProjectsMedianSpokes(baseSpokes)
    : baseSpokes;
  const radarMeta = safetyRadarMeta(stats.length, sel.isAllMode);
  const emptyHint =
    points.length === 0
      ? "No project-level safety records with tool calls in the active scope."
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
        navigate(viewHref("safety", next), next);
      }}
    />
  );

  return (
    <>
      {slices.length > 0 && (
        <Panel
          id="safety-exposure-mix"
          title="Safety event mix"
          titleTip="Distribution of recorded safety events by exposure family in the active scope."
          signals={panelSignals}
          source="by_project"
          span={12}
          zone="breakdown"
          dataQ="TH-13"
          hideContributors
          chartGuide={SAFETY_MIX_GUIDE}
        >
          <DonutBreakdown
            slices={slices}
            centerValue={fmtCount(total)}
            centerCaption="safety events"
            itemHeader="Exposure family"
            secondaryHeader="Share"
            ariaLabel="Safety events breakdown by exposure family"
          />
        </Panel>
      )}
      <Panel
        id="safety-map-quadrant"
        title="Safety map"
        titleTip="Compare project safety event density (per 1k tool calls) against secret & PII exposure count. Dot size scales with task volume; click any dot to inspect its 5-pillar radar below."
        signals={panelSignals}
        source="by_project"
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
        chartGuide={SAFETY_MAP_GUIDE}
      >
        <QuadrantScatter
          points={points}
          selectedId={sel.selected?.bucket}
          onSelect={setSelectedId}
          unitLabel="tasks"
          ariaLabel="Project safety event density versus secret and PII exposures quadrant"
          subtitle="Projects by safety density (per 1k tool calls) vs. secret + PII count"
          emptyHint={emptyHint}
          xAxis={{
            label: "Safety events per 1k tool calls (cleaner right →)",
            lowerRight: true,
            format: (v) => `${v.toFixed(1)}/1k`,
            readoutFormat: (v) => `${v.toFixed(1)} events/1k calls`,
          }}
          yAxis={{
            label: "Secret + PII exposures (fewer up ↑)",
            higherUp: false,
            format: (v) => fmtCount(Math.round(v)),
            readoutFormat: (v) => `${fmtCount(Math.round(v))} secret+PII`,
          }}
          quadrants={{
            topRight: "Clean posture",
            topLeft: "Frequent blocks, low leak",
            bottomRight: "Isolated candidates",
            bottomLeft: "Elevated exposure signals",
          }}
        />
      </Panel>
      <Panel
        id="safety-map-radar"
        title="Project vs median"
        titleTip="5-axis safety profile for the selected project against the active-filter median (0–100, outward = cleaner)."
        signals={panelSignals}
        source="by_project"
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
        chartGuide={SAFETY_RADAR_GUIDE}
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
