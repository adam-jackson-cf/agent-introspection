import {
  isViewId,
  type Row,
  type SessionResponse,
  type ViewId,
} from "../../contracts";
import {
  bucketClassLabel,
  effortLabel,
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  harnessLabel,
  maybe,
  num,
  regimeLabel,
  shortTime,
} from "../../format";

export type SessionTab =
  | "trajectory"
  | "usage"
  | "calls"
  | "signals"
  | "safety";
export type TrajectoryMetric = "tokens" | "duration" | "calls";
export type UsageGrouping = "kind" | "model";
export type SortDir = "asc" | "desc";
export type OutcomeTier = "healthy" | "amber" | "critical" | "neutral";

export const SESSION_TABS: readonly SessionTab[] = [
  "trajectory",
  "usage",
  "calls",
  "signals",
  "safety",
];

export const SESSION_PAGE_SIZE = 100;
export const TURN_TABLE_PAGE_SIZE = 20;

export const sessionRows = (
  data: SessionResponse["data"],
  key: string,
): Row[] => data[key] ?? [];

const headOrRowCount = (
  head: Row | undefined,
  key: string,
  rows: Row[],
): number => num(head?.[key]) || rows.length;

function sumSafetySummaryTotal(data: SessionResponse["data"]): number {
  let total = 0;
  for (const row of sessionRows(data, "safety_summary")) {
    total += Math.max(0, num(row["n"]));
  }
  return total;
}

export function headCounts(data: SessionResponse["data"]) {
  const head = sessionRows(data, "head_counts")[0];
  const safetySummaryTotal = sumSafetySummaryTotal(data);
  const hasHeadSafety =
    head !== undefined &&
    head["safety_events"] !== undefined &&
    head["safety_events"] !== null;
  const safetyTotal = hasHeadSafety
    ? num(head["safety_events"])
    : safetySummaryTotal > 0
      ? safetySummaryTotal
      : sessionRows(data, "safety").length;
  return {
    taskTotal: headOrRowCount(head, "tasks", sessionRows(data, "tasks")),
    callTotal: headOrRowCount(head, "calls", sessionRows(data, "calls")),
    signalTotal: headOrRowCount(head, "signals", sessionRows(data, "signals")),
    safetyTotal,
    failed: num(head?.["failed"]),
  };
}

export const VIEW_TITLES: Record<ViewId, string> = {
  overview: "Overview",
  verification: "Verification",
  instruction: "Instruction",
  tools: "Tools",
  models: "Models",
  context: "Context",
  friction: "Friction",
  cost: "Cost",
  safety: "Safety",
  pipeline: "Pipeline",
};

const isUnsafeReturnRaw = (trimmed: string): boolean =>
  trimmed === "" ||
  trimmed.includes("://") ||
  trimmed.startsWith("//") ||
  trimmed.includes("?") ||
  trimmed.includes("#");

export function parseFromView(raw: string | null | undefined): ViewId {
  if (!raw) return "overview";
  const trimmed = raw.trim();
  if (isUnsafeReturnRaw(trimmed)) return "overview";
  const normalized = trimmed.replace(/^\/+/, "").split("/")[0] ?? "";
  return isViewId(normalized) ? normalized : "overview";
}

export function readInitialFromView(
  override?: ViewId,
  search?: string,
): ViewId {
  if (override && isViewId(override)) return override;
  const query =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  return parseFromView(new URLSearchParams(query).get("from"));
}

export function readInitialCallOutcome(
  override?: string,
  search?: string,
): string {
  if (override !== undefined) return override.trim();
  const query =
    search !== undefined
      ? search
      : typeof window !== "undefined"
        ? window.location.search
        : "";
  return (new URLSearchParams(query).get("outcome") ?? "").trim();
}

export function readInitialSessionTab(override?: SessionTab): SessionTab {
  if (override) return override;
  if (typeof window === "undefined") return "trajectory";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (
    raw === "trajectory" ||
    raw === "usage" ||
    raw === "calls" ||
    raw === "signals" ||
    raw === "safety"
  ) {
    return raw;
  }
  return "trajectory";
}

export function readInitialSelectedTurn(taskCount: number): number | null {
  if (typeof window === "undefined" || taskCount <= 0) return null;
  const raw = new URLSearchParams(window.location.search).get("turn");
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > taskCount) {
    return null;
  }
  return parsed - 1;
}

