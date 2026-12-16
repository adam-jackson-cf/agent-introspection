import { useState } from "react";
import {
  isHarness,
  type Harness,
  type Registry,
  type Row,
  type ViewId,
} from "../../contracts";
import {
  displayHarnessLabel,
  Panel,
  pillarDrilldownQuery,
  Section,
  ThemeIconBadge,
  ViewLink,
} from "../../components";
import { fmtPct, fmtTokens, maybe, num } from "../../format";
import {
  ComparisonRadar,
  type RadarSpoke,
} from "../../visualizations/ComparisonRadar";
import { medianOf } from "../../visualizations/quadrant-math";
import {
  QuadrantScatter,
  type QuadrantPoint,
} from "../../visualizations/QuadrantScatter";
import { CHART_GUIDES } from "../chart-guides";
import { harnessSignalAbsence } from "./harness-scorecard";

type HarnessLens = "execution" | "context";

type PillarDef = {
  id: string;
  label: string;
  shortLabel: string;
  signal: string;
  view: ViewId;
  color: string;
  desc: string;
};

const PILLARS: readonly PillarDef[] = [
  {
    id: "verification",
    label: "Verification",
    shortLabel: "Verify",
    signal: "verification.depth",
    view: "verification",
    color: "var(--color-theme-verification)",
    desc: "Share of source-editing tasks verified green after final edit (higher = healthier).",
  },
  {
    id: "instruction",
    label: "Instructions",
    shortLabel: "Instruct",
    signal: "instruction.ignored",
    view: "instruction",
    color: "var(--color-theme-instruction)",
    desc: "Share of labelled follow-ups flagging an ignored instruction (lower = healthier).",
  },
  {
    id: "tools",
    label: "Tools",
    shortLabel: "Tools",
    signal: "tools.failure_rate",
    view: "tools",
    color: "var(--color-theme-tools)",
    desc: "Explicit-outcome tool failure rate (lower = healthier).",
  },
  {
    id: "context",
    label: "Context",
    shortLabel: "Context",
    signal: "context.cache_cliff",
    view: "context",
    color: "var(--color-theme-context)",
    desc: "Share of root tasks with a mid-session cache cliff (lower = healthier).",
  },
  {
    id: "friction",
    label: "Friction",
    shortLabel: "Friction",
    signal: "intent.corrected",
    view: "friction",
    color: "var(--color-theme-friction)",
    desc: "Share of labelled follow-ups correcting the assistant (lower = healthier).",
  },
  {
    id: "cost",
    label: "Token efficiency",
    shortLabel: "Tokens",
    signal: "usage.input_tokens",
    view: "cost",
    color: "var(--color-theme-cost)",
    desc: "Average tokens per root task relative to peer harnesses (lower = healthier).",
  },
];

const clamp100 = (v: number): number => Math.max(0, Math.min(100, v));

function harnessLabel(raw: string): string {
  return isHarness(raw) ? displayHarnessLabel(raw) : raw;
}

function ratePillar(
  row: Row,
  denField: string,
  rateField: string,
  missingLabel: string,
  toScore: (rate: number) => number,
): { score: number | null; rawText: string; missingLabel: string } {
  const rate = num(row[denField]) > 0 ? maybe(row[rateField]) : null;
  return {
    score: rate !== null ? clamp100(toScore(rate)) : null,
    rawText: fmtPct(rate),
    missingLabel,
  };
}

const RATE_PILLAR_SPECS: Record<
  string,
  [string, string, string, (r: number) => number]
> = {
  verification: [
    "edited_source_tasks",
    "verify_rate",
    "No edited tasks",
    (r) => r,
  ],
  instruction: [
    "corrected_next_den",
    "ignored_instruction_rate",
    "No labelled prompts",
    (r) => 100 - r * 4,
  ],
  tools: [
    "explicit_outcome_calls",
    "failure_rate",
    "No explicit calls",
    (r) => 100 - r * 8,
  ],
  context: ["tasks", "cache_cliff_rate", "No tasks", (r) => 100 - r * 3.33],
  friction: [
    "assistant_correction_den",
    "assistant_correction_rate",
    "No labelled prompts",
    (r) => 100 - r * 4,
  ],
};

