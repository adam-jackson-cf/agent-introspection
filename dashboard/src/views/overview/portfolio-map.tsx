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
  Section,
  ThemeIconBadge,
  ViewLink,
} from "../../components";
import { fmtCount, fmtPct, fmtTokens, maybe, num } from "../../format";
import { COMPACT_TREND_LABELS, TREND_STATE_COLOR } from "./model";
import "./styles.css";

type CrosshairLens = "execution" | "context";

type PillarId =
  | "verification"
  | "instruction"
  | "tools"
  | "context"
  | "friction"
  | "cost";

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

const PORTFOLIO_MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Crosshair:</strong> plots active projects (5+ tasks)
      with <strong>better performance up and right</strong>. Dashed lines mark
      the portfolio medians; bubble size scales with task volume.
    </li>
    <li>
      <strong>Top-right quadrant:</strong> highlights exemplar projects to
      replicate; <strong>bottom-left</strong> flags projects needing
      intervention.
    </li>
    <li>
      <strong>Switch lenses:</strong> toggle between{" "}
      <strong>Execution vs. Friction</strong> and{" "}
      <strong>Context vs. Token volume</strong> to inspect reliability vs.
      efficiency.
    </li>
    <li>
      <strong>Inspect a project:</strong> click any bubble to load its 6-pillar
      profile in the radar panel below.
    </li>
  </ul>
);

const RADAR_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>6 spokes = 6 merged themes:</strong> each spoke runs from{" "}
      <strong>0</strong> at the center (weakest) to <strong>100</strong> on the
      outer edge (cleanest in portfolio).
    </li>
    <li>
      <strong>Shaded grey shape &amp; coloured dots:</strong> the neutral grey
      polygon outlines the selected project&apos;s overall shape; each spoke dot
      is colour-coded against the median — <strong>green</strong> above median,{" "}
      <strong>grey</strong> at median (±3), and <strong>red</strong> below
      median.
    </li>
    <li>
      <strong>Dashed baseline polygon:</strong> automatically tracks the{" "}
      <strong>median of the projects in your active top-right filter</strong>{" "}
      (category, harness, and date range).
    </li>
    <li>
      <strong>Inspect project:</strong> click any bubble in Portfolio vs themes
      above or choose a project in <strong>Inspect project</strong> to compare
      it against that filtered median.
    </li>
  </ul>
);

const PORTFOLIO_MAP_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      Project profiles aggregate clean interactive work within the selected UTC
      date range and scope filters (minimum 5 tasks per project).
    </li>
    <li>
      Radar axes map raw rates onto a calibrated 0–100 outward-is-better health
      scale; exact raw rates appear in the 6-pillar scorecard next to the radar.
    </li>
  </ul>
);

const clamp = (v: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, v));

const medianOf = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

type ProjectProfile = {
  bucket: string;
  tasks: number;
  totalTokens: number;
  tokensPerTask: number;
  toolFail: number;
  verifyRate: number | null;
  verifyIssue: number;
  ignoredInstr: number | null;
  correctionRate: number | null;
  cacheCliff: number;
  erroredRate: number;
  trendState: TrendState;
  scores: Record<PillarId, number | null>;
  rawText: Record<PillarId, string>;
};

function scoreVerification(
  verifyRate: number | null,
  verifyIssue: number,
): number {
  if (verifyRate !== null) {
    return clamp(verifyRate - verifyIssue * 2.5, 0, 100);
  }
  return clamp(100 - verifyIssue * 5, 0, 100);
}

function resolveProfileCorrectionRate(row: Row): number | null {
  const den = maybe(row["assistant_correction_den"]);
  if (den !== null && den < 10) return null;
  return (
    maybe(row["assistant_correction_rate"]) ?? maybe(row["correction_rate"])
  );
}

function toProjectProfile(
  row: Row,
  trendMap: Map<string, TrendState>,
): ProjectProfile {
  const bucket = String(row["project_bucket"] ?? "");
  const tasks = num(row["tasks"]);
  const totalTokens = num(row["total_tokens"]);
  const tokensPerTask = num(row["tokens_per_task"]);
  const toolFail = num(row["tool_failure_rate"]);
  const verifyRate = maybe(row["verify_rate"]);
  const verifyIssue = num(row["verify_issue_rate"]);
  const ignoredInstr = maybe(row["ignored_instruction_rate"]);
  const correctionRate = resolveProfileCorrectionRate(row);
  const cacheCliff = num(row["cache_cliff_rate"]);
  const erroredRate = num(row["errored_task_rate"]);
  const scores: Record<PillarId, number | null> = {
    verification: scoreVerification(verifyRate, verifyIssue),
    instruction:
      ignoredInstr !== null ? clamp(100 - ignoredInstr * 4, 0, 100) : null,
    tools: clamp(100 - toolFail * 18, 0, 100),
    context: clamp(100 - cacheCliff * 3.5, 0, 100),
    friction:
      correctionRate !== null
        ? clamp(100 - correctionRate * 2.5, 0, 100)
        : null,
    cost: clamp(
      100 - (tokensPerTask / 12_000_000) * 85 - erroredRate * 8,
      0,
      100,
    ),
  };
  const rawText: Record<PillarId, string> = {
    verification:
      verifyRate !== null
        ? `${fmtPct(verifyRate, 0)} verified`
        : `${fmtPct(verifyIssue)} issues`,
    instruction:
      ignoredInstr !== null ? `${fmtPct(ignoredInstr)} ignored` : "No labels",
    tools: `${fmtPct(toolFail)} fail`,
    context: `${fmtPct(cacheCliff)} cliffs`,
    friction:
      correctionRate !== null ? `${fmtPct(correctionRate)} corr.` : "No labels",
    cost: `${fmtTokens(tokensPerTask)}/task`,
  };
  return {
    bucket,
    tasks,
    totalTokens,
    tokensPerTask,
    toolFail,
    verifyRate,
    verifyIssue,
    ignoredInstr,
    correctionRate,
    cacheCliff,
    erroredRate,
    trendState: trendMap.get(bucket) ?? "insufficient_history",
    scores,
    rawText,
  };
}

