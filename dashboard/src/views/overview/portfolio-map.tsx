import { useEffect, useState } from "react";
import {
  toTrendState,
  type Row,
  type TrendState,
  type ViewId,
} from "../../contracts";
import {
  HoverTip,
  Panel,
  pillarDrilldownQuery,
  Section,
  ThemeIconBadge,
  useView,
  ViewLink,
} from "../../components";
import { fmtPct, fmtTokens, maybe, num } from "../../format";
import {
  ComparisonRadar,
  type RadarSpoke,
} from "../../visualizations/ComparisonRadar";
import {
  RadarProjectSelect,
  resolveRadarProjectSelection,
  toAllProjectsMedianSpokes,
} from "../../visualizations/radar-picker";
import { medianOf, niceCeiling } from "../../visualizations/quadrant-math";
import {
  QuadrantScatter,
  type QuadrantPoint,
} from "../../visualizations/QuadrantScatter";
import "./styles.css";

type CrosshairLens = "execution" | "context";
type PillarId =
  "verification" | "instruction" | "tools" | "context" | "friction" | "cost";

type PillarDef = {
  id: PillarId;
  label: string;
  short: string;
  view: ViewId;
  color: string;
  desc: string;
};

const PILLARS: readonly PillarDef[] = [
  {
    id: "verification",
    label: "Verification",
    short: "Verify",
    view: "verification",
    color: "var(--color-theme-verification)",
    desc: "Verified-after-edit rate minus abandoned red checks and gate bypasses (outward = stronger proof).",
  },
  {
    id: "instruction",
    label: "Instructions",
    short: "Rules",
    view: "instruction",
    color: "var(--color-theme-instruction)",
    desc: "Rule & skill adherence (100 at 0% ignored instructions; 0 at 25%+).",
  },
  {
    id: "tools",
    label: "Tool reliability",
    short: "Tools",
    view: "tools",
    color: "var(--color-theme-tools)",
    desc: "Clean tool execution (100 at 0% explicit tool failures; 0 at 5.5%+).",
  },
  {
    id: "context",
    label: "Context & cache",
    short: "Context",
    view: "context",
    color: "var(--color-theme-context)",
    desc: "Prompt-cache stability (100 at 0% cache cliffs; 0 at 28.5%+).",
  },
  {
    id: "friction",
    label: "Low friction",
    short: "Friction",
    view: "friction",
    color: "var(--color-theme-friction)",
    desc: "Prompt alignment (100 at 0% user corrections; 0 at 40%+).",
  },
  {
    id: "cost",
    label: "Token volume & models",
    short: "Tokens",
    view: "cost",
    color: "var(--color-theme-cost)",
    desc: "Lean token volume per task and low model error rate (outward = leaner & cleaner).",
  },
];

export const RADAR_W = 420;
export const RADAR_H = 308;
export const RADAR_PILLAR_LABELS = PILLARS.map((p) => p.short);

export function radarSpokeGeometry(idx: number, labelLength: number) {
  const angle = -Math.PI / 2 + (2 * Math.PI * idx) / PILLARS.length;
  const cx = RADAR_W / 2;
  const cy = RADAR_H / 2;
  const labelRadius = 96 + 22;
  const lx = cx + labelRadius * Math.cos(angle);
  const ly = cy + labelRadius * Math.sin(angle);
  const cos = Math.cos(angle);
  const halfW = labelLength * 3.6;
  const minX = Math.abs(cos) < 0.2 ? lx - halfW : cos > 0 ? lx : lx - halfW * 2;
  const maxX = Math.abs(cos) < 0.2 ? lx + halfW : cos > 0 ? lx + halfW * 2 : lx;
  return { minX, maxX, swatchX: minX, y: ly };
}

const PORTFOLIO_MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Crosshair:</strong> plots active projects (5+ tasks)
      with <strong>better performance up and right</strong>. Dashed lines mark
      the portfolio medians; dot shade and size scale with task volume.
    </li>
    <li>
      <strong>Top-right quadrant:</strong> exemplar projects to replicate;{" "}
      <strong>bottom-left</strong> flags projects needing intervention.
    </li>
    <li>
      <strong>Inspect a project:</strong> click any dot to load its 6-pillar
      profile in the radar panel below.
    </li>
  </ul>
);

const RADAR_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>6 spokes = 6 merged themes:</strong> 0 at center (weakest) to 100
      on the outer edge (cleanest in scope).
    </li>
    <li>
      <strong>Vertex dots vs. median:</strong> green = above median, grey = at
      median (±3), red = below median; missing signals stay open.
    </li>
  </ul>
);

