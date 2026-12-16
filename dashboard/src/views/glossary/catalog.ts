import {
  ACTIVITY_CATEGORIES,
  ACTIVITY_CATEGORY_CLASSES,
  DEFAULT_BUCKET_CLASS,
  VIEW_IDS,
  type Alignment,
  type Registry,
  type SignalDefinition,
  type SignalExclusion,
  type SignalRoute,
  type SignalSupport,
  type ViewId,
} from "../../contracts";
import {
  bucketClassLabel,
  plain,
  sentenceCase,
  VERIFY_DEPTH_LABELS,
} from "../../format";
import { enabledHarnesses, isHidden } from "../../harness-scope";
import { SIGNAL_SUMMARIES } from "./summaries";
import { SAFETY_CONCEPTS } from "./safety-concepts";

export type GlossaryTab = "signals" | "concepts" | "excluded";

export const GLOSSARY_TABS: readonly { id: GlossaryTab; label: string }[] = [
  { id: "signals", label: "Signal definitions" },
  { id: "concepts", label: "Core concepts" },
  { id: "excluded", label: "Excluded signals" },
];

export const VIEW_DISPLAY_NAME: Record<ViewId, string> = {
  overview: "Overview",
  verification: "Verification",
  instruction: "Instruction",
  tools: "Tools",
  models: "Models",
  context: "Context",
  friction: "Friction",
  cost: "Cost",
  safety: "Safety",
  pipeline: "Health",
};

export const viewDisplayName = (view: string): string =>
  (VIEW_IDS as readonly string[]).includes(view)
    ? VIEW_DISPLAY_NAME[view as ViewId]
    : sentenceCase(view);

export const viewOrderRank = (view: string): number => {
  const idx = (VIEW_IDS as readonly string[]).indexOf(view);
  return idx === -1 ? VIEW_IDS.length : idx;
};

export const displayHarnessName = (harness: string, label?: string): string => {
  if (harness === "oh-my-pi" || label === "omp") return "Oh-My-Pi";
  if (label) return label;
  const map: Record<string, string> = {
    "antigravity-cli": "Antigravity CLI",
    "claude-code": "Claude Code",
    "codex-app-server": "Codex app-server",
    codex_cli_rs: "Codex CLI",
    codex_exec: "Codex exec",
  };
  return map[harness] ?? sentenceCase(harness);
};

export type ConceptTerm = {
  id: string;
  title: string;
  theme: ViewId;
  shortSummary: string;
  summary: string;
  detail: string;
};

const describeActivityCategories = (): string => {
  const categories = ACTIVITY_CATEGORIES.map((category) => {
    const members = ACTIVITY_CATEGORY_CLASSES[category]
      .map((cls) => bucketClassLabel(cls))
      .join(", ");
    const defaultTag = category === DEFAULT_BUCKET_CLASS ? " (default)" : "";
    return `${bucketClassLabel(category)}${defaultTag}: ${members}`;
  }).join("; ");
  return `Activity categories group attributed work classes — ${categories}. Use ${bucketClassLabel("all")} to include every attributed category, and toggle Unattributed → Included for the full unfiltered scope including Unattributed work.`;
};

export type TrendThresholdRule = {
  label: string;
  detail: string;
};

export const TREND_THRESHOLD_RULES: readonly TrendThresholdRule[] = [
  {
    label: "Windows & minimum history",
    detail:
      "Compares the trailing 14 days against the prior 42 days (in Calendar UTC or Active-day mode). Requires at least 20 tasks and 14 active days combined; below either floor, the badge stays Insufficient history.",
  },
  {
    label: "Statistical gates",
    detail:
      "Runs a two-sided Mann-Kendall monotonic trend test (alpha = 0.05, so p < 0.05) across the daily series and checks whether 95% Wilson confidence intervals (or 95% weighted ratio intervals for continuous-weighted rates) separate between the 14d recent and 42d prior windows.",
  },
  {
    label: "Rate thresholds (Worsening / Improving)",
    detail:
      "A rate metric leaves Stable when the recent-vs-prior shift is backed by non-overlapping 95% Wilson CIs, Mann-Kendall p < 0.05, or a practical shift of at least 30% relative AND at least 5 percentage points (pp) absolute.",
  },
  {
    label: "Resolved badge (including low non-zero rates)",
    detail:
      "An improving rate metric is badged Resolved when it drops by at least 70% relative to the prior 42d baseline, OR drops by at least 50% relative and lands at or below 5%. That is why a low non-zero rate like 1.4% can be badged Resolved: it fell by half or more into the <= 5% low-noise band rather than needing literal 0%.",
  },
  {
    label: "Continuous metrics",
    detail:
      "Non-rate metrics (such as tokens/task or duration) become Worsening at Mann-Kendall p < 0.05 or >= +25% relative worsening, Improving at p < 0.05 or >= -20% relative improvement, and Resolved at >= -50% relative improvement.",
  },
  {
    label: "Episodic spike",
    detail:
      "Overrides the base trend when outlier days are isolated to at most max(3 days, 15% of active days): for rates, spike days reach at least max(3x overall median, median + 25 pp) while recent-vs-prior median drift stays <= 8 pp; for continuous metrics, spike days reach at least median + 3.5 MAD-scaled sigma while median drift stays within 1 sigma. Prior-only spikes do not override a recent Resolved rate.",
  },
];

