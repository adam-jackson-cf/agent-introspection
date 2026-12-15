import {
  isHarness,
  toTrendState,
  type Filters,
  type Harness,
  type Row,
  type TrendState,
} from "../../contracts";
import { displayHarnessLabel, type ViewContextValue } from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtRatio,
  HARNESS_COLOR,
  maybe,
  num,
  orDash,
  plural,
} from "../../format";

export type ContextTab = "models" | "sessions" | "daily";

export const CONTEXT_TABS: readonly ContextTab[] = [
  "models",
  "sessions",
  "daily",
];

export const CTX_COLORS = {
  cliff: "var(--color-theme-context)",
  cacheHit: "var(--color-cat-1)",
  uncachedRate: "var(--color-cat-2)",
  inputTotal: "var(--color-other)",
  writes: "var(--color-cat-3)",
  freshUncached: "var(--color-cat-2)",
  explicitCompaction: "var(--color-cat-6)",
  inferredCompaction: "var(--color-cat-4)",
  other: "var(--color-other)",
} as const;

const MODEL_PALETTE = [
  "var(--color-cat-5)",
  "var(--color-cat-1)",
  "var(--color-cat-3)",
  "var(--color-cat-2)",
  "var(--color-cat-4)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
  "var(--color-cat-6)",
] as const;

export const COMPACT_STATE_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

const DAY_MS = 86_400_000;
const RATE_CEILING_STEPS = [10, 15, 20, 25, 30, 40, 50, 75, 100] as const;
const CACHE_WRITE_SIGNALS = ["usage.cache_creation"];

let rememberedContextTab: ContextTab = "models";

export function readInitialContextTab(override?: ContextTab): ContextTab {
  if (override) return override;
  if (typeof window === "undefined") return "models";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "daily" || raw === "models" || raw === "sessions") {
    rememberedContextTab = raw;
    return raw;
  }
  return rememberedContextTab;
}

export function syncContextTabUrl(tab: ContextTab): void {
  rememberedContextTab = tab;
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "models") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function formatScaledUnit(
  abs: number,
  divisor: number,
  unit: string,
  smallDigits: number,
): string {
  const scaled = abs / divisor;
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : smallDigits;
  return `${scaled.toFixed(digits)}${unit}`;
}

/** 3-significant-figure token formatter so billions/millions reconcile visually (e.g. 6.29B / 6.48B = 97.0%). */
export function fmtTokensPrecise(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1_000_000_000)
    return `${sign}${formatScaledUnit(abs, 1_000_000_000, "B", 2)}`;
  if (abs >= 1_000_000)
    return `${sign}${formatScaledUnit(abs, 1_000_000, "M", 2)}`;
  if (abs >= 10_000) return `${sign}${formatScaledUnit(abs, 1_000, "K", 1)}`;
  return fmtCount(value);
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

export function fmtRateAxisTick(value: number | null): string {
  return fmtPct(
    value,
    value !== null && ((value > 0 && value < 10) || !Number.isInteger(value))
      ? 1
      : 0,
  );
}

export function displayedDiffPp(current: number, prior: number): number {
  return Number(current.toFixed(1)) - Number(prior.toFixed(1));
}

