import type { Row, TrendState } from "../../contracts";
import { isHarness, toTrendState } from "../../contracts";
import { displayHarnessLabel } from "../../components";
import {
  errorCategoryLabel,
  fmtCount,
  fmtPct,
  fmtPp,
  HARNESS_COLOR,
  maybe,
  num,
  sentenceCase,
  shortTime,
  toolNameLabel,
} from "../../format";
import { COMPACT_TREND_LABELS } from "../overview/model";

export type ToolsTab = "daily" | "errors" | "tools" | "lookup";
export type SortDir = "asc" | "desc";

export const TOOLS_TABS: readonly ToolsTab[] = [
  "daily",
  "errors",
  "tools",
  "lookup",
];

const FINE_RATE_STEPS = [
  1, 2, 2.5, 3, 4, 5, 10, 15, 20, 25, 30, 50, 75, 100,
] as const;

export function niceFineRateMax(values: number[], minCeiling = 2): number {
  const maxVal = Math.max(0, ...values);
  const padded = Math.max(minCeiling, maxVal * 1.12);
  return FINE_RATE_STEPS.find((step) => step >= padded) ?? 100;
}

export const CATEGORY_COLORS: Record<string, string> = {
  other_error: "var(--color-cat-9)",
  path_not_found: "var(--color-cat-2)",
  edit_mismatch: "var(--color-cat-4)",
  test_or_lint: "var(--color-cat-1)",
  permission_sandbox: "var(--color-cat-6)",
  runtime_or_syntax: "var(--color-cat-3)",
  env_missing: "var(--color-cat-5)",
  build_compile: "var(--color-cat-8)",
  timeout_oom: "var(--color-cat-10)",
  mcp_or_web: "var(--color-cat-11)",
  cli_usage: "var(--color-cat-7)",
};

export const CATEGORY_DESCRIPTIONS: Record<string, string> = {
  other_error:
    "Failures not matching a dedicated rule (e.g. generic non-zero shell exits, malformed tool arguments, or lock errors). Inspect Recurring signatures for exact messages.",
  path_not_found:
    "Missing files, directories, or wrong paths referenced by read, search, or shell tools.",
  edit_mismatch:
    "Targeted file-edit or patch calls rejected because expected lines did not match the file on disk.",
  test_or_lint:
    "Non-zero exits from test suites, linters, type checkers, or coverage gates.",
  permission_sandbox:
    "OS permission errors or runtime sandbox denials on failed tool calls (policy-blocked refusals are tracked separately under Guardrails).",
  runtime_or_syntax:
    "Python tracebacks, JSON parse failures, assertion errors, or syntax exceptions.",
  env_missing:
    "Missing packages, binaries, virtualenvs, or environment variables.",
  build_compile:
    "Compiler, bundler, or build-step failures while compiling project code.",
  timeout_oom: "Commands aborted due to timeout limits or out-of-memory kills.",
  mcp_or_web: "MCP server tool errors or web fetch/search request failures.",
  cli_usage: "Invalid CLI flags or command-line argument syntax errors.",
};

export const FALLBACK_CAT_COLORS = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-8)",
  "var(--color-cat-9)",
] as const;

export function categoryColor(rawCat: string, index = 0): string {
  return (
    CATEGORY_COLORS[rawCat] ??
    FALLBACK_CAT_COLORS[index % FALLBACK_CAT_COLORS.length]!
  );
}

export function categoryDescription(rawCat: string): string {
  return (
    CATEGORY_DESCRIPTIONS[rawCat] ??
    "Deterministic error category assigned from tool failure output."
  );
}

export function niceHarnessName(value: unknown): string {
  if (isHarness(value)) return displayHarnessLabel(value);
  const raw = String(value ?? "").trim();
  return raw || "";
}

export function harnessSwatchColor(value: unknown): string {
  if (isHarness(value)) return HARNESS_COLOR[value];
  return "var(--color-other)";
}

export function parseHarnessList(value: unknown): string[] {
  const raw = String(value ?? "").trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => niceHarnessName(entry));
}

