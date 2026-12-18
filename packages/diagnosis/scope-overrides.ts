/**
 * Project override TOML loading, local repository discovery, and tier classification.
 *
 * Parity port of override/discovery/tier helpers in
 * `src/agent_introspection/diagnosis/scope.py`.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseToml } from "../core/toml";
import {
  BUCKET_CLASSES,
  NON_INTERACTIVE_BUCKET_CLASSES,
  bucketClassFor,
} from "../facts/project-buckets";
import { resolveRealPath } from "./extract-bridges-paths";
import { compareCodePoints } from "./fault-linkage-time";
import type { GateChangepoint, RepoBaselineSnapshot } from "./scope-baseline";

export const MANIFEST_VERSION = 1;
export const PRIMARY_WINDOW = "recent_14d_vs_prior_42d";
export const SENSITIVITY_WINDOW = "recent_30d_vs_prior_60d";

const SKIP_SEARCH_DIRS = new Set([
  ".git",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".venv",
  "__pycache__",
  "node_modules",
]);

export const VALID_TIERS = new Set([
  "A",
  "A_telemetry_only",
  "B",
  "C",
  "excluded",
]);

export const TIER_SORT_ORDER: Readonly<Record<string, number>> = {
  A: 0,
  A_telemetry_only: 1,
  B: 2,
  C: 3,
  excluded: 4,
};

const EXCLUDED_CLASS_REASON_TEXT: Readonly<Record<string, string>> = {
  eval_sandbox: "synthetic evaluation sandbox",
  automated_bot: "automated or scheduled bot workload",
  scratch_tmp: "ephemeral scratch or tmp workspace",
  personal_chat: "non-engineering personal chat or maintenance",
  system_memory: "automated system memory consolidation",
  unattributed: "unattributed tasks with no repository path",
};

export const EXCLUDED_CLASS_REASONS: Readonly<Record<string, string>> =
  Object.fromEntries(
    NON_INTERACTIVE_BUCKET_CLASSES.map((cls) => [
      cls,
      EXCLUDED_CLASS_REASON_TEXT[cls] ?? `excluded bucket class: ${cls}`,
    ]),
  );

const SIMPLE_CLASS_TIERS: Readonly<Record<string, string>> = {
  config_tooling: "B",
  docs_planning: "C",
};

const BUCKET_CLASS_SET = new Set<string>(BUCKET_CLASSES);

export interface ProjectOverride {
  readonly bucket: string;
  readonly local_path: string | null;
  readonly bucket_class: string | null;
  readonly tier: string | null;
  readonly excluded_reason: string | null;
}

export interface BucketScopeEntry {
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly tier: string;
  readonly tasks: number;
  readonly source_edit_tasks: number;
  readonly verify_calls: number;
  readonly cost_usd: number;
  readonly harnesses: readonly string[];
  readonly min_date: string;
  readonly max_date: string;
  readonly local_path: string | null;
  readonly has_vcs: boolean;
  readonly excluded_reason: string | null;
  readonly latest_baseline: RepoBaselineSnapshot | null;
  readonly baseline_history: readonly RepoBaselineSnapshot[];
  readonly changepoints: readonly GateChangepoint[];
}

export interface StudyManifest {
  readonly manifest_version: number;
  readonly generated_at: string;
  readonly date_range: readonly [string, string];
  readonly primary_window: string;
  readonly sensitivity_window: string;
  readonly buckets: readonly BucketScopeEntry[];
}

export function expandHomePath(rawPath: string): string {
  if (rawPath === "~") return homedir();
  if (rawPath.startsWith("~/")) return join(homedir(), rawPath.slice(2));
  return rawPath;
}

function isPlainTable(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function optionalText(
  entry: Readonly<Record<string, unknown>>,
  key: string,
  bucket: string,
): string | null {
  if (
    !Object.hasOwn(entry, key) ||
    entry[key] === null ||
    entry[key] === undefined
  ) {
    return null;
  }
  const value = entry[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(
      `projects override '${bucket}': ${key} must be a non-empty string`,
    );
  }
  return value.trim();
}

function parseOverrideEntry(
  bucket: string,
  entry: Readonly<Record<string, unknown>>,
): ProjectOverride {
  const name = bucket.trim();
  if (!name) {
    throw new Error("projects override bucket name must be non-empty");
  }
  const localPath = optionalText(entry, "local_path", name);
  const bucketClass = optionalText(entry, "bucket_class", name);
  const tier = optionalText(entry, "tier", name);
  const excludedReason = optionalText(entry, "excluded_reason", name);
  if (bucketClass !== null && !BUCKET_CLASS_SET.has(bucketClass)) {
    throw new Error(
      `projects override '${name}': unknown bucket_class '${bucketClass}'`,
    );
  }
  if (tier !== null && !VALID_TIERS.has(tier)) {
    throw new Error(`projects override '${name}': unknown tier '${tier}'`);
  }
  return {
    bucket: name,
    local_path: localPath,
    bucket_class: bucketClass,
    tier,
    excluded_reason: excludedReason,
  };
}

function rawOverrideItems(
  document: Readonly<Record<string, unknown>>,
): (readonly [string, unknown])[] {
  if (isPlainTable(document["projects"])) {
    return Object.entries(document["projects"]);
  }
  if (Array.isArray(document["project"])) {
    return document["project"].map((item) => [
      isPlainTable(item) && item["bucket"] !== undefined
        ? String(item["bucket"])
        : "",
      item,
    ]);
  }
  return Object.entries(document).filter(([, val]) => isPlainTable(val));
}

export function loadProjectOverrides(
  overridesPath: string | null | undefined,
): Record<string, ProjectOverride> {
  if (!overridesPath || !existsSync(overridesPath)) return {};
  const document = parseToml(readFileSync(overridesPath, "utf8"));
  const overrides: Record<string, ProjectOverride> = {};
  for (const [bucket, entry] of rawOverrideItems(document)) {
    if (!isPlainTable(entry)) {
      throw new Error(`projects override '${bucket}' must be a table`);
    }
    const parsed = parseOverrideEntry(bucket, entry);
    overrides[parsed.bucket] = parsed;
  }
  return overrides;
}

function isDirSafe(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function hasGitMarker(directory: string): boolean {
  return existsSync(join(directory, ".git"));
}

function searchRootCandidates(root: string, bucket: string): string[] {
  const rootPath = expandHomePath(root);
  if (!isDirSafe(rootPath)) return [];
  const candidates: string[] = [];
  const direct = join(rootPath, bucket);
  if (isDirSafe(direct)) candidates.push(direct);
  const children = [...readdirSync(rootPath)]
    .filter(
      (name) => !SKIP_SEARCH_DIRS.has(name) && isDirSafe(join(rootPath, name)),
    )
    .sort(compareCodePoints);
  for (const name of children) {
    const nested = join(rootPath, name, bucket);
    if (isDirSafe(nested)) candidates.push(nested);
  }
  return candidates;
}

function searchRootsForBucket(
  bucket: string,
  searchRoots: readonly string[],
): readonly [string | null, boolean] {
  let firstNonVcs: string | null = null;
  for (const root of searchRoots) {
    for (const candidate of searchRootCandidates(root, bucket)) {
      if (hasGitMarker(candidate)) return [resolveRealPath(candidate), true];
      if (firstNonVcs === null) firstNonVcs = resolveRealPath(candidate);
    }
  }
  return [firstNonVcs, false];
}

export function discoverLocalRepo(
  bucket: string,
  searchRoots: readonly string[],
  overrides: Readonly<Record<string, ProjectOverride>>,
): readonly [string | null, boolean] {
  const override = Object.hasOwn(overrides, bucket)
    ? overrides[bucket]
    : undefined;
  if (override !== undefined && override.local_path !== null) {
    const explicit = expandHomePath(override.local_path);
    return isDirSafe(explicit)
      ? [resolveRealPath(explicit), hasGitMarker(explicit)]
      : [null, false];
  }
  if (!bucket || bucket === "unattributed" || bucket.includes(":")) {
    return [null, false];
  }
  return searchRootsForBucket(bucket, searchRoots);
}

function overrideTier(
  effectiveClass: string,
  override: ProjectOverride | null,
): readonly [string, string | null] | null {
  if (override === null) return null;
  if (override.tier !== null) {
    if (override.tier === "excluded") {
      const reason =
        override.excluded_reason ??
        EXCLUDED_CLASS_REASONS[effectiveClass] ??
        "explicitly excluded by project override";
      return ["excluded", reason];
    }
    return [override.tier, null];
  }
  if (override.excluded_reason !== null) {
    return ["excluded", override.excluded_reason];
  }
  return null;
}

export function classifyTier(
  bucket: string,
  bucketClass: string,
  hasVcs: boolean,
  override: ProjectOverride | null,
): readonly [string, string | null] {
  const effectiveClass =
    (override !== null && override.bucket_class
      ? override.bucket_class
      : bucketClass) || bucketClassFor(bucket);
  const overridden = overrideTier(effectiveClass, override);
  if (overridden !== null) return overridden;
  if (effectiveClass === "code_repo") {
    return [hasVcs ? "A" : "A_telemetry_only", null];
  }
  const simpleTier = SIMPLE_CLASS_TIERS[effectiveClass];
  if (simpleTier !== undefined) return [simpleTier, null];
  return [
    "excluded",
    EXCLUDED_CLASS_REASONS[effectiveClass] ??
      `excluded bucket class: ${effectiveClass}`,
  ];
}
