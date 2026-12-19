/**
 * Stage 0 study scoping: bucket inventory, tier classification, and AE-18 baselines.
 *
 * Parity port of `src/agent_introspection/diagnosis/scope.py`.
 */

import { bucketClassFor } from "../facts/project-buckets";
import { DATABASE, type SqlRunner } from "../facts/store";
import { compareCodePoints, formatTimestampUtc } from "./fault-linkage-time";
import { runGit } from "./git-extract-git";
import {
  GATE_NAMES,
  baselineBefore,
  buildBaselineSnapshot,
  classifyChangepointPath,
  extractAe18Baseline,
  extractAe18Timeline,
  extractChangepoints,
  gateChangepointToDict,
  parseGitLogRecords,
  parseLsTreeLines,
  repoBaselineSnapshotToDict,
  sampleCheckpoints,
  type CommitRecord,
  type ExtractAe18BaselineOptions,
  type ExtractAe18TimelineOptions,
  type GateChangepoint,
  type GateName,
  type RepoBaselineSnapshot,
} from "./scope-baseline";
import {
  EXCLUDED_CLASS_REASONS,
  MANIFEST_VERSION,
  PRIMARY_WINDOW,
  SENSITIVITY_WINDOW,
  TIER_SORT_ORDER,
  VALID_TIERS,
  classifyTier,
  discoverLocalRepo,
  expandHomePath,
  loadProjectOverrides,
  type BucketScopeEntry,
  type ProjectOverride,
  type StudyManifest,
} from "./scope-overrides";
import {
  asFloat,
  asInt,
  roundHalfEven,
  queryRows,
  validateDb,
  validatePositive,
  type SqlRow,
} from "./sql";

export {
  EXCLUDED_CLASS_REASONS,
  GATE_NAMES,
  MANIFEST_VERSION,
  PRIMARY_WINDOW,
  SENSITIVITY_WINDOW,
  TIER_SORT_ORDER,
  VALID_TIERS,
  baselineBefore,
  buildBaselineSnapshot,
  classifyChangepointPath,
  classifyTier,
  discoverLocalRepo,
  expandHomePath,
  extractAe18Baseline,
  extractAe18Timeline,
  extractChangepoints,
  gateChangepointToDict,
  loadProjectOverrides,
  parseGitLogRecords,
  parseLsTreeLines,
  repoBaselineSnapshotToDict,
  sampleCheckpoints,
  type BucketScopeEntry,
  type CommitRecord,
  type ExtractAe18BaselineOptions,
  type ExtractAe18TimelineOptions,
  type GateChangepoint,
  type GateName,
  type ProjectOverride,
  type RepoBaselineSnapshot,
  type StudyManifest,
};

export interface InventoryRow {
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly tasks: number;
  readonly source_edit_tasks: number;
  readonly verify_calls: number;
  readonly cost_usd: number;
  readonly harnesses: string[];
  readonly min_date: string;
  readonly max_date: string;
}

export interface QueryBucketInventoryOptions {
  readonly days?: number | null | undefined;
  readonly database?: string | undefined;
}

export interface BuildStudyManifestOptions {
  readonly searchRoots?: readonly string[] | undefined;
  readonly overridesPath?: string | null | undefined;
  readonly days?: number | null | undefined;
  readonly includeHistory?: boolean | undefined;
  readonly database?: string | undefined;
}

function normalizeInventoryRow(raw: SqlRow): InventoryRow {
  const bucket = String(raw["project_bucket"] ?? "").trim() || "unattributed";
  const rawClass = String(raw["bucket_class"] ?? "").trim();
  const bucketClass = rawClass || bucketClassFor(bucket);
  const rawHarnesses = raw["harnesses"];
  const harnesses = Array.isArray(rawHarnesses)
    ? Array.from(
        new Set(rawHarnesses.map((item) => String(item)).filter(Boolean)),
      ).sort(compareCodePoints)
    : [];
  return {
    project_bucket: bucket,
    bucket_class: bucketClass,
    tasks: asInt(raw["tasks"]),
    source_edit_tasks: asInt(raw["source_edit_tasks"]),
    verify_calls: asInt(raw["verify_calls"]),
    cost_usd: roundHalfEven(asFloat(raw["cost_usd"]), 4),
    harnesses,
    min_date: String(raw["min_date"] ?? ""),
    max_date: String(raw["max_date"] ?? ""),
  };
}

export async function queryBucketInventory(
  run: SqlRunner,
  options: QueryBucketInventoryOptions = {},
): Promise<InventoryRow[]> {
  const db = validateDb(options.database ?? DATABASE);
  const days = options.days ?? null;
  if (days !== null) {
    validatePositive("days", days);
  }
  const whereClause =
    days !== null ? `WHERE start_ts >= now64(9) - INTERVAL ${days} DAY\n` : "";
  const sql =
    "SELECT\n" +
    "    if(project_bucket = '', 'unattributed', project_bucket) AS project_bucket,\n" +
    "    if(any(bucket_class) = '', 'unattributed', any(bucket_class)) AS bucket_class,\n" +
    "    count() AS tasks,\n" +
    "    countIf(edited_source_code = 1) AS source_edit_tasks,\n" +
    "    sum(verify_calls) AS verify_calls,\n" +
    "    round(sum(cost_usd), 4) AS cost_usd,\n" +
    "    arraySort(groupUniqArray(harness)) AS harnesses,\n" +
    "    formatDateTime(min(start_ts), '%Y-%m-%d', 'UTC') AS min_date,\n" +
    "    formatDateTime(max(start_ts), '%Y-%m-%d', 'UTC') AS max_date\n" +
    `FROM ${db}.task_diagnostics_snapshot\n` +
    `${whereClause}` +
    "GROUP BY project_bucket\n" +
    "ORDER BY tasks DESC, project_bucket ASC\n" +
    "FORMAT JSONEachRow";
  const rows = (await queryRows(run, sql)).map(normalizeInventoryRow);
  return [...rows].sort(
    (a, b) =>
      b.tasks - a.tasks ||
      compareCodePoints(a.project_bucket, b.project_bucket),
  );
}