function buildMedianScores(
  profiles: readonly ProjectProfile[],
): Record<PillarId, number> {
  const result = {} as Record<PillarId, number>;
  for (const pillar of PILLARS) {
    const vals = profiles
      .map((p) => p.scores[pillar.id])
      .filter((v): v is number => v !== null);
    result[pillar.id] = vals.length > 0 ? medianOf(vals) : 50;
  }
  return result;
}

const SCATTER_W = 960;
const SCATTER_H = 338;
const S_PAD_L = 58;
const S_PAD_R = 28;
const S_PAD_T = 20;
const S_PAD_B = 44;
const S_PLOT_W = SCATTER_W - S_PAD_L - S_PAD_R;
const S_PLOT_H = SCATTER_H - S_PAD_T - S_PAD_B;
const S_INSET_X = 36;
const S_INSET_Y = 28;
const S_INNER_W = S_PLOT_W - S_INSET_X * 2;
const S_INNER_H = S_PLOT_H - S_INSET_Y * 2;

type LabelBox = { x0: number; y0: number; x1: number; y1: number };
type LabelAnchor = "start" | "middle" | "end";
type LabelPlacement = {
  x: number;
  y: number;
  anchor: LabelAnchor;
  box: LabelBox;
  leader: boolean;
};

function boxOverlapArea(a: LabelBox, b: LabelBox): number {
  const ox = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const oy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  return ox * oy;
}

function makeLabelBox(
  x: number,
  y: number,
  anchor: LabelAnchor,
  w: number,
): LabelBox {
  const x0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
  return { x0: x0 - 4, y0: y - 12, x1: x0 + w + 4, y1: y + 5 };
}

type ScatterCluster = {
  key: string;
  cx: number;
  cy: number;
  r: number;
  points: ScatterPoint[];
  label: string;
  hasSelected: boolean;
};

function buildLabelCandidates(
  pt: { cx: number; cy: number; r: number },
  w: number,
): LabelPlacement[] {
  const g = pt.r + 7;
  const d = pt.r * 0.8 + 6;
  const raw: Array<[number, number, LabelAnchor, boolean]> = [
    [pt.cx + g, pt.cy + 3.5, "start", false],
    [pt.cx - g, pt.cy + 3.5, "end", false],
    [pt.cx, pt.cy - pt.r - 8, "middle", false],
    [pt.cx, pt.cy + pt.r + 15, "middle", false],
    [pt.cx + d, pt.cy - d - 3, "start", false],
    [pt.cx - d, pt.cy - d - 3, "end", false],
    [pt.cx + d, pt.cy + d + 12, "start", false],
    [pt.cx - d, pt.cy + d + 12, "end", false],
    [pt.cx - g - 18, pt.cy - 14, "end", true],
    [pt.cx - g - 18, pt.cy + 18, "end", true],
    [pt.cx + g + 18, pt.cy - 14, "start", true],
    [pt.cx + g + 18, pt.cy + 18, "start", true],
    [pt.cx - g - 36, pt.cy - 28, "end", true],
    [pt.cx - g - 36, pt.cy + 32, "end", true],
    [pt.cx + g + 36, pt.cy - 28, "start", true],
    [pt.cx + g + 36, pt.cy + 32, "start", true],
    [pt.cx - g - 56, pt.cy + 3.5, "end", true],
    [pt.cx + g + 56, pt.cy + 3.5, "start", true],
    [pt.cx, pt.cy - pt.r - 24, "middle", true],
    [pt.cx, pt.cy + pt.r + 30, "middle", true],
    [pt.cx - g - 28, pt.cy + 46, "end", true],
    [pt.cx - g - 28, pt.cy - 40, "end", true],
  ];
  return raw.map(([x, y, anchor, leader]) => ({
    x,
    y,
    anchor,
    box: makeLabelBox(x, y, anchor, w),
    leader,
  }));
}

type CrosshairAxes = { medXPx: number; medYPx: number };

function crosshairPenalty(b: LabelBox, axes: CrosshairAxes): number {
  let pen = 0;
  if (b.y0 < axes.medYPx + 4 && b.y1 > axes.medYPx - 4) pen += 400;
  if (b.x0 < axes.medXPx + 3 && b.x1 > axes.medXPx - 3) pen += 200;
  return pen;
}

function leaderBox(
  pt: { cx: number; cy: number },
  cand: LabelPlacement,
): LabelBox {
  const mx = (pt.cx + cand.x) / 2;
  const my = (pt.cy + cand.y - 3) / 2;
  return { x0: mx - 4, y0: my - 4, x1: mx + 4, y1: my + 4 };
}

function isOutOfPlot(b: LabelBox): boolean {
  const plotRight = S_PAD_L + S_PLOT_W;
  const plotBot = S_PAD_T + S_PLOT_H;
  return (
    b.x0 < S_PAD_L + 4 ||
    b.x1 > plotRight - 4 ||
    b.y0 < S_PAD_T + 18 ||
    b.y1 > plotBot - 18
  );
}

function hasAnyCollision(
  b: LabelBox,
  boxes: readonly LabelBox[],
  skipIdx = -1,
): boolean {
  for (const [i, box] of boxes.entries()) {
    if (i === skipIdx) continue;
    if (boxOverlapArea(b, box) > 0) return true;
  }
  return false;
}

function scoreLabelCandidate(opts: {
  pt: { cx: number; cy: number; r: number };
  cand: LabelPlacement;
  ptIdx: number;
  dotBoxes: readonly LabelBox[];
  placed: readonly LabelBox[];
  axes: CrosshairAxes;
  prefIdx: number;
}): number {
  const { pt, cand, ptIdx, dotBoxes, placed, axes, prefIdx } = opts;
  const b = cand.box;
  if (
    isOutOfPlot(b) ||
    hasAnyCollision(b, placed) ||
    hasAnyCollision(b, dotBoxes, ptIdx)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  let score = prefIdx * 8 + (cand.leader ? 50 : 0) + crosshairPenalty(b, axes);
  if (cand.leader && hasAnyCollision(leaderBox(pt, cand), dotBoxes, ptIdx)) {
    score += 300;
  }
  return score;
}

function pickBestPlacement(
  cluster: ScatterCluster,
  idx: number,
  dotBoxes: readonly LabelBox[],
  placed: readonly LabelBox[],
  axes: CrosshairAxes,
): LabelPlacement | null {
  const estW = Math.max(40, cluster.label.length * 6.9 + 8);
  const candidates = buildLabelCandidates(cluster, estW);
  let best: LabelPlacement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const [c, cand] of candidates.entries()) {
    const sc = scoreLabelCandidate({
      pt: cluster,
      cand,
      ptIdx: idx,
      dotBoxes,
      placed,
      axes,
      prefIdx: c,
    });
    if (sc < bestScore) {
      bestScore = sc;
      best = cand;
    }
  }
  return best;
}