const PORTFOLIO_MAP_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      Aggregates clean interactive work within the selected UTC date range and
      scope filters (minimum 5 tasks per project).
    </li>
    <li>
      Radar spokes map raw rates onto a 0–100 outward-is-better health scale;
      exact raw rates appear in the 6-pillar scorecard beside the radar.
    </li>
  </ul>
);

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));

type ProjectProfile = {
  bucket: string;
  tasks: number;
  tokensPerTask: number;
  toolFail: number;
  correctionRate: number | null;
  cacheCliff: number;
  trendState: TrendState;
  scores: Record<PillarId, number | null>;
  rawText: Record<PillarId, string>;
};

function resolveCorrectionRate(row: Row): number | null {
  const den = maybe(row["assistant_correction_den"]);
  if (den !== null && den < 10) return null;
  return (
    maybe(row["assistant_correction_rate"]) ?? maybe(row["correction_rate"])
  );
}

const nullScore = (
  val: number | null,
  fn: (n: number) => number,
): number | null => (val !== null ? clamp(fn(val), 0, 100) : null);

const nullPct = (val: number | null, suffix: string, fallback: string) =>
  val !== null ? `${fmtPct(val)} ${suffix}` : fallback;

function toProjectProfile(
  row: Row,
  trendMap: Map<string, TrendState>,
): ProjectProfile {
  const bucket = String(row["project_bucket"] ?? "");
  const tasks = num(row["tasks"]);
  const tokensPerTask = num(row["tokens_per_task"]);
  const toolFailVal = maybe(row["tool_failure_rate"]);
  const verifyRate = maybe(row["verify_rate"]);
  const verifyIssue = num(row["verify_issue_rate"]);
  const ignoredInstr = maybe(row["ignored_instruction_rate"]);
  const correctionRate = resolveCorrectionRate(row);
  const cacheCliffVal = maybe(row["cache_cliff_rate"]);
  const erroredRate = num(row["errored_task_rate"]);
  const verifyScore =
    verifyRate !== null ? clamp(verifyRate - verifyIssue * 2.5, 0, 100) : null;
  return {
    bucket,
    tasks,
    tokensPerTask,
    toolFail: toolFailVal ?? 0,
    correctionRate,
    cacheCliff: cacheCliffVal ?? 0,
    trendState: trendMap.get(bucket) ?? "insufficient_history",
    scores: {
      verification: verifyScore,
      instruction: nullScore(ignoredInstr, (v) => 100 - v * 4),
      tools: nullScore(toolFailVal, (v) => 100 - v * 18),
      context: nullScore(cacheCliffVal, (v) => 100 - v * 3.5),
      friction: nullScore(correctionRate, (v) => 100 - v * 2.5),
      cost:
        tasks > 0
          ? clamp(
              100 - (tokensPerTask / 12_000_000) * 85 - erroredRate * 8,
              0,
              100,
            )
          : null,
    },
    rawText: {
      verification:
        verifyRate !== null
          ? `${fmtPct(verifyRate, 0)} verified`
          : verifyIssue > 0
            ? `No code edits (${fmtPct(verifyIssue)} issues)`
            : "No code edits",
      instruction: nullPct(ignoredInstr, "ignored", "No labels"),
      tools: nullPct(toolFailVal, "fail", "No data"),
      context: nullPct(cacheCliffVal, "cliffs", "No data"),
      friction: nullPct(correctionRate, "corr.", "No labels"),
      cost: tasks > 0 ? `${fmtTokens(tokensPerTask)}/task` : "No data",
    },
  };
}

function buildRadarSpokes(
  selected: ProjectProfile,
  profiles: readonly ProjectProfile[],
): RadarSpoke[] {
  return PILLARS.map((pillar) => {
    const peerScores = profiles
      .map((p) => p.scores[pillar.id])
      .filter((s): s is number => s !== null);
    const baselineScore = peerScores.length > 0 ? medianOf(peerScores) : null;
    const score = selected.scores[pillar.id];
    return {
      id: pillar.id,
      label: pillar.label,
      shortLabel: pillar.short,
      score,
      baselineScore,
      rawText: selected.rawText[pillar.id],
      missingLabel: score === null ? selected.rawText[pillar.id] : undefined,
      color: pillar.color,
      desc: pillar.desc,
    };
  });
}

