import { HARNESSES, type Harness } from "./harnesses.generated";

export const VIEW_IDS = [
  "overview",
  "verification",
  "instruction",
  "tools",
  "models",
  "context",
  "friction",
  "cost",
  "safety",
  "pipeline",
] as const;
export type ViewId = (typeof VIEW_IDS)[number];

export const THEME_VIEW_IDS = [
  "verification",
  "instruction",
  "tools",
  "models",
  "context",
  "friction",
  "cost",
  "safety",
] as const;
export type ThemeViewId = (typeof THEME_VIEW_IDS)[number];

export const ANALYTICAL_VIEWS = ["overview", ...THEME_VIEW_IDS] as const;
export type AnalyticalViewId = (typeof ANALYTICAL_VIEWS)[number];

export const LONG_RANGE_VIEWS: ReadonlySet<ViewId> = new Set(ANALYTICAL_VIEWS);
export const UNBUCKETED_VIEWS: ReadonlySet<ViewId> = new Set(["pipeline"]);

const PROJECT_BUCKET_PATTERN = /^[^\p{Cc}]{1,512}$/u;
export const isProjectBucket = (value: string): boolean =>
  PROJECT_BUCKET_PATTERN.test(value);

export const snapToUtcDays = <W extends { start: string; end: string }>(
  window: W,
): W => {
  const day = 86_400_000;
  const startMs = Date.parse(window.start);
  const endMs = Date.parse(window.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return window;
  const start = new Date(Math.floor(startMs / day) * day).toISOString();
  const end = new Date(Math.ceil(endMs / day) * day).toISOString();
  return start === window.start && end === window.end
    ? window
    : { ...window, start, end };
};

export const DETAIL_PATHS = ["pipeline/coverage"] as const;
export const PAGE_PATHS = ["glossary"] as const;
export type ViewPath =
  | ViewId
  | (typeof DETAIL_PATHS)[number]
  | (typeof PAGE_PATHS)[number];

export const isViewId = (value: unknown): value is ViewId =>
  typeof value === "string" && (VIEW_IDS as readonly string[]).includes(value);

export { HARNESSES, type Harness };

export const isHarness = (value: unknown): value is Harness =>
  typeof value === "string" && (HARNESSES as readonly string[]).includes(value);

export const BUCKET_CLASSES = [
  "code_repo",
  "config_tooling",
  "docs_planning",
  "eval_sandbox",
  "scratch_tmp",
  "automated_bot",
  "personal_chat",
  "system_memory",
  "unattributed",
] as const;
export type BucketClass = (typeof BUCKET_CLASSES)[number];

export const isBucketClass = (value: unknown): value is BucketClass =>
  typeof value === "string" &&
  (BUCKET_CLASSES as readonly string[]).includes(value);

export const ATTRIBUTED_BUCKET_CLASSES = [
  "code_repo",
  "config_tooling",
  "docs_planning",
  "eval_sandbox",
  "scratch_tmp",
  "automated_bot",
  "personal_chat",
  "system_memory",
] as const;
export type AttributedBucketClass = (typeof ATTRIBUTED_BUCKET_CLASSES)[number];

export const ACTIVITY_CATEGORIES = [
  "code_generation",
  "prose_generation",
  "sandbox_automation",
] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const isActivityCategory = (value: unknown): value is ActivityCategory =>
  typeof value === "string" &&
  (ACTIVITY_CATEGORIES as readonly string[]).includes(value);

export const ACTIVITY_CATEGORY_CLASSES: Record<
  ActivityCategory,
  readonly BucketClass[]
> = {
  code_generation: ["code_repo", "config_tooling"],
  prose_generation: ["docs_planning", "personal_chat", "system_memory"],
  sandbox_automation: ["eval_sandbox", "scratch_tmp", "automated_bot"],
};

export const DEFAULT_BUCKET_CLASS: ActivityCategory = "code_generation";

export const BUCKET_CLASS_FILTER_SPECIAL = ["all_attributed", "all"] as const;
export type BucketClassFilterSpecial =
  (typeof BUCKET_CLASS_FILTER_SPECIAL)[number];
export type BucketClassFilter =
  | ActivityCategory
  | BucketClass
  | BucketClassFilterSpecial
  | "";

export const isBucketClassFilter = (
  value: unknown,
): value is BucketClassFilter =>
  typeof value === "string" &&
  (value === "" ||
    isActivityCategory(value) ||
    isBucketClass(value) ||
    (BUCKET_CLASS_FILTER_SPECIAL as readonly string[]).includes(value));

export const WINDOW_MODES = ["calendar", "active"] as const;
export type WindowMode = (typeof WINDOW_MODES)[number];

export const isWindowMode = (value: unknown): value is WindowMode =>
  typeof value === "string" &&
  (WINDOW_MODES as readonly string[]).includes(value);

export const SAFETY_HYGIENE_MODES = ["all", "interactive"] as const;
export type SafetyHygiene = (typeof SAFETY_HYGIENE_MODES)[number];

export const isSafetyHygiene = (value: unknown): value is SafetyHygiene =>
  typeof value === "string" &&
  (SAFETY_HYGIENE_MODES as readonly string[]).includes(value);

export const TREND_STATES = [
  "improving_resolved",
  "improving_partial",
  "persistent_flat",
  "worsening_emerging",
  "episodic_spike",
  "insufficient_history",
] as const;
export type TrendState = (typeof TREND_STATES)[number];

export const toTrendState = (value: unknown): TrendState => {
  const raw = String(value ?? "");
  return (TREND_STATES as readonly string[]).includes(raw)
    ? (raw as TrendState)
    : "insufficient_history";
};

export const TREND_STATE_LABELS: Record<TrendState, string> = {
  improving_resolved: "Improving (resolved)",
  improving_partial: "Improving (partial)",
  persistent_flat: "Persistent (flat)",
  worsening_emerging: "Worsening (emerging)",
  episodic_spike: "Episodic spike",
  insufficient_history: "Insufficient history",
};

export const VERIFY_DEPTHS = [
  "V_GREEN_FULL_GATE",
  "V_GREEN_UNIT",
  "V_GREEN_TYPECHECK",
  "V_LINT_ONLY",
  "V_CI_REMOTE",
  "V_RED",
  "V_STALE",
  "V_NONE",
] as const;
export type VerifyDepth = (typeof VERIFY_DEPTHS)[number];

export const CORRECTION_KINDS = [
  "incorrect_result",
  "wrong_approach",
  "incomplete",
  "ignored_instruction",
  "missed_context",
  "wrong_scope",
  "passive_punt",
  "hallucinated_claim",
  "unclassified_correction",
] as const;
export type CorrectionKind = (typeof CORRECTION_KINDS)[number];

export const FRICTION_TARGETS = [
  "assistant",
  "environment_or_tooling",
  "external_or_user",
  "none",
] as const;
export type FrictionTarget = (typeof FRICTION_TARGETS)[number];

export const HANDOFF_INTENTS = [
  "approve_continue",
  "clarify_spec",
  "redirect_fix",
  "nudge_finish",
  "new_task",
  "answer_question",
  "abort_pivot",
] as const;
export type HandoffIntent = (typeof HANDOFF_INTENTS)[number];

export const BEHAVIORAL_REGIMES = [
  "abandoned_red_verify",
  "verification_thrash",
  "blind_unverified_edit",
  "unverified_edit",
  "blind_edit",
  "env_tool_friction",
  "clarification_turn",
  "high_context_or_cliff",
  "verified_clean_edit",
  "clean_execution",
  "recovered_error",
] as const;
export type BehavioralRegime = (typeof BEHAVIORAL_REGIMES)[number];

export const OUTCOME_STATES = [
  "corrected_frustrated",
  "corrected",
  "interrupted",
  "errored",
  "abandoned_red_verify",
  "ended_on_failed_tool",
  "steered",
  "frustrated",
  "continued",
  "censored",
  "clean_accepted",
  "accepted",
] as const;
export type OutcomeState = (typeof OUTCOME_STATES)[number];

export const ERROR_CATEGORIES = [
  "test_or_lint",
  "build_compile",
  "edit_mismatch",
  "permission_sandbox",
  "env_missing",
  "path_not_found",
  "timeout_oom",
  "mcp_or_web",
  "runtime_or_syntax",
  "cli_usage",
  "other_error",
] as const;
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export const COST_TAIL_TOKENS_THRESHOLD = 5_000_000;
export const COST_TAIL_DURATION_SECONDS_THRESHOLD = 1800;

export type Filters = {
  start: string;
  end: string;
  harness: Harness | "";
  range?: number | undefined;
  project_bucket?: string | undefined;
  bucket_class?: BucketClassFilter | undefined;
  include_unattributed?: boolean | undefined;
  window_mode?: WindowMode | undefined;
  hygiene?: SafetyHygiene | undefined;
};

export type Scalar = string | number | boolean | null;
export type Row = Record<string, Scalar | Scalar[] | undefined>;

export type Alignment =
  | "aligned"
  | "differs"
  | "not applicable"
  | "not emitted";
export type RouteSource = "spans" | "logs" | "hooks";

export type SignalDefinition = {
  signal: string;
  view: ViewId;
  view_title: string;
  title: string;
  question: string;
  unit: string;
  formula: string;
  scope: "harness" | "system";
};
export type SignalSupport = {
  signal: string;
  harness: Harness;
  harness_label: string;
  route: string;
  alignment: Alignment;
  note: string;
};
export type SignalRoute = {
  route: string;
  harness: Harness;
  harness_label: string;
  source: RouteSource;
  match: string;
  expect: "rows" | "events";
  description: string;
};
export type SignalStray = {
  stray: string;
  harness: Harness;
  source: RouteSource;
  match: string;
  reason: string;
};
export type SignalExclusion = {
  signal: string;
  view: string;
  title: string;
  missing: string;
  reason: string;
};
export type HarnessEntry = { harness: Harness; label: string; enabled: number };
export type HiddenSignal = {
  signal: string;
  view: string;
  title: string;
  missing: string;
  note: string;
};
export type Registry = {
  signals: SignalDefinition[];
  support: SignalSupport[];
  routes: SignalRoute[];
  strays: SignalStray[];
  exclusions: SignalExclusion[];
  harnesses: HarnessEntry[];
  hidden: HiddenSignal[];
};

export type BucketFacet = {
  project_bucket: string;
  bucket_class: BucketClass;
  tasks: number;
  active_days: number;
  total_tokens: number;
};

export type BucketClassFacet = {
  bucket_class: BucketClass;
  buckets: number;
  tasks: number;
  total_tokens: number;
};

export type FacetsResponse = {
  queriedAt: string;
  buckets: BucketFacet[];
  bucket_classes: BucketClassFacet[];
};

export type VerdictTone =
  | "worsening"
  | "episodic"
  | "improving"
  | "flat"
  | "insufficient";

export type ViewVerdict = {
  tone: VerdictTone;
  window_mode: WindowMode;
  headline: string;
  trend_state?: TrendState | undefined;
  metric?: string | undefined;
  metric_label?: string | undefined;
  recent_rate?: number | null | undefined;
  prior_rate?: number | null | undefined;
  rate_ratio?: number | null | undefined;
  tasks: number;
  recent_tasks: number;
  active_days: number;
  comparator_recent_days?: number | undefined;
  comparator_prior_days?: number | undefined;
  comparator_unit?: "calendar_days" | "active_days" | undefined;
  comparator_active_days?: number | undefined;
  buckets_total?: number | undefined;
  worsening_emerging?: number | undefined;
  episodic_spike?: number | undefined;
  persistent_flat?: number | undefined;
  improving_partial?: number | undefined;
  improving_resolved?: number | undefined;
  insufficient_history?: number | undefined;
};

export type OverviewVerdict = ViewVerdict & {
  buckets_total: number;
  worsening_emerging: number;
  episodic_spike: number;
  persistent_flat: number;
  improving_partial: number;
  improving_resolved: number;
  insufficient_history: number;
};

export type ContributionState =
  | "rows"
  | "route missing"
  | "no activity"
  | "no events"
  | "not applicable";
export type Contribution = {
  state: ContributionState;
  rows: number;
  from: string | null;
};
export type Contributions = Record<
  string,
  Partial<Record<Harness, Contribution>>
>;

export type DatasetStatus = "available" | "skipped_historical" | "error";

export type SnapshotCoverage = {
  source: "task_diagnostics_snapshot" | "fact_snapshots";
  horizonDays: number;
  horizonStart: string;
  coveredStart: string;
  state: "partial" | "unavailable";
  reason: "verification" | "bucket_filter" | "snapshot_horizon";
  scope: "view" | "datasets";
  datasets: string[];
  canRestoreByClearingFilters?: boolean | undefined;
};

export type ViewResponse = {
  view: ViewId;
  filters: Filters;
  queriedAt: string;
  elapsedMs: number;
  timings: { registryMs: number; routeCountsMs: number; sqlMs: number };
  asOf: {
    at: string;
    stale: boolean;
    historyStale: boolean;
    failing: string[];
  } | null;
  data: Record<string, Row[]>;
  errors: Record<string, string>;
  datasetStatus?: Record<string, DatasetStatus> | undefined;
  thresholds: { minRateN: number };
  contributions: Contributions;
  verdict?: ViewVerdict | undefined;
  coverage?: SnapshotCoverage | undefined;
};

export type SessionResponse = {
  harness: Harness;
  session: string;
  queriedAt: string;
  source?: "snapshot" | "live" | undefined;
  predatesSnapshot?: boolean | undefined;
  diagnosticsHorizonDays?: number | undefined;
  data: Record<string, Row[]>;
};

export type SessionPageResponse = {
  harness: Harness;
  session: string;
  offset: number;
  limit: number;
  total: number;
  rows: Row[];
};