export function fmtSignedPp(diff: number): string {
  const rounded = Number(diff.toFixed(1));
  if (Object.is(rounded, -0) || rounded === 0) return "0.0 pp";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toFixed(1)} pp`;
}

export function fmtPriorWithDelta(
  current: number | null,
  prior: number | null,
): string {
  if (prior === null) return "No prior baseline";
  if (current === null) return fmtPct(prior);
  const diff = displayedDiffPp(current, prior);
  return `${fmtPct(prior)} (${fmtSignedPp(diff)})`;
}

export function formatRatioText(trend: Row | undefined): string {
  return fmtRatio(maybe(trend?.["rate_ratio"]));
}

export function niceRateCeiling(
  values: number[],
  minCeiling = 10,
  padFactor = 1.08,
): number {
  const maxVal = Math.max(0, ...values.filter((v) => Number.isFinite(v)));
  const padded = maxVal > 0 ? maxVal * padFactor : 0;
  return (
    RATE_CEILING_STEPS.find((step) => step >= minCeiling && step >= padded) ??
    100
  );
}

export function medianOf(values: number[]): number | null {
  const finite = values
    .filter((v) => Number.isFinite(v))
    .toSorted((a, b) => a - b);
  if (finite.length === 0) return null;
  const mid = Math.floor(finite.length / 2);
  return finite.length % 2 === 1
    ? finite[mid]!
    : (finite[mid - 1]! + finite[mid]!) / 2;
}

export function expectedDaysInRange(
  filters: Pick<Filters, "start" | "end">,
): number {
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return 0;
  }
  const startDay = Math.floor(startMs / DAY_MS) * DAY_MS;
  const endDay = Math.floor(Math.max(startMs, endMs - 1) / DAY_MS) * DAY_MS;
  return Math.max(1, Math.round((endDay - startDay) / DAY_MS) + 1);
}

export function humanHarnessName(raw: unknown): string {
  const key = String(raw ?? "").trim();
  if (!key) return "—";
  return isHarness(key) ? displayHarnessLabel(key) : key;
}

export function harnessColorFor(raw: unknown): string {
  const key = String(raw ?? "").trim();
  return isHarness(key) ? HARNESS_COLOR[key] : CTX_COLORS.other;
}

export function resolveContextTrendState(trend: Row | undefined): TrendState {
  return toTrendState(trend?.["trend_state"]);
}

export function cacheHitShiftState(
  current: number | null,
  prior: number | null,
  inputTokens: number,
): TrendState {
  if (inputTokens <= 0 || current === null || prior === null) {
    return "insufficient_history";
  }
  const diff = displayedDiffPp(current, prior);
  if (diff >= 0.5) return "improving_partial";
  if (diff <= -0.5) return "worsening_emerging";
  return "persistent_flat";
}

export function isCacheWritesUnsupportedByRegistry(
  context: Pick<ViewContextValue, "registry" | "filters">,
): boolean {
  const harnesses =
    context.filters.harness === ""
      ? context.registry.harnesses
          .filter((entry) => entry.enabled === 1)
          .map((entry) => entry.harness)
      : [context.filters.harness];
  if (harnesses.length === 0) return false;
  return CACHE_WRITE_SIGNALS.some((sig) => {
    const entries = harnesses.map((harness) =>
      context.registry.support.find(
        (entry) => entry.signal === sig && entry.harness === harness,
      ),
    );
    return (
      entries.some((entry) => entry !== undefined) &&
      entries.every(
        (entry) =>
          entry?.alignment === "not applicable" ||
          entry?.alignment === "not emitted",
      )
    );
  });
}

export function isRowCacheWritesObserved(
  row: Row,
  registryUnsupported: boolean,
): boolean {
  const observedTasks = maybe(row["cache_write_observed_tasks"]);
  if (observedTasks !== null) return observedTasks > 0;
  return !registryUnsupported;
}

export type HarnessPocket = {
  harness: Harness;
  label: string;
  rate: number;
  numerator: number;
  denominator: number;
  tasks: number;
};

export type HarnessPocketPair = {
  best: HarnessPocket | null;
  worst: HarnessPocket | null;
  qualifying: number;
};

function toHarnessPocket(
  row: Row,
  rateKey: string,
  numKey: string,
  denKey: string,
  minTasks: number,
): HarnessPocket | null {
  const rawHarness = String(row["harness"] ?? "").trim();
  if (!rawHarness || !isHarness(rawHarness)) return null;
  const tasks = num(row["tasks"]);
  const den = num(row[denKey]);
  const rate = maybe(row[rateKey]);
  if (tasks < minTasks || den <= 0 || rate === null) return null;
  return {
    harness: rawHarness,
    label: displayHarnessLabel(rawHarness),
    rate,
    numerator: num(row[numKey]),
    denominator: den,
    tasks,
  };
}

export function pickHarnessPockets(opts: {
  kpiRows: Row[];
  rateKey: string;
  numKey: string;
  denKey: string;
  minTasks: number;
  higherIsBetter: boolean;
}): HarnessPocketPair {
  const { kpiRows, rateKey, numKey, denKey, minTasks, higherIsBetter } = opts;
  const candidates = kpiRows
    .map((row) => toHarnessPocket(row, rateKey, numKey, denKey, minTasks))
    .filter((p): p is HarnessPocket => p !== null);
  if (candidates.length === 0) {
    return { best: null, worst: null, qualifying: 0 };
  }
  const ordered = candidates.toSorted((a, b) => {
    const rateCmp = higherIsBetter ? b.rate - a.rate : a.rate - b.rate;
    return rateCmp !== 0 ? rateCmp : b.tasks - a.tasks;
  });
  const best = ordered[0]!;
  const tail = ordered[ordered.length - 1]!;
  const hasSpread =
    ordered.length > 1 && Math.abs(best.rate - tail.rate) >= 0.05;
  return {
    best,
    worst: hasSpread ? tail : null,
    qualifying: ordered.length,
  };
}

export function pickPeakCompactionDay(daily: Row[]): {
  day: string;
  total: number;
  explicit: number;
  inferred: number;
} | null {
  let best: {
    day: string;
    total: number;
    explicit: number;
    inferred: number;
  } | null = null;
  for (const row of daily) {
    const total = num(row["total_compactions"]);
    if (total <= 0) continue;
    if (!best || total > best.total) {
      best = {
        day: String(row["day"] ?? ""),
        total,
        explicit: num(row["explicit_compactions"]),
        inferred: num(row["inferred_compactions"]),
      };
    }
  }
  return best;
}

export function pickTopRereadHarness(kpiRows: Row[]): {
  label: string;
  count: number;
} | null {
  let best: { label: string; count: number } | null = null;
  for (const row of kpiRows) {
    const raw = String(row["harness"] ?? "").trim();
    if (!raw) continue;
    const count = num(row["duplicate_exact_rereads"]);
    if (count <= 0) continue;
    if (!best || count > best.count) {
      best = { label: humanHarnessName(raw), count };
    }
  }
  return best;
}

export function rankSearchMatch(
  query: string,
  primary: string,
  secondary = "",
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  if (p === q) return 4;
  if (p.startsWith(q)) return 3;
  if (p.includes(q)) return 2;
  if (s.includes(q)) return 1;
  return -1;
}

export type TokenMixSlice = {
  key: string;
  label: string;
  color: string;
  tasks: number;
  inputTokens: number;
  cachedTokens: number;
  uncachedTokens: number;
  sharePct: number;
  hitRate: number | null;
  writesObserved: boolean;
  cacheWrites: number;
  writes5m: number;
  writes1h: number;
  subLabel: string;
  harnessesNote: string;
};

type MixBucket = {
  key: string;
  label: string;
  color: string;
  tasks: number;
  inputTokens: number;
  cachedTokens: number;
  uncachedTokens: number;
  writesObserved: boolean;
  cacheWrites: number;
  writes5m: number;
  writes1h: number;
  harnesses: Set<string>;
};

function addRowToMixBucket(
  existing: MixBucket,
  row: Row,
  observed: boolean,
  harnessName: string,
): void {
  const uncached = num(row["uncached_input"]);
  existing.tasks += num(row["tasks"]);
  existing.inputTokens += num(row["input_tokens"]);
  existing.cachedTokens += num(row["cached_input"]);
  existing.uncachedTokens += uncached;
  if (harnessName && harnessName !== "—") existing.harnesses.add(harnessName);
  if (observed) {
    existing.writesObserved = true;
    existing.cacheWrites += num(row["cache_creation_input"]);
    existing.writes5m += num(row["cache_creation_5m_tokens"]);
    existing.writes1h += num(row["cache_creation_1h_tokens"]);
  }
}

function createMixBucket(opts: {
  row: Row;
  key: string;
  label: string;
  color: string;
  observed: boolean;
  harnessName: string;
}): MixBucket {
  const { row, key, label, color, observed, harnessName } = opts;
  const harnesses = new Set<string>();
  if (harnessName && harnessName !== "—") harnesses.add(harnessName);
  return {
    key,
    label,
    color,
    tasks: num(row["tasks"]),
    inputTokens: num(row["input_tokens"]),
    cachedTokens: num(row["cached_input"]),
    uncachedTokens: num(row["uncached_input"]),
    writesObserved: observed,
    cacheWrites: observed ? num(row["cache_creation_input"]) : 0,
    writes5m: observed ? num(row["cache_creation_5m_tokens"]) : 0,
    writes1h: observed ? num(row["cache_creation_1h_tokens"]) : 0,
    harnesses,
  };
}

function mixRowKey(row: Row, mode: "harness" | "model"): string {
  return String(row[mode === "harness" ? "harness" : "model"] ?? "").trim();
}

function mergeMixBuckets(
  rows: Row[],
  mode: "harness" | "model",
  registryUnsupported: boolean,
): MixBucket[] {
  const map = new Map<string, MixBucket>();
  let modelIdx = 0;
  for (const row of rows) {
    const key = mixRowKey(row, mode);
    if (!key) continue;
    if (num(row["uncached_input"]) <= 0 && num(row["input_tokens"]) <= 0) {
      continue;
    }
    const rawHarness = String(row["harness"] ?? "").trim();
    const observed = isRowCacheWritesObserved(row, registryUnsupported);
    const harnessName = humanHarnessName(rawHarness);
    const existing = map.get(key);
    if (existing) {
      addRowToMixBucket(existing, row, observed, harnessName);
      continue;
    }
    const label = mode === "harness" ? harnessName : orDash(row["model"]);
    const color =
      mode === "harness"
        ? harnessColorFor(rawHarness)
        : MODEL_PALETTE[modelIdx++ % MODEL_PALETTE.length]!;
    map.set(
      key,
      createMixBucket({ row, key, label, color, observed, harnessName }),
    );
  }
  return [...map.values()].toSorted(
    (a, b) =>
      b.uncachedTokens - a.uncachedTokens || b.inputTokens - a.inputTokens,
  );
}

function formatMixSubLabel(
  mode: "harness" | "model",
  bucket: MixBucket,
): { subLabel: string; harnessesNote: string } {
  const taskText = plural(bucket.tasks, "task");
  const list = [...bucket.harnesses];
  if (mode === "harness") return { subLabel: taskText, harnessesNote: "" };
  if (list.length <= 1) {
    return {
      subLabel: list[0] ? `${list[0]} · ${taskText}` : taskText,
      harnessesNote: "",
    };
  }
  return {
    subLabel: `${plural(list.length, "harness", "harnesses")} · ${taskText}`,
    harnessesNote: `Combined across ${list.join(", ")}`,
  };
}

export function aggregateUncachedMix(opts: {
  kpiRows: Row[];
  byModel: Row[];
  mode: "harness" | "model";
  registryUnsupported: boolean;
}): {
  slices: TokenMixSlice[];
  distinctCount: number;
  totalUncached: number;
  totalInput: number;
  omittedTasks: number;
} {
  const source = opts.mode === "harness" ? opts.kpiRows : opts.byModel;
  const positive = mergeMixBuckets(
    source,
    opts.mode,
    opts.registryUnsupported,
  ).filter((b) => b.uncachedTokens > 0);
  const capped = positive.slice(0, 7);
  const rest = positive.slice(7);
  if (rest.length > 0) {
    const restHarnesses = new Set<string>();
    for (const r of rest) {
      for (const h of r.harnesses) restHarnesses.add(h);
    }
    capped.push({
      key: "__other__",
      label: `Other (${rest.length})`,
      color: CTX_COLORS.other,
      tasks: rest.reduce((s, r) => s + r.tasks, 0),
      inputTokens: rest.reduce((s, r) => s + r.inputTokens, 0),
      cachedTokens: rest.reduce((s, r) => s + r.cachedTokens, 0),
      uncachedTokens: rest.reduce((s, r) => s + r.uncachedTokens, 0),
      writesObserved: rest.some((r) => r.writesObserved),
      cacheWrites: rest.reduce((s, r) => s + r.cacheWrites, 0),
      writes5m: rest.reduce((s, r) => s + r.writes5m, 0),
      writes1h: rest.reduce((s, r) => s + r.writes1h, 0),
      harnesses: restHarnesses,
    });
  }
  const activeBuckets = capped;
  const totalUncached = activeBuckets.reduce((s, r) => s + r.uncachedTokens, 0);
  const totalInput = activeBuckets.reduce((s, r) => s + r.inputTokens, 0);
  const includedTasks = activeBuckets.reduce((s, r) => s + r.tasks, 0);
  const allKpi = opts.kpiRows.find((r) => String(r["harness"] ?? "") === "");
  const totalKpiTasks = allKpi ? num(allKpi["tasks"]) : includedTasks;
  const omittedTasks = Math.max(0, totalKpiTasks - includedTasks);
  const slices: TokenMixSlice[] = activeBuckets.map((b) => {
    const { subLabel, harnessesNote } = formatMixSubLabel(opts.mode, b);
    return {
      key: b.key,
      label: b.label,
      color: b.color,
      tasks: b.tasks,
      inputTokens: b.inputTokens,
      cachedTokens: b.cachedTokens,
      uncachedTokens: b.uncachedTokens,
      sharePct:
        totalUncached > 0 ? (b.uncachedTokens / totalUncached) * 100 : 0,
      hitRate:
        b.inputTokens > 0 ? (b.cachedTokens / b.inputTokens) * 100 : null,
      writesObserved: b.writesObserved,
      cacheWrites: b.cacheWrites,
      writes5m: b.writes5m,
      writes1h: b.writes1h,
      subLabel,
      harnessesNote,
    };
  });
  return {
    slices,
    distinctCount: positive.length,
    totalUncached,
    totalInput,
    omittedTasks,
  };
}

export function harnessStartCaveats(
  contributions: ViewContextValue["contributions"],
  signals: readonly string[],
): string[] {
  const found = new Map<string, string>();
  for (const sig of signals) {
    const map = contributions[sig];
    if (!map) continue;
    for (const [harness, entry] of Object.entries(map)) {
      if (entry.state === "rows" && entry.from) {
        const label = humanHarnessName(harness);
        if (!found.has(label)) found.set(label, entry.from);
      }
    }
  }
  return [...found.entries()].map(
    ([label, from]) => `${label} telemetry begins ${from} (partial window).`,
  );
}