function buildLensPoints(
  profiles: readonly ProjectProfile[],
  lens: CrosshairLens,
): QuadrantPoint[] {
  const pts: QuadrantPoint[] = [];
  for (const p of profiles) {
    if (lens === "execution") {
      if (p.correctionRate === null) continue;
      pts.push({
        id: p.bucket,
        label: p.bucket,
        x: p.toolFail,
        y: p.correctionRate,
        tasks: p.tasks,
        lowHistory: p.trendState === "insufficient_history",
      });
    } else {
      pts.push({
        id: p.bucket,
        label: p.bucket,
        x: p.cacheCliff,
        y: p.tokensPerTask,
        tasks: p.tasks,
        lowHistory: p.trendState === "insufficient_history",
      });
    }
  }
  return pts;
}

function renderProjectPillarLink(
  spoke: RadarSpoke,
  bucket: string | undefined,
) {
  const pillar = PILLARS.find((item) => item.id === spoke.id);
  if (!pillar) return <span>{spoke.label}</span>;
  return (
    <span className="theme-label-inline">
      <ThemeIconBadge theme={pillar.view} />
      <ViewLink
        view={pillar.view}
        filterPatch={bucket ? { project_bucket: bucket } : undefined}
        query={pillarDrilldownQuery(pillar.id)}
      >
        {pillar.label}
      </ViewLink>
    </span>
  );
}

const PORTFOLIO_LENS_BASE = {
  execution: {
    aria: "Portfolio vs themes (tool failure rate vs assistant corrections)",
    xLabel: "Tool failure rate (cleaner right →)",
    yLabel: "Assistant corrections (cleaner up ↑)",
    quadrants: {
      topRight: "Exemplars",
      topLeft: "Tool drag",
      bottomRight: "Alignment friction",
      bottomLeft: "Needs intervention",
    },
  },
  context: {
    aria: "Portfolio vs themes (cache cliffs vs tokens per task)",
    xLabel: "Cache cliff rate (cleaner right →)",
    yLabel: "Tokens per task (leaner up ↑)",
    quadrants: {
      topRight: "Lean & cached",
      topLeft: "Cache churn",
      bottomRight: "Heavy context",
      bottomLeft: "Needs intervention",
    },
  },
} as const;

function buildPortfolioLensSpec(
  lens: CrosshairLens,
  maxPctX: number,
  maxPctY: number,
) {
  const b = PORTFOLIO_LENS_BASE[lens];
  return {
    aria: b.aria,
    quadrants: b.quadrants,
    xAxis: {
      label: b.xLabel,
      max: maxPctX,
      lowerRight: true,
      format: (v: number) => fmtPct(v),
      readoutFormat: (v: number) =>
        `${fmtPct(v)} ${lens === "execution" ? "tool fail" : "cache cliffs"}`,
    },
    yAxis:
      lens === "execution"
        ? {
            label: b.yLabel,
            max: maxPctY,
            higherUp: false,
            format: (v: number) => fmtPct(v),
            readoutFormat: (v: number) => `${fmtPct(v)} corrections`,
          }
        : {
            label: b.yLabel,
            higherUp: false,
            format: (v: number) => fmtTokens(v),
            readoutFormat: (v: number) => `${fmtTokens(v)}/task`,
          },
  };
}

function PortfolioLensToggle({
  lens,
  onChange,
}: {
  lens: CrosshairLens;
  onChange: (next: CrosshairLens) => void;
}) {
  return (
    <div className="aa-segmented" role="group" aria-label="Crosshair lens">
      <button
        type="button"
        className={lens === "execution" ? "aa-seg-btn active" : "aa-seg-btn"}
        aria-pressed={lens === "execution"}
        onClick={() => onChange("execution")}
      >
        Execution vs. Friction
      </button>
      <button
        type="button"
        className={lens === "context" ? "aa-seg-btn active" : "aa-seg-btn"}
        aria-pressed={lens === "context"}
        onClick={() => onChange("context")}
      >
        Context vs. Token volume
      </button>
    </div>
  );
}

function PortfolioOmittedNote({
  omittedNames,
  lens,
}: {
  omittedNames: string[];
  lens: CrosshairLens;
}) {
  if (omittedNames.length <= 0 || lens !== "execution") return undefined;
  return (
    <span className="pm-omitted-note">
      <HoverTip
        align="left"
        tip={`Omitted (< 10 labelled follow-up prompts): ${omittedNames.join(", ")}`}
      >
        <span>
          {omittedNames.length} project{omittedNames.length === 1 ? "" : "s"}{" "}
          omitted
        </span>
      </HoverTip>{" "}
      (&lt; 10 labelled follow-up prompts to score assistant corrections)
    </span>
  );
}

const portfolioRadarSpokes = (
  anchor: ProjectProfile | undefined,
  profiles: readonly ProjectProfile[],
  isAllMode: boolean,
): RadarSpoke[] =>
  !anchor
    ? []
    : isAllMode
      ? toAllProjectsMedianSpokes(buildRadarSpokes(anchor, profiles))
      : buildRadarSpokes(anchor, profiles);