function clusterScatterPoints(
  points: readonly ScatterPoint[],
  selectedBucket: string,
): ScatterCluster[] {
  const sorted = points.toSorted((a, b) => b.r - a.r);
  const groups: ScatterPoint[][] = [];
  for (const pt of sorted) {
    const host = groups.find((g) => {
      const lead = g[0]!;
      return Math.hypot(pt.cx - lead.cx, pt.cy - lead.cy) < pt.r + lead.r - 1;
    });
    if (host) host.push(pt);
    else groups.push([pt]);
  }
  return groups.map((pts) => {
    const cx = pts.reduce((s, p) => s + p.cx, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.cy, 0) / pts.length;
    const baseR = Math.max(...pts.map((p) => p.r));
    const active =
      pts.find((p) => p.profile.bucket === selectedBucket) ?? pts[0]!;
    const label =
      pts.length > 1
        ? `${active.profile.bucket} +${pts.length - 1}`
        : active.profile.bucket;
    return {
      key: pts.map((p) => p.profile.bucket).join("|"),
      cx,
      cy,
      r: pts.length > 1 ? Math.max(baseR, 9) : baseR,
      points: pts,
      label,
      hasSelected: pts.some((p) => p.profile.bucket === selectedBucket),
    };
  });
}

function placeScatterLabels(
  clusters: readonly ScatterCluster[],
  axes: CrosshairAxes,
): Map<string, LabelPlacement> {
  const plotRight = S_PAD_L + S_PLOT_W;
  const plotBot = S_PAD_T + S_PLOT_H;
  const placed: LabelBox[] = [
    { x0: S_PAD_L + 4, y0: S_PAD_T + 2, x1: S_PAD_L + 125, y1: S_PAD_T + 21 },
    {
      x0: plotRight - 125,
      y0: S_PAD_T + 2,
      x1: plotRight - 4,
      y1: S_PAD_T + 21,
    },
    { x0: S_PAD_L + 4, y0: plotBot - 21, x1: S_PAD_L + 155, y1: plotBot - 2 },
    {
      x0: plotRight - 155,
      y0: plotBot - 21,
      x1: plotRight - 4,
      y1: plotBot - 2,
    },
  ];
  const dotBoxes = clusters.map((c) => ({
    x0: c.cx - c.r - 3,
    y0: c.cy - c.r - 3,
    x1: c.cx + c.r + 3,
    y1: c.cy + c.r + 3,
  }));
  const order = clusters
    .map((cluster, idx) => ({ cluster, idx }))
    .toSorted((a, b) => {
      if (a.cluster.hasSelected !== b.cluster.hasSelected) {
        return a.cluster.hasSelected ? -1 : 1;
      }
      return b.cluster.r - a.cluster.r;
    });
  const result = new Map<string, LabelPlacement>();
  for (const { cluster, idx } of order) {
    const best = pickBestPlacement(cluster, idx, dotBoxes, placed, axes);
    if (best) {
      placed.push(best.box);
      result.set(cluster.key, best);
    }
  }
  return result;
}

type ScatterPoint = {
  profile: ProjectProfile;
  xVal: number;
  yVal: number;
  cx: number;
  cy: number;
  r: number;
  color: string;
  hollow: boolean;
};

type LensConfig = {
  xLabel: string;
  yLabel: string;
  quadTR: string;
  quadTL: string;
  quadBR: string;
  quadBL: string;
  fmtX: (v: number) => string;
  fmtY: (v: number) => string;
  xCeiling: number;
  yCeiling: number;
  xMaxCap?: number;
  yMaxCap?: number;
  extract: (p: ProjectProfile) => { x: number; y: number } | null;
};

const LENS_CONFIG: Record<CrosshairLens, LensConfig> = {
  execution: {
    xLabel: "Tool failure rate (cleaner right →)",
    yLabel: "Assistant corrections (cleaner up ↑)",
    quadTR: "Exemplars",
    quadTL: "Tool drag",
    quadBR: "Alignment friction",
    quadBL: "Needs intervention",
    fmtX: (v) => fmtPct(v, 1),
    fmtY: (v) => fmtPct(v, 0),
    xCeiling: 4,
    yCeiling: 15,
    xMaxCap: 100,
    yMaxCap: 100,
    extract: (p) =>
      p.correctionRate !== null ? { x: p.toolFail, y: p.correctionRate } : null,
  },
  context: {
    xLabel: "Cache cliff rate (cleaner right →)",
    yLabel: "Tokens / task (leaner up ↑)",
    quadTR: "Lean & cached",
    quadTL: "Cache drag",
    quadBR: "Heavy & cached",
    quadBL: "Cost & context sink",
    fmtX: (v) => fmtPct(v, 0),
    fmtY: (v) => fmtTokens(v),
    xCeiling: 15,
    yCeiling: 2_000_000,
    xMaxCap: 100,
    extract: (p) => ({ x: p.cacheCliff, y: p.tokensPerTask }),
  },
};

function dotColorForState(state: TrendState): string {
  if (state === "worsening_emerging")
    return TREND_STATE_COLOR.worsening_emerging;
  if (state === "episodic_spike") return TREND_STATE_COLOR.episodic_spike;
  if (state === "improving_partial" || state === "improving_resolved")
    return TREND_STATE_COLOR.improving_partial;
  if (state === "persistent_flat") return "var(--color-text-2)";
  return "var(--color-rule-strong)";
}