function pillarScore(
  row: Row,
  pillar: PillarDef,
  registry: Registry,
  maxTokensPerTask: number,
): {
  score: number | null;
  rawText: string;
  missingLabel?: string | undefined;
} {
  const absence = harnessSignalAbsence(
    registry,
    pillar.signal,
    String(row["harness"] ?? ""),
  );
  if (absence)
    return { score: null, rawText: absence.label, missingLabel: absence.label };
  const spec = RATE_PILLAR_SPECS[pillar.id];
  if (spec) return ratePillar(row, spec[0], spec[1], spec[2], spec[3]);
  const tpt = maybe(row["tokens_per_task"]);
  if (tpt === null || maxTokensPerTask <= 0)
    return { score: null, rawText: "—", missingLabel: "No token data" };
  return {
    score: clamp100(100 - (tpt / Math.max(maxTokensPerTask * 1.15, 1)) * 100),
    rawText: fmtTokens(tpt),
  };
}

function buildRadarSpokes(
  selectedRow: Row,
  allRows: Row[],
  registry: Registry,
): RadarSpoke[] {
  const maxTpt = Math.max(
    1,
    ...allRows.map((r) => maybe(r["tokens_per_task"]) ?? 0),
  );
  return PILLARS.map((pillar) => {
    const sel = pillarScore(selectedRow, pillar, registry, maxTpt);
    const peerScores = allRows
      .map((r) => pillarScore(r, pillar, registry, maxTpt).score)
      .filter((s): s is number => s !== null);
    const baselineScore = peerScores.length > 0 ? medianOf(peerScores) : null;
    return {
      id: pillar.id,
      label: pillar.label,
      shortLabel: pillar.shortLabel,
      score: sel.score,
      baselineScore,
      rawText: sel.rawText,
      missingLabel: sel.missingLabel,
      color: pillar.color,
      desc: pillar.desc,
    };
  });
}

function toLensPoint(
  row: Row,
  lens: HarnessLens,
  registry: Registry,
  minRateN: number,
): QuadrantPoint | null {
  const id = String(row["harness"] ?? "");
  if (!id) return null;
  const tasks = num(row["tasks"]);
  if (lens === "execution") {
    if (harnessSignalAbsence(registry, id, "intent.corrected") !== null)
      return null;
    const x = maybe(row["failure_rate"]);
    const y = maybe(row["assistant_correction_rate"]);
    if (x === null || y === null) return null;
    return {
      id,
      label: harnessLabel(id),
      x,
      y,
      tasks,
      lowHistory:
        num(row["assistant_correction_den"]) < minRateN || tasks < minRateN,
    };
  }
  const x = maybe(row["cache_cliff_rate"]);
  const y = maybe(row["tokens_per_task"]);
  return x !== null && y !== null
    ? { id, label: harnessLabel(id), x, y, tasks, lowHistory: tasks < minRateN }
    : null;
}

function buildLensPoints(
  rows: Row[],
  lens: HarnessLens,
  registry: Registry,
  minRateN: number,
): QuadrantPoint[] {
  return rows
    .map((r) => toLensPoint(r, lens, registry, minRateN))
    .filter((p): p is QuadrantPoint => p !== null);
}

const LENS_COPY = {
  execution: {
    aria: "Harnesses vs themes (tool failure rate vs assistant corrections)",
    xAxis: {
      label: "Tool failure rate (cleaner right →)",
      lowerRight: true,
      format: (v: number) => fmtPct(v),
      readoutFormat: (v: number) => `${fmtPct(v)} tool fail`,
    },
    yAxis: {
      label: "Assistant corrections (cleaner up ↑)",
      higherUp: false,
      format: (v: number) => fmtPct(v),
      readoutFormat: (v: number) => `${fmtPct(v)} corrections`,
    },
    quadrants: {
      topRight: "Exemplars",
      topLeft: "Tool drag",
      bottomRight: "Alignment friction",
      bottomLeft: "Needs intervention",
    },
  },
  context: {
    aria: "Harnesses vs themes (cache cliffs vs tokens per task)",
    xAxis: {
      label: "Cache cliff rate (cleaner right →)",
      lowerRight: true,
      format: (v: number) => fmtPct(v),
      readoutFormat: (v: number) => `${fmtPct(v)} cache cliffs`,
    },
    yAxis: {
      label: "Tokens per task (leaner up ↑)",
      higherUp: false,
      format: (v: number) => fmtTokens(v),
      readoutFormat: (v: number) => `${fmtTokens(v)}/task`,
    },
    quadrants: {
      topRight: "Lean & cached",
      topLeft: "Cache churn",
      bottomRight: "Heavy context",
      bottomLeft: "Needs intervention",
    },
  },
};

function renderPillarLink(spoke: RadarSpoke, activeValid: Harness | null) {
  const p = PILLARS.find((item) => item.id === spoke.id);
  if (!p) return <span>{spoke.label}</span>;
  return (
    <span className="theme-label-inline">
      <ThemeIconBadge theme={p.view} />
      <ViewLink
        view={p.view}
        filterPatch={activeValid ? { harness: activeValid } : undefined}
        query={pillarDrilldownQuery(p.id)}
      >
        {p.label}
      </ViewLink>
    </span>
  );
}