export function syncSessionUrlState(
  tab: SessionTab,
  selectedTurn: number | null,
  callOutcome = "",
) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "trajectory") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  if (selectedTurn === null) {
    url.searchParams.delete("turn");
  } else {
    url.searchParams.set("turn", String(selectedTurn + 1));
  }
  const cleanOutcome = callOutcome.trim();
  if (cleanOutcome === "") {
    url.searchParams.delete("outcome");
  } else {
    url.searchParams.set("outcome", cleanOutcome);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export const humanHarnessName = (raw: string): string =>
  raw === "oh-my-pi" ? "Oh-My-Pi" : harnessLabel(raw);

export const cleanOptionalText = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (raw === "" || raw === "—" || raw === "-") return "";
  return raw;
};

export type OutcomeVisual = {
  tier: OutcomeTier;
  glyph: string;
  swatch: string;
};

const CRITICAL_OUTCOMES = new Set([
  "abandoned_red_verify",
  "errored",
  "ended_on_failed_tool",
  "corrected_frustrated",
  "interrupted",
]);

const AMBER_OUTCOMES = new Set(["steered", "corrected", "frustrated"]);

const HEALTHY_OUTCOMES = new Set(["clean_accepted", "accepted"]);

export const OUTCOME_KEY_GLOSS: Record<string, string> = {
  clean_accepted: "ended accepted without rework",
  accepted: "ended accepted",
  steered: "user redirected mid-turn",
  corrected: "follow-up prompt corrected output",
  corrected_frustrated: "follow-up correction with frustration",
  abandoned_red_verify: "ended after failed verification",
  ended_on_failed_tool: "ended on a failed tool call",
  errored: "aborted on error",
  interrupted: "stopped by user",
  frustrated: "user signaled frustration",
  continued: "follow-up continued task",
  censored: "session ended before follow-up",
};

export function outcomeVisual(rawOutcome: unknown): OutcomeVisual {
  const key = String(rawOutcome ?? "");
  if (CRITICAL_OUTCOMES.has(key)) {
    return {
      tier: "critical",
      glyph: "■",
      swatch: "var(--color-status-stray-unexplained)",
    };
  }
  if (AMBER_OUTCOMES.has(key)) {
    return {
      tier: "amber",
      glyph: "◐",
      swatch: "var(--color-status-stray-explained)",
    };
  }
  if (HEALTHY_OUTCOMES.has(key)) {
    return {
      tier: "healthy",
      glyph: "●",
      swatch: "var(--color-status-healthy)",
    };
  }
  return {
    tier: "neutral",
    glyph: "○",
    swatch: "var(--color-muted)",
  };
}

const CALL_HEALTHY = new Set(["succeeded", "success", "ok"]);
const CALL_CRITICAL = new Set(["failed", "error", "errored", "timeout"]);
const CALL_AMBER = new Set([
  "refused",
  "denied",
  "cancelled",
  "canceled",
  "blocked",
]);

export function callOutcomeVisual(rawOutcome: unknown): OutcomeVisual {
  const key = String(rawOutcome ?? "").toLowerCase();
  if (CALL_HEALTHY.has(key)) {
    return {
      tier: "healthy",
      glyph: "●",
      swatch: "var(--color-status-healthy)",
    };
  }
  if (CALL_CRITICAL.has(key)) {
    return {
      tier: "critical",
      glyph: "■",
      swatch: "var(--color-status-stray-unexplained)",
    };
  }
  if (CALL_AMBER.has(key)) {
    return {
      tier: "amber",
      glyph: "◐",
      swatch: "var(--color-status-stray-explained)",
    };
  }
  return {
    tier: "neutral",
    glyph: "○",
    swatch: "var(--color-muted)",
  };
}

export const formatTurnStarted = (
  value: unknown,
  multiDay: boolean,
): string => {
  const raw = String(value ?? "").trim();
  if (raw === "") return "";
  if (multiDay) return `${raw.slice(5, 19).replace("T", " ")}`;
  return raw.slice(11, 19);
};

export const formatFullUtc = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (raw === "") return "";
  return `${raw.slice(0, 19).replace("T", " ")} UTC`;
};

export const formatFirstStarted = (tasks: Row[]): string =>
  tasks[0]?.["started"] ? `${shortTime(tasks[0]["started"])} UTC` : "";

export function sessionTurnCoverage(
  response: SessionResponse,
  retainedTurns: number,
  taskTotal: number,
): {
  historicalHorizonDays: number | null;
  partialTurns: boolean;
  turnName: string;
  turnsLabel: string;
} {
  const historicalHorizonDays =
    response.predatesSnapshot === true
      ? (response.diagnosticsHorizonDays ?? 90)
      : null;
  const partialTurns = historicalHorizonDays !== null && retainedTurns > 0;
  return {
    historicalHorizonDays,
    partialTurns,
    turnName: partialTurns ? "Retained turn" : "Turn",
    turnsLabel: partialTurns
      ? `${fmtCount(taskTotal)} retained (last ${historicalHorizonDays} days)`
      : fmtCount(taskTotal),
  };
}