function niceCeiling(maxVal: number, floor: number, maxCap?: number): number {
  const padded = Math.max(floor, maxVal * 1.15);
  let ceiling: number;
  if (padded >= 1_000_000) {
    ceiling = Math.ceil(padded / 1_000_000) * 1_000_000;
  } else if (padded >= 20) {
    ceiling = Math.ceil(padded / 5) * 5;
  } else {
    ceiling = Math.ceil(padded);
  }
  return maxCap !== undefined ? Math.min(maxCap, ceiling) : ceiling;
}

function buildScatterLayout(
  profiles: readonly ProjectProfile[],
  lens: CrosshairLens,
) {
  const cfg = LENS_CONFIG[lens];
  const valid = profiles
    .map((profile) => {
      const coords = cfg.extract(profile);
      return coords ? { profile, xVal: coords.x, yVal: coords.y } : null;
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);
  const maxX = niceCeiling(
    Math.max(0, ...valid.map((v) => v.xVal)),
    cfg.xCeiling,
    cfg.xMaxCap,
  );
  const maxY = niceCeiling(
    Math.max(0, ...valid.map((v) => v.yVal)),
    cfg.yCeiling,
    cfg.yMaxCap,
  );
  const medX = medianOf(valid.map((v) => v.xVal));
  const medY = medianOf(valid.map((v) => v.yVal));
  const maxTasks = Math.max(1, ...valid.map((v) => v.profile.tasks));
  const minTasks =
    valid.length > 0 ? Math.min(...valid.map((v) => v.profile.tasks)) : 0;
  const xToPx = (v: number) =>
    S_PAD_L + S_INSET_X + (1 - clamp(v / maxX, 0, 1)) * S_INNER_W;
  const yToPx = (v: number) =>
    S_PAD_T + S_INSET_Y + clamp(v / maxY, 0, 1) * S_INNER_H;
  const points: ScatterPoint[] = valid.map((v) => ({
    profile: v.profile,
    xVal: v.xVal,
    yVal: v.yVal,
    cx: xToPx(v.xVal),
    cy: yToPx(v.yVal),
    r: 5.5 + Math.sqrt(v.profile.tasks / maxTasks) * 9.5,
    color: dotColorForState(v.profile.trendState),
    hollow: v.profile.trendState === "insufficient_history",
  }));
  const omittedNames = profiles
    .filter((p) => cfg.extract(p) === null)
    .map((p) => p.bucket);
  return {
    cfg,
    points,
    omittedNames,
    totalProfiles: profiles.length,
    minTasks,
    maxTasks,
    maxX,
    maxY,
    medX,
    medY,
    xMinPx: xToPx(maxX),
    xZeroPx: xToPx(0),
    yZeroPx: yToPx(0),
    yMaxPx: yToPx(maxY),
    medXPx: xToPx(medX),
    medYPx: yToPx(medY),
  };
}

function wedgePath(
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
): string {
  const x0 = cx + Math.cos(a0) * r;
  const y0 = cy + Math.sin(a0) * r;
  const x1 = cx + Math.cos(a1) * r;
  const y1 = cy + Math.sin(a1) * r;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${cx.toFixed(1)} ${cy.toFixed(1)} L ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} Z`;
}

function nextClusterBucket(
  cluster: ScatterCluster,
  currentBucket: string,
): string {
  const idx = cluster.points.findIndex(
    (p) => p.profile.bucket === currentBucket,
  );
  if (idx < 0) return cluster.points[0]!.profile.bucket;
  return cluster.points[(idx + 1) % cluster.points.length]!.profile.bucket;
}

function ScatterClusterMark({
  cluster,
  isHovered,
  isActive,
}: {
  cluster: ScatterCluster;
  isHovered: boolean;
  isActive: boolean;
}) {
  const r = isHovered ? cluster.r + 1.5 : cluster.r;
  if (cluster.points.length === 1) {
    const pt = cluster.points[0]!;
    return (
      <circle
        cx={cluster.cx}
        cy={cluster.cy}
        r={r}
        {...(pt.hollow
          ? {
              fill: "var(--color-surface)",
              fillOpacity: 0.96,
              stroke: pt.color,
            }
          : {
              fill: pt.color,
              fillOpacity: isActive ? 0.96 : 0.84,
              stroke: "var(--color-surface)",
            })}
        strokeWidth={2}
      />
    );
  }
  const n = cluster.points.length;
  const step = (2 * Math.PI) / n;
  const startOffset = n === 2 ? Math.PI / 2 : -Math.PI / 2;
  return (
    <>
      {cluster.points.map((pt, idx) => {
        const a0 = startOffset + idx * step;
        const a1 = a0 + step;
        return (
          <path
            key={pt.profile.bucket}
            d={wedgePath(cluster.cx, cluster.cy, r, a0, a1)}
            fill={pt.hollow ? "var(--color-paper)" : pt.color}
            fillOpacity={pt.hollow ? 0.98 : isActive ? 0.96 : 0.86}
            stroke={pt.hollow ? pt.color : "var(--color-surface)"}
            strokeWidth={1.6}
          />
        );
      })}
      <circle
        cx={cluster.cx}
        cy={cluster.cy}
        r={r}
        fill="none"
        stroke="var(--color-surface)"
        strokeWidth={1.25}
      />
    </>
  );
}

function ScatterHoverPill({
  cluster,
  selectedBucket,
}: {
  cluster: ScatterCluster;
  selectedBucket: string;
}) {
  const lines = cluster.points.map((pt) => {
    const mark =
      cluster.points.length > 1 && pt.profile.bucket === selectedBucket
        ? "▸ "
        : "";
    return `${mark}${pt.profile.bucket} (${fmtCount(pt.profile.tasks)} tasks)`;
  });
  if (cluster.points.length > 1) lines.push("Click dot to cycle projects");
  const maxLen = Math.max(...lines.map((l) => l.length));
  const w = Math.max(96, maxLen * 6.8 + 18);
  const lineH = 16;
  const h = lines.length * lineH + 8;
  const plotRight = S_PAD_L + S_PLOT_W;
  const x = clamp(cluster.cx - w / 2, S_PAD_L + 4, plotRight - w - 4);
  const aboveY = cluster.cy - cluster.r - h - 7;
  const y = aboveY >= S_PAD_T + 4 ? aboveY : cluster.cy + cluster.r + 9;
  return (
    <g className="pm-hover-pill" aria-hidden="true">
      <rect x={x} y={y} width={w} height={h} rx={3} />
      {lines.map((line, i) => {
        const isHint = cluster.points.length > 1 && i === lines.length - 1;
        return (
          <text
            key={line}
            x={x + 9}
            y={y + 15 + i * lineH}
            textAnchor="start"
            className={isHint ? "pm-hover-pill-hint" : undefined}
          >
            {line}
          </text>
        );
      })}
    </g>
  );
}

function ScatterFooter({
  omittedNames,
  totalProfiles,
  hasSplitDots,
  hasHiddenLabels,
  onSwitchContext,
}: {
  omittedNames: readonly string[];
  totalProfiles: number;
  hasSplitDots: boolean;
  hasHiddenLabels: boolean;
  onSwitchContext: () => void;
}) {
  const omitted = omittedNames.length;
  if (omitted <= 0 && !hasSplitDots && !hasHiddenLabels) return null;
  const rightNote = hasSplitDots
    ? "Split dots = overlapping projects (click to cycle)"
    : "Hover any dot to inspect all names";
  return (
    <div className="pm-scatter-foot">
      {omitted > 0 && (
        <span className="aa-drag-sub">
          <HoverTip
            align="left"
            underline
            tip={`Projects with fewer than 10 labelled follow-up prompts in this range (excluded to match Failure trends' minimum sample floor): ${omittedNames.join(", ")}.`}
          >
            <span tabIndex={0}>
              {fmtCount(omitted)} project{omitted === 1 ? "" : "s"} omitted
            </span>
          </HoverTip>{" "}
          (&lt; 10 labelled follow-up prompts to score assistant corrections) ·{" "}
          <button
            type="button"
            className="pm-inline-switch"
            onClick={onSwitchContext}
          >
            View all {fmtCount(totalProfiles)} in Context vs. Token volume
          </button>
        </span>
      )}
      {(hasSplitDots || hasHiddenLabels) && (
        <span className="aa-drag-sub">{rightNote}</span>
      )}
    </div>
  );
}

