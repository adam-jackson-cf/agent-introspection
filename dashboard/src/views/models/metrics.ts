import {
  toTrendState,
  type Filters,
  type Harness,
  type Registry,
  type Row,
  type TrendState,
} from "../../contracts";
import { displayHarnessLabel } from "../../components";
import {
  effortLabel,
  fmtCount,
  fmtPct,
  fmtPp,
  fmtTokens,
  HARNESS_COLOR,
  maybe,
  num,
  orDash,
  sentenceCase,
} from "../../format";

export type ModelsTab = "daily" | "cohorts" | "provider" | "orchestration";
export type SortDir = "asc" | "desc";

export const MODELS_TABS: readonly ModelsTab[] = [
  "daily",
  "cohorts",
  "provider",
  "orchestration",
];

export const MODEL_COLORS = {
  rootError: "var(--color-cat-6)",
  delegatedError: "var(--color-cat-4)",
  structuralClean: "var(--color-cat-1)",
  tokens: "var(--color-cat-2)",
  volume: "var(--color-text-2)",
  directTasks: "var(--color-text-2)",
  delegatedTasks: "var(--color-theme-models)",
  reasoning: "var(--color-cat-5)",
  ttft: "var(--color-cat-2)",
  throughput: "var(--color-cat-1)",
  callError: "var(--color-cat-6)",
  retries: "var(--color-cat-4)",
  delegation: "var(--color-theme-models)",
  probePass: "var(--color-primary)",
  other: "var(--color-other)",
} as const;

export const SLICE_PALETTE = [
  "var(--color-theme-models)",
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-3)",
  "var(--color-cat-6)",
  "var(--color-text-2)",
] as const;

export const EFFORT_COLOR: Record<string, string> = {
  low: "var(--color-seq-effort-1)",
  medium: "var(--color-seq-effort-2)",
  high: "var(--color-seq-effort-3)",
  xhigh: "var(--color-seq-effort-4)",
  mixed: "var(--color-effort-mixed)",
  unset: "var(--color-other)",
};

export const COMPACT_STATE_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

export const TREND_STATE_DESCRIPTIONS: Record<TrendState, string> = {
  improving_resolved: "verified drop toward zero",
  improving_partial: "meaningful drop vs. prior baseline",
  persistent_flat: "no statistically significant shift",
  worsening_emerging: "sustained rise above prior baseline",
  episodic_spike: "short-term spike above prior baseline",
  insufficient_history: "too few tasks or active days to classify",
};

const DAY_MS = 86_400_000;

export function resolveModelsTrendState(raw: unknown): TrendState {
  return toTrendState(raw);
}