function extractRepoBaselines(
  localPath: string | null,
  hasVcs: boolean,
  tier: string,
  bucket: string,
  includeHistory: boolean,
): readonly [
  RepoBaselineSnapshot | null,
  RepoBaselineSnapshot[],
  GateChangepoint[],
] {
  if (localPath === null || !hasVcs || tier === "excluded") {
    return [null, [], []];
  }
  if (includeHistory) {
    const [history, changepoints] = extractAe18Timeline(localPath, {
      projectBucket: bucket,
    });
    const latest = history.length > 0 ? history[history.length - 1]! : null;
    return [latest, history, changepoints];
  }
  const probe = runGit(localPath, ["rev-parse", "--verify", "HEAD"]);
  if (probe.returncode !== 0) return [null, [], []];
  return [
    extractAe18Baseline(localPath, "HEAD", { projectBucket: bucket }),
    [],
    [],
  ];
}

function buildBucketEntry(
  row: InventoryRow,
  searchRoots: readonly string[],
  overrides: Readonly<Record<string, ProjectOverride>>,
  includeHistory: boolean,
): BucketScopeEntry {
  const bucket = row.project_bucket;
  const override = Object.hasOwn(overrides, bucket) ? overrides[bucket]! : null;
  const bucketClass =
    override !== null && override.bucket_class
      ? override.bucket_class
      : row.bucket_class;
  const [localPath, hasVcs] = discoverLocalRepo(bucket, searchRoots, overrides);
  const [tier, excludedReason] = classifyTier(
    bucket,
    bucketClass,
    hasVcs,
    override,
  );
  const [latest, history, changepoints] = extractRepoBaselines(
    localPath,
    hasVcs,
    tier,
    bucket,
    includeHistory,
  );
  return {
    project_bucket: bucket,
    bucket_class: bucketClass,
    tier,
    tasks: row.tasks,
    source_edit_tasks: row.source_edit_tasks,
    verify_calls: row.verify_calls,
    cost_usd: row.cost_usd,
    harnesses: [...row.harnesses],
    min_date: row.min_date,
    max_date: row.max_date,
    local_path: localPath,
    has_vcs: hasVcs,
    excluded_reason: excludedReason,
    latest_baseline: latest,
    baseline_history: history,
    changepoints,
  };
}

export function studyManifestToDict(manifest: StudyManifest): {
  readonly manifest_version: number;
  readonly generated_at: string;
  readonly date_range: [string, string];
  readonly primary_window: string;
  readonly sensitivity_window: string;
  readonly buckets: BucketScopeEntry[];
} {
  return {
    manifest_version: manifest.manifest_version,
    generated_at: manifest.generated_at,
    date_range: [manifest.date_range[0], manifest.date_range[1]],
    primary_window: manifest.primary_window,
    sensitivity_window: manifest.sensitivity_window,
    buckets: manifest.buckets.map((b) => ({
      ...b,
      harnesses: [...b.harnesses],
      latest_baseline:
        b.latest_baseline !== null
          ? repoBaselineSnapshotToDict(b.latest_baseline)
          : null,
      baseline_history: b.baseline_history.map(repoBaselineSnapshotToDict),
      changepoints: b.changepoints.map(gateChangepointToDict),
    })),
  };
}

export async function buildStudyManifest(
  run: SqlRunner,
  options: BuildStudyManifestOptions = {},
): Promise<StudyManifest> {
  const searchRoots = options.searchRoots ?? [];
  const includeHistory = options.includeHistory ?? true;
  const overrides = loadProjectOverrides(options.overridesPath ?? null);
  const inventory = await queryBucketInventory(run, {
    days: options.days,
    database: options.database,
  });
  const entries = inventory.map((row) =>
    buildBucketEntry(row, searchRoots, overrides, includeHistory),
  );
  entries.sort(
    (a, b) =>
      (TIER_SORT_ORDER[a.tier] ?? 99) - (TIER_SORT_ORDER[b.tier] ?? 99) ||
      b.tasks - a.tasks ||
      compareCodePoints(a.project_bucket, b.project_bucket),
  );
  const minDates = entries
    .map((e) => e.min_date)
    .filter(Boolean)
    .sort(compareCodePoints);
  const maxDates = entries
    .map((e) => e.max_date)
    .filter(Boolean)
    .sort(compareCodePoints);
  const dateRange: readonly [string, string] =
    minDates.length > 0 && maxDates.length > 0
      ? [minDates[0]!, maxDates[maxDates.length - 1]!]
      : ["", ""];
  return {
    manifest_version: MANIFEST_VERSION,
    generated_at: formatTimestampUtc(Date.now() / 1000),
    date_range: dateRange,
    primary_window: PRIMARY_WINDOW,
    sensitivity_window: SENSITIVITY_WINDOW,
    buckets: entries,
  };
}