export const CORE_CONCEPTS: readonly ConceptTerm[] = [
  {
    id: "term-longitudinal-trends",
    title: "Longitudinal trend states",
    theme: "overview",
    shortSummary: "Recent 14d vs. prior 42d trend classification rules",
    summary:
      "Longitudinal trend classification comparing the most recent 14 days against the prior 42 days in calendar or active-day window mode.",
    detail:
      "States: Resolved, Improving, Stable, Worsening, Episodic spike, and Insufficient history. Floors: >= 20 tasks and >= 14 active days. Gates: Mann-Kendall alpha = 0.05 (p < 0.05), non-overlapping 95% Wilson CIs, or rate shift >= 30% relative AND >= 5 pp absolute. Resolved triggers at >= 70% drop OR >= 50% drop to <= 5% (so a low non-zero rate like 1.4% can be badged Resolved). Continuous metrics use +25% (Worsening), -20% (Improving), and -50% (Resolved). Episodic spike applies when <= 15% of active days (min cap 3 days) hit >= 3x median or median + 25 pp (rates, median drift <= 8 pp) or median + 3.5 MAD sigma (continuous).",
  },
  {
    id: "term-project-bucket",
    title: "Project bucket",
    theme: "overview",
    shortSummary: "Canonical repository or workspace anchor",
    summary:
      "Canonical repository or workspace anchor grouping tasks across harnesses and machines.",
    detail:
      "Derived from Git repository identity or normalized workspace root so longitudinal trends compare like-for-like work.",
  },
  {
    id: "term-bucket-class",
    title: "Bucket class and activity categories",
    theme: "overview",
    shortSummary: "Activity categories and work-tier filters",
    summary: `Three activity categories (${ACTIVITY_CATEGORIES.map((category) => bucketClassLabel(category)).join(", ")}; default: ${bucketClassLabel(DEFAULT_BUCKET_CLASS)}) built over nine bucket classes.`,
    detail: describeActivityCategories(),
  },
  {
    id: "term-verify-depth",
    title: "Verification depth",
    theme: "verification",
    shortSummary: "Highest check tier after final source edit",
    summary:
      "Highest verification tier reached after the final source edit in a task.",
    detail:
      "Ordered from Full gate green, Unit tests green, Type check green, Lint only, and Remote CI down to Failed verification, Stale verification, and No verification.",
  },
  {
    id: "term-behavioral-regime",
    title: "Behavioral regime",
    theme: "friction",
    shortSummary: "Mutually exclusive workflow pattern of a task",
    summary:
      "Mutually exclusive workflow classification summarizing how a task unfolded.",
    detail:
      "Distinguishes verified clean edits, clean execution, and recovered errors from blind edits, unverified edits, verification thrash, abandoned red checks, environment or tool friction, clarification turns, and cache cliffs.",
  },
  {
    id: "term-outcome-state",
    title: "Outcome state",
    theme: "friction",
    shortSummary: "Terminal outcome hierarchy per task",
    summary:
      "Terminal outcome hierarchy capturing how a task ended across user signals, tool states, and Jev prompt labels.",
    detail:
      "Values: Corrected (frustrated), Corrected, Interrupted, Errored, Abandoned red verify, Ended on failed tool, Steered, Frustrated, Continued, Censored, Clean accepted, and Accepted.",
  },
  {
    id: "term-structural-clean",
    title: "Structural clean",
    theme: "models",
    shortSummary: "Outcome-free provenance and timing hygiene filter",
    summary:
      "Outcome-free provenance, volume, timing, and input-structure hygiene filter separating genuine interactive work from synthetic or automated noise.",
    detail:
      "Excludes Codex exec runs, test or smoke watchdog fixtures, clone sessions, and rapid-fire, scheduled, burst, or zero-output noise; intentionally never checks task outcomes so failure and correction rates remain unbiased.",
  },
  {
    id: "term-friction-target",
    title: "Friction target",
    theme: "friction",
    shortSummary: "Separates assistant from tool friction",
    summary:
      "Prompt classification attribution separating assistant mistakes from environment, tooling, or external user friction.",
    detail:
      "Allows Assistant correction rate to exclude environment or external friction that the model did not cause.",
  },
  {
    id: "term-proactive-gap",
    title: "Proactive gap",
    theme: "friction",
    shortSummary: "Follow-up flagging an omitted next step",
    summary:
      "Prompt judgment marking when the user's next prompt flagged an obvious next step the agent omitted.",
    detail:
      "Evaluated on follow-up prompts for labelled tasks to measure proactive follow-through.",
  },
  {
    id: "term-jev-decisions",
    title: "Jev decisions",
    theme: "pipeline",
    shortSummary: "Structured prompt classification runs",
    summary:
      "Prompt classification runs evaluating structured judgments across choice, binary, and score primitives.",
    detail:
      "Tracked on Health with decision volume, attempts and retry rate, latency percentiles, rubric coverage, per-judgment trigger rates, and failure reasons.",
  },
  {
    id: "term-sidecar-judges",
    title: "Sidecar judges",
    theme: "pipeline",
    shortSummary: "Out-of-band guardrail LLM monitors",
    summary:
      "Out-of-band LLM judges monitoring guardrails and execution quality alongside primary agent sessions.",
    detail:
      "Tracked on Health and Cost by judge kind, call volume, non-noop fire rate, and runtime.",
  },
  {
    id: "term-token-spend",
    title: "Token volume",
    theme: "cost",
    shortSummary: "Input plus output tokens across tasks",
    summary:
      "Model token consumption measured as input tokens plus output tokens across root tasks, subagents, errored tasks, and sessions.",
    detail:
      "Used consistently across Overview, Models, Cost, and Session instead of aggregate USD estimates because raw token totals mix cached input (~97%), uncached input/output, and subscription plans (Max/Pro/Enterprise). Use CLI diagnose session for per-session USD estimates.",
  },
  {
    id: "term-harness",
    title: "Harness",
    theme: "overview",
    shortSummary: "Coding-agent runtime emitting telemetry",
    summary:
      "An AI coding-agent client or runtime (such as Claude Code, Codex app-server, Codex CLI, Codex exec, Oh-My-Pi, or Antigravity CLI) instrumented for telemetry.",
    detail:
      "Each harness emits signals via OpenTelemetry logs/spans, activity hooks, or both; the Coverage grid tracks exact per-harness signal alignment.",
  },
  {
    id: "term-cache-cliffs",
    title: "Cache cliffs",
    theme: "context",
    shortSummary: "Sharp prompt-cache hit-rate drops mid-session",
    summary:
      "Tasks experiencing a sudden collapse in prompt-cache hit rate that forces large uncached input re-reads.",
    detail:
      "Typically triggered by prompt prefix invalidation, TTL expiry, model switching, or context compaction; tracked on Context and Overview Cost & drag.",
  },
  {
    id: "term-context-compactions",
    title: "Context compactions",
    theme: "context",
    shortSummary: "Conversation history summarization events",
    summary:
      "Explicit harness compaction calls or inferred prompt-token drops when a session compresses prior history to fit within context limits.",
    detail:
      "Tracked separately as explicit vs. inferred compactions without double-counting, on Context and Instruction.",
  },
  {
    id: "term-replication-gap",
    title: "Replication gap",
    theme: "overview",
    shortSummary: "Spread between best and worst qualifying repos",
    summary:
      "The percentage-point gap between the cleanest (Best) and highest-failure (Worst) qualifying projects for a theme in the recent window.",
    detail:
      "Highlights where practices already succeeding in one repository (such as AGENTS.md rules or pre-commit hooks) can be replicated across lagging repositories.",
  },
  {
    id: "term-window-mode",
    title: "Window mode (Active vs. Calendar)",
    theme: "overview",
    shortSummary: "Calendar days vs. active coding days comparator",
    summary:
      "Controls whether longitudinal 14d vs. prior 42d trend comparisons count consecutive UTC calendar dates or only days with qualifying activity.",
    detail:
      "Calendar mode reflects real wall-clock cadence; Active-day mode prevents quiet weekends or sparse repos from diluting 14-day baselines.",
  },
  {
    id: "term-idle-bridge",
    title: "Idle bridge",
    theme: "overview",
    shortSummary: "Dashed line spanning zero-activity calendar days",
    summary:
      "A dashed connector across calendar days with zero recorded tasks or prompts on daily rate charts.",
    detail:
      "Signals that no measurements occurred on intervening UTC dates rather than implying a 0% failure or correction rate.",
  },
  {
    id: "term-subagent-delegation",
    title: "Subagent delegation",
    theme: "models",
    shortSummary: "Worker sessions spawned from a root task",
    summary:
      "Child agent invocations spawned by a root task to parallelize research, edits, or checks.",
    detail:
      "Tracked on Models and Cost via delegated root tasks, raw delegation calls, and subagent token share; some harnesses record delegations without splitting subagent tokens from root totals.",
  },
  {
    id: "term-gate-bypasses",
    title: "Gate bypasses",
    theme: "verification",
    shortSummary: "Shell commands skipping commit or hook checks",
    summary:
      "Shell invocations that explicitly bypass pre-commit or git verification hooks (such as git --no-verify, --no-gpg-sign, HUSKY=0, or SKIP=).",
    detail:
      "Excludes non-shell file edits and benign read/search/test commands mentioning those flags as text.",
  },
  {
    id: "term-policy-denials",
    title: "Policy denials",
    theme: "verification",
    shortSummary: "Tool calls blocked by harness safety policies",
    summary:
      "Tool invocations rejected before execution by a harness policy, sandbox rule, or permission hook.",
    detail:
      "Availability depends on harness support (tracked in Coverage grid); absence on unsupported harnesses does not mean zero blocked attempts.",
  },
  {
    id: "term-unattributed-work",
    title: "Unattributed work",
    theme: "overview",
    shortSummary: "Sessions without a matched project repository",
    summary:
      "Telemetry from sessions whose working directory could not be mapped to a known repository or project bucket.",
    detail:
      "Excluded by default to keep project baselines clean; toggle Unattributed → Included in the top filter bar to audit all traffic.",
  },
  ...SAFETY_CONCEPTS,
];

