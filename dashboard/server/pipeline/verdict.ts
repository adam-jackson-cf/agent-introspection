import { type Row } from "../../src/contracts";
import { HARNESS_LABEL } from "../../src/harnesses.generated";
import { HOST_PARITY_GOOD_PCT, HOST_PARITY_WARN_PCT } from "./verdict-classify";

export {
  classifyFactLag,
  classifyHostParity,
  classifyLoaderStatus,
  decorateDailyRows,
  decorateFreshness,
  decorateHostParity,
  decorateLoaders,
  FACT_LAG_CRITICAL_SECONDS,
  FACT_LAG_WARN_SECONDS,
  freshnessExceptions,
  HOST_PARITY_GOOD_PCT,
  HOST_PARITY_WARN_PCT,
  loaderExceptions,
  selectedHarness,
  unavailableChecks,
  type ThresholdStatus,
} from "./verdict-classify";

const joinLabels = (items: string[]): string => {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
};

const pluralWord = (n: number, word: string): string =>
  `${n} ${n === 1 ? word : word.endsWith("s") ? `${word}es` : `${word}s`}`;

export type PipelineVerdictInputs = {
  unexplained: number;
  parity: Row[];
  sanitization: Row[];
  loadersFailing: number;
  spoolExceptions: number;
  freshness: Row[];
  hostParity: Row[];
  hookOtelParity?: Row[];
  activeDisabledHarnesses?: number;
  unregisteredServices?: number;
  unavailable: string[];
};

function collectFreshnessIssues(
  freshness: Row[],
  critical: string[],
  warnings: string[],
): void {
  const missing = freshness.filter(
    (row) => row["lag_status"] === "missing",
  ).length;
  const criticalLag = freshness.filter(
    (row) => row["lag_status"] === "critical",
  ).length;
  const warningLag = freshness.filter(
    (row) => row["lag_status"] === "warning",
  ).length;
  if (missing > 0) critical.push(pluralWord(missing, "missing-fact source"));
  if (criticalLag > 0)
    critical.push(`${pluralWord(criticalLag, "source")} with fact lag > 6 h`);
  if (warningLag > 0)
    warnings.push(`${pluralWord(warningLag, "source")} with fact lag > 1 h`);
}

function collectParityAndHostIssues(
  parity: Row[],
  hostParity: Row[],
  critical: string[],
  warnings: string[],
): number {
  const parityMismatches = parity.filter((row) => Number(row["ok"]) !== 1);
  if (parityMismatches.length > 0) {
    const names = parityMismatches
      .map(
        (row) =>
          (HARNESS_LABEL as Record<string, string>)[String(row["harness"])] ??
          String(row["harness"]),
      )
      .join(", ");
    warnings.push(`${names} source parity`);
  }
  const perHarnessHost = hostParity.filter(
    (row) => String(row["harness"] ?? "") !== "",
  );
  const criticalHost = perHarnessHost.filter(
    (row) => row["parity_status"] === "critical",
  ).length;
  const warningHost = perHarnessHost.filter(
    (row) => row["parity_status"] === "warning",
  ).length;
  if (criticalHost > 0)
    critical.push(
      `${pluralWord(criticalHost, "harness")} with host parity < ${HOST_PARITY_WARN_PCT}%`,
    );
  if (warningHost > 0)
    warnings.push(
      `${pluralWord(warningHost, "harness")} with host parity < ${HOST_PARITY_GOOD_PCT}%`,
    );
  return parityMismatches.length;
}

const HOOK_OTEL_PARITY_CRITICAL_PCT = 50;
const HOOK_OTEL_PARITY_WARN_PCT = 80;
const HOOK_OTEL_MIN_OUTAGE_SESSIONS = 5;
const HOOK_OTEL_MIN_RATE_SESSIONS = 10;

const INAPPLICABLE_PARITY = new Set(["not_applicable", "empty"]);

function isHookOtelApplicable(row: Row): boolean {
  const applicability = String(row["parity_applicability"] ?? "");
  if (INAPPLICABLE_PARITY.has(applicability)) return false;
  if (applicability === "" && Number(row["eligible_sessions"] ?? 0) <= 0)
    return false;
  return Boolean(row["harness"]) && Number(row["otel_sessions"] ?? 0) > 0;
}

function classifyHookOtelRate(
  rawRate: unknown,
  otelSessions: number,
): { kind: "critical" | "warning" } | null {
  if (rawRate === null || rawRate === undefined || rawRate === "") return null;
  const rate = Number(rawRate);
  if (!Number.isFinite(rate) || otelSessions < HOOK_OTEL_MIN_RATE_SESSIONS)
    return null;
  if (rate < HOOK_OTEL_PARITY_CRITICAL_PCT) return { kind: "critical" };
  return rate < HOOK_OTEL_PARITY_WARN_PCT ? { kind: "warning" } : null;
}

