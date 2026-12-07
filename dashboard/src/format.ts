import {
  TREND_STATE_LABELS,
  type BucketClass,
  type TrendState,
  type VerifyDepth,
  type WindowMode,
} from "./contracts";
import { HARNESSES, HARNESS_LABEL, type Harness } from "./harnesses.generated";
import { EFFORT_TOKENS, HARNESS_TOKENS, PART_TOKENS } from "./tokens";

export { HARNESS_LABEL, TREND_STATE_LABELS };

export const HARNESS_COLOR = Object.fromEntries(
  HARNESSES.map((harness, index) => [harness, HARNESS_TOKENS[index]]),
) as Record<Harness, string>;
export const SERIES = [...PART_TOKENS];

export const EFFORT_ORDER = [
  "low",
  "medium",
  "high",
  "xhigh",
  "mixed",
  "unset",
];
export const EFFORT_COLOR: Record<string, string> = { ...EFFORT_TOKENS };
export const effortRank = (effort: string) => {
  const index = EFFORT_ORDER.indexOf(effort);
  return index === -1 ? EFFORT_ORDER.length : index;
};

export const VERIFICATION_KINDS = [
  "unit_test",
  "integration_test",
  "e2e_test",
  "integration_e2e",
  "smoke",
  "full_gate_suite",
  "build",
  "lint_format",
  "typecheck",
  "ci_remote",
] as const;
export const VERIFICATION_LABEL: Record<string, string> = {
  unit_test: "Unit tests",
  integration_test: "Integration tests",
  e2e_test: "End-to-end tests",
  integration_e2e: "Integration and end-to-end",
  smoke: "Smoke tests",
  full_gate_suite: "Full gate suite",
  build: "Build",
  lint_format: "Lint and format",
  typecheck: "Type check",
  ci_remote: "Remote CI",
};

export const isHarness = (value: unknown): value is Harness =>
  typeof value === "string" && (HARNESSES as readonly string[]).includes(value);
export const harnessLabel = (value: unknown) =>
  isHarness(value) ? HARNESS_LABEL[value] : String(value);

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const whole = new Intl.NumberFormat("en");

export const num = (value: unknown): number => {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
export const maybe = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const fmtCount = (value: number | null) =>
  value === null
    ? "—"
    : Math.abs(value) >= 10_000
      ? compact.format(value)
      : whole.format(Math.round(value));
export const fmtPct = (value: number | null, digits = 1) =>
  value === null ? "—" : `${value.toFixed(digits)}%`;
export const fmtSeconds = (value: number | null) => {
  if (value === null) return "—";
  if (value >= 3597) return `${(value / 3600).toFixed(1)} h`;
  if (value >= 59.5) return `${(value / 60).toFixed(1)} min`;
  return `${value.toFixed(value >= 9.95 ? 0 : 1)} s`;
};

const sentenceFromToken = (raw: string): string => {
  const spaced = raw.replaceAll("_", " ").trim();
  if (spaced === "") return "—";
  return spaced[0]!.toUpperCase() + spaced.slice(1).toLowerCase();
};

export const TREND_STATE_MARKS: Record<TrendState, string> = {
  improving_resolved: "✓",
  improving_partial: "↓",
  persistent_flat: "→",
  worsening_emerging: "↑",
  episodic_spike: "▲",
  insufficient_history: "○",
};

export const trendStateLabel = (value: unknown): string => {
  const key = String(value ?? "");
  return key in TREND_STATE_LABELS
    ? TREND_STATE_LABELS[key as TrendState]
    : sentenceFromToken(key);
};

export const BUCKET_CLASS_LABELS: Record<BucketClass, string> = {
  code_repo: "Code repository",
  config_tooling: "Config and tooling",
  docs_planning: "Docs and planning",
  eval_sandbox: "Evaluation sandbox",
  scratch_tmp: "Scratch and temp",
  automated_bot: "Automated bot",
  personal_chat: "Personal chat",
  system_memory: "System memory",
  unattributed: "Unattributed",
};

export const bucketClassLabel = (value: unknown): string => {
  const key = String(value ?? "");
  return key in BUCKET_CLASS_LABELS
    ? BUCKET_CLASS_LABELS[key as BucketClass]
    : sentenceFromToken(key);
};

export const VERIFY_DEPTH_LABELS: Record<VerifyDepth, string> = {
  V_GREEN_FULL_GATE: "Full gate green",
  V_GREEN_UNIT: "Unit tests green",
  V_GREEN_TYPECHECK: "Type check green",
  V_LINT_ONLY: "Lint only",
  V_CI_REMOTE: "Remote CI",
  V_RED: "Failed verification",
  V_STALE: "Stale verification",
  V_NONE: "No verification",
};

export const verifyDepthLabel = (value: unknown): string => {
  const key = String(value ?? "");
  return key in VERIFY_DEPTH_LABELS
    ? VERIFY_DEPTH_LABELS[key as VerifyDepth]
    : sentenceFromToken(key);
};

export const WINDOW_MODE_LABELS: Record<WindowMode, string> = {
  calendar: "Calendar days",
  active: "Active days",
};

export const windowModeLabel = (value: unknown): string => {
  const key = String(value ?? "");
  return key in WINDOW_MODE_LABELS
    ? WINDOW_MODE_LABELS[key as WindowMode]
    : sentenceFromToken(key);
};

const usdWhole = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const fmtUsd = (value: number | null): string => {
  if (value === null) return "—";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `$${value.toFixed(4)}`;
  return usdWhole.format(value);
};

export const fmtRatio = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(2)}×`;

export const orDash = (value: unknown): string => String(value ?? "") || "—";

export const shortTime = (value: unknown) =>
  typeof value === "string" ? value.slice(0, 16).replace("T", " ") : "—";

export const plain = (text: string): string => text.replaceAll("`", "");