export type AlignmentSpec = {
  glyph: string;
  swatch: string;
  shortLabel: string;
  keyLabel: string;
  rank: number;
};

export const ALIGNMENT_ORDER: readonly Alignment[] = [
  "aligned",
  "differs",
  "not applicable",
  "not emitted",
];

export const ALIGNMENT_SPEC: Record<Alignment, AlignmentSpec> = {
  aligned: {
    glyph: "✓",
    swatch: "var(--color-status-healthy)",
    shortLabel: "Aligned",
    keyLabel: "Aligned — matches canonical formula",
    rank: 0,
  },
  differs: {
    glyph: "▲",
    swatch: "var(--color-status-alignment-differs)",
    shortLabel: "Differs",
    keyLabel: "Differs — partial or alternate source",
    rank: 1,
  },
  "not applicable": {
    glyph: "○",
    swatch: "var(--color-status-not-emitted)",
    shortLabel: "Not applicable",
    keyLabel: "Not applicable — harness omits concept",
    rank: 2,
  },
  "not emitted": {
    glyph: "◇",
    swatch: "var(--color-text-2)",
    shortLabel: "Not emitted",
    keyLabel: "Not emitted — expected but absent",
    rank: 3,
  },
};

export const alignmentClass = (alignment: string): string =>
  alignment.replaceAll(" ", "-");

