/**
 * Project bucket classification and path normalization.
 *
 * Exact TypeScript port of `src/agent_introspection/facts/project_buckets.py`.
 */

import {
  ACTIVITY_CATEGORIES,
  ALIASES,
  ATTRIBUTED_BUCKET_CLASSES,
  BUCKET_CLASSES,
  BUCKET_CLASS_TO_CATEGORY,
  BUCKET_PREFIX_CLASSES,
  CLAUDE_SLUG_MAP,
  CLAUDE_SLUG_RE,
  CODEX_WT_RE,
  CONFIG_TOOLING_BUCKETS,
  DOCS_PLANNING_BUCKETS,
  DOT_PREFIXES,
  EXACT_PATH_BUCKETS,
  EXTERNAL_PREFIX_RULES,
  HOME_PREFIX_RE,
  HOME_PREFIX_RULES,
  IGNORED_EXACT_PATHS,
  IGNORED_REPO_KEYS,
  IGNORED_SYSTEM_PREFIXES,
  KNOWN_BUCKET_CLASSES,
  ORCA_BOTS_RULE,
  ORCA_WS_RE,
  PERSONAL_DOCS_PREFIX_RULES,
  PREFIX_ALIASES,
  PRIVATE_TMP_RE,
  PRIVATE_VAR_FOLDERS_RE,
  PROJECTS_RE,
  PROJECTS_SCRATCH_RULE,
  PR_LANDER_RE,
  REPO_KEY_FALLBACKS,
  ROOT_PREFIX_RE,
  SCRATCH_TMP_PREFIXES,
  TMP_REGEX_RULES,
  WORKTREES_RE,
  WORKTREE_SUFFIX_RE,
  type PrefixRule,
  type SubdirRule,
} from "./project-buckets-data";

export {
  ACTIVITY_CATEGORIES,
  ACTIVITY_CATEGORY_NAMES,
  ALIASES,
  ATTRIBUTED_BUCKET_CLASSES,
  AUTOMATED_TEST_SESSION,
  BUCKET_CLASSES,
  BUCKET_CLASS_FILTER_CHOICES,
  CLAUDE_SLUG_MAP,
  CONFIG_TOOLING_BUCKETS,
  DOCS_PLANNING_BUCKETS,
  DOT_PREFIXES,
  ENV_FAILURE_CATEGORIES,
  EVALUATION_PATH,
  IGNORED_EXACT_PATHS,
  IGNORED_REPO_KEYS,
  IGNORED_SYSTEM_PREFIXES,
  KNOWN_BUCKET_CLASSES,
  NON_INTERACTIVE_BUCKET_CLASSES,
  PREFIX_ALIASES,
  REPO_KEY_FALLBACKS,
  UNATTRIBUTED,
  type BucketClass,
} from "./project-buckets-data";

export {
  bucketClassSql,
  canonRepoTokenSql,
  pathBucketSql,
  repoKeyFallbackSql,
  sqlParts,
} from "./project-buckets-sql";

const RE_HOME = new RegExp(HOME_PREFIX_RE);
const RE_ROOT = new RegExp(ROOT_PREFIX_RE);
const RE_PRIVATE_TMP = new RegExp(PRIVATE_TMP_RE);
const RE_PRIVATE_VAR = new RegExp(PRIVATE_VAR_FOLDERS_RE);
const RE_WORKTREE_SUFFIX = new RegExp(WORKTREE_SUFFIX_RE);
const RE_CLAUDE_SLUG = new RegExp(CLAUDE_SLUG_RE);
const RE_PR_LANDER = new RegExp(PR_LANDER_RE);
const RE_PROJECTS = new RegExp(PROJECTS_RE);
const RE_WORKTREES = new RegExp(WORKTREES_RE);
const RE_ORCA_WS = new RegExp(ORCA_WS_RE);
const RE_CODEX_WT = new RegExp(CODEX_WT_RE);

const TMP_BUCKET_RULES: readonly (readonly [
  RegExp,
  readonly [string, string],
])[] = TMP_REGEX_RULES.map(([pattern, bucket, cls]) => [
  new RegExp(pattern),
  [bucket, cls] as const,
]);

const CONFIG_TOOLING_SET = new Set<string>(CONFIG_TOOLING_BUCKETS);
const DOCS_PLANNING_SET = new Set<string>(DOCS_PLANNING_BUCKETS);
const BUCKET_CLASS_SET = new Set<string>(BUCKET_CLASSES);
const IGNORED_EXACT_PATH_SET = new Set<string>(IGNORED_EXACT_PATHS);
const IGNORED_REPO_KEY_SET = new Set<string>(IGNORED_REPO_KEYS);

