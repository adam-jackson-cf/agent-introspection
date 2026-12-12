import type { Filters, Row, TrendState } from "../../contracts";
import { toTrendState } from "../../contracts";
import {
  fmtCount,
  fmtPct,
  fmtPp,
  harnessLabel,
  loadKindLabel,
  maybe,
  num,
} from "../../format";

const DAY_MS = 86_400_000;
const RATE_STEPS = [5, 10, 15, 20, 30, 50, 75, 100] as const;

export const INSTR_COLORS = {
  ignored: "var(--color-theme-instruction)",
  missed: "var(--color-theme-context)",
  loads: "var(--color-primary)",
  chars: "var(--color-cat-8)",
  explicitCompaction: "var(--color-text-2)",
  inferredCompaction: "var(--color-cat-4)",
} as const;

export const LOAD_KIND_META: Record<string, { color: string; desc: string }> = {
  reference_doc: {
    color: "var(--color-cat-2)",
    desc: "Reference markdown files read on demand inside skills or docs.",
  },
  skill_doc: {
    color: "var(--color-cat-3)",
    desc: "SKILL.md instruction files loaded to guide specialized workflows.",
  },
  agents_doc: {
    color: "var(--color-cat-1)",
    desc: "AGENTS.md repo or workspace rule files loaded into context.",
  },
  plugin: {
    color: "var(--color-cat-4)",
    desc: "Harness plugins activated at session startup.",
  },
  hook_context: {
    color: "var(--color-cat-5)",
    desc: "Dynamic context injected by lifecycle hooks (e.g. UserPromptSubmit).",
  },
  skill: {
    color: "var(--color-cat-6)",
    desc: "Explicit skill invocation events emitted by harnesses.",
  },
  claude_doc: {
    color: "var(--color-cat-7)",
    desc: "CLAUDE.md repo or user instruction files read into context.",
  },
};

const FALLBACK_COLORS = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
] as const;

const HARNESS_MIX_COLORS = [
  "var(--color-cat-7)",
  "var(--color-cat-8)",
  "var(--color-cat-5)",
  "var(--color-cat-10)",
  "var(--color-cat-9)",
  "var(--color-cat-11)",
] as const;

export function humanHarnessName(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (raw === "oh-my-pi" || raw === "omp") return "Oh-My-Pi";
  return harnessLabel(raw);
}
export const COMPACT_STATE_LABELS: Record<TrendState, string> = {
  improving_resolved: "Resolved",
  improving_partial: "Improving",
  persistent_flat: "Stable",
  worsening_emerging: "Worsening",
  episodic_spike: "Spike",
  insufficient_history: "Low history",
};

export function loadKindColor(kind: string, fallbackIndex = 0): string {
  return (
    LOAD_KIND_META[kind]?.color ??
    FALLBACK_COLORS[fallbackIndex % FALLBACK_COLORS.length]!
  );
}

export function loadKindDesc(kind: string): string {
  return (
    LOAD_KIND_META[kind]?.desc ??
    "Instruction, skill, hook, or plugin load event."
  );
}

export function niceRateCeiling(values: number[], minCeiling: number): number {
  const maxVal = Math.max(0, ...values);
  return (
    RATE_STEPS.find((step) => step >= minCeiling && step >= maxVal * 1.1) ?? 100
  );
}