const CODE_REPLACEMENTS: readonly [RegExp, string][] = [
  [/\bselect_logs\.sql\b/g, "log-selection sanitization policy"],
  [/\btranscript\.jsonl\b/g, "transcript log"],
  [/\bcount\(\)/gi, "Count"],
  [/\bOTEL_LOG_USER_PROMPTS\b/g, "prompt-logging setting"],
  [/\bPLANNER_RESPONSE\b/g, "planner response"],
  [/\bUSER_CANCELED\b/g, "user cancelled"],
  [/\bROLLUP\(harness\)/g, "all-harness total"],
  [/\bmax\(ts\)/gi, "latest timestamp"],
  [/\bmin\(ts\)/gi, "earliest timestamp"],
  [/\bexecute_tool\s+<tool>/g, "Tool execution"],
  [/\bPreToolUse\s+to\s+PostToolUse\b/g, "pre-tool hook to post-tool hook"],
  [/\bPreInvocation\s+to\s+Stop\b/g, "pre-invocation hook to stop hook"],
  [/\bPreInvocation\b/g, "pre-invocation hook"],
  [/\babandoned_red_verify\s*=\s*1\b/g, "an abandoned red verification"],
  [/\blast_verify_passed\s*=\s*0\b/g, "the last verification check failed"],
  [/\bpost_edit_vcs_diff\s*=\s*1\b/g, "a post-edit VCS diff check"],
  [/\bcache_cliff\s*=\s*1\b/g, "a mid-session cache cliff"],
  [/\bhas_error_burst\s*=\s*1\b/g, "a tool error burst"],
  [/\berrored\s*=\s*1\b/g, "an execution error"],
  [/\b([a-z]+)\.\*/g, "$1"],
  [/\bimproving_resolved\b/g, "Resolved"],
  [/\bimproving_partial\b/g, "Improving"],
  [/\bpersistent_flat\b/g, "Stable"],
  [/\bworsening_emerging\b/g, "Worsening"],
  [/\bepisodic_spike\b/g, "Spike"],
  [/\binsufficient_history\b/g, "Insufficient history"],
  [/\bantigravity-cli\b/g, "Antigravity CLI"],
  [/\bagy-otel\b/g, "Antigravity OTel"],
  [/\bclaude-code\b|\bclaude_code\b/g, "Claude Code"],
  [/\bcodex-app-server\b/g, "Codex app-server"],
  [/\bcodex_cli_rs\b/g, "Codex CLI"],
  [/\bcodex_exec\b/g, "Codex exec"],
  [/\boh-my-pi\b|\bomp\b/g, "Oh-My-Pi"],
  [/\bintrospection\.([a-z0-9_]+)\b/g, "$1"],
  [/\bsystem\.([a-z0-9_]+)\b/g, "$1"],
  [/\b(?:pi\.)?gen_ai\.([a-z0-9_.-]+)\b/g, "$1"],
  [/\b(?:agy|codex|claude|x)\.([a-z0-9_.-]+)\b/g, "$1"],
];

const VERIFY_DEPTH_REGEX = new RegExp(
  `\\b(${Object.keys(VERIFY_DEPTH_LABELS).join("|")})\\b`,
  "g",
);