export const turnDiagnosticsEmptyText = (
  historicalHorizonDays: number | null,
): string =>
  historicalHorizonDays !== null
    ? `Historical session beyond the ${historicalHorizonDays}-day diagnostics snapshot horizon — per-turn task diagnostics are unavailable.`
    : "No diagnostic turns in this session.";

export type ProjectSummary = {
  bucket: string;
  bucketClass: string;
  classLabel: string;
  turns: number;
};

export type SessionSummary = {
  taskTotal: number;
  callTotal: number;
  failedCalls: number;
  signalTotal: number;
  safetyTotal: number;
  toolFailRate: number | null;
  cleanTurns: number;
  frictionTurns: number;
  criticalTurns: number;
  neutralTurns: number;
  dominantRegime: string;
  dominantRegimeCount: number;
  totalDurationSec: number;
  usageInput: number;
  usageCached: number;
  usageUncached: number;
  usageOutput: number;
  usageReasoning: number;
  usageTotal: number;
  hasUsageRows: boolean;
  cacheHitRate: number | null;
  primaryModel: string;
  primaryEffort: string;
  usageOperations: number;
  modelCallsTotal: number;
  modelCallsFailed: number;
  modelCallsCancelled: number;
  modelCallsUnknown: number;
  weightedP50Sec: number | null;
  weightedTtftSec: number | null;
  editedTurns: number;
  verifiedEdits: number;
  verifiedEditRate: number | null;
  abandonedRedTurns: number;
  assistantFrictionTurns: number;
  labelledFollowUps: number;
  projects: ProjectSummary[];
  multiDay: boolean;
  firstStarted: string;
};

const isTaskEdited = (task: Row): boolean => {
  const explicit = task["edited_source_code"];
  if (explicit !== undefined && explicit !== null) {
    return num(explicit) === 1;
  }
  return num(task["edit_calls"]) > 0;
};

const isTaskVerifiedGreen = (task: Row): boolean => {
  const explicit = task["verified_after_last_edit"];
  if (explicit !== undefined && explicit !== null) {
    return num(explicit) === 1;
  }
  const verifyDepth = String(task["verify_depth"] ?? "");
  return verifyDepth.startsWith("V_GREEN_") || verifyDepth === "V_CI_REMOTE";
};

function recordProjectBucket(
  projectMap: Map<string, ProjectSummary>,
  task: Row,
) {
  const bucket = String(task["project_bucket"] ?? "").trim();
  if (!bucket) return;
  const existing = projectMap.get(bucket);
  if (existing) {
    existing.turns += 1;
    return;
  }
  const cls = String(task["bucket_class"] ?? "").trim();
  projectMap.set(bucket, {
    bucket,
    bucketClass: cls,
    classLabel: cls ? bucketClassLabel(cls) : "",
    turns: 1,
  });
}

function pickDominantRegime(regimes: Map<string, number>) {
  let dominantRegime = "";
  let dominantRegimeCount = 0;
  for (const [key, count] of regimes) {
    if (count > dominantRegimeCount) {
      dominantRegime = regimeLabel(key);
      dominantRegimeCount = count;
    }
  }
  return { dominantRegime, dominantRegimeCount };
}

function countTaskTiers(tasks: Row[]) {
  const counts: Record<OutcomeTier, number> = {
    healthy: 0,
    amber: 0,
    critical: 0,
    neutral: 0,
  };
  for (const task of tasks) {
    counts[outcomeVisual(task["outcome_state"]).tier] += 1;
  }
  return counts;
}

const NON_ASSISTANT_TARGETS = new Set([
  "environment_or_tooling",
  "external_or_user",
]);

function classifyFollowUpFriction(task: Row): {
  labelled: boolean;
  assistant: boolean;
} {
  const target = String(task["friction_target_next"] ?? "").trim();
  const corrNext = task["corrected_next"];
  const hasCorrNext = corrNext !== null && corrNext !== undefined;
  if (!hasCorrNext && target === "") {
    return { labelled: false, assistant: false };
  }
  const assistant =
    target === "assistant" ||
    (hasCorrNext && num(corrNext) === 1 && !NON_ASSISTANT_TARGETS.has(target));
  return { labelled: true, assistant };
}