export function fmtRateAxisTick(value: number | null): string {
  if (value === null) return "—";
  const digits = (value > 0 && value < 10) || !Number.isInteger(value) ? 1 : 0;
  return fmtPct(value, digits);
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
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${sign}${fmtPp(Math.abs(diff))}`;
}

export function fmtPriorWithDelta(
  recent: number | null,
  prior: number | null,
): string {
  if (prior === null) return "—";
  if (recent === null) return fmtPct(prior);
  return `${fmtPct(prior)} (${fmtSignedPp(recent - prior)})`;
}

export function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function expectedDaysInRange(filters: Filters): number {
  const startMs = Date.parse(filters.start);
  const endMs = Date.parse(filters.end);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    return 0;
  }
  const first = Math.floor(startMs / DAY_MS);
  const last = Math.floor((endMs - 1000) / DAY_MS);
  return Math.max(0, last - first + 1);
}

export type BucketPocket = {
  bucket: string;
  rate: number;
  num: number;
  den: number;
};

function toBucketPocket(row: Row, floor: number): BucketPocket | null {
  const bucket = String(row["project_bucket"] ?? "").trim();
  const den = num(row["corrected_next_den"]);
  const rate = maybe(row["ignored_instruction_rate"]);
  if (!bucket || den < floor || rate === null) return null;
  return {
    bucket,
    rate,
    num: num(row["ignored_instruction_tasks"]),
    den,
  };
}

export function pickIgnoredPockets(
  byBucket: Row[],
  minPrompts = 20,
): {
  best: BucketPocket | null;
  worst: BucketPocket | null;
  qualifying: number;
  lowSampleFallback: boolean;
} {
  let qualified = byBucket
    .map((row) => toBucketPocket(row, minPrompts))
    .filter((entry): entry is BucketPocket => entry !== null);
  let lowSampleFallback = false;
  if (qualified.length === 0 && minPrompts > 10) {
    qualified = byBucket
      .map((row) => toBucketPocket(row, 10))
      .filter((entry): entry is BucketPocket => entry !== null);
    lowSampleFallback = qualified.length > 0;
  }

  if (qualified.length === 0) {
    return { best: null, worst: null, qualifying: 0, lowSampleFallback: false };
  }
  const byBest = qualified.toSorted((a, b) => a.rate - b.rate || b.den - a.den);
  const byWorst = qualified.toSorted(
    (a, b) => b.rate - a.rate || b.den - a.den,
  );
  const best = byBest[0]!;
  const worstCandidate = byWorst[0]!;
  const worst =
    qualified.length > 1 && worstCandidate.rate > best.rate
      ? worstCandidate
      : null;
  return { best, worst, qualifying: qualified.length, lowSampleFallback };
}

export function pickTopLoadBucket(byBucket: Row[]): {
  bucket: string;
  loads: number;
} | null {
  let top: { bucket: string; loads: number } | null = null;
  for (const row of byBucket) {
    const bucket = String(row["project_bucket"] ?? "").trim();
    const loads = num(row["instruction_load_calls"]);
    if (bucket && loads > (top?.loads ?? 0)) {
      top = { bucket, loads };
    }
  }
  return top;
}

export function pickHeaviestLoadBucket(
  byBucket: Row[],
  minTasks = 10,
): { bucket: string; loadsPerTask: number; tasks: number } | null {
  let top: { bucket: string; loadsPerTask: number; tasks: number } | null =
    null;
  for (const row of byBucket) {
    const bucket = String(row["project_bucket"] ?? "").trim();
    const tasks = num(row["tasks"]);
    const lpt = maybe(row["loads_per_task"]);
    if (
      bucket &&
      tasks >= minTasks &&
      lpt !== null &&
      lpt > (top?.loadsPerTask ?? -1)
    ) {
      top = { bucket, loadsPerTask: lpt, tasks };
    }
  }
  return top;
}

export function pickTopCompactionBucket(byBucket: Row[]): {
  bucket: string;
  compactions: number;
} | null {
  let top: { bucket: string; compactions: number } | null = null;
  for (const row of byBucket) {
    const bucket = String(row["project_bucket"] ?? "").trim();
    const compactions = num(row["compaction_count"]);
    if (bucket && compactions > (top?.compactions ?? 0)) {
      top = { bucket, compactions };
    }
  }
  return top;
}

export function pickPeakCompactionDay(daily: Row[]): {
  day: string;
  total: number;
  explicit: number;
  inferred: number;
} | null {
  let peak: {
    day: string;
    total: number;
    explicit: number;
    inferred: number;
  } | null = null;
  for (const row of daily) {
    const day = String(row["day"] ?? "");
    const total = num(row["total_compactions"]);
    if (day && total > (peak?.total ?? 0)) {
      peak = {
        day,
        total,
        explicit: num(row["explicit_compactions"]),
        inferred: num(row["inferred_compactions"]),
      };
    }
  }
  return peak;
}

export type MixSlice = {
  key: string;
  label: string;
  desc: string;
  color: string;
  loads: number;
  sharePct: number;
  sessions: number;
  uniqueTargets: number;
  contextChars: number;
  topDriver: string;
  driverCount: number;
};

type MixBucketAccum = {
  key: string;
  loads: number;
  sessions: number;
  uniqueTargets: number;
  contextChars: number;
  subCounts: Map<string, number>;
};

export function aggregateLoadMix(
  rows: Row[],
  groupBy: "kind" | "harness",
): { slices: MixSlice[]; totalLoads: number } {
  const map = new Map<string, MixBucketAccum>();
  for (const row of rows) {
    const key = String(
      row[groupBy === "kind" ? "load_kind" : "harness"] ?? "",
    ).trim();
    if (!key) continue;
    const subKey = String(
      row[groupBy === "kind" ? "harness" : "load_kind"] ?? "",
    ).trim();
    const loads = num(row["loads"]);
    const acc = map.get(key) ?? {
      key,
      loads: 0,
      sessions: 0,
      uniqueTargets: 0,
      contextChars: 0,
      subCounts: new Map<string, number>(),
    };
    acc.loads += loads;
    acc.sessions += num(row["sessions"]);
    acc.uniqueTargets += num(row["unique_targets"]);
    acc.contextChars += num(row["context_chars"]);
    if (subKey) {
      acc.subCounts.set(subKey, (acc.subCounts.get(subKey) ?? 0) + loads);
    }
    map.set(key, acc);
  }
  const ordered = [...map.values()].toSorted((a, b) => b.loads - a.loads);
  const totalLoads = ordered.reduce((s, item) => s + item.loads, 0);
  const slices: MixSlice[] = ordered.map((item, idx) => {
    const topSub = [...item.subCounts.entries()].toSorted(
      (a, b) => b[1] - a[1],
    )[0];
    const topDriver = topSub
      ? groupBy === "kind"
        ? humanHarnessName(topSub[0])
        : loadKindLabel(topSub[0])
      : "—";
    return {
      key: item.key,
      label:
        groupBy === "kind"
          ? loadKindLabel(item.key)
          : humanHarnessName(item.key),
      desc:
        groupBy === "kind"
          ? loadKindDesc(item.key)
          : `${fmtCount(item.loads)} raw load events recorded by ${humanHarnessName(item.key)}.`,
      color:
        groupBy === "kind"
          ? loadKindColor(item.key, idx)
          : HARNESS_MIX_COLORS[idx % HARNESS_MIX_COLORS.length]!,
      loads: item.loads,
      sharePct: totalLoads > 0 ? (item.loads / totalLoads) * 100 : 0,
      sessions: item.sessions,
      uniqueTargets: item.uniqueTargets,
      contextChars: item.contextChars,
      topDriver,
      driverCount: item.subCounts.size,
    };
  });
  return { slices, totalLoads };
}

export function missedContextState(
  recent: number | null,
  prior: number | null,
  labelledDen: number,
): TrendState {
  if (labelledDen <= 0 || recent === null) return "insufficient_history";
  if (prior === null) return "persistent_flat";
  const diff = recent - prior;
  if (recent === 0 && prior >= 1) return "improving_resolved";
  if (diff <= -1.5) return "improving_partial";
  if (diff >= 1.5) return "worsening_emerging";
  return "persistent_flat";
}

export function rankSearchMatch(
  query: string,
  primary: string,
  secondary: string,
): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  if (p === q) return 3;
  if (p.startsWith(q)) return 2;
  if (p.includes(q)) return 1.5;
  if (s.includes(q)) return 1;
  return -1;
}

export function formatRatioText(row: Row | undefined): string {
  const ratio = maybe(row?.["rate_ratio"]);
  return ratio === null ? "—" : `${ratio.toFixed(2)}×`;
}

export function resolveInstructionTrendState(
  trend: Row | undefined,
): TrendState {
  return toTrendState(trend?.["trend_state"]);
}