export type BucketPair = readonly [string, string];

export function bucketClassFor(bucket: string): string {
  if (!bucket || bucket === "unattributed") return "unattributed";
  for (const [prefix, bucketClass] of BUCKET_PREFIX_CLASSES) {
    if (bucket.startsWith(prefix)) return bucketClass;
  }
  if (CONFIG_TOOLING_SET.has(bucket)) return "config_tooling";
  if (DOCS_PLANNING_SET.has(bucket)) return "docs_planning";
  return Object.hasOwn(KNOWN_BUCKET_CLASSES, bucket)
    ? KNOWN_BUCKET_CLASSES[bucket]!
    : "code_repo";
}

export function activityCategoryFor(bucketClass: string): string {
  return Object.hasOwn(BUCKET_CLASS_TO_CATEGORY, bucketClass)
    ? BUCKET_CLASS_TO_CATEGORY[bucketClass]!
    : "unattributed";
}

/** Expand an activity category, 'all', or fine-grained bucket_class into concrete classes. */
export function expandBucketClassFilter(
  bucketClass: string,
  includeUnattributed = false,
): readonly string[] {
  if (!bucketClass) return [];
  if (bucketClass === "all") {
    return includeUnattributed ? BUCKET_CLASSES : ATTRIBUTED_BUCKET_CLASSES;
  }
  if (Object.hasOwn(ACTIVITY_CATEGORIES, bucketClass)) {
    const classes = ACTIVITY_CATEGORIES[bucketClass]!;
    return includeUnattributed ? [...classes, "unattributed"] : [...classes];
  }
  if (BUCKET_CLASS_SET.has(bucketClass)) {
    if (bucketClass === "unattributed" || !includeUnattributed) {
      return [bucketClass];
    }
    return [bucketClass, "unattributed"];
  }
  throw new Error(`unknown bucket_class: '${bucketClass}'`);
}

function resolveAliasOrPrefix(token: string): string | null {
  if (Object.hasOwn(ALIASES, token)) return ALIASES[token]!;
  for (const [pref, target] of PREFIX_ALIASES) {
    if (token.startsWith(pref)) return target;
  }
  return null;
}

export function canonRepoToken(tok: string): string {
  const token = tok.trim().replace(/\/+$/, "");
  if (!token) return "";
  const matched = resolveAliasOrPrefix(token);
  if (matched !== null) return matched;
  const stripped = token.replace(RE_WORKTREE_SUFFIX, "");
  if (stripped && stripped !== token) {
    return resolveAliasOrPrefix(stripped) ?? stripped;
  }
  return token;
}

function normalizeRawPath(raw: string): string {
  let p = raw.trim();
  if (!p) return "";
  p = p.replace(RE_HOME, "~$1");
  p = p.replace(RE_ROOT, "~$1");
  p = p.replace(RE_PRIVATE_TMP, "/tmp$1");
  p = p.replace(RE_PRIVATE_VAR, "/var/folders$1");
  if (p !== "/") {
    p = p.replace(/\/+$/, "") || "/";
  }
  return p;
}

function matchPrefixOrExact(p: string, prefix: string): boolean {
  return p === prefix || p.startsWith(`${prefix}/`);
}

function matchPrefixRule(
  p: string,
  rules: readonly PrefixRule[],
): BucketPair | null {
  for (const [pref, boundary, bucket, cls] of rules) {
    const ok = boundary ? matchPrefixOrExact(p, pref) : p.startsWith(pref);
    if (ok) return [bucket, cls];
  }
  return null;
}

function matchSubdirRule(p: string, rule: SubdirRule): BucketPair | null {
  const [pref, bucketPrefix, defaultSub, cls] = rule;
  if (!matchPrefixOrExact(p, pref)) return null;
  const depth = pref.split("/").length;
  const parts = p.split("/");
  const sub = parts[depth] || defaultSub;
  return [`${bucketPrefix}${sub}`, cls];
}