const replaceRemainingDotPaths = (text: string): string =>
  text.replace(/\b([a-z][a-z0-9_-]*)\.([a-z_][a-z0-9_.-]*)\b/g, (match) => {
    if (match === "e.g" || match === "i.e") return match;
    if (/^(?:AGENTS|CLAUDE|SKILL)\.md$/i.test(match)) return match;
    return match.replaceAll(".", " ").replaceAll("_", " ");
  });

export function humanizeRegistryText(raw: string): string {
  let out = plain(raw);
  out = out.replace(
    VERIFY_DEPTH_REGEX,
    (key) => VERIFY_DEPTH_LABELS[key as keyof typeof VERIFY_DEPTH_LABELS],
  );
  for (const [pattern, replacement] of CODE_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  out = replaceRemainingDotPaths(out);
  out = out.replace(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g, (token) =>
    token.replaceAll("_", " "),
  );
  return out.replace(/\s+/g, " ").trim();
}

const capitalizeFirst = (text: string): string =>
  text.length === 0 ? text : text[0]!.toUpperCase() + text.slice(1);

export function summarizeFormula(formula: string, signal?: string): string {
  if (signal && signal in SIGNAL_SUMMARIES) return SIGNAL_SUMMARIES[signal]!;
  const cleaned = capitalizeFirst(humanizeRegistryText(formula));
  const firstSentence = cleaned.split(/\.\s+/)[0] ?? cleaned;
  const trimmed = firstSentence.replace(/\([^)]*$/, "").trim();
  if (trimmed.length <= 58) return trimmed.replace(/[.,;:\s]+$/, "");
  const slice = trimmed.slice(0, 57);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= 20 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:\s]+$/, "")}…`;
}

export function summarizeExclusionReason(entry: SignalExclusion): string {
  if (entry.signal === "friction.feedback_survey") {
    return "Self-selected survey popups excluded from friction trends";
  }
  if (entry.signal === "pipeline.guardian_probe") {
    return "Synthetic policy-probe traffic excluded at load time";
  }
  const cleaned = capitalizeFirst(humanizeRegistryText(entry.reason));
  if (cleaned.length <= 64) return cleaned;
  const slice = cleaned.slice(0, 63);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= 24 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:\s]+$/, "")}…`;
}

const UNIT_LABELS: Record<string, string> = {
  "%": "Rate (%)",
  "tokens/s": "Tokens/s",
  seconds: "Seconds",
  tokens: "Tokens",
  calls: "Calls",
  tasks: "Tasks",
  prompts: "Prompts",
  rows: "Rows",
  events: "Events",
  operations: "Operations",
  sessions: "Sessions",
  steps: "Steps",
  runs: "Runs",
  probes: "Probes",
  decisions: "Decisions",
  outcomes: "Outcomes",
  loads: "Loads",
  attempts: "Attempts",
  signature: "Signature",
  signatures: "Signatures",
  status: "Status",
  state: "State",
  check: "Check",
  level: "Level",
};

export const humanizeUnit = (unit: string): string =>
  UNIT_LABELS[unit] ?? sentenceCase(unit);

const ROUTE_SUFFIX_LABELS: Record<string, string> = {
  chat: "Model chat span",
  execute_tool: "Tool execution span",
  subagent: "Subagent delegation span",
  turn: "Root turn span",
  user_prompt: "User prompt log",
  usage: "Usage event stream",
  api_error: "API error log",
  hook_execution: "Lifecycle hook execution",
  interaction: "Interaction turn span",
  llm_request: "Model request span",
  sidecar_judge: "Sidecar judge span",
  tool_decision: "Tool approval decision",
  tool_result: "Tool result log",
  agent_communication: "Agent communication log",
  agent_spawn: "Subagent spawn event",
  handle_responses: "Response handler span",
  interrupt: "User interrupt signal",
  response_completed: "Completed response stream",
  sampling: "Sampling request span",
  sandbox_outcome: "Sandbox outcome log",
  skill_invocation: "Skill invocation log",
  sse_event: "Streaming usage event",
  steer: "Mid-turn steer signal",
  try_sampling: "Sampling attempt span",
};

export function humanizeRouteName(route: string): string {
  const parts = route.split(".");
  const suffix = parts.slice(1).join("_") || route;
  return ROUTE_SUFFIX_LABELS[suffix] ?? sentenceCase(suffix);
}

export const humanizeRouteSource = (source: SignalRoute["source"]): string => {
  if (source === "spans") return "OpenTelemetry spans";
  if (source === "logs") return "OpenTelemetry logs";
  return "Lifecycle hook events";
};

export function enabledHarnessSet(
  registry: Pick<Registry, "harnesses">,
): Set<string> {
  return new Set<string>(enabledHarnesses(registry));
}

export function buildSupportBySignal(
  support: Registry["support"],
  enabledIds?: ReadonlySet<string>,
): Map<string, SignalSupport[]> {
  const map = new Map<string, SignalSupport[]>();
  for (const entry of support) {
    if (enabledIds && !enabledIds.has(entry.harness)) continue;
    const list = map.get(entry.signal) ?? [];
    list.push(entry);
    map.set(entry.signal, list);
  }
  return map;
}