function classifyHookOtelRow(
  row: Row,
): { kind: "outage"; label: string } | { kind: "critical" | "warning" } | null {
  if (!isHookOtelApplicable(row)) return null;
  const harness = String(row["harness"]);
  const otelSessions = Number(row["otel_sessions"]);
  const hookSessions = Number(row["hook_sessions"] ?? 0);
  if (hookSessions === 0 && otelSessions >= HOOK_OTEL_MIN_OUTAGE_SESSIONS) {
    return {
      kind: "outage",
      label: (HARNESS_LABEL as Record<string, string>)[harness] ?? harness,
    };
  }
  return classifyHookOtelRate(row["parity_rate"], otelSessions);
}

function collectHookOtelIssues(
  hookOtelParity: Row[],
  critical: string[],
  warnings: string[],
): void {
  const outages: string[] = [];
  let criticalDrop = 0;
  let warningDrop = 0;
  for (const row of hookOtelParity) {
    const verdict = classifyHookOtelRow(row);
    if (!verdict) continue;
    if (verdict.kind === "outage") outages.push(verdict.label);
    else if (verdict.kind === "critical") criticalDrop += 1;
    else warningDrop += 1;
  }
  if (outages.length > 0)
    critical.push(`${joinLabels(outages)} hook outage (0 hook sessions)`);
  if (criticalDrop > 0)
    critical.push(
      `${pluralWord(criticalDrop, "harness")} with hook-OTel parity < ${HOOK_OTEL_PARITY_CRITICAL_PCT}%`,
    );
  if (warningDrop > 0)
    warnings.push(
      `${pluralWord(warningDrop, "harness")} with hook-OTel parity < ${HOOK_OTEL_PARITY_WARN_PCT}%`,
    );
}

function collectSystemCriticalIssues(
  inputs: PipelineVerdictInputs,
  critical: string[],
): void {
  if (inputs.unexplained > 0) critical.push("unexplained coverage cells");
  const allSanitization = inputs.sanitization.find(
    (row) => row["source"] === "",
  );
  const sanitizationViolations = allSanitization
    ? Number(allSanitization["violations"])
    : 0;
  if (sanitizationViolations > 0)
    critical.push(pluralWord(sanitizationViolations, "sanitization violation"));
  if (inputs.loadersFailing > 0)
    critical.push(pluralWord(inputs.loadersFailing, "failing loader"));
  if (inputs.spoolExceptions > 0)
    critical.push(pluralWord(inputs.spoolExceptions, "hook spool exception"));
}

function collectOperationalWarnings(
  inputs: PipelineVerdictInputs,
  warnings: string[],
): void {
  const disabled = inputs.activeDisabledHarnesses ?? 0;
  if (disabled > 0)
    warnings.push(pluralWord(disabled, "active disabled harness"));
  const unreg = inputs.unregisteredServices ?? 0;
  if (unreg > 0) warnings.push(pluralWord(unreg, "unregistered service"));
}

export function buildPipelineVerdict(inputs: PipelineVerdictInputs): Row {
  const critical: string[] = [];
  const warnings: string[] = [];
  collectSystemCriticalIssues(inputs, critical);
  collectFreshnessIssues(inputs.freshness, critical, warnings);
  const parityMismatchCount = collectParityAndHostIssues(
    inputs.parity,
    inputs.hostParity,
    critical,
    warnings,
  );
  collectHookOtelIssues(inputs.hookOtelParity ?? [], critical, warnings);
  collectOperationalWarnings(inputs, warnings);
  const unavailable = inputs.unavailable.map((name) => `${name} check`);
  if (critical.length > 0) {
    const failedToRun =
      unavailable.length > 0
        ? ` The ${joinLabels(unavailable)} failed to run.`
        : "";
    return {
      tone: "worsening",
      mark: "✕",
      label: "Inspect",
      headline: `Inspect ${joinLabels([...critical, ...warnings])} before trusting affected metrics.${failedToRun}`,
      critical_count: critical.length,
      warning_count: warnings.length,
      unavailable_count: unavailable.length,
    };
  }
  if (unavailable.length > 0) {
    const alsoInspect =
      warnings.length > 0 ? ` Also inspect ${joinLabels(warnings)}.` : "";
    return {
      tone: "episodic",
      mark: "!",
      label: "Unavailable",
      headline: `Pipeline health is unknown: the ${joinLabels(unavailable)} failed to run.${alsoInspect}`,
      critical_count: 0,
      warning_count: warnings.length,
      unavailable_count: unavailable.length,
    };
  }
  if (warnings.length > 0) {
    return {
      tone: "episodic",
      mark: "!",
      label:
        parityMismatchCount > 0 && warnings.length === 1
          ? "Parity mismatch"
          : "Degraded",
      headline: `Inspect ${joinLabels(warnings)} before trusting affected metrics.`,
      critical_count: 0,
      warning_count: warnings.length,
      unavailable_count: 0,
    };
  }
  return {
    tone: "improving",
    mark: "✓",
    label: "Healthy",
    headline:
      "Pipeline loaders, hook spools, sanitization, coverage, source parity, freshness lag, and host parity checks are healthy.",
    critical_count: 0,
    warning_count: 0,
    unavailable_count: 0,
  };
}