export function fmtShortIsoDay(iso: string): string {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function fmtSignedPp(diff: number): string {
  const rounded = Math.abs(diff) < 0.05 ? 0 : diff;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${fmtPp(rounded)}`;
}

export function fmtFinePct(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  if (rate > 0 && rate < 0.1) return fmtPct(rate, 2);
  return fmtPct(rate, 1);
}

export function fmtPriorWithDelta(
  current: number | null,
  prior: number | null,
): string {
  if (prior === null) return "—";
  if (current === null) return fmtFinePct(prior);
  const diff = current - prior;
  return `${fmtFinePct(prior)} (${fmtSignedPp(diff)})`;
}

export function fmtRateAxisTick(value: number | null): string {
  if (value === null) return "";
  const digits = (value > 0 && value < 5) || !Number.isInteger(value) ? 1 : 0;
  return fmtPct(value, digits);
}

export function fmtExactCount(value: number): string {
  return Math.round(value).toLocaleString("en");
}

export function fmtThroughput(
  value: number | null,
  enoughFlag: number,
): string {
  if (enoughFlag !== 1 || value === null || !Number.isFinite(value)) return "";
  return `${Math.round(value)} tok/s`;
}

export function fmtThroughputBare(
  value: number | null,
  enoughFlag: number,
): string {
  if (enoughFlag !== 1 || value === null || !Number.isFinite(value)) return "—";
  return String(Math.round(value));
}

export function fmtErrorClass(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) return "Unknown error";
  const lower = value.toLowerCase();
  if (lower === "error") return "Provider error";
  if (lower === "rate_limit") return "Rate limit";
  if (lower === "stream_disconnect") return "Stream disconnect";
  if (lower === "timeout") return "Timeout";
  return sentenceCase(lower);
}

export function fmtAttemptKind(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) return "Unknown attempt";
  const lower = value.toLowerCase();
  if (lower === "api_error") return "API error";
  if (lower === "auto_retry") return "Auto retry";
  if (lower === "auto_retry_failed") return "Auto retry failed";
  if (lower === "auto_retry_succeeded") return "Auto retry succeeded";
  if (lower === "sampling_retry") return "Sampling retry";
  return sentenceCase(lower);
}

export function fmtRetryModel(raw: unknown): {
  text: string;
  unattributed: boolean;
} {
  const value = String(raw ?? "").trim();
  if (!value) return { text: "Unattributed model", unattributed: true };
  return { text: value, unattributed: false };
}

export function errorRateDigits(rate: number | null): number {
  if (rate === null || rate === 0) return 1;
  if (rate > 0 && rate < 1) return 2;
  return 1;
}

export function niceRateCeiling(values: number[], floor = 5): number {
  const peak = Math.max(0, ...values.filter((v) => Number.isFinite(v)));
  const target = Math.max(floor, peak * 1.15);
  const steps = [2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
  return steps.find((step) => step >= target) ?? 100;
}

export function niceLinearCeiling(values: number[], floor: number): number {
  const peak = Math.max(0, ...values.filter((v) => Number.isFinite(v)));
  const target = Math.max(floor, peak * 1.12);
  const power = 10 ** Math.floor(Math.log10(target));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(
    (c) => c * power >= target,
  )!;
  return step * power;
}

export function isReasoningNotEmitted(
  registry: Pick<Registry, "support">,
  harness: Harness | "",
): boolean {
  if (!harness) return false;
  const entry = registry.support.find(
    (s) => s.signal === "effort.reasoning_tokens" && s.harness === harness,
  );
  if (entry) {
    return (
      entry.alignment === "not emitted" || entry.alignment === "not applicable"
    );
  }
  return harness === "antigravity-cli";
}

export function expectedDaysInRange(filters: Filters): number {
  const start = Date.parse(filters.start);
  const end = Date.parse(filters.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return filters.range ?? 14;
  }
  return Math.max(1, Math.round((end - start) / DAY_MS));
}

export function medianOf(values: number[]): number | null {
  const valid = values
    .filter((v) => Number.isFinite(v))
    .toSorted((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1
    ? valid[mid]!
    : (valid[mid - 1]! + valid[mid]!) / 2;
}

export function nextSort<K extends string>(
  current: { key: K; dir: SortDir },
  clicked: K,
  defaultDir: SortDir,
): { key: K; dir: SortDir } {
  if (current.key !== clicked) return { key: clicked, dir: defaultDir };
  return { key: clicked, dir: current.dir === "desc" ? "asc" : "desc" };
}

export function sortGlyph(active: boolean, dir: SortDir): string {
  if (!active) return "↕";
  return dir === "asc" ? "▲" : "▼";
}

export function ariaSortFor(
  active: boolean,
  dir: SortDir,
): "ascending" | "descending" | "none" {
  if (!active) return "none";
  return dir === "asc" ? "ascending" : "descending";
}

export function rankSearchMatch(
  query: string,
  primary: string,
  secondary: string,
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const p = primary.toLowerCase();
  if (p === q) return 4;
  if (p.startsWith(q)) return 3;
  if (p.includes(q)) return 2;
  if (secondary.toLowerCase().includes(q)) return 1;
  return -1;
}

export type HarnessPocket = {
  harness: Harness;
  label: string;
  rate: number;
  numerator: number;
  denominator: number;
};

export type HarnessPocketPair = {
  best: HarnessPocket | null;
  worst: HarnessPocket | null;
  qualifying: number;
};

function toHarnessPocket(
  row: Row,
  opts: {
    rateKey: string;
    numKey: string;
    denKey: string;
    minDen: number;
    excluded: Set<string>;
  },
): HarnessPocket | null {
  const rawHarness = String(row["harness"] ?? "");
  if (!rawHarness || opts.excluded.has(rawHarness)) return null;
  const den = num(row[opts.denKey]);
  const rate = maybe(row[opts.rateKey]);
  if (den < opts.minDen || rate === null) return null;
  const harness = rawHarness as Harness;
  return {
    harness,
    label: displayHarnessLabel(harness),
    rate,
    numerator: num(row[opts.numKey]),
    denominator: den,
  };
}

export function pickHarnessPockets(opts: {
  kpiRows: Row[];
  rateKey: string;
  numKey: string;
  denKey: string;
  minDen: number;
  higherIsBetter: boolean;
  excludeHarnesses?: readonly string[];
}): HarnessPocketPair {
  const excluded = new Set(opts.excludeHarnesses ?? []);
  const entries = opts.kpiRows
    .map((row) => toHarnessPocket(row, { ...opts, excluded }))
    .filter((entry): entry is HarnessPocket => entry !== null);
  if (entries.length === 0) {
    return { best: null, worst: null, qualifying: 0 };
  }
  const ordered = entries.toSorted((a, b) => {
    const diff = opts.higherIsBetter ? b.rate - a.rate : a.rate - b.rate;
    return Math.abs(diff) > 0.001 ? diff : b.denominator - a.denominator;
  });
  const best = ordered[0]!;
  const worst = ordered[ordered.length - 1]!;
  const distinct =
    ordered.length > 1 && Math.abs(best.rate - worst.rate) >= 0.05;
  return { best, worst: distinct ? worst : null, qualifying: ordered.length };
}

export type WorkloadGroup = "model" | "effort" | "harness";

export function workloadCompanionColumnLabel(groupBy: WorkloadGroup): string {
  return groupBy === "model" ? "Top harness" : "Top model";
}

export type WorkloadSlice = {
  key: string;
  label: string;
  color: string;
  tasks: number;
  taskSharePct: number;
  tokens: number;
  tokenSharePct: number;
  tokensPerTask: number | null;
  erroredTasks: number;
  topCompanion: string;
  cohortCount: number;
};

function groupMeta(
  row: Row,
  groupBy: WorkloadGroup,
): { key: string; label: string; companion: string } {
  const harness = String(row["harness"] ?? "") as Harness;
  const hLabel = harness ? displayHarnessLabel(harness) : "Unknown harness";
  const model = orDash(row["model"]);
  const rawEffort = String(row["effort"] ?? "").toLowerCase() || "unset";
  if (groupBy === "effort") {
    return { key: rawEffort, label: effortLabel(rawEffort), companion: model };
  }
  if (groupBy === "harness") {
    return { key: harness || "unknown", label: hLabel, companion: model };
  }
  return { key: model, label: model, companion: hLabel };
}

function sliceColor(
  key: string,
  index: number,
  groupBy: WorkloadGroup,
): string {
  if (key === "__other__") return MODEL_COLORS.other;
  if (groupBy === "effort") {
    return EFFORT_COLOR[key] ?? SLICE_PALETTE[index % SLICE_PALETTE.length]!;
  }
  if (groupBy === "harness") {
    return (
      HARNESS_COLOR[key as Harness] ??
      SLICE_PALETTE[index % SLICE_PALETTE.length]!
    );
  }
  return SLICE_PALETTE[index % SLICE_PALETTE.length]!;
}

function dominantCompanion(maps: Map<string, number>[]): string {
  const merged = new Map<string, number>();
  for (const map of maps) {
    for (const [comp, count] of map) {
      merged.set(comp, (merged.get(comp) ?? 0) + count);
    }
  }
  return [...merged.entries()].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? "—";
}

export function aggregateWorkloadMix(
  cohorts: Row[],
  groupBy: WorkloadGroup,
  maxSlices = 7,
): {
  slices: WorkloadSlice[];
  distinctCount: number;
  hasUnknownModel: boolean;
  totalTasks: number;
  totalTokens: number;
} {
  const buckets = new Map<
    string,
    {
      label: string;
      tasks: number;
      tokens: number;
      erroredTasks: number;
      cohortCount: number;
      companions: Map<string, number>;
    }
  >();
  let totalTasks = 0;
  let totalTokens = 0;

  for (const row of cohorts) {
    const tasks = num(row["tasks"]);
    if (tasks <= 0) continue;
    const tokens = num(row["total_tokens"]);
    const errored = num(row["errored_tasks"]);
    const { key, label, companion } = groupMeta(row, groupBy);
    totalTasks += tasks;
    totalTokens += tokens;
    const cur = buckets.get(key) ?? {
      label,
      tasks: 0,
      tokens: 0,
      erroredTasks: 0,
      cohortCount: 0,
      companions: new Map<string, number>(),
    };
    cur.tasks += tasks;
    cur.tokens += tokens;
    cur.erroredTasks += errored;
    cur.cohortCount += 1;
    cur.companions.set(companion, (cur.companions.get(companion) ?? 0) + tasks);
    buckets.set(key, cur);
  }

  const ranked = [...buckets.entries()]
    .map(([key, b]) => ({
      key,
      ...b,
      topCompanion: dominantCompanion([b.companions]),
    }))
    .toSorted((a, b) => b.tasks - a.tasks || b.tokens - a.tokens);

  const head = ranked.slice(0, maxSlices);
  const tail = ranked.slice(maxSlices);
  const combined =
    tail.length > 1
      ? [
          ...head,
          {
            key: "__other__",
            label: `Other (${fmtCount(tail.length)})`,
            tasks: tail.reduce((s, r) => s + r.tasks, 0),
            tokens: tail.reduce((s, r) => s + r.tokens, 0),
            erroredTasks: tail.reduce((s, r) => s + r.erroredTasks, 0),
            cohortCount: tail.reduce((s, r) => s + r.cohortCount, 0),
            topCompanion: dominantCompanion(tail.map((r) => r.companions)),
          },
        ]
      : ranked;

  const slices: WorkloadSlice[] = combined.map((entry, idx) => ({
    key: entry.key,
    label: entry.label,
    color: sliceColor(entry.key, idx, groupBy),
    tasks: entry.tasks,
    taskSharePct: totalTasks > 0 ? (entry.tasks / totalTasks) * 100 : 0,
    tokens: entry.tokens,
    tokenSharePct: totalTokens > 0 ? (entry.tokens / totalTokens) * 100 : 0,
    tokensPerTask: entry.tasks > 0 ? entry.tokens / entry.tasks : null,
    erroredTasks: entry.erroredTasks,
    topCompanion: entry.topCompanion,
    cohortCount: entry.cohortCount,
  }));

  const hasUnknownModel = [...buckets.keys()].some(
    (k) => k === "—" || k.toLowerCase() === "unknown",
  );
  return {
    slices,
    distinctCount: ranked.length,
    hasUnknownModel,
    totalTasks,
    totalTokens,
  };
}

export type ScatterInput = {
  id: string;
  label: string;
  x: number;
  y: number;
  r: number;
};

export type PlacedLabel = {
  id: string;
  label: string;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  needsLeader: boolean;
  leaderX: number;
  leaderY: number;
};

type Box = { x1: number; y1: number; x2: number; y2: number };

const boxesOverlap = (a: Box, b: Box, pad = 2): boolean =>
  a.x1 - pad < b.x2 &&
  a.x2 + pad > b.x1 &&
  a.y1 - pad < b.y2 &&
  a.y2 + pad > b.y1;

function labelBox(
  x: number,
  y: number,
  width: number,
  anchor: "start" | "middle" | "end",
): Box {
  const height = 15;
  const x1 =
    anchor === "start" ? x : anchor === "end" ? x - width : x - width / 2;
  return { x1, y1: y - height + 3, x2: x1 + width, y2: y + 3 };
}

type CandidateOffset = {
  dx: number;
  dy: number;
  anchor: "start" | "middle" | "end";
  leader: boolean;
};

function candidatePositions(r: number): CandidateOffset[] {
  const gap = r + 11;
  const base: CandidateOffset[] = [
    { dx: gap, dy: 4, anchor: "start", leader: false },
    { dx: -gap, dy: 4, anchor: "end", leader: false },
    { dx: 0, dy: -(r + 12), anchor: "middle", leader: false },
    { dx: 0, dy: r + 20, anchor: "middle", leader: false },
    { dx: gap, dy: -(r + 10), anchor: "start", leader: false },
    { dx: -gap, dy: -(r + 10), anchor: "end", leader: false },
    { dx: gap, dy: r + 18, anchor: "start", leader: false },
    { dx: -gap, dy: r + 18, anchor: "end", leader: false },
  ];
  const leaderRings: CandidateOffset[] = [];
  for (const dy of [0, -20, 22, -40, 42, -62, 64, -84, 86]) {
    for (const dx of [gap + 14, -(gap + 14), gap + 48, -(gap + 48)]) {
      leaderRings.push({
        dx,
        dy,
        anchor: dx >= 0 ? "start" : "end",
        leader: true,
      });
    }
    leaderRings.push({
      dx: 0,
      dy: dy >= 0 ? dy + r + 24 : dy - r - 14,
      anchor: "middle",
      leader: true,
    });
  }
  return [...base, ...leaderRings];
}

const boxInside = (box: Box, bounds: Box): boolean =>
  box.x1 >= bounds.x1 &&
  box.x2 <= bounds.x2 &&
  box.y1 >= bounds.y1 &&
  box.y2 <= bounds.y2;

function toPlacedLabel(
  pt: ScatterInput,
  lx: number,
  ly: number,
  anchor: "start" | "middle" | "end",
  leader: boolean,
): PlacedLabel {
  return {
    id: pt.id,
    label: pt.label,
    x: lx,
    y: ly,
    anchor,
    needsLeader: leader,
    leaderX: anchor === "end" ? lx + 3 : anchor === "start" ? lx - 3 : lx,
    leaderY: ly - 3,
  };
}

function scanFreeSlot(opts: {
  pt: ScatterInput;
  estWidth: number;
  bounds: Box;
  hardPlaced: readonly Box[];
  dotBoxes: readonly Box[];
  avoidDots: boolean;
}): { lx: number; ly: number; anchor: "start" | "end"; box: Box } | null {
  const { pt, estWidth, bounds, hardPlaced, dotBoxes, avoidDots } = opts;
  const anchor: "start" | "end" =
    pt.x > (bounds.x1 + bounds.x2) / 2 ? "end" : "start";
  let best: {
    lx: number;
    ly: number;
    anchor: "start" | "end";
    box: Box;
    dist: number;
  } | null = null;
  for (let ly = bounds.y1 + 14; ly <= bounds.y2 - 3; ly += 18) {
    for (let x1 = bounds.x1; x1 + estWidth <= bounds.x2; x1 += 36) {
      const lx = anchor === "end" ? x1 + estWidth : x1;
      const box = labelBox(lx, ly, estWidth, anchor);
      if (hardPlaced.some((ob) => boxesOverlap(box, ob, 3))) continue;
      if (avoidDots && dotBoxes.some((ob) => boxesOverlap(box, ob, 2))) {
        continue;
      }
      const dist = Math.hypot(lx - pt.x, ly - pt.y);
      if (!best || dist < best.dist) {
        best = { lx, ly, anchor, box, dist };
      }
    }
  }
  return best;
}

function evaluateCandidates(opts: {
  pt: ScatterInput;
  estWidth: number;
  bounds: Box;
  candidates: readonly CandidateOffset[];
  hardPlaced: readonly Box[];
  extraAvoid: readonly Box[];
}): { label: PlacedLabel; box: Box } | null {
  const { pt, estWidth, bounds, candidates, hardPlaced, extraAvoid } = opts;
  for (const c of candidates) {
    const lx = pt.x + c.dx;
    const ly = pt.y + c.dy;
    const box = labelBox(lx, ly, estWidth, c.anchor);
    if (!boxInside(box, bounds)) continue;
    if (hardPlaced.some((ob) => boxesOverlap(box, ob, 3))) continue;
    if (extraAvoid.some((ob) => boxesOverlap(box, ob, 2))) continue;
    return {
      label: toPlacedLabel(pt, lx, ly, c.anchor, c.leader),
      box,
    };
  }
  return null;
}

function tryPlaceLabel(opts: {
  pt: ScatterInput;
  bounds: Box;
  hardPlaced: Box[];
  dotBoxes: readonly Box[];
  softAvoid: readonly Box[];
}): PlacedLabel | null {
  const { pt, bounds, hardPlaced, dotBoxes, softAvoid } = opts;
  const estWidth = Math.max(48, pt.label.length * 7.2 + 10);
  const candidates = candidatePositions(pt.r);

  const pick =
    evaluateCandidates({
      pt,
      estWidth,
      bounds,
      candidates,
      hardPlaced,
      extraAvoid: [...dotBoxes, ...softAvoid],
    }) ??
    evaluateCandidates({
      pt,
      estWidth,
      bounds,
      candidates,
      hardPlaced,
      extraAvoid: dotBoxes,
    });
  if (pick) {
    hardPlaced.push(pick.box);
    return pick.label;
  }

  const slot =
    scanFreeSlot({
      pt,
      estWidth,
      bounds,
      hardPlaced,
      dotBoxes,
      avoidDots: true,
    }) ??
    scanFreeSlot({
      pt,
      estWidth,
      bounds,
      hardPlaced,
      dotBoxes,
      avoidDots: false,
    });
  if (!slot) return null;
  hardPlaced.push(slot.box);
  return toPlacedLabel(pt, slot.lx, slot.ly, slot.anchor, true);
}

export function layoutScatterLabels(
  points: readonly ScatterInput[],
  bounds: Box,
  obstacles: readonly Box[],
  softAvoid: readonly Box[] = [],
): PlacedLabel[] {
  const hardPlaced: Box[] = [...obstacles];
  const dotBoxes: Box[] = points.map((pt) => ({
    x1: pt.x - pt.r - 6,
    y1: pt.y - pt.r - 6,
    x2: pt.x + pt.r + 6,
    y2: pt.y + pt.r + 6,
  }));
  const results: PlacedLabel[] = [];
  for (const pt of points.toSorted((a, b) => b.r - a.r)) {
    const chosen = tryPlaceLabel({
      pt,
      bounds,
      hardPlaced,
      dotBoxes,
      softAvoid,
    });
    if (chosen) results.push(chosen);
  }
  return results;
}

export function fmtTokensShort(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return fmtTokens(value);
}