export function OverviewPortfolioMapSection({
  profileRows,
  trendRows,
  scopedBucket = "",
  scopeLabel = "All categories",
}: {
  profileRows: Row[];
  trendRows: Row[];
  scopedBucket?: string;
  scopeLabel?: string;
}) {
  const { filters, viewHref, navigate } = useView();
  const [lens, setLens] = useState<CrosshairLens>("execution");
  const trendMap = new Map(
    trendRows.map((r) => [
      String(r["project_bucket"] ?? ""),
      toTrendState(r["trend_state"]),
    ]),
  );
  const profiles = profileRows
    .map((r) => toProjectProfile(r, trendMap))
    .filter((p) => p.bucket !== "");
  const [selectedKey, setSelectedKey] = useState<string>(() => scopedBucket);
  useEffect(() => {
    setSelectedKey(scopedBucket);
  }, [scopedBucket]);
  const sel = resolveRadarProjectSelection({
    items: profiles,
    getId: (p) => p.bucket,
    selectedId: selectedKey,
    globalProjectFilter: scopedBucket || undefined,
  });
  const anchorProfile = sel.anchor;
  const points = buildLensPoints(profiles, lens);
  const maxPctX = Math.min(
    100,
    niceCeiling(Math.max(1, ...points.map((p) => p.x)), 4),
  );
  const maxPctY = Math.min(
    100,
    niceCeiling(Math.max(1, ...points.map((p) => p.y)), 5),
  );
  const spec = buildPortfolioLensSpec(lens, maxPctX, maxPctY);
  const omittedNames = profiles
    .filter((p) => p.correctionRate === null)
    .map((p) => p.bucket);
  const omittedNote = PortfolioOmittedNote({ omittedNames, lens });
  const radarSpokes = portfolioRadarSpokes(
    anchorProfile,
    profiles,
    sel.isAllMode,
  );
  const stageTitle = sel.isAllMode
    ? "All projects median · 0–100 (pick a project to compare)"
    : "Selected project vs portfolio median · 0–100";

  return (
    <>
      <Section zone="map" dataQ="Q1 Q2" hideContributors>
        <Panel
          title="Portfolio vs themes"
          source="project_profiles"
          signals={["overview.theme_trends"]}
          span={12}
          zone="map"
          dataQ="Q1 Q2"
          hideContributors
          chartGuide={PORTFOLIO_MAP_GUIDE}
          infoExtra={PORTFOLIO_MAP_DATA_NOTE}
          headerAction={<PortfolioLensToggle lens={lens} onChange={setLens} />}
        >
          {anchorProfile ? (
            <QuadrantScatter
              points={points}
              selectedId={sel.selected?.bucket}
              onSelect={setSelectedKey}
              ariaLabel={spec.aria}
              subtitle="Where projects in the active filter land across merged themes"
              xAxis={spec.xAxis}
              yAxis={spec.yAxis}
              quadrants={spec.quadrants}
              footer={omittedNote}
            />
          ) : (
            <p className="empty">
              No projects with at least 5 tasks in the selected scope.
            </p>
          )}
        </Panel>
      </Section>

      {anchorProfile && (
        <Section zone="map" dataQ="Q1 Q2" hideContributors>
          <Panel
            title="Project vs median"
            source="project_profiles"
            signals={["overview.theme_trends"]}
            span={12}
            zone="map"
            dataQ="Q1 Q2"
            hideContributors
            chartGuide={RADAR_GUIDE}
            infoExtra={PORTFOLIO_MAP_DATA_NOTE}
            headerAction={
              <RadarProjectSelect
                projects={profiles.map((p) => ({
                  id: p.bucket,
                  label: p.bucket,
                  count: p.tasks,
                  unit: "tasks",
                }))}
                selectedId={sel.selectedId}
                globalProjectFilter={scopedBucket || undefined}
                onSelectLocal={setSelectedKey}
                onClearGlobalProject={() => {
                  const next = { ...filters, project_bucket: undefined };
                  navigate(viewHref("overview", next), next);
                }}
              />
            }
          >
            <ComparisonRadar
              spokes={radarSpokes}
              subjectLabel={sel.subjectLabel}
              baselineLabel={`Scope median (${scopeLabel})`}
              stageTitle={stageTitle}
              renderLabel={(spoke) =>
                renderProjectPillarLink(spoke, sel.selected?.bucket)
              }
            />
          </Panel>
        </Section>
      )}
    </>
  );
}