export function countSignalAlignments(
  supportRows: SignalSupport[],
): { alignment: Alignment; count: number }[] {
  const counts = new Map<Alignment, number>();
  for (const entry of supportRows) {
    counts.set(entry.alignment, (counts.get(entry.alignment) ?? 0) + 1);
  }
  return ALIGNMENT_ORDER.filter((key) => (counts.get(key) ?? 0) > 0).map(
    (key) => ({ alignment: key, count: counts.get(key)! }),
  );
}

export function alignmentSortScore(
  def: SignalDefinition,
  supportRows: SignalSupport[],
): number {
  if (def.scope === "system") return -1;
  let score = 0;
  for (const entry of supportRows) {
    if (entry.alignment === "aligned") score += 100;
    else if (entry.alignment === "differs") score += 10;
    else if (entry.alignment === "not applicable") score += 1;
  }
  return score;
}

export function presentAlignmentKeys(
  signals: SignalDefinition[],
  supportBySignal: Map<string, SignalSupport[]>,
): Alignment[] {
  const seen = new Set<Alignment>();
  for (const def of signals) {
    if (def.scope !== "harness") continue;
    for (const row of supportBySignal.get(def.signal) ?? []) {
      seen.add(row.alignment);
    }
  }
  return ALIGNMENT_ORDER.filter((key) => seen.has(key));
}

export type SummaryMetrics = {
  totalSignals: number;
  harnessSignals: number;
  systemSignals: number;
  visibleHarnessSignals: number;
  enabledHarnesses: number;
  supportRows: number;
  routeCount: number;
  coverageGridCells: number;
  hiddenHarnessSignals: number;
  alignedRoutes: number;
  differsRoutes: number;
  notApplicableRoutes: number;
  notEmittedRoutes: number;
  alignedSharePct: number;
  conceptCount: number;
  viewCount: number;
  excludedCount: number;
};

function countAllAlignments(support: Registry["support"]) {
  let aligned = 0;
  let differs = 0;
  let notApplicable = 0;
  let notEmitted = 0;
  for (const row of support) {
    if (row.alignment === "aligned") aligned += 1;
    else if (row.alignment === "differs") differs += 1;
    else if (row.alignment === "not applicable") notApplicable += 1;
    else notEmitted += 1;
  }
  return { aligned, differs, notApplicable, notEmitted };
}

export function computeSummaryMetrics(registry: Registry): SummaryMetrics {
  const totalSignals = registry.signals.length;
  const harnessSignals = registry.signals.filter(
    (s) => s.scope === "harness",
  ).length;
  const enabledIds = enabledHarnessSet(registry);
  const enabledCount = enabledIds.size;
  const visibleHarness = registry.signals.filter(
    (s) => s.scope === "harness" && !isHidden(registry, s.signal),
  ).length;
  const enabledSupport = registry.support.filter((row) =>
    enabledIds.has(row.harness),
  );
  const supportRows = enabledSupport.length;
  const counts = countAllAlignments(enabledSupport);
  const enabledRoutes = registry.routes.filter((row) =>
    enabledIds.has(row.harness),
  ).length;
  return {
    totalSignals,
    harnessSignals,
    systemSignals: totalSignals - harnessSignals,
    visibleHarnessSignals: visibleHarness,
    enabledHarnesses: enabledCount,
    supportRows,
    routeCount: enabledRoutes,
    coverageGridCells: visibleHarness * enabledCount,
    hiddenHarnessSignals: harnessSignals - visibleHarness,
    alignedRoutes: counts.aligned,
    differsRoutes: counts.differs,
    notApplicableRoutes: counts.notApplicable,
    notEmittedRoutes: counts.notEmitted,
    alignedSharePct: supportRows > 0 ? (counts.aligned / supportRows) * 100 : 0,
    conceptCount: CORE_CONCEPTS.length,
    viewCount: new Set(registry.signals.map((s) => s.view)).size,
    excludedCount: registry.exclusions.length,
  };
}

export type SearchMatchItem = {
  id: string;
  kind: "Concept" | "Signal" | "Excluded";
  title: string;
  theme: ViewId;
  themeLabel: string;
  summary: string;
  rank: number;
  matchLabel: string | null;
  matchSnippet: string | null;
  signalDef?: SignalDefinition;
  concept?: ConceptTerm;
  exclusion?: SignalExclusion;
};

function titleMatchRank(title: string, query: string): number {
  const lower = title.toLowerCase();
  if (lower === query) return 400;
  if (lower.startsWith(query)) return 300;
  const words = lower.split(/[^a-z0-9]+/);
  if (words.some((w) => w.startsWith(query))) return 250;
  if (lower.includes(query)) return 200;
  return 0;
}

function snapStartWord(text: string, rawStart: number): number {
  if (rawStart <= 0) return 0;
  const nextSpace = text.indexOf(" ", rawStart);
  return nextSpace !== -1 && nextSpace - rawStart < 14
    ? nextSpace + 1
    : rawStart;
}