function normalizeSpecialHomePath(p: string): BucketPair | null {
  const matched =
    matchSubdirRule(p, ORCA_BOTS_RULE) ?? matchPrefixRule(p, HOME_PREFIX_RULES);
  if (matched !== null) return matched;
  if (
    (p.includes("/codex-accounts/") && p.includes("/memories")) ||
    matchPrefixOrExact(p, "~/.codex/memories")
  ) {
    return ["system:codex-memories", "system_memory"];
  }
  return (
    matchSubdirRule(p, PROJECTS_SCRATCH_RULE) ??
    matchPrefixRule(p, PERSONAL_DOCS_PREFIX_RULES)
  );
}

function normalizeTmpPath(p: string): BucketPair | null {
  const mCs = RE_CLAUDE_SLUG.exec(p);
  if (mCs !== null) {
    const slug = mCs[1] ?? "";
    for (const [token, bucket, cls] of CLAUDE_SLUG_MAP) {
      if (slug.includes(token)) return [bucket, cls];
    }
    return ["scratch:claude-scratchpad", "scratch_tmp"];
  }
  for (const [pattern, result] of TMP_BUCKET_RULES) {
    if (pattern.test(p)) return result;
  }
  const ext = matchPrefixRule(p, EXTERNAL_PREFIX_RULES);
  if (ext !== null) return ext;
  if (SCRATCH_TMP_PREFIXES.some((pref) => p.startsWith(pref))) {
    return ["scratch:tmp", "scratch_tmp"];
  }
  return null;
}

function canonPair(rawToken: string): BucketPair | null {
  const canonical = canonRepoToken(rawToken);
  return canonical ? [canonical, bucketClassFor(canonical)] : null;
}

function matchDotOrExactPath(p: string): BucketPair | null {
  for (const [pref, bucket, cls] of DOT_PREFIXES) {
    if (p === pref || p.startsWith(`${pref}/`) || p.startsWith(`${pref}-`)) {
      return [bucket, cls];
    }
  }
  for (const [exact, bucket, cls] of EXACT_PATH_BUCKETS) {
    if (p === exact) return [bucket, cls];
  }
  return null;
}

function normalizeWorkspaceOrDotPath(p: string): BucketPair | null {
  const mOrca = RE_ORCA_WS.exec(p);
  if (mOrca !== null) {
    const first = mOrca[1] ?? "";
    return first === ".agents"
      ? ["dot-agents", "config_tooling"]
      : canonPair(first);
  }
  const mCwt = RE_CODEX_WT.exec(p);
  if (mCwt !== null) return canonPair(mCwt[1] ?? "");
  return matchDotOrExactPath(p);
}

function matchWorktreePath(p: string): BucketPair | null {
  const mWt = RE_WORKTREES.exec(p);
  if (mWt === null) return null;
  const first = mWt[1] ?? "";
  const second = mWt[2];
  if (first === "eval" && second) {
    const cEval = canonRepoToken(second);
    return cEval ? [`eval:${cEval}`, "eval_sandbox"] : null;
  }
  return canonPair(first);
}

function normalizeRepoPath(p: string): BucketPair | null {
  const mPl = RE_PR_LANDER.exec(p);
  if (mPl !== null) {
    const part1 = mPl[1] ?? "";
    const part2 = mPl[2] ?? "";
    const sep = part1.indexOf("__");
    return canonPair(sep >= 0 ? part1.slice(sep + 2) : part2);
  }
  const mProj = RE_PROJECTS.exec(p);
  if (mProj !== null) return canonPair(mProj[1] ?? "");
  return matchWorktreePath(p) ?? normalizeWorkspaceOrDotPath(p);
}

export function normalizePath(raw: string): BucketPair | null {
  const p = raw ? normalizeRawPath(raw) : "";
  if (
    !p ||
    IGNORED_EXACT_PATH_SET.has(p) ||
    IGNORED_SYSTEM_PREFIXES.some((pref) => p.startsWith(pref))
  ) {
    return null;
  }
  if (p === "/tmp") return ["scratch:tmp", "scratch_tmp"];
  return (
    normalizeSpecialHomePath(p) ?? normalizeTmpPath(p) ?? normalizeRepoPath(p)
  );
}

export function normalizeRepoKeyFallback(rk: string): BucketPair | null {
  const key = rk.trim();
  if (!key || IGNORED_REPO_KEY_SET.has(key)) return null;
  if (Object.hasOwn(REPO_KEY_FALLBACKS, key)) {
    return REPO_KEY_FALLBACKS[key]!;
  }
  if (key.startsWith("build-all-hands")) {
    return ["docs:planning", "docs_planning"];
  }
  return canonPair(key);
}