function summarizeTaskQuality(tasks: Row[]) {
  let editedTurns = 0;
  let verifiedEdits = 0;
  let abandonedRedTurns = 0;
  let assistantFrictionTurns = 0;
  let labelledFollowUps = 0;
  for (const task of tasks) {
    if (isTaskEdited(task)) {
      editedTurns += 1;
      if (isTaskVerifiedGreen(task)) verifiedEdits += 1;
    }
    if (num(task["abandoned_red_verify"]) === 1) abandonedRedTurns += 1;
    const followUp = classifyFollowUpFriction(task);
    if (followUp.labelled) labelledFollowUps += 1;
    if (followUp.assistant) assistantFrictionTurns += 1;
  }
  return {
    editedTurns,
    verifiedEdits,
    abandonedRedTurns,
    assistantFrictionTurns,
    labelledFollowUps,
  };
}

function summarizeTasks(tasks: Row[]) {
  const tiers = countTaskTiers(tasks);
  const quality = summarizeTaskQuality(tasks);
  let totalDurationSec = 0;
  let taskInput = 0;
  let taskOutput = 0;
  let taskTotalTokens = 0;
  let taskReasoning = 0;
  const regimes = new Map<string, number>();
  const projectMap = new Map<string, ProjectSummary>();
  const days = new Set<string>();

  for (const task of tasks) {
    totalDurationSec += Math.max(0, num(task["duration_seconds"]));
    taskInput += Math.max(0, num(task["input_tokens"]));
    taskOutput += Math.max(0, num(task["output_tokens"]));
    taskTotalTokens += Math.max(0, num(task["total_tokens"]));
    taskReasoning += Math.max(0, num(task["reasoning_tokens"]));
    const regime = String(task["behavioral_regime"] ?? "").trim();
    if (regime) regimes.set(regime, (regimes.get(regime) ?? 0) + 1);
    recordProjectBucket(projectMap, task);
    const day = String(task["started"] ?? "").slice(0, 10);
    if (day) days.add(day);
  }

  const { dominantRegime, dominantRegimeCount } = pickDominantRegime(regimes);
  const projects = [...projectMap.values()].toSorted(
    (a, b) => b.turns - a.turns,
  );
  return {
    cleanTurns: tiers.healthy,
    frictionTurns: tiers.amber,
    criticalTurns: tiers.critical,
    neutralTurns: tiers.neutral,
    dominantRegime,
    dominantRegimeCount,
    totalDurationSec,
    ...quality,
    taskInput,
    taskOutput,
    taskTotalTokens,
    taskReasoning,
    projects,
    multiDay: days.size > 1,
  };
}

function summarizeUsageRows(usage: Row[]) {
  let input = 0;
  let cached = 0;
  let output = 0;
  let reasoning = 0;
  let operations = 0;
  let topModel = "";
  let topEffort = "";
  let topTokens = -1;

  for (const row of usage) {
    const rInput = Math.max(0, num(row["input"]));
    const rCached = Math.min(rInput, Math.max(0, num(row["cached"])));
    const rOutput = Math.max(0, num(row["output"]));
    const rReasoning = Math.min(rOutput, Math.max(0, num(row["reasoning"])));
    input += rInput;
    cached += rCached;
    output += rOutput;
    reasoning += rReasoning;
    operations += Math.max(0, num(row["operations"]));
    const rowTok = rInput + rOutput;
    if (rowTok > topTokens) {
      topTokens = rowTok;
      topModel = cleanOptionalText(row["model"]);
      topEffort = effortLabel(row["effort"]);
    }
  }

  return {
    input,
    cached,
    uncached: Math.max(0, input - cached),
    output,
    reasoning,
    total: input + output,
    operations,
    topModel,
    topEffort,
  };
}

function weightedPositiveAvg(rows: Row[], key: string): number | null {
  let sum = 0;
  let weight = 0;
  for (const row of rows) {
    const n = Math.max(0, num(row["n"]));
    const val = maybe(row[key]);
    if (val !== null && val > 0 && n > 0) {
      sum += val * n;
      weight += n;
    }
  }
  return weight > 0 ? sum / weight : null;
}

function summarizeModelCalls(modelCalls: Row[]) {
  let total = 0;
  let failed = 0;
  let cancelled = 0;
  let unknown = 0;
  for (const row of modelCalls) {
    const n = Math.max(0, num(row["n"]));
    total += n;
    const outcome = String(row["outcome"] ?? "").toLowerCase();
    if (outcome === "failed") {
      failed += n;
    } else if (outcome === "cancelled" || outcome === "canceled") {
      cancelled += n;
    } else if (!CALL_HEALTHY.has(outcome)) {
      unknown += n;
    }
  }
  return {
    total,
    failed,
    cancelled,
    unknown,
    weightedP50Sec: weightedPositiveAvg(modelCalls, "p50"),
    weightedTtftSec: weightedPositiveAvg(modelCalls, "ttft_p50"),
  };
}

