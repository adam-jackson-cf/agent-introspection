import type { ReactNode } from "react";

export const CHART_GUIDES: Record<string, ReactNode> = {
  harnessQuadrant: (
    <ul className="popover-bullets">
      <li>
        <strong>4-Quadrant comparison:</strong> plots each enabled harness with{" "}
        <strong>better performance up and right</strong>. Dashed crosshairs mark
        the all-harness medians.
      </li>
      <li>
        <strong>Dot shade &amp; size:</strong> darker and larger dots represent
        higher task volume; hollow dots indicate low-history harnesses.
      </li>
      <li>
        <strong>Click any harness</strong> to load its 6-pillar radar profile
        below.
      </li>
    </ul>
  ),
  harnessRadar: (
    <ul className="popover-bullets">
      <li>
        <strong>6 spokes = 6 merged themes:</strong> each spoke runs from{" "}
        <strong>0</strong> at the center (weakest) to <strong>100</strong> on
        the outer edge (cleanest across harnesses).
      </li>
      <li>
        <strong>Null-honest segments:</strong> signals not emitted by a harness
        stay open with hollow markers rather than imputing zero.
      </li>
      <li>
        <strong>Hover or click any vertex</strong> to inspect exact raw metrics
        and delta versus the all-harness median.
      </li>
    </ul>
  ),
  toolsRanking: (
    <ul className="popover-bullets">
      <li>
        <strong>Quadrant + ranked breakdown:</strong> compares each tool&apos;s
        failure rate against call volume; bottom-left highlights high-volume,
        high-failure tools first.
      </li>
      <li>
        <strong>Expand any row (▸)</strong> to inspect per-harness splits and
        error categories.
      </li>
    </ul>
  ),
  mcpRanking: (
    <ul className="popover-bullets">
      <li>
        <strong>Ranked MCP servers:</strong> ordered by failed calls or explicit
        failure rate; expand any server to see which tools inside it fail most.
      </li>
    </ul>
  ),
  safetyDaily: (
    <ul className="popover-bullets">
      <li>
        <strong>Synchronized daily tracks:</strong> plots daily safety
        exposures, refusals, and guardrail rates alongside the bottom task
        volume strip (UTC days).
      </li>
      <li>
        <strong>Hover or click any day</strong> to inspect exact counts across
        all tracks simultaneously.
      </li>
    </ul>
  ),
  safetyCategories: (
    <ul className="popover-bullets">
      <li>
        <strong>Category &amp; surface breakdown:</strong> compares where
        exposures and refusals occur across tool surfaces and event families.
      </li>
    </ul>
  ),
  safetyProjects: (
    <ul className="popover-bullets">
      <li>
        <strong>Project quadrant + table:</strong> plots projects by exposure
        rate versus volume; click a project to inspect its safety profile.
      </li>
    </ul>
  ),
  safetyTable: (
    <ul className="popover-bullets">
      <li>
        <strong>Sortable breakdown:</strong> click column headers to sort by
        volume or rate; click any linked session or project to drill down.
      </li>
    </ul>
  ),
  pipelineLookup: (
    <ul className="popover-bullets">
      <li>
        <strong>Six telemetry ledgers:</strong> switch sub-tabs to inspect
        materialized loaders, hook spools, stream freshness, parity tables,
        sidecar judges, and synthetic probes.
      </li>
    </ul>
  ),
  pipelineJev: (
    <ul className="popover-bullets">
      <li>
        <strong>Rubric breakdown:</strong> donut + table compare Jev judgment
        outcomes and label coverage across prompt-classification rubrics.
      </li>
    </ul>
  ),
  pipelineCoverage: (
    <ul className="popover-bullets">
      <li>
        <strong>Coverage by view:</strong> aggregates healthy, no-events, and
        unexplained capture routes per dashboard view.
      </li>
    </ul>
  ),
  sessionTrajectory: (
    <ul className="popover-bullets">
      <li>
        <strong>Turn-by-turn timeline:</strong> each marker represents a turn in
        this session; click any turn to inspect its tool calls, edits, and
        verification outcome.
      </li>
    </ul>
  ),
  sessionTable: (
    <ul className="popover-bullets">
      <li>
        <strong>Session event ledger:</strong> filter or sort rows to inspect
        individual tool calls, prompt labels, or safety events in chronological
        order.
      </li>
    </ul>
  ),
};
