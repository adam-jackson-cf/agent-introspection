/**
 * Shared filter specs and ClickHouse WHERE builders for diagnose commands.
 *
 * Parity port of `src/agent_introspection/diagnosis/filters.py`.
 */

import { sqlString } from "../core/clickhouse";
import {
  AUTOMATED_TEST_SESSION,
  EVALUATION_PATH,
  expandBucketClassFilter,
} from "../facts/project-buckets";
import { DATABASE } from "../facts/registry";
import {
  NON_INTERACTIVE_BUCKET_CLASSES,
  evalSessionsExclusion,
  harnessClause,
  roundHalfEven,
} from "./sql";

export interface FilterSpec {
  readonly days: number;
  readonly harness?: string | undefined;
  readonly bucket?: string | undefined;
  readonly bucketClass?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly includeAllClasses?: boolean | undefined;
  readonly model?: string | undefined;
  readonly database?: string | undefined;
}

export interface NormalizedFilterSpec {
  readonly days: number;
  readonly harness: string;
  readonly bucket: string;
  readonly bucketClass: string;
  readonly includeUnattributed: boolean;
  readonly includeAllClasses: boolean;
  readonly model: string;
  readonly database: string;
}

export interface DriftSpec {
  readonly database: string;
  readonly baselineDays: number;
  readonly recentDays: number;
  readonly model?: string | undefined;
  readonly harness?: string | undefined;
  readonly bucket?: string | undefined;
  readonly bucketClass?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly includeAllClasses?: boolean | undefined;
  readonly byEffort?: boolean | undefined;
}

export interface DefaultHygieneOptions {
  readonly bucket?: string | undefined;
  readonly bucketClass?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly includeAllClasses?: boolean | undefined;
  readonly hygiene?: string | undefined;
}

export interface HygieneClauseOptions {
  readonly alias: string;
  readonly allowStructuralCleanFallback: boolean;
}

export interface BucketClassClausesOptions {
  readonly alias?: string | undefined;
  readonly requireCleanInteractive?: boolean | undefined;
  readonly allowStructuralCleanFallback?: boolean | undefined;
}

export interface RollupWhereOptions {
  readonly days?: number | undefined;
  readonly alias?: string | undefined;
}

export interface TaskWhereOptions {
  readonly tsCol?: string | undefined;
  readonly alias?: string | undefined;
  readonly structuralClean?: boolean | undefined;
}

export interface ToolWhereOptions {
  readonly alias?: string | undefined;
}

export interface ModelCallWhereOptions {
  readonly days: number;
  readonly harness: string;
  readonly model: string;
  readonly database: string;
}

const INTERACTIVE_HYGIENE_CLASSES = new Set([
  "",
  "code_generation",
  "prose_generation",
]);

export function normalizeFilterSpec(spec: FilterSpec): NormalizedFilterSpec {
  return {
    days: spec.days,
    harness: spec.harness ?? "",
    bucket: spec.bucket ?? "",
    bucketClass: spec.bucketClass ?? "",
    includeUnattributed: spec.includeUnattributed ?? false,
    includeAllClasses: spec.includeAllClasses ?? false,
    model: spec.model ?? "",
    database: spec.database ?? DATABASE,
  };
}

export function driftTotalDays(spec: DriftSpec): number {
  return spec.baselineDays + spec.recentDays;
}

export function validateBucketClass(
  bucketClass: string,
  includeUnattributed = false,
): string {
  expandBucketClassFilter(bucketClass, includeUnattributed);
  return bucketClass;
}

export function roundOpt(
  value: number | null | undefined,
  digits = 2,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return null;
  }
  return roundHalfEven(value, digits);
}

export function pct(numerator: number, denominator: number): number | null {
  if (denominator <= 0) {
    return null;
  }
  return roundHalfEven((100.0 * numerator) / denominator, 2);
}

export function defaultHygiene(options: DefaultHygieneOptions = {}): string {
  const hygiene = options.hygiene ?? "";
  if (hygiene) return hygiene;
  const bucketClass = options.bucketClass ?? "";
  if (
    options.includeAllClasses ||
    !INTERACTIVE_HYGIENE_CLASSES.has(bucketClass)
  ) {
    return "";
  }
  if (options.bucket === "unattributed" || options.includeUnattributed) {
    return "structural_clean";
  }
  return "clean_interactive";
}

export function hygieneFilterClause(
  spec: FilterSpec,
  options: HygieneClauseOptions,
): string | null {
  const norm = normalizeFilterSpec(spec);
  if (
    norm.includeAllClasses ||
    !INTERACTIVE_HYGIENE_CLASSES.has(norm.bucketClass)
  ) {
    return null;
  }
  if (norm.bucket !== "unattributed" && !norm.includeUnattributed) {
    return `${options.alias}is_clean_interactive = 1`;
  }
  if (options.allowStructuralCleanFallback) {
    return `${options.alias}is_structural_clean = 1`;
  }
  if (norm.includeUnattributed && norm.bucket !== "unattributed") {
    return `(${options.alias}is_clean_interactive = 1 OR ${options.alias}bucket_class = 'unattributed')`;
  }
  return null;
}