export function OverviewHarnessVisuals({
  rows,
  selectedHarness,
  onSelectHarness,
  registry,
  minRateN,
}: {
  rows: Row[];
  selectedHarness: string;
  onSelectHarness: (harness: string) => void;
  registry: Registry;
  minRateN: number;
}) {
  const [lens, setLens] = useState<HarnessLens>("execution");
  if (rows.length === 0) return null;

  const selectedRow =
    rows.find((r) => String(r["harness"] ?? "") === selectedHarness) ??
    rows[0]!;
  const activeId = String(selectedRow["harness"] ?? "");
  const activeValid: Harness | null = isHarness(activeId) ? activeId : null;
  const activeLabel = harnessLabel(activeId);
  const points = buildLensPoints(rows, lens, registry, minRateN);
  const omitted = rows.length - points.length;
  const spokes = buildRadarSpokes(selectedRow, rows, registry);
  const copy = LENS_COPY[lens];
  const omittedNote =
    omitted > 0 ? (
      <span>
        {omitted} harness{omitted === 1 ? "" : "es"} omitted (missing signal in
        this lens)
      </span>
    ) : undefined;

  const lensToggle = (
    <div
      className="aa-segmented"
      role="group"
      aria-label="Harness quadrant lens"
    >
      <button
        type="button"
        aria-pressed={lens === "execution"}
        className={lens === "execution" ? "aa-seg-btn active" : "aa-seg-btn"}
        onClick={() => setLens("execution")}
      >
        Execution vs. Friction
      </button>
      <button
        type="button"
        aria-pressed={lens === "context"}
        className={lens === "context" ? "aa-seg-btn active" : "aa-seg-btn"}
        onClick={() => setLens("context")}
      >
        Context vs. Token volume
      </button>
    </div>
  );

  const radarHeaderAction = (
    <div className="pm-radar-header-pickers">
      <label className="pm-picker-inline">
        <span>Harness</span>
        <select
          aria-label="Inspect harness on radar"
          value={activeId}
          onChange={(e) => onSelectHarness(e.target.value)}
        >
          {rows.map((r) => {
            const h = String(r["harness"] ?? "");
            return (
              <option key={h} value={h}>
                {harnessLabel(h)}
              </option>
            );
          })}
        </select>
      </label>
      {activeValid && (
        <ViewLink
          view="overview"
          filterPatch={{ harness: activeValid }}
          ariaLabel={`Filter entire dashboard to ${activeLabel}`}
        >
          Filter to {activeLabel} →
        </ViewLink>
      )}
    </div>
  );

  return (
    <Section zone="breakdown" dataQ="Q1 Q2" hideContributors>
      <Panel
        title="Harnesses vs themes"
        titleTip="Compare enabled harnesses across tool reliability and alignment friction, or cache cliffs and token volume. Dot shade and size reflect historical task volume; click any harness to inspect its 6-pillar profile."
        source="by_harness"
        signals={[
          "tools.failure_rate",
          "intent.corrected",
          "context.cache_cliff",
        ]}
        span={12}
        zone="breakdown"
        dataQ="Q1 Q2"
        hideContributors
        chartGuide={CHART_GUIDES["harnessQuadrant"]}
        headerAction={lensToggle}
      >
        <QuadrantScatter
          points={points}
          selectedId={activeId}
          onSelect={onSelectHarness}
          ariaLabel={copy.aria}
          subtitle="Where active harnesses land across merged themes"
          xAxis={copy.xAxis}
          yAxis={copy.yAxis}
          quadrants={copy.quadrants}
          footer={omittedNote}
        />
      </Panel>

      <Panel
        title={`${activeLabel} vs harness median`}
        titleTip="Calibrated 0–100 health scores across 6 pillars compared against the all-harness median. Signals not emitted by a harness remain open rather than imputed."
        source="by_harness"
        signals={[
          "verification.depth",
          "instruction.ignored",
          "tools.failure_rate",
          "context.cache_cliff",
          "intent.corrected",
        ]}
        span={12}
        zone="breakdown"
        dataQ="Q1 Q2"
        hideContributors
        chartGuide={CHART_GUIDES["harnessRadar"]}
        headerAction={radarHeaderAction}
      >
        <ComparisonRadar
          spokes={spokes}
          subjectLabel={activeLabel}
          baselineLabel="All-harness median"
          stageTitle="Selected harness vs all-harness median · 0–100"
          renderLabel={(spoke) => renderPillarLink(spoke, activeValid)}
        />
      </Panel>
    </Section>
  );
}