function CrosshairScatter({
  profiles,
  lens,
  selectedBucket,
  onSelect,
  onSwitchContext,
}: {
  profiles: readonly ProjectProfile[];
  lens: CrosshairLens;
  selectedBucket: string;
  onSelect: (bucket: string) => void;
  onSwitchContext: () => void;
}) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const layout = buildScatterLayout(profiles, lens);
  const {
    cfg,
    points,
    medXPx,
    medYPx,
    xMinPx,
    xZeroPx,
    yZeroPx,
    yMaxPx,
    minTasks,
    maxTasks,
    maxX,
    maxY,
    medX,
    medY,
    omittedNames,
    totalProfiles,
  } = layout;
  const clusters = clusterScatterPoints(points, selectedBucket);
  const placements = placeScatterLabels(clusters, { medXPx, medYPx });
  const hoveredCluster = clusters.find((c) => c.key === hoveredKey);
  const activePt =
    hoveredCluster?.points.find((p) => p.profile.bucket === selectedBucket) ??
    hoveredCluster?.points[0] ??
    points.find((p) => p.profile.bucket === selectedBucket);
  const hasSplitDots = clusters.some((c) => c.points.length > 1);
  const hasHiddenLabels = placements.size < clusters.length;
  const plotRight = S_PAD_L + S_PLOT_W;
  const plotBot = S_PAD_T + S_PLOT_H;

  return (
    <div className="pm-scatter-wrap">
      <div className="pm-top-bar">
        <div className="aa-dot-legend">
          <span>
            <i style={{ background: TREND_STATE_COLOR.worsening_emerging }} />
            Worsening
          </span>
          <span>
            <i style={{ background: "var(--color-text-2)" }} />
            Stable
          </span>
          <span>
            <i style={{ background: TREND_STATE_COLOR.improving_partial }} />
            Improving
          </span>
          <span>
            <i className="pm-legend-hollow" />
            Low history
          </span>
          <HoverTip
            align="left"
            tip={`Bubble area scales with task volume (${fmtCount(minTasks)}–${fmtCount(maxTasks)} tasks in scope).`}
          >
            <span tabIndex={0}>
              <i className="pm-legend-size-dot" />
              Size = task vol.
            </span>
          </HoverTip>
        </div>
        <div className="pm-readout" aria-live="polite">
          {activePt ? (
            <>
              <strong>{activePt.profile.bucket}</strong> ·{" "}
              {fmtCount(activePt.profile.tasks)} tasks ·{" "}
              {lens === "execution"
                ? `${fmtPct(activePt.xVal)} tool fail · ${fmtPct(activePt.yVal)} corrections`
                : `${fmtPct(activePt.xVal)} cache cliffs · ${fmtTokens(activePt.yVal)}/task`}
            </>
          ) : (
            <span className="aa-drag-sub">
              Click any project bubble to inspect its 6-pillar radar below
            </span>
          )}
        </div>
      </div>
      <div className="pm-svg-frame">
        <div className="pm-radar-stage-head">
          <span>
            Where projects in the active filter land across merged themes
          </span>
          <span>Top-right = exemplars · Bottom-left = drag</span>
        </div>
        <svg
          className="pm-scatter-svg"
          viewBox={`0 0 ${SCATTER_W} ${SCATTER_H}`}
          role="img"
          aria-label={`4-quadrant project crosshair (${lens})`}
        >
          <rect
            x={S_PAD_L}
            y={S_PAD_T}
            width={S_PLOT_W}
            height={S_PLOT_H}
            fill="var(--color-surface)"
            stroke="var(--color-rule)"
          />
          <rect
            x={medXPx}
            y={S_PAD_T}
            width={Math.max(0, plotRight - medXPx)}
            height={Math.max(0, medYPx - S_PAD_T)}
            className="pm-quad-good"
          />
          <rect
            x={S_PAD_L}
            y={medYPx}
            width={Math.max(0, medXPx - S_PAD_L)}
            height={Math.max(0, plotBot - medYPx)}
            className="pm-quad-watch"
          />
          <line
            x1={medXPx}
            x2={medXPx}
            y1={S_PAD_T}
            y2={plotBot}
            className="pm-crosshair"
          />
          <line
            x1={S_PAD_L}
            x2={plotRight}
            y1={medYPx}
            y2={medYPx}
            className="pm-crosshair"
          />
          <text
            x={plotRight - 8}
            y={S_PAD_T + 15}
            textAnchor="end"
            className="pm-quad-label pm-quad-label-good"
          >
            {cfg.quadTR}
          </text>
          <text
            x={S_PAD_L + 8}
            y={S_PAD_T + 15}
            textAnchor="start"
            className="pm-quad-label"
          >
            {cfg.quadTL}
          </text>
          <text
            x={plotRight - 8}
            y={plotBot - 8}
            textAnchor="end"
            className="pm-quad-label"
          >
            {cfg.quadBR}
          </text>
          <text
            x={S_PAD_L + 8}
            y={plotBot - 8}
            textAnchor="start"
            className="pm-quad-label pm-quad-label-watch"
          >
            {cfg.quadBL}
          </text>
          <text
            x={xMinPx}
            y={plotBot + 15}
            textAnchor="middle"
            className="pm-axis-tick"
          >
            {cfg.fmtX(maxX)}
          </text>
          <text
            x={medXPx}
            y={plotBot + 15}
            textAnchor="middle"
            className="pm-axis-tick pm-axis-med"
          >
            Med {cfg.fmtX(medX)}
          </text>
          <text
            x={xZeroPx}
            y={plotBot + 15}
            textAnchor="middle"
            className="pm-axis-tick"
          >
            0%
          </text>
          <text
            x={S_PAD_L + S_PLOT_W / 2}
            y={SCATTER_H - 6}
            textAnchor="middle"
            className="pm-axis-title"
          >
            {cfg.xLabel}
          </text>
          <text
            x={S_PAD_L - 8}
            y={yZeroPx + 3.5}
            textAnchor="end"
            className="pm-axis-tick"
          >
            {lens === "execution" ? "0%" : "0"}
          </text>
          <text
            x={S_PAD_L - 8}
            y={medYPx + 3.5}
            textAnchor="end"
            className="pm-axis-tick pm-axis-med"
          >
            {cfg.fmtY(medY)}
          </text>
          <text
            x={S_PAD_L - 8}
            y={yMaxPx + 3.5}
            textAnchor="end"
            className="pm-axis-tick"
          >
            {cfg.fmtY(maxY)}
          </text>
          <text
            x={14}
            y={S_PAD_T + S_PLOT_H / 2}
            textAnchor="middle"
            transform={`rotate(-90 14 ${S_PAD_T + S_PLOT_H / 2})`}
            className="pm-axis-title"
          >
            {cfg.yLabel}
          </text>
          {clusters.map((cluster) => {
            const isHovered = cluster.key === hoveredKey;
            const isActive = cluster.hasSelected || isHovered;
            const place = placements.get(cluster.key);
            return (
              <g
                key={cluster.key}
                className="pm-dot-group"
                onClick={() =>
                  onSelect(nextClusterBucket(cluster, selectedBucket))
                }
                onMouseEnter={() => setHoveredKey(cluster.key)}
                onMouseLeave={() => setHoveredKey(null)}
              >
                {place?.leader && (
                  <line
                    x1={cluster.cx}
                    y1={cluster.cy}
                    x2={place.x}
                    y2={place.y - 3}
                    className="pm-dot-leader"
                  />
                )}
                {cluster.hasSelected && (
                  <circle
                    cx={cluster.cx}
                    cy={cluster.cy}
                    r={cluster.r + 4}
                    fill="none"
                    stroke="var(--color-text)"
                    strokeWidth={1.75}
                    strokeDasharray="3 2"
                  />
                )}
                <ScatterClusterMark
                  cluster={cluster}
                  isHovered={isHovered}
                  isActive={isActive}
                />
                {place && (
                  <text
                    x={place.x}
                    y={place.y}
                    textAnchor={place.anchor}
                    className={
                      isActive ? "pm-dot-label is-active" : "pm-dot-label"
                    }
                  >
                    {cluster.label}
                  </text>
                )}
              </g>
            );
          })}
          {hoveredCluster && (
            <ScatterHoverPill
              cluster={hoveredCluster}
              selectedBucket={selectedBucket}
            />
          )}
        </svg>
      </div>
      <ScatterFooter
        omittedNames={omittedNames}
        totalProfiles={totalProfiles}
        hasSplitDots={hasSplitDots}
        hasHiddenLabels={hasHiddenLabels}
        onSwitchContext={onSwitchContext}
      />
    </div>
  );
}