export function fmtTinyPct(rate: number | null, positiveCount: number): string {
  if (rate === null) return "—";
  if (positiveCount > 0 && rate < 0.05) return "<0.1%";
  return fmtPct(rate);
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

export function fmtRateAxis(value: number | null): string {
  return fmtPct(
    value,
    value !== null && ((value > 0 && value < 10) || !Number.isInteger(value))
      ? 1
      : 0,
  );
}

export function priorDeltaText(
  recent: number | null,
  prior: number | null,
): string {
  if (prior === null) return "No prior baseline";
  if (recent === null) return fmtPct(prior);
  const diff = recent - prior;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${fmtPct(prior)} (${sign}${Math.abs(diff).toFixed(1)} pp)`;
}

export function trendCompareText(
  recent: number | null,
  prior: number | null,
  noPriorText = "No prior baseline",
): string {
  if (prior === null) return noPriorText;
  if (recent === null) return `— vs ${fmtPct(prior)}`;
  const diff = recent - prior;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${fmtPct(recent)} vs ${fmtPct(prior)} (${sign}${Math.abs(diff).toFixed(1)} pp)`;
}

export function signedPpText(diff: number): string {
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${sign}${fmtPp(Math.abs(diff))}`;
}

export type EnvDirection = "improving" | "worsening" | "stable" | "unknown";

export function classifyEnvDirection(
  recent: number | null,
  prior: number | null,
): { kind: EnvDirection; label: string; state: TrendState } {
  if (recent === null || prior === null) {
    return { kind: "unknown", label: "Workspace", state: "persistent_flat" };
  }
  const diff = recent - prior;
  if (Math.abs(diff) < 0.2) {
    return { kind: "stable", label: "Stable", state: "persistent_flat" };
  }
  if (diff < 0) {
    return {
      kind: "improving",
      label: "Improving",
      state: "improving_partial",
    };
  }
  return {
    kind: "worsening",
    label: "Worsening",
    state: "worsening_emerging",
  };
}

export function compactStateLabel(state: unknown): string {
  return COMPACT_TREND_LABELS[toTrendState(state)];
}

export function buildToolsDailyRows(daily: Row[]): Row[] {
  return daily.map((row) => {
    const explicit = maybe(row["explicit_outcome_calls"]);
    const total = num(row["tool_calls"]);
    const explicitDen = explicit !== null && explicit > 0 ? explicit : total;
    return {
      ...row,
      failure_rate_n: explicitDen,
      env_failure_rate_n: explicitDen,
    };
  });
}

export type HarnessPocket = {
  harness: string;
  label: string;
  rate: number;
  failed: number;
  explicit: number;
  tasks: number;
};

function toQualifiedPocket(row: Row, minRateN: number): HarnessPocket | null {
  const harness = String(row["harness"] ?? "").trim();
  if (!harness) return null;
  const explicit =
    maybe(row["explicit_outcome_calls"]) ?? num(row["tool_calls"]);
  const tasks = num(row["tasks"]);
  const rate = maybe(row["failure_rate"]);
  if (rate === null || explicit < minRateN || tasks < minRateN) return null;
  return {
    harness,
    label: niceHarnessName(harness),
    rate,
    failed: num(row["failed_tool_calls"]),
    explicit,
    tasks,
  };
}

export function findHarnessRatePockets(
  kpiRows: Row[],
  minRateN: number,
): { best: HarnessPocket | null; worst: HarnessPocket | null } {
  const qualified = kpiRows
    .map((row) => toQualifiedPocket(row, minRateN))
    .filter((entry): entry is HarnessPocket => entry !== null);
  if (qualified.length < 2) {
    return { best: qualified[0] ?? null, worst: null };
  }
  const byRate = qualified.toSorted((a, b) => {
    const diff = a.rate - b.rate;
    return diff !== 0 ? diff : b.explicit - a.explicit;
  });
  const best = byRate[0]!;
  const worst = byRate[byRate.length - 1]!;
  if (worst.rate <= best.rate) return { best, worst: null };
  return { best, worst };
}

export function findTopRecoveryHarness(
  kpiRows: Row[],
): { harness: string; label: string; seconds: number; tokens: number } | null {
  let top: {
    harness: string;
    label: string;
    seconds: number;
    tokens: number;
  } | null = null;
  for (const row of kpiRows) {
    const harness = String(row["harness"] ?? "").trim();
    if (!harness) continue;
    const seconds = num(row["failure_recovery_seconds"]);
    if (seconds <= 0) continue;
    if (!top || seconds > top.seconds) {
      top = {
        harness,
        label: niceHarnessName(harness),
        seconds,
        tokens: num(row["failure_recovery_tokens"]),
      };
    }
  }
  return top;
}

export function totalRowsOf(rows: Row[]): number {
  const first = rows[0];
  const total = maybe(first?.["total_rows"]);
  return total !== null && total >= rows.length ? total : rows.length;
}

export type CategoryRowItem = {
  key: string;
  label: string;
  description: string;
  color: string;
  failures: number;
  tasks: number;
  shareRate: number;
  shareText: string;
  harnessesList: string[];
  harnessesCount: number;
  harnessesSummary: string;
  lastSeen: string;
  isTail: boolean;
};

function summarizeHarnesses(list: string[]): string {
  if (list.length === 0) return "";
  if (list.length === 1) return list[0]!;
  return `${list.length} harnesses`;
}

function toCategoryItem(
  row: Row,
  idx: number,
  totalFailures: number,
): CategoryRowItem {
  const key = String(row["error_category"] ?? "");
  const failures = num(row["failures"]);
  const tasks = num(row["tasks"]);
  const rawShare = maybe(row["share_rate"]);
  const shareRate =
    rawShare ?? (totalFailures > 0 ? (failures / totalFailures) * 100 : 0);
  const harnessesList = parseHarnessList(row["harnesses"]);
  return {
    key: key || `cat-${idx}`,
    label: errorCategoryLabel(key),
    description: categoryDescription(key),
    color: categoryColor(key, idx),
    failures,
    tasks,
    shareRate,
    shareText: fmtTinyPct(shareRate, Math.max(failures, tasks)),
    harnessesList,
    harnessesCount: harnessesList.length,
    harnessesSummary: summarizeHarnesses(harnessesList),
    lastSeen: shortTime(row["last_seen"]),
    isTail: false,
  };
}

function buildMinorTailItem(tail: CategoryRowItem[]): CategoryRowItem {
  const failures = tail.reduce((s, x) => s + x.failures, 0);
  const shareRate = tail.reduce((s, x) => s + x.shareRate, 0);
  const maxTasks = tail.reduce((s, x) => s + x.tasks, 0);
  const harnessesList = [
    ...new Set(tail.flatMap((x) => x.harnessesList)),
  ].toSorted();
  const breakdown = tail
    .map((x) => `${x.label}: ${fmtCount(x.failures)} (${x.shareText})`)
    .join("; ");
  const maxTailShare = Math.max(...tail.map((x) => x.shareRate));
  const tailSummary =
    tail.length === 1
      ? `Grouped category beyond the top 7 (${tail[0]!.shareText})`
      : `Grouped ${tail.length} categories beyond the top 7 (each ≤ ${fmtPct(maxTailShare)})`;
  return {
    key: "__minor__",
    label: `Minor categories (${tail.length})`,
    description: `${tailSummary} — ${breakdown}.`,
    color: "var(--color-axis)",
    failures,
    tasks: maxTasks,
    shareRate,
    shareText: fmtTinyPct(shareRate, failures),
    harnessesList,
    harnessesCount: harnessesList.length,
    harnessesSummary: summarizeHarnesses(harnessesList),
    lastSeen: tail[0]?.lastSeen ?? "",
    isTail: true,
  };
}

export function buildCategoryItems(rows: Row[]): {
  items: CategoryRowItem[];
  totalFailures: number;
} {
  const totalFailures = rows.reduce((sum, r) => sum + num(r["failures"]), 0);
  const rawItems = rows.map((row, idx) =>
    toCategoryItem(row, idx, totalFailures),
  );
  if (rawItems.length <= 8) {
    return { items: rawItems, totalFailures };
  }
  const head = rawItems.slice(0, 7);
  const tail = rawItems.slice(7);
  return {
    items: [...head, buildMinorTailItem(tail)],
    totalFailures,
  };
}

export type DonutSlice = {
  key: string;
  label: string;
  color: string;
  failures: number;
  sharePct: number;
};

export function buildDonutSlices(items: CategoryRowItem[]): DonutSlice[] {
  return items.map((item) => ({
    key: item.key,
    label: item.label,
    color: item.color,
    failures: item.failures,
    sharePct: item.shareRate,
  }));
}

const TRANSPORT_LABELS: Record<string, string> = {
  "claudeai-proxy": "Claude.ai proxy",
  stdio: "stdio",
  http: "HTTP",
  sse: "SSE",
};

const SCOPE_LABELS: Record<string, string> = {
  claudeai: "Claude.ai",
  dynamic: "Dynamic",
  project: "Project",
  user: "User",
  default: "Default",
};

export function formatMcpTransport(raw: unknown): string {
  const key = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!key) return "";
  return TRANSPORT_LABELS[key] ?? sentenceCase(key);
}

export function formatMcpScope(raw: unknown): string {
  const key = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!key) return "";
  return SCOPE_LABELS[key] ?? sentenceCase(key);
}

export function formatMcpServerLabel(
  rawServer: unknown,
  rawTransport: unknown,
  rawScope: unknown,
): string {
  const server = String(rawServer ?? "").trim();
  const transport = String(rawTransport ?? "")
    .trim()
    .toLowerCase();
  const scope = String(rawScope ?? "")
    .trim()
    .toLowerCase();
  if (!server) return "";
  const synthetic = `${transport} / ${scope}`;
  if (server.toLowerCase() === synthetic) {
    if (transport === "claudeai-proxy") return "Claude.ai proxy";
    return `${formatMcpScope(scope)} ${formatMcpTransport(transport)}`.trim();
  }
  return toolNameLabel(server);
}

export function niceScaleCeiling(maxVal: number, minFloor = 1): number {
  const target = Math.max(minFloor, maxVal);
  if (target <= 5) return Math.ceil(target);
  const power = 10 ** Math.floor(Math.log10(target));
  const step =
    [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((c) => c * power >= target) ??
    10;
  return Math.round(step * power);
}

export function nextSortState<K extends string>(
  current: { key: K; dir: SortDir },
  clicked: K,
  defaultDir: SortDir = "desc",
): { key: K; dir: SortDir } {
  if (current.key !== clicked) return { key: clicked, dir: defaultDir };
  return { key: clicked, dir: current.dir === "desc" ? "asc" : "desc" };
}

export function formatRangeScope(rows: Row[]): string {
  if (rows.length === 0) return "";
  const first = String(rows[0]?.["day"] ?? "");
  const last = String(rows[rows.length - 1]?.["day"] ?? "");
  if (!first || !last) return "";
  if (first === last) return `${fmtShortIsoDay(first)} UTC`;
  return `${fmtShortIsoDay(first)}–${fmtShortIsoDay(last)} UTC`;
}

export type ErrorClusterItem = {
  key: string;
  representative: string;
  rawCategory: string;
  categoryLabel: string;
  categoryColor: string;
  topCommand: string;
  calls: number;
  tasks: number;
  shareRate: number;
  shareText: string;
  harnessesList: string[];
  harnessesSummary: string;
  lastSeen: string;
};

export function buildErrorClusterItems(rows: Row[]): ErrorClusterItem[] {
  const totalCalls = rows.reduce((sum, r) => sum + num(r["calls"]), 0);
  return rows.map((row, idx) => {
    const rawCategory = String(row["error_category"] ?? "").trim();
    const calls = num(row["calls"]);
    const tasks = num(row["tasks"]);
    const rawShare = maybe(row["share_rate"]);
    const shareRate =
      rawShare ?? (totalCalls > 0 ? (calls / totalCalls) * 100 : 0);
    const harnessesList = parseHarnessList(row["harnesses"]);
    const clusterKey = String(row["cluster_key"] ?? "").trim();
    return {
      key: clusterKey
        ? `${rawCategory}-${clusterKey}-${idx}`
        : `cluster-${idx}`,
      representative: String(row["representative"] ?? "").trim() || "—",
      rawCategory,
      categoryLabel: errorCategoryLabel(rawCategory),
      categoryColor: categoryColor(rawCategory, idx),
      topCommand: String(row["top_command"] ?? "").trim(),
      calls,
      tasks,
      shareRate,
      shareText: fmtTinyPct(shareRate, calls),
      harnessesList,
      harnessesSummary: summarizeHarnesses(harnessesList),
      lastSeen: shortTime(row["last_seen"]),
    };
  });
}

export function formatPoolDisclosure(totalFailures: number): string {
  return `100% of classified failed calls (${fmtCount(totalFailures)} failed calls incl. subagents; policy-blocked refusals tracked in Guardrails)`;
}