function resolveUsageFromRows(
  u: ReturnType<typeof summarizeUsageRows>,
  t: ReturnType<typeof summarizeTasks>,
  firstTask: Row | undefined,
) {
  const usageReasoning =
    u.reasoning > 0 ? u.reasoning : Math.max(0, t.taskReasoning);
  const usageOutput = Math.max(u.output, usageReasoning);
  return {
    usageInput: u.input,
    usageCached: u.cached,
    usageUncached: u.uncached,
    usageOutput,
    usageReasoning,
    usageTotal: u.input + usageOutput,
    cacheHitRate: u.input > 0 ? (u.cached / u.input) * 100 : null,
    primaryModel: u.topModel || cleanOptionalText(firstTask?.["model"]),
    primaryEffort: u.topEffort || effortLabel(firstTask?.["effort"]),
  };
}

function resolveUsageTotals(
  hasUsageRows: boolean,
  u: ReturnType<typeof summarizeUsageRows>,
  t: ReturnType<typeof summarizeTasks>,
  firstTask: Row | undefined,
) {
  if (hasUsageRows) return resolveUsageFromRows(u, t, firstTask);
  return {
    usageInput: t.taskInput,
    usageCached: 0,
    usageUncached: t.taskInput,
    usageOutput: t.taskOutput,
    usageReasoning: t.taskReasoning,
    usageTotal: t.taskTotalTokens || t.taskInput + t.taskOutput,
    cacheHitRate: null,
    primaryModel: cleanOptionalText(firstTask?.["model"]),
    primaryEffort: effortLabel(firstTask?.["effort"]),
  };
}

export function computeSessionSummary(
  response: SessionResponse,
): SessionSummary {
  const { data } = response;
  const tasks = sessionRows(data, "tasks");
  const usage = sessionRows(data, "usage");
  const modelCalls = sessionRows(data, "model_calls");
  const counts = headCounts(data);
  const t = summarizeTasks(tasks);
  const u = summarizeUsageRows(usage);
  const m = summarizeModelCalls(modelCalls);
  const hasUsageRows = usage.length > 0;
  const resolved = resolveUsageTotals(hasUsageRows, u, t, tasks[0]);

  return {
    taskTotal: counts.taskTotal,
    callTotal: counts.callTotal,
    failedCalls: counts.failed,
    signalTotal: counts.signalTotal,
    safetyTotal: counts.safetyTotal,
    toolFailRate:
      counts.callTotal > 0 ? (counts.failed / counts.callTotal) * 100 : null,
    cleanTurns: t.cleanTurns,
    frictionTurns: t.frictionTurns,
    criticalTurns: t.criticalTurns,
    neutralTurns: t.neutralTurns,
    dominantRegime: t.dominantRegime,
    dominantRegimeCount: t.dominantRegimeCount,
    totalDurationSec: t.totalDurationSec,
    ...resolved,
    hasUsageRows,
    usageOperations: u.operations,
    modelCallsTotal: m.total,
    modelCallsFailed: m.failed,
    modelCallsCancelled: m.cancelled,
    modelCallsUnknown: m.unknown,
    weightedP50Sec: m.weightedP50Sec,
    weightedTtftSec: m.weightedTtftSec,
    editedTurns: t.editedTurns,
    verifiedEdits: t.verifiedEdits,
    verifiedEditRate:
      t.editedTurns > 0 ? (t.verifiedEdits / t.editedTurns) * 100 : null,
    abandonedRedTurns: t.abandonedRedTurns,
    assistantFrictionTurns: t.assistantFrictionTurns,
    labelledFollowUps: t.labelledFollowUps,
    projects: t.projects,
    multiDay: t.multiDay,
    firstStarted: formatFirstStarted(tasks),
  };
}

export type TokenSlice = {
  key: string;
  label: string;
  desc: string;
  color: string;
  tokens: number;
  sharePct: number;
  basisNote: string;
};

const shareNote = (part: number, whole: number, noun: string): string =>
  whole > 0 ? `${fmtPct((part / whole) * 100)} of ${noun}` : "of total";