export const RADAR_W = 560;
export const RADAR_H = 308;
const R_CX = 280;
const R_CY = 156;
const R_MAX = 96;

function radarVertex(idx: number, pct: number): [number, number] {
  const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / PILLARS.length;
  const dist = (clamp(pct, 0, 100) / 100) * R_MAX;
  return [R_CX + Math.cos(angle) * dist, R_CY + Math.sin(angle) * dist];
}

function radarPolygonPoints(values: readonly number[]): string {
  return values
    .map((v, idx) => {
      const [x, y] = radarVertex(idx, v);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function radarLabelPos(idx: number): {
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
} {
  const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / PILLARS.length;
  const x = R_CX + Math.cos(angle) * (R_MAX + 20);
  const y = R_CY + Math.sin(angle) * (R_MAX + 18) + 4;
  if (Math.abs(Math.cos(angle)) < 0.15) return { x, y, anchor: "middle" };
  return { x, y, anchor: Math.cos(angle) > 0 ? "start" : "end" };
}

export function radarSpokeGeometry(idx: number, labelLength: number) {
  const pos = radarLabelPos(idx);
  const estWidth = labelLength * 6.8;
  if (pos.anchor === "start") {
    return {
      ...pos,
      swatchX: pos.x,
      textX: pos.x + 12,
      minX: pos.x,
      maxX: pos.x + 12 + estWidth,
    };
  }
  if (pos.anchor === "end") {
    const swatchX = pos.x - 8;
    const textX = pos.x - 12;
    return {
      ...pos,
      swatchX,
      textX,
      minX: textX - estWidth,
      maxX: pos.x,
    };
  }
  const swatchX = pos.x - estWidth / 2 - 12;
  return {
    ...pos,
    swatchX,
    textX: pos.x,
    minX: swatchX,
    maxX: pos.x + estWidth / 2,
  };
}

export const RADAR_PILLAR_LABELS = PILLARS.map((p) => p.label);

function RadarSpokeLabel({
  pillar,
  idx,
  hot,
  onHover,
}: {
  pillar: PillarDef;
  idx: number;
  hot: boolean;
  onHover: (id: PillarId | null) => void;
}) {
  const [vx, vy] = radarVertex(idx, 100);
  const geom = radarSpokeGeometry(idx, pillar.label.length);
  return (
    <g
      onMouseEnter={() => onHover(pillar.id)}
      onMouseLeave={() => onHover(null)}
    >
      <line
        x1={R_CX}
        y1={R_CY}
        x2={vx}
        y2={vy}
        className={hot ? "pm-radar-spoke is-hot" : "pm-radar-spoke"}
      />
      <rect
        x={geom.swatchX}
        y={geom.y - 8}
        width={8}
        height={8}
        rx={1}
        fill={pillar.color}
      />
      <text
        x={geom.textX}
        y={geom.y}
        textAnchor={geom.anchor}
        className={hot ? "pm-radar-axis is-hot" : "pm-radar-axis"}
      >
        {pillar.label}
      </text>
    </g>
  );
}

function describePillarScore(score: number | null, baseScore: number | null) {
  if (score === null) {
    return {
      tone: "flat" as const,
      diffText: "—",
      scoreText: "—",
      title: "Not enough labelled observations",
    };
  }
  const scoreText = String(Math.round(score));
  if (baseScore === null) {
    return {
      tone: "flat" as const,
      diffText: "—",
      scoreText,
      title: `Score ${scoreText}/100`,
    };
  }
  const diff = Math.round(score - baseScore);
  const tone: "up" | "flat" | "down" =
    Math.abs(diff) < 4 ? "flat" : diff > 0 ? "up" : "down";
  const diffText = diff > 0 ? `+${diff}` : `${diff}`;
  return {
    tone,
    diffText,
    scoreText,
    title: `Score ${scoreText}/100 (baseline ${Math.round(baseScore)})`,
  };
}

function RadarPillarRow({
  pillar,
  selected,
  score,
  baseScore,
  hot,
  onHover,
}: {
  pillar: PillarDef;
  selected: ProjectProfile;
  score: number | null;
  baseScore: number | null;
  hot: boolean;
  onHover: (id: PillarId | null) => void;
}) {
  const { tone, diffText, scoreText, title } = describePillarScore(
    score,
    baseScore,
  );
  return (
    <div
      className={hot ? "pm-pillar-row is-hot" : "pm-pillar-row"}
      role="listitem"
      onMouseEnter={() => onHover(pillar.id)}
      onMouseLeave={() => onHover(null)}
    >
      <HoverTip align="left" tip={pillar.desc}>
        <span className="theme-label-inline">
          <ThemeIconBadge theme={pillar.view} />
          <ViewLink
            view={pillar.view}
            filterPatch={{ project_bucket: selected.bucket }}
          >
            {pillar.label}
          </ViewLink>
        </span>
      </HoverTip>
      <span className="pm-pillar-metric">{selected.rawText[pillar.id]}</span>
      <div className="pm-pillar-bar-cell">
        <HoverTip align="left" tip={title}>
          <div className="pm-pillar-track" tabIndex={0}>
            {score !== null && (
              <span
                className="pm-pillar-fill"
                style={{
                  width: `${clamp(score, 2, 100)}%`,
                  background: pillar.color,
                }}
              />
            )}
            {baseScore !== null && (
              <i
                className="pm-pillar-med-mark"
                style={{ left: `${clamp(baseScore, 0, 100)}%` }}
              />
            )}
          </div>
        </HoverTip>
        <span className="pm-pillar-score-num">{scoreText}</span>
      </div>
      <span className={`pm-pillar-delta pm-delta-${tone}`}>{diffText}</span>
    </div>
  );
}

function RadarProjectPicker({
  profiles,
  selected,
  onSelectProject,
}: {
  profiles: readonly ProjectProfile[];
  selected: ProjectProfile;
  onSelectProject: (bucket: string) => void;
}) {
  if (profiles.length <= 1) return null;
  return (
    <div className="pm-radar-header-pickers">
      <label className="pm-picker-inline">
        <span>Inspect project</span>
        <select
          aria-label="Inspect project against filtered median"
          value={selected.bucket}
          onChange={(e) => onSelectProject(e.target.value)}
        >
          {profiles.map((p) => (
            <option key={p.bucket} value={p.bucket}>
              {p.bucket} ({fmtCount(p.tasks)} tasks)
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

const RADAR_TONE_COLOR: Record<"up" | "flat" | "down", string> = {
  up: "var(--color-trend-improving-partial)",
  flat: "var(--color-muted)",
  down: "var(--color-trend-worsening-emerging)",
};

function ProjectRadarBody({
  selected,
  medianScores,
  scopeLabel,
}: {
  selected: ProjectProfile;
  medianScores: Record<PillarId, number>;
  scopeLabel: string;
}) {
  const [hotPillar, setHotPillar] = useState<PillarId | null>(null);
  const primaryValues = PILLARS.map(
    (p) => selected.scores[p.id] ?? medianScores[p.id],
  );
  const medianValues = PILLARS.map((p) => medianScores[p.id]);
  const rings = [25, 50, 75, 100];

  return (
    <div className="pm-radar-wrap">
      <div className="pm-top-bar">
        <div className="pm-radar-legend">
          <span>
            <i className="pm-swatch-primary" />
            <strong>{selected.bucket}</strong>
            <small className="aa-drag-sub">
              ({COMPACT_TREND_LABELS[selected.trendState]})
            </small>
          </span>
          <span>
            <i className="pm-swatch-median" />
            Scope median ({scopeLabel})
          </span>
        </div>
        <div className="pm-radar-legend pm-radar-dot-legend">
          <span>
            <i
              className="pm-legend-dot"
              style={{ background: RADAR_TONE_COLOR.up }}
            />
            Above median
          </span>
          <span>
            <i
              className="pm-legend-dot"
              style={{ background: RADAR_TONE_COLOR.flat }}
            />
            At median
          </span>
          <span>
            <i
              className="pm-legend-dot"
              style={{ background: RADAR_TONE_COLOR.down }}
            />
            Below median
          </span>
        </div>
      </div>
      <div className="pm-radar-stack">
        <div className="pm-radar-stage">
          <div className="pm-radar-stage-head">
            <span>Selected project vs portfolio selection median</span>
            <span>Outer edge = 100 (cleanest) · Center = 0</span>
          </div>
          <svg
            className="pm-radar-svg"
            viewBox={`0 0 ${RADAR_W} ${RADAR_H}`}
            role="img"
            aria-label={`6-pillar quality radar for ${selected.bucket}`}
          >
            {rings.map((ring) => (
              <polygon
                key={ring}
                points={radarPolygonPoints(PILLARS.map(() => ring))}
                className={
                  ring === 100
                    ? "pm-radar-ring pm-radar-ring-outer"
                    : "pm-radar-ring"
                }
              />
            ))}
            {PILLARS.map((pillar, idx) => (
              <RadarSpokeLabel
                key={pillar.id}
                pillar={pillar}
                idx={idx}
                hot={hotPillar === pillar.id}
                onHover={setHotPillar}
              />
            ))}
            {rings.map((ring) => {
              const [, ry] = radarVertex(0, ring);
              return (
                <text
                  key={`tick-${ring}`}
                  x={R_CX + 5}
                  y={ry + 3}
                  className="pm-radar-ring-tick"
                >
                  {ring}
                </text>
              );
            })}
            <polygon
              points={radarPolygonPoints(medianValues)}
              className="pm-poly-median"
            />
            <polygon
              points={radarPolygonPoints(primaryValues)}
              className="pm-poly-primary"
            />
            {PILLARS.map((pillar, idx) => {
              const score = selected.scores[pillar.id];
              if (score === null) return null;
              const [vx, vy] = radarVertex(idx, score);
              const isHot = hotPillar === pillar.id;
              const { tone, diffText, scoreText } = describePillarScore(
                score,
                medianScores[pillar.id],
              );
              return (
                <circle
                  key={`v-${pillar.id}`}
                  cx={vx}
                  cy={vy}
                  r={isHot ? 6.5 : 5}
                  className={`pm-radar-dot pm-radar-dot-${tone}`}
                  fill={RADAR_TONE_COLOR[tone]}
                  stroke="var(--color-surface)"
                  strokeWidth={1.75}
                  onMouseEnter={() => setHotPillar(pillar.id)}
                  onMouseLeave={() => setHotPillar(null)}
                >
                  <title>{`${pillar.label}: ${scoreText}/100 (${diffText} vs median)`}</title>
                </circle>
              );
            })}
          </svg>
        </div>
        <div className="pm-pillar-table" role="list">
          <div className="pm-pillar-head-row">
            <span>Pillar (spoke)</span>
            <span>Metric</span>
            <span>
              <HoverTip
                align="left"
                underline
                tip="Calibrated 0–100 score for each spoke (100 = cleanest in scope, 0 = weakest). The vertical black bar marks the active filter's median score."
              >
                <span className="pm-score-head-label" tabIndex={0}>
                  Score (
                  <i className="pm-head-med-mark" aria-hidden="true" /> =
                  median)
                </span>
              </HoverTip>
            </span>
            <span className="num">vs. median</span>
          </div>
          {PILLARS.map((pillar) => (
            <RadarPillarRow
              key={pillar.id}
              pillar={pillar}
              selected={selected}
              score={selected.scores[pillar.id]}
              baseScore={medianScores[pillar.id]}
              hot={hotPillar === pillar.id}
              onHover={setHotPillar}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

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
  const [selectedKey, setSelectedKey] = useState<string>(scopedBucket);
  useEffect(() => {
    if (scopedBucket) setSelectedKey(scopedBucket);
  }, [scopedBucket]);
  const selected =
    profiles.find((p) => p.bucket === selectedKey) ??
    (scopedBucket
      ? profiles.find((p) => p.bucket === scopedBucket)
      : undefined) ??
    profiles[0];
  const medianScores = buildMedianScores(profiles);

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
          headerAction={
            <div
              className="aa-segmented"
              role="group"
              aria-label="Crosshair lens"
            >
              <button
                type="button"
                className={
                  lens === "execution" ? "aa-seg-btn active" : "aa-seg-btn"
                }
                aria-pressed={lens === "execution"}
                onClick={() => setLens("execution")}
              >
                Execution vs. Friction
              </button>
              <button
                type="button"
                className={
                  lens === "context" ? "aa-seg-btn active" : "aa-seg-btn"
                }
                aria-pressed={lens === "context"}
                onClick={() => setLens("context")}
              >
                Context vs. Token volume
              </button>
            </div>
          }
        >
          {selected ? (
            <CrosshairScatter
              profiles={profiles}
              lens={lens}
              selectedBucket={selected.bucket}
              onSelect={setSelectedKey}
              onSwitchContext={() => setLens("context")}
            />
          ) : (
            <p className="empty">
              No projects with at least 5 tasks in the selected scope.
            </p>
          )}
        </Panel>
      </Section>

      {selected && (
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
              <RadarProjectPicker
                profiles={profiles}
                selected={selected}
                onSelectProject={setSelectedKey}
              />
            }
          >
            <ProjectRadarBody
              selected={selected}
              medianScores={medianScores}
              scopeLabel={scopeLabel}
            />
          </Panel>
        </Section>
      )}
    </>
  );
}
