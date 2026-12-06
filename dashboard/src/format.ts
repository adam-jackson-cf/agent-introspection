import { HARNESSES, HARNESS_LABEL, type Harness } from "./harnesses.generated";
import { EFFORT_TOKENS, HARNESS_TOKENS, PART_TOKENS } from "./tokens";

export { HARNESS_LABEL };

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

export const orDash = (value: unknown): string => String(value ?? "") || "—";

export const shortTime = (value: unknown) =>
  typeof value === "string" ? value.slice(0, 16).replace("T", " ") : "—";

export const plain = (text: string): string => text.replaceAll("`", "");