export function buildTokenKindSlices(summary: SessionSummary): TokenSlice[] {
  const total = summary.usageTotal;
  if (total <= 0) return [];
  const hasReasoning = summary.usageReasoning > 0;
  const visibleOutput = Math.max(
    0,
    summary.usageOutput - summary.usageReasoning,
  );
  const candidates: Omit<TokenSlice, "sharePct">[] = [
    {
      key: "cached",
      label: "Cached input",
      desc: "Prompt tokens served from provider prompt cache (subset of input tokens).",
      color: "var(--color-cat-1)",
      tokens: summary.usageCached,
      basisNote: shareNote(summary.usageCached, summary.usageInput, "input"),
    },
    {
      key: "uncached",
      label: summary.hasUsageRows ? "Uncached input" : "Input tokens",
      desc: summary.hasUsageRows
        ? "Fresh input tokens not served from prompt cache (input minus cached)."
        : "Total model input tokens attributed to session turns.",
      color: "var(--color-cat-2)",
      tokens: summary.usageUncached,
      basisNote: shareNote(summary.usageUncached, summary.usageInput, "input"),
    },
    {
      key: "output",
      label: hasReasoning ? "Visible output" : "Output tokens",
      desc: hasReasoning
        ? "Generated completion tokens excluding reported reasoning tokens."
        : "Total generated model output tokens.",
      color: "var(--color-cat-3)",
      tokens: visibleOutput,
      basisNote: shareNote(visibleOutput, total, "total"),
    },
    {
      key: "reasoning",
      label: "Reasoning output",
      desc: "Internal thinking or reasoning tokens (subset of output tokens).",
      color: "var(--color-cat-4)",
      tokens: summary.usageReasoning,
      basisNote: shareNote(
        summary.usageReasoning,
        summary.usageOutput,
        "output",
      ),
    },
  ];
  return candidates
    .filter((item) => item.tokens > 0)
    .map((item) => ({ ...item, sharePct: (item.tokens / total) * 100 }))
    .toSorted((a, b) => b.tokens - a.tokens);
}

const SLICE_PALETTE = [
  "var(--color-cat-1)",
  "var(--color-cat-2)",
  "var(--color-cat-3)",
  "var(--color-cat-4)",
  "var(--color-cat-5)",
  "var(--color-cat-6)",
  "var(--color-cat-7)",
  "var(--color-cat-8)",
];

export type ModelUsageRow = {
  key: string;
  model: string;
  effort: string;
  label: string;
  color: string;
  operations: number;
  input: number;
  cached: number;
  cacheRate: number | null;
  output: number;
  reasoning: number | null;
  totalTokens: number;
  sharePct: number;
};

function aggregateTaskReasoning(tasks: Row[]) {
  const byModelEffort = new Map<string, number>();
  const byModel = new Map<string, number>();
  let total = 0;
  for (const task of tasks) {
    const r = Math.max(0, num(task["reasoning_tokens"]));
    if (r <= 0) continue;
    total += r;
    const model = cleanOptionalText(task["model"]) || "Unknown model";
    const effort = effortLabel(task["effort"]);
    const pairKey = `${model}\u0000${effort}`;
    byModelEffort.set(pairKey, (byModelEffort.get(pairKey) ?? 0) + r);
    byModel.set(model, (byModel.get(model) ?? 0) + r);
  }
  return { byModelEffort, byModel, total };
}

function foldTaskReasoningIntoModels(
  mapped: ModelUsageRow[],
  tasks: Row[],
): ModelUsageRow[] {
  const taskR = aggregateTaskReasoning(tasks);
  if (taskR.total <= 0) return mapped;
  const rowsPerModel = new Map<string, number>();
  for (const r of mapped) {
    rowsPerModel.set(r.model, (rowsPerModel.get(r.model) ?? 0) + 1);
  }
  return mapped.map((r) => {
    const exact = taskR.byModelEffort.get(`${r.model}\u0000${r.effort}`) ?? 0;
    const byMod =
      rowsPerModel.get(r.model) === 1 ? (taskR.byModel.get(r.model) ?? 0) : 0;
    const fallback = exact || byMod || (mapped.length === 1 ? taskR.total : 0);
    if (fallback <= 0) return r;
    const output = Math.max(r.output, fallback);
    return {
      ...r,
      output,
      reasoning: fallback,
      totalTokens: r.input + output,
    };
  });
}

