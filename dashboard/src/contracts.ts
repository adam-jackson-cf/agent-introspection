import type { Harness } from "./harnesses.generated";

export const VIEW_IDS = [
  "overview",
  "pipeline",
  "cache",
  "effort",
  "tools",
  "friction",
  "guardrails",
  "verification",
  "cost",
  "provider",
  "recurrence",
  "intent",
  "interventions",
] as const;
export type ViewId = (typeof VIEW_IDS)[number];
export const LONG_RANGE_VIEWS: ReadonlySet<ViewId> = new Set([
  "overview",
  "cost",
]);
export const UNBUCKETED_VIEWS: ReadonlySet<ViewId> = new Set([
  "pipeline",
  "interventions",
]);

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

export { HARNESSES, type Harness } from "./harnesses.generated";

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

export const WINDOW_MODES = ["calendar", "active"] as const;
export type WindowMode = (typeof WINDOW_MODES)[number];

export const TREND_STATES = [
  "improving_resolved",
  "improving_partial",
  "persistent_flat",
  "worsening_emerging",
  "episodic_spike",
  "insufficient_history",
] as const;
export type TrendState = (typeof TREND_STATES)[number];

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

export type Filters = {
  start: string;
  end: string;
  harness: Harness | "";
  range?: number | undefined;
  project_bucket?: string | undefined;
  bucket_class?: BucketClass | "" | undefined;
  window_mode?: WindowMode | undefined;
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
export type Features = { intervention_outcomes: boolean };
export type Registry = {
  signals: SignalDefinition[];
  support: SignalSupport[];
  routes: SignalRoute[];
  strays: SignalStray[];
  exclusions: SignalExclusion[];
  harnesses: HarnessEntry[];
  hidden: HiddenSignal[];
  features: Features;
};

export type BucketFacet = {
  project_bucket: string;
  bucket_class: BucketClass;
  tasks: number;
  active_days: number;
  cost_usd: number;
};

export type BucketClassFacet = {
  bucket_class: BucketClass;
  buckets: number;
  tasks: number;
  cost_usd: number;
};

export type FacetsResponse = {
  queriedAt: string;
  buckets: BucketFacet[];
  bucket_classes: BucketClassFacet[];
};

export type OverviewVerdictTone =
  | "worsening"
  | "episodic"
  | "improving"
  | "flat"
  | "insufficient";

export type OverviewVerdict = {
  tone: OverviewVerdictTone;
  window_mode: WindowMode;
  headline: string;
  buckets_total: number;
  worsening_emerging: number;
  episodic_spike: number;
  persistent_flat: number;
  improving_partial: number;
  improving_resolved: number;
  insufficient_history: number;
  tasks: number;
  recent_tasks: number;
  active_days: number;
};

export type OverviewTrendRow = {
  project_bucket: string;
  bucket_class: BucketClass;
  window_mode: string;
  active_days: number;
  recent_active_days: number;
  prior_active_days: number;
  tasks: number;
  recent_tasks: number;
  prior_tasks: number;
  recent_failure_rate: number | null;
  prior_failure_rate: number | null;
  recent_verify_rate: number | null;
  prior_verify_rate: number | null;
  recent_correction_rate: number | null;
  prior_correction_rate: number | null;
  recent_cost_per_task: number | null;
  prior_cost_per_task: number | null;
  rate_ratio: number | null;
  trend_state: TrendState;
};

export type OverviewDailyRow = {
  day: string;
  tasks: number;
  tool_calls: number;
  failed_tool_calls: number;
  edited_source_tasks: number;
  verified_tasks: number;
  abandoned_red_verify_tasks: number;
  corrected_next_tasks: number;
  corrected_next_den: number;
  cost_usd: number;
  subagent_cost_usd: number;
  failure_rate: number | null;
  verify_rate: number | null;
  correction_rate: number | null;
};

export type OverviewTierSummaryRow = {
  bucket_class: BucketClass;
  buckets: number;
  active_days: number;
  tasks: number;
  edited_source_tasks: number;
  verified_tasks: number;
  abandoned_red_verify_tasks: number;
  tool_calls: number;
  failed_tool_calls: number;
  corrected_next_tasks: number;
  corrected_next_den: number;
  cost_usd: number;
  subagent_cost_usd: number;
  failure_rate: number | null;
  verify_rate: number | null;
  correction_rate: number | null;
};

export type OverviewViewData = {
  trends: OverviewTrendRow[];
  daily: OverviewDailyRow[];
  tier_summary: OverviewTierSummaryRow[];
  verdict: OverviewVerdict[];
};

export type VerificationKpiRow = {
  harness: Harness | "";
  tasks: number;
  edited_source_tasks: number;
  verified_tasks: number;
  verified_rate: number | null;
  abandoned_red_verify: number;
  abandoned_red_rate: number | null;
  post_edit_vcs_diff: number;
  vcs_diff_rate: number | null;
  gate_bypasses: number;
  zero_edit_verify_flakes: number;
};

export type VerificationDepthRow = {
  verify_depth: VerifyDepth;
  tasks: number;
  edited_source_tasks: number;
  share_rate: number | null;
  corrected_n: number;
  corrected_den: number;
  corrected_rate: number | null;
  abandoned_red_verify: number;
};

export type VerificationVcsDiffRow = {
  post_edit_vcs_diff: number;
  tasks: number;
  share_rate: number | null;
  corrected_n: number;
  corrected_den: number;
  corrected_rate: number | null;
  abandoned_red_verify: number;
};

export type VerificationAbandonedTaskRow = {
  harness: Harness;
  session_id: string;
  task_id: string;
  project_bucket: string;
  bucket_class: BucketClass;
  started: string;
  verify_depth: VerifyDepth;
  edit_calls: number;
  verify_calls: number;
  failed_tool_calls: number;
  total_rows: number;
};

export type VerificationPolicyDenialRow = {
  harness: Harness;
  tool: string;
  project_bucket: string;
  bucket_class: BucketClass;
  denied: number;
  tasks: number;
  last_seen: string;
  total_rows: number;
};

export type VerificationDailyRow = {
  day: string;
  tasks: number;
  edited_source_tasks: number;
  verified_tasks: number;
  abandoned_red_verify: number;
  post_edit_vcs_diff: number;
  verify_rate: number | null;
  vcs_diff_rate: number | null;
  abandoned_red_rate: number | null;
};

export type VerificationViewData = {
  kpi: VerificationKpiRow[];
  verify_depth: VerificationDepthRow[];
  vcs_diff: VerificationVcsDiffRow[];
  abandoned_tasks: VerificationAbandonedTaskRow[];
  policy_denials: VerificationPolicyDenialRow[];
  daily: VerificationDailyRow[];
};

export type CostKpiRow = {
  tasks: number;
  active_days: number;
  cost_usd: number;
  subagent_cost_usd: number;
  root_cost_usd: number;
  subagent_share_rate: number | null;
  cost_per_task: number | null;
};

export type CostDailyRow = {
  day: string;
  tasks: number;
  cost_usd: number;
  subagent_cost_usd: number;
  root_cost_usd: number;
  subagent_share_rate: number | null;
  cost_per_task: number | null;
};

export type CostByBucketRow = {
  project_bucket: string;
  bucket_class: BucketClass;
  tasks: number;
  active_days: number;
  cost_usd: number;
  subagent_cost_usd: number;
  subagent_share_rate: number | null;
  cost_per_task: number | null;
  share_of_total_rate: number | null;
  total_rows: number;
};

export type CostByClassRow = {
  bucket_class: BucketClass;
  buckets: number;
  tasks: number;
  cost_usd: number;
  subagent_cost_usd: number;
  subagent_share_rate: number | null;
  cost_per_task: number | null;
  share_of_total_rate: number | null;
};

export type CostTailSummaryRow = {
  sessions: number;
  total_cost_usd: number;
  tail_sessions: number;
  tail_cost_usd: number;
  tail_cost_share_rate: number | null;
  cost_ge_50_sessions: number;
  duration_ge_60m_sessions: number;
  covered_start: string;
  tail_unavailable: 0 | 1;
  tail_partial: 0 | 1;
};

export type CostTailSessionRow = {
  harness: Harness;
  session_id: string;
  project_bucket: string;
  bucket_class: BucketClass;
  model: string;
  tasks: number;
  duration_seconds: number;
  cost_usd: number;
  subagent_cost_usd: number;
  subagent_share_rate: number | null;
  is_cost_tail: number;
  is_duration_tail: number;
  started: string;
  total_rows: number;
};

export type CostViewData = {
  kpi: CostKpiRow[];
  daily: CostDailyRow[];
  by_bucket: CostByBucketRow[];
  by_class: CostByClassRow[];
  tail_summary: CostTailSummaryRow[];
  tail_sessions: CostTailSessionRow[];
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

export type SnapshotCoverage = {
  source: "task_diagnostics_snapshot";
  horizonDays: number;
  horizonStart: string;
  coveredStart: string;
  state: "partial" | "unavailable";
  reason: "verification" | "bucket_filter";
  scope: "view" | "datasets";
  datasets: string[];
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
  thresholds: { minRateN: number };
  contributions: Contributions;
  verdict?: OverviewVerdict | undefined;
  coverage?: SnapshotCoverage | undefined;
};

export type SessionResponse = {
  harness: Harness;
  session: string;
  queriedAt: string;
  data: Record<string, Row[]>;
};