function snapEndWord(text: string, rawEnd: number): number {
  if (rawEnd >= text.length) return text.length;
  const prevSpace = text.lastIndexOf(" ", rawEnd);
  return prevSpace > 0 && rawEnd - prevSpace < 14 ? prevSpace : rawEnd;
}

function buildSnippet(text: string, query: string): string {
  const clean = humanizeRegistryText(text);
  const lower = clean.toLowerCase();
  const idx = lower.indexOf(query);
  if (idx === -1) {
    return clean.length > 100 ? `${clean.slice(0, 99)}…` : clean;
  }
  const start = snapStartWord(clean, Math.max(0, idx - 32));
  const end = snapEndWord(
    clean,
    Math.min(clean.length, idx + query.length + 52),
  );
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

function findSignalBodyMatch(
  def: SignalDefinition,
  supportRows: SignalSupport[],
  query: string,
): { label: string; snippet: string } | null {
  if (def.question.toLowerCase().includes(query)) {
    return { label: "Question", snippet: buildSnippet(def.question, query) };
  }
  const humanFormula = humanizeRegistryText(def.formula);
  if (
    def.formula.toLowerCase().includes(query) ||
    humanFormula.toLowerCase().includes(query)
  ) {
    return { label: "Formula", snippet: buildSnippet(humanFormula, query) };
  }
  for (const row of supportRows) {
    const label = displayHarnessName(row.harness, row.harness_label);
    const routeName = humanizeRouteName(row.route);
    const hay = `${row.route} ${routeName} ${label} ${row.note}`.toLowerCase();
    if (hay.includes(query)) {
      const snippetSource = row.note
        ? humanizeRegistryText(row.note)
        : routeName;
      return {
        label: `Route (${label})`,
        snippet: buildSnippet(snippetSource, query),
      };
    }
  }
  if (
    def.signal.toLowerCase().includes(query) ||
    viewDisplayName(def.view).toLowerCase().includes(query)
  ) {
    return {
      label: "Theme",
      snippet: `${viewDisplayName(def.view)} · ${summarizeFormula(def.formula, def.signal)}`,
    };
  }
  return null;
}

function resolveConceptMatchMeta(
  concept: ConceptTerm,
  themeLabel: string,
  bodyText: string,
  q: string,
): {
  rank: number;
  matchLabel: string | null;
  matchSnippet: string | null;
} | null {
  const tRank = titleMatchRank(concept.title, q);
  if (tRank > 0)
    return { rank: tRank + 10, matchLabel: null, matchSnippet: null };
  if (bodyText.toLowerCase().includes(q)) {
    return {
      rank: 120,
      matchLabel: "Definition",
      matchSnippet: buildSnippet(bodyText, q),
    };
  }
  const inTheme =
    concept.theme.toLowerCase().includes(q) ||
    themeLabel.toLowerCase().includes(q);
  if (!inTheme) return null;
  return {
    rank: 105,
    matchLabel: "Theme",
    matchSnippet: `${themeLabel} · ${concept.shortSummary}`,
  };
}

function toConceptSearchMatch(
  concept: ConceptTerm,
  q: string,
): SearchMatchItem | null {
  const themeLabel = viewDisplayName(concept.theme);
  const bodyText = `${concept.shortSummary} ${concept.summary} ${concept.detail}`;
  const meta = resolveConceptMatchMeta(concept, themeLabel, bodyText, q);
  if (!meta) return null;
  return {
    id: concept.id,
    kind: "Concept",
    title: concept.title,
    theme: concept.theme,
    themeLabel,
    summary: concept.shortSummary,
    ...meta,
    concept,
  };
}

function searchConcepts(
  q: string,
  viewFilter: string,
  alignmentFilter: string,
): SearchMatchItem[] {
  if (alignmentFilter) return [];
  const results: SearchMatchItem[] = [];
  for (const concept of CORE_CONCEPTS) {
    if (viewFilter && concept.theme !== viewFilter) continue;
    const hit = toConceptSearchMatch(concept, q);
    if (hit) results.push(hit);
  }
  return results;
}

function signalMatchesScopeFilters(
  def: SignalDefinition,
  supportRows: SignalSupport[],
  viewFilter: string,
  alignmentFilter: string,
): boolean {
  if (viewFilter && def.view !== viewFilter) return false;
  if (!alignmentFilter) return true;
  return (
    def.scope === "harness" &&
    supportRows.some((r) => r.alignment === alignmentFilter)
  );
}

function toSignalSearchMatch(
  def: SignalDefinition,
  supportRows: SignalSupport[],
  q: string,
): SearchMatchItem | null {
  const tRank = titleMatchRank(def.title, q);
  const body = tRank > 0 ? null : findSignalBodyMatch(def, supportRows, q);
  if (tRank === 0 && !body) return null;
  const summary = summarizeFormula(def.formula, def.signal);
  const snippet = summary.toLowerCase().includes(q) ? null : body;
  return {
    id: def.signal,
    kind: "Signal",
    title: def.title,
    theme: def.view,
    themeLabel: viewDisplayName(def.view),
    summary,
    rank: tRank || 100,
    matchLabel: snippet?.label ?? null,
    matchSnippet: snippet?.snippet ?? null,
    signalDef: def,
  };
}

function searchSignals(params: {
  signals: SignalDefinition[];
  supportBySignal: Map<string, SignalSupport[]>;
  q: string;
  viewFilter: string;
  alignmentFilter: string;
}): SearchMatchItem[] {
  const { signals, supportBySignal, q, viewFilter, alignmentFilter } = params;
  const results: SearchMatchItem[] = [];
  for (const def of signals) {
    const supportRows = supportBySignal.get(def.signal) ?? [];
    if (
      !signalMatchesScopeFilters(def, supportRows, viewFilter, alignmentFilter)
    ) {
      continue;
    }
    const match = toSignalSearchMatch(def, supportRows, q);
    if (match) results.push(match);
  }
  return results;
}

const resolveViewId = (raw: string): ViewId =>
  (VIEW_IDS as readonly string[]).includes(raw) ? (raw as ViewId) : "pipeline";

function toExclusionSearchMatch(
  entry: SignalExclusion,
  theme: ViewId,
  q: string,
): SearchMatchItem | null {
  const tRank = titleMatchRank(entry.title, q);
  const humanReason = humanizeRegistryText(entry.reason);
  const bodyMatch =
    tRank === 0 &&
    (entry.reason.toLowerCase().includes(q) ||
      humanReason.toLowerCase().includes(q));
  if (tRank === 0 && !bodyMatch) return null;
  return {
    id: `excluded-${entry.signal}`,
    kind: "Excluded",
    title: entry.title,
    theme,
    themeLabel: viewDisplayName(theme),
    summary: summarizeExclusionReason(entry),
    rank: tRank > 0 ? tRank - 5 : 80,
    matchLabel: tRank > 0 ? null : "Exclusion rationale",
    matchSnippet: tRank > 0 ? null : buildSnippet(humanReason, q),
    exclusion: entry,
  };
}

function searchExclusions(
  exclusions: SignalExclusion[],
  q: string,
  viewFilter: string,
  alignmentFilter: string,
): SearchMatchItem[] {
  if (alignmentFilter) return [];
  const results: SearchMatchItem[] = [];
  for (const entry of exclusions) {
    const theme = resolveViewId(entry.view);
    if (viewFilter && theme !== viewFilter) continue;
    const match = toExclusionSearchMatch(entry, theme, q);
    if (match) results.push(match);
  }
  return results;
}

export function buildRankedSearchResults(params: {
  registry: Registry;
  supportBySignal: Map<string, SignalSupport[]>;
  query: string;
  viewFilter: string;
  alignmentFilter: string;
}): SearchMatchItem[] {
  const { registry, supportBySignal, viewFilter, alignmentFilter } = params;
  const q = params.query.trim().toLowerCase();
  if (!q) return [];
  return [
    ...searchConcepts(q, viewFilter, alignmentFilter),
    ...searchSignals({
      signals: registry.signals,
      supportBySignal,
      q,
      viewFilter,
      alignmentFilter,
    }),
    ...searchExclusions(registry.exclusions, q, viewFilter, alignmentFilter),
  ].toSorted((a, b) => b.rank - a.rank || a.title.localeCompare(b.title));
}

export type GlossaryUrlState = {
  tab: GlossaryTab;
  q: string;
  view: string;
  alignment: string;
  signal: string | null;
};

const parseGlossaryTab = (raw: string | null): GlossaryTab =>
  raw === "concepts" || raw === "excluded" || raw === "signals"
    ? raw
    : "signals";

const parseAllowed = (
  raw: string | null,
  allowed: readonly string[],
): string => (raw && allowed.includes(raw) ? raw : "");

export function conceptAnchorId(hash: string): string | null {
  const id = hash.replace(/^#/, "").trim();
  if (id === "trend-thresholds" || id.startsWith("term-")) return id;
  return null;
}

export function readGlossaryUrlState(
  initialTab?: GlossaryTab,
): GlossaryUrlState {
  if (typeof window === "undefined") {
    return {
      tab: initialTab ?? "signals",
      q: "",
      view: "",
      alignment: "",
      signal: null,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const hashTab: GlossaryTab | undefined = conceptAnchorId(window.location.hash)
    ? "concepts"
    : undefined;
  return {
    tab: initialTab ?? hashTab ?? parseGlossaryTab(params.get("tab")),
    q: params.get("q") ?? "",
    view: parseAllowed(params.get("view"), VIEW_IDS),
    alignment: parseAllowed(params.get("alignment"), ALIGNMENT_ORDER),
    signal: params.get("signal") || null,
  };
}

export function syncGlossaryUrlState(state: GlossaryUrlState): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const setOrDel = (key: string, val: string | null, def = "") => {
    if (!val || val === def) url.searchParams.delete(key);
    else url.searchParams.set(key, val);
  };
  setOrDel("tab", state.tab, "signals");
  setOrDel("q", state.q.trim());
  setOrDel("view", state.view);
  setOrDel("alignment", state.alignment);
  setOrDel("signal", state.signal);
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}