export function buildModelUsageRows(
  usage: Row[],
  tasks?: Row[],
): ModelUsageRow[] {
  const rawMapped = usage.map((row, idx) => {
    const model = cleanOptionalText(row["model"]) || "Unknown model";
    const effort = effortLabel(row["effort"]);
    const input = Math.max(0, num(row["input"]));
    const cached = Math.min(input, Math.max(0, num(row["cached"])));
    const output = Math.max(0, num(row["output"]));
    const reasoning = maybe(row["reasoning"]);
    return {
      key: `${model}-${effort}-${idx}`,
      model,
      effort,
      label: `${model} (${effort})`,
      color: SLICE_PALETTE[idx % SLICE_PALETTE.length]!,
      operations: Math.max(0, num(row["operations"])),
      input,
      cached,
      cacheRate: input > 0 ? (cached / input) * 100 : null,
      output,
      reasoning,
      totalTokens: input + output,
      sharePct: 0,
    };
  });
  const hasUsageReasoning = rawMapped.some(
    (r) => r.reasoning !== null && r.reasoning > 0,
  );
  const mapped =
    !hasUsageReasoning && tasks && tasks.length > 0
      ? foldTaskReasoningIntoModels(rawMapped, tasks)
      : rawMapped;
  const grandTotal = mapped.reduce((sum, r) => sum + r.totalTokens, 0);
  return mapped
    .map((r) => ({
      ...r,
      sharePct: grandTotal > 0 ? (r.totalTokens / grandTotal) * 100 : 0,
    }))
    .toSorted((a, b) => b.totalTokens - a.totalTokens)
    .map((r, idx) => ({
      ...r,
      color: SLICE_PALETTE[idx % SLICE_PALETTE.length]!,
    }));
}

export function niceCeiling(values: number[], minCeiling: number): number {
  const peak = Math.max(minCeiling, ...values.filter(Number.isFinite));
  if (peak <= 0) return minCeiling;
  const mag = 10 ** Math.floor(Math.log10(peak));
  const norm = peak / mag;
  const step =
    norm <= 1.2 ? 1.2 : norm <= 2 ? 2 : norm <= 3 ? 3 : norm <= 5 ? 5 : 10;
  return Math.max(minCeiling, step * mag);
}

const DURATION_CEILINGS_SEC = [
  10, 20, 30, 60, 120, 240, 300, 600, 900, 1200, 1800, 2400, 3600, 5400, 7200,
  10800, 14400, 21600, 28800, 43200, 86400,
];

export function niceDurationCeiling(values: number[]): number {
  const peak = Math.max(10, ...values.filter(Number.isFinite));
  for (const step of DURATION_CEILINGS_SEC) {
    if (peak <= step) return step;
  }
  return Math.ceil(peak / 3600) * 3600;
}

function fmtAxisDuration(seconds: number): string {
  if (seconds <= 0) return "0 s";
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds >= 60 && seconds < 3600 && seconds % 60 === 0) {
    return `${seconds / 60} min`;
  }
  return fmtSeconds(seconds);
}

export function formatTrajectoryMetric(
  value: number,
  metric: TrajectoryMetric,
): string {
  if (metric === "tokens") return fmtTokens(value);
  if (metric === "duration") return fmtAxisDuration(value);
  return fmtCount(value);
}

export function formatTrajectoryAvg(
  value: number,
  metric: TrajectoryMetric,
): string {
  if (metric === "tokens") return `Avg ${fmtTokens(value)} tok`;
  if (metric === "duration") return `Avg ${fmtSeconds(value)}`;
  return `Avg ${fmtCount(value)} calls`;
}