function appendExpandedClassClause(
  clauses: string[],
  norm: NormalizedFilterSpec,
  alias: string,
): void {
  if (!norm.bucketClass) return;
  const expanded = expandBucketClassFilter(
    norm.bucketClass,
    norm.includeUnattributed,
  );
  if (expanded.length === 1) {
    clauses.push(`${alias}bucket_class = ${sqlString(expanded[0]!)}`);
  } else if (expanded.length > 1) {
    const vals = expanded.map((cls) => sqlString(cls)).join(", ");
    clauses.push(`${alias}bucket_class IN (${vals})`);
  }
}

function appendDefaultClassExclusion(
  clauses: string[],
  norm: NormalizedFilterSpec,
  alias: string,
): void {
  if (norm.bucket || norm.bucketClass || norm.includeAllClasses) return;
  const excludedList = norm.includeUnattributed
    ? NON_INTERACTIVE_BUCKET_CLASSES.filter((cls) => cls !== "unattributed")
    : NON_INTERACTIVE_BUCKET_CLASSES;
  const excluded = excludedList.map((cls) => sqlString(cls)).join(", ");
  clauses.push(`${alias}bucket_class NOT IN (${excluded})`);
}

export function bucketClassClauses(
  spec: FilterSpec,
  options: BucketClassClausesOptions = {},
): string[] {
  const norm = normalizeFilterSpec(spec);
  const alias = options.alias ?? "";
  const clauses: string[] = [];
  if (norm.bucket) {
    clauses.push(`${alias}project_bucket = ${sqlString(norm.bucket)}`);
  }
  appendExpandedClassClause(clauses, norm, alias);
  if (options.requireCleanInteractive) {
    const hygieneClause = hygieneFilterClause(norm, {
      alias,
      allowStructuralCleanFallback:
        options.allowStructuralCleanFallback ?? false,
    });
    if (hygieneClause !== null) clauses.push(hygieneClause);
  }
  appendDefaultClassExclusion(clauses, norm, alias);
  return clauses;
}

export function spawnedChildSessionsExclusion(alias = ""): string {
  return `${alias}is_subagent = 0`;
}

export function rollupWhere(
  spec: FilterSpec,
  options: RollupWhereOptions = {},
): string {
  const norm = normalizeFilterSpec(spec);
  const alias = options.alias ?? "";
  const span = Math.max(1, options.days ?? norm.days);
  const clauses = [
    `${alias}date >= toDate(now(), 'UTC') - INTERVAL ${span - 1} DAY`,
    harnessClause(norm.harness, norm.database, alias),
    ...bucketClassClauses(norm, { alias, requireCleanInteractive: true }),
  ];
  return clauses.join(" AND ");
}

export function taskWhere(
  spec: FilterSpec,
  options: TaskWhereOptions = {},
): string {
  const norm = normalizeFilterSpec(spec);
  const tsCol = options.tsCol ?? "start_ts";
  const alias = options.alias ?? "";
  const structuralClean = options.structuralClean ?? false;
  const clauses = [
    `${alias}${tsCol} >= now() - INTERVAL ${norm.days} DAY`,
    harnessClause(norm.harness, norm.database, alias),
    `NOT match(${alias}session_id, '${AUTOMATED_TEST_SESSION}')`,
    evalSessionsExclusion(norm.database, alias),
  ];
  if (structuralClean) {
    clauses.push(`${alias}is_structural_clean = 1`);
  }
  clauses.push(
    ...bucketClassClauses(norm, {
      alias,
      requireCleanInteractive: true,
      allowStructuralCleanFallback: !structuralClean,
    }),
  );
  if (norm.model) {
    clauses.push(`${alias}model = ${sqlString(norm.model)}`);
  }
  return clauses.join(" AND ");
}

export function toolWhere(
  spec: FilterSpec,
  options: ToolWhereOptions = {},
): string {
  const norm = normalizeFilterSpec(spec);
  const alias = options.alias ?? "";
  const clauses = [
    `${alias}ts >= now() - INTERVAL ${norm.days} DAY`,
    harnessClause(norm.harness, norm.database, alias),
    `NOT match(${alias}session_id, '${AUTOMATED_TEST_SESSION}')`,
    `NOT match(${alias}workdir, '${EVALUATION_PATH}')`,
    ...bucketClassClauses(norm, { alias }),
  ];
  return clauses.join(" AND ");
}

export function modelCallWhere(options: ModelCallWhereOptions): string {
  const clauses = [
    `ts >= now() - INTERVAL ${options.days} DAY`,
    harnessClause(options.harness, options.database),
    `NOT match(session_id, '${AUTOMATED_TEST_SESSION}')`,
    "model != ''",
  ];
  if (options.model) {
    clauses.push(`model = ${sqlString(options.model)}`);
  }
  return clauses.join(" AND ");
}