export function splitTargetsList(raw: string): string[] {
  if (!raw) return [];
  return raw
    .split(/,\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}
export const rowInTurnWindow = (
  timestamp: unknown,
  tasks: Row[],
  turnIndex: number,
): boolean => {
  const ts = String(timestamp ?? "").slice(0, 19);
  const start = String(tasks[turnIndex]?.["started"] ?? "").slice(0, 19);
  if (!ts || !start) return false;
  const nextStart = String(tasks[turnIndex + 1]?.["started"] ?? "").slice(
    0,
    19,
  );
  return ts >= start && (!nextStart || ts < nextStart);
};

export const matchesSelectedTurn = (
  row: Row,
  idKey: "task_id" | "turn_id",
  tasks: Row[],
  selectedTurn: number | null,
): boolean => {
  if (selectedTurn === null) return true;
  const task = tasks[selectedTurn];
  if (!task) return true;
  const selectedTaskId = String(task["task_id"] ?? "");
  const rowTaskId = String(row[idKey] ?? "");
  if (selectedTaskId && rowTaskId) return rowTaskId === selectedTaskId;
  return rowInTurnWindow(row["at"], tasks, selectedTurn);
};

export const matchesCallFilters = (
  call: Row,
  outcomeFilter: string,
  tasks: Row[],
  selectedTurn: number | null,
): boolean => {
  if (outcomeFilter && String(call["outcome"] ?? "") !== outcomeFilter) {
    return false;
  }
  return matchesSelectedTurn(call, "task_id", tasks, selectedTurn);
};

export const signalTypeOf = (row: Row): string =>
  String(row["signal"] ?? row["signal_type"] ?? "");

export const matchesSignalFilters = (
  sig: Row,
  signalTypeFilter: string,
  tasks: Row[],
  selectedTurn: number | null,
): boolean => {
  if (signalTypeFilter && signalTypeOf(sig) !== signalTypeFilter) {
    return false;
  }
  return matchesSelectedTurn(sig, "turn_id", tasks, selectedTurn);
};

export const turnTimeBounds = (
  tasks: Row[],
  selectedTurn: number | null,
): { taskId: string; afterTs: string; beforeTs: string } => {
  if (selectedTurn === null) return { taskId: "", afterTs: "", beforeTs: "" };
  const task = tasks[selectedTurn];
  if (!task) return { taskId: "", afterTs: "", beforeTs: "" };
  return {
    taskId: String(task["task_id"] ?? ""),
    afterTs: String(task["started"] ?? "").slice(0, 19),
    beforeTs: String(tasks[selectedTurn + 1]?.["started"] ?? "").slice(0, 19),
  };
};

export interface PaginatedState {
  rows: Row[];
  total: number;
  offset: number;
  loading: boolean;
  error: string | null;
  setOffset: (next: number) => void;
}

export function buildSessionPageUrl(
  kind: "calls" | "signals" | "safety",
  args: {
    harness: string;
    session: string;
    offset: number;
    taskId: string;
    afterTs: string;
    beforeTs: string;
    outcome?: string;
    signalType?: string;
    eventFamily?: string;
    exposureTier?: string;
  },
): string {
  const query = new URLSearchParams({
    harness: args.harness,
    session: args.session,
    offset: String(args.offset),
    limit: String(SESSION_PAGE_SIZE),
  });
  if (args.taskId && kind !== "safety") {
    query.set(kind === "calls" ? "task_id" : "turn_id", args.taskId);
  }
  if (args.afterTs) query.set("after_ts", args.afterTs);
  if (args.beforeTs) query.set("before_ts", args.beforeTs);
  if (args.outcome) query.set("outcome", args.outcome);
  if (args.signalType) query.set("signal_type", args.signalType);
  if (args.eventFamily) query.set("event_family", args.eventFamily);
  if (args.exposureTier) query.set("exposure_tier", args.exposureTier);
  return `/api/session/${kind}?${query.toString()}`;
}

export function resolvePaginatedView(args: {
  needsServer: boolean;
  useInitial: boolean;
  initialRows: Row[];
  initialTotal: number;
  clientFiltered: Row[];
  serverData: { rows: Row[]; total: number } | null;
  offset: number;
  loading: boolean;
  error: string | null;
  setOffset: (next: number) => void;
}): PaginatedState {
  if (!args.needsServer) {
    return {
      rows: args.clientFiltered,
      total: args.clientFiltered.length,
      offset: 0,
      loading: false,
      error: null,
      setOffset: args.setOffset,
    };
  }
  if (args.useInitial) {
    return {
      rows: args.initialRows,
      total: args.initialTotal,
      offset: 0,
      loading: false,
      error: null,
      setOffset: args.setOffset,
    };
  }
  return {
    rows: args.serverData ? args.serverData.rows : args.initialRows,
    total: args.serverData ? args.serverData.total : args.initialTotal,
    offset: args.offset,
    loading: args.loading,
    error: args.error,
    setOffset: args.setOffset,
  };
}

export function nextSortState<K extends string>(
  current: { key: K; dir: SortDir } | null,
  clicked: K,
  defaultDir: SortDir,
): { key: K; dir: SortDir } | null {
  if (!current || current.key !== clicked) {
    return { key: clicked, dir: defaultDir };
  }
  if (current.dir === defaultDir) {
    return { key: clicked, dir: defaultDir === "desc" ? "asc" : "desc" };
  }
  return null;
}

export function sortAria(
  active: boolean,
  dir: SortDir | undefined,
): "ascending" | "descending" | "none" {
  if (!active || !dir) return "none";
  return dir === "asc" ? "ascending" : "descending";
}

export function sortMark(active: boolean, dir: SortDir | undefined): string {
  if (!active || !dir) return "↕";
  return dir === "asc" ? "▲" : "▼";
}

export function matchesTextQuery(fields: unknown[], query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((f) =>
    String(f ?? "")
      .toLowerCase()
      .includes(needle),
  );
}

export function compareNumbersNullable(
  a: number | null,
  b: number | null,
  mult: number,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return mult * (a - b);
}

export function compareStringsEmptyLast(
  a: string,
  b: string,
  mult: number,
): number {
  if (a === "" && b === "") return 0;
  if (a === "") return 1;
  if (b === "") return -1;
  return mult * a.localeCompare(b);
}
