/**
 * ClickHouse SQL expression builders for project bucketing.
 *
 * Byte-for-byte port of `src/agent_introspection/facts/project_buckets_sql.py`.
 */

import * as pb from "./project-buckets-data";

const PYTHON_RE_SPECIAL_RE = /[()[\]{}?*+\-|^$\\.&~# \t\n\r\v\f]/g;

function pythonReEscape(value: string): string {
  return value.replace(PYTHON_RE_SPECIAL_RE, "\\$&");
}

function sqlLit(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

function sqlList(items: readonly string[]): string {
  return items.map((item) => sqlLit(item)).join(", ");
}

function resolveAliasOrPrefixSql(varName: string): string {
  const keys = Object.keys(pb.ALIASES)
    .map((k) => sqlLit(k))
    .join(", ");
  const vals = Object.values(pb.ALIASES)
    .map((v) => sqlLit(v))
    .join(", ");
  const prefixArms = pb.PREFIX_ALIASES.map(
    ([pref, target]) =>
      `startsWith(${varName}, ${sqlLit(pref)}), ${sqlLit(target)}`,
  );
  const prefixFallback = `multiIf(${[...prefixArms, sqlLit("")].join(", ")})`;
  return `if(${varName} = '', '', transform(${varName}, [${keys}], [${vals}], ${prefixFallback}))`;
}

export function canonRepoTokenSql(expr: string): string {
  const trimmed = `trimRight(trimBoth(${expr}), '/')`;
  const stripped = `replaceRegexpOne(pb_raw, ${sqlLit(pb.WORKTREE_SUFFIX_RE)}, '')`;
  const resolved = `arrayMap(pb_t -> ${resolveAliasOrPrefixSql("pb_t")}, [pb_raw, pb_s])`;
  const body =
    "if(pb_raw = '', '', " +
    "arrayMap(pb_m -> multiIf(" +
    "pb_m[1] != '', pb_m[1], " +
    "pb_s != '' AND pb_s != pb_raw, if(pb_m[2] != '', pb_m[2], pb_s), " +
    `pb_raw), [${resolved}])[1])`;
  return `arrayMap(pb_raw -> arrayMap(pb_s -> ${body}, [${stripped}])[1], [${trimmed}])[1]`;
}

export function bucketClassSql(bucketExpr: string): string {
  const prefixArms = pb.BUCKET_PREFIX_CLASSES.map(
    ([prefix, bucketClass]) =>
      `startsWith(pb_b, ${sqlLit(prefix)}), ${sqlLit(bucketClass)}, `,
  ).join("");
  return (
    "toLowCardinality(arrayMap(pb_b -> multiIf(" +
    "pb_b = '' OR pb_b = 'unattributed', 'unattributed', " +
    prefixArms +
    `pb_b IN (${sqlList(pb.CONFIG_TOOLING_BUCKETS)}), 'config_tooling', ` +
    `pb_b IN (${sqlList(pb.DOCS_PLANNING_BUCKETS)}), 'docs_planning', ` +
    "'code_repo'" +
    `), [toString(${bucketExpr})])[1])`
  );
}

function normPathSql(expr: string): string {
  const normHome = `replaceRegexpOne(trimBoth(${expr}), ${sqlLit(pb.HOME_PREFIX_RE)}, '~\\\\1')`;
  const normRoot = `replaceRegexpOne(${normHome}, ${sqlLit(pb.ROOT_PREFIX_RE)}, '~\\\\1')`;
  const normTmp = `replaceRegexpOne(${normRoot}, ${sqlLit(pb.PRIVATE_TMP_RE)}, '/tmp\\\\1')`;
  const normVar = `replaceRegexpOne(${normTmp}, ${sqlLit(pb.PRIVATE_VAR_FOLDERS_RE)}, '/var/folders\\\\1')`;
  return (
    "arrayMap(pb_r -> if(pb_r = '' OR pb_r = '/', pb_r, " +
    `if(replaceRegexpOne(pb_r, ${sqlLit(pb.TRAILING_SLASH_RE)}, '') = '', '/', ` +
    `replaceRegexpOne(pb_r, ${sqlLit(pb.TRAILING_SLASH_RE)}, ''))), [${normVar}])[1]`
  );
}

function prefixRuleArms(rules: readonly pb.PrefixRule[]): string[] {
  const arms: string[] = [];
  for (const [pref, boundary, bucket] of rules) {
    const cond = boundary
      ? `pb_p = ${sqlLit(pref)} OR startsWith(pb_p, ${sqlLit(`${pref}/`)})`
      : `startsWith(pb_p, ${sqlLit(pref)})`;
    arms.push(`${cond}, ${sqlLit(bucket)}`);
  }
  return arms;
}

function subdirRuleArms(rule: pb.SubdirRule): string[] {
  const [pref, bucketPrefix, defaultSub] = rule;
  const sub = `extract(pb_p, ${sqlLit(`^${pythonReEscape(pref)}/([^/]+)`)})`;
  return [
    `startsWith(pb_p, ${sqlLit(`${pref}/`)}), ` +
      `concat(${sqlLit(bucketPrefix)}, if(${sub} != '', ${sub}, ${sqlLit(defaultSub)}))`,
    `pb_p = ${sqlLit(pref)}, ${sqlLit(bucketPrefix + defaultSub)}`,
  ];
}

function repoExtractArms(): string[] {
  const plP1 =
    "extract(pb_p, '^~/\\\\.local/state/pr-lander/(?:repos|worktrees)/([^/]+)/[^/]+')";
  const plP2 =
    "extract(pb_p, '^~/\\\\.local/state/pr-lander/(?:repos|worktrees)/[^/]+/([^/]+)')";
  const plRaw = `if(position(${plP1}, '__') > 0, substring(${plP1}, position(${plP1}, '__') + 2), ${plP2})`;
  const wtFirst = "extract(pb_p, '^~/worktrees/([^/]+)')";
  const wtSecond = "extract(pb_p, '^~/worktrees/[^/]+/([^/]+)')";
  const orcaFirst = "extract(pb_p, '^~/orca/workspaces/([^/]+)')";
  const dotArms = pb.DOT_PREFIXES.map(
    ([pref, bucket]) =>
      `pb_p = ${sqlLit(pref)} OR startsWith(pb_p, ${sqlLit(`${pref}/`)}) ` +
      `OR startsWith(pb_p, ${sqlLit(`${pref}-`)}), ${sqlLit(bucket)}`,
  );
  const exactArms = pb.EXACT_PATH_BUCKETS.map(
    ([exact, bucket]) => `pb_p = ${sqlLit(exact)}, ${sqlLit(bucket)}`,
  );
  return [
    `match(pb_p, ${sqlLit(pb.PR_LANDER_RE)}), concat('@@tok:', ${plRaw})`,
    `match(pb_p, ${sqlLit(pb.PROJECTS_RE)}), ` +
      `concat('@@tok:', extract(pb_p, ${sqlLit(pb.PROJECTS_RE)}))`,
    `match(pb_p, ${sqlLit(pb.WORKTREES_RE)}), ` +
      `if(${wtFirst} = 'eval' AND ${wtSecond} != '', ` +
      `concat('@@eval:', ${wtSecond}), concat('@@tok:', ${wtFirst}))`,
    `match(pb_p, ${sqlLit(pb.ORCA_WS_RE)}), ` +
      `if(${orcaFirst} = '.agents', 'dot-agents', concat('@@tok:', ${orcaFirst}))`,
    `match(pb_p, ${sqlLit(pb.CODEX_WT_RE)}), ` +
      `concat('@@tok:', extract(pb_p, ${sqlLit(pb.CODEX_WT_RE)}))`,
    ...dotArms,
    ...exactArms,
  ];
}

function pathBucketArms(): string[] {
  const sysChecks = pb.IGNORED_SYSTEM_PREFIXES.map(
    (pref) => `startsWith(pb_p, ${sqlLit(pref)})`,
  ).join(" OR ");
  const slugExtract = `extract(pb_p, ${sqlLit(pb.CLAUDE_SLUG_RE)})`;
  const slugArms = pb.CLAUDE_SLUG_MAP.map(
    ([tok, bucket]) => `position(pb_sl, ${sqlLit(tok)}) > 0, ${sqlLit(bucket)}`,
  );
  const slugDefault = sqlLit("scratch:claude-scratchpad");
  const slugExpr = `arrayMap(pb_sl -> multiIf(${[...slugArms, slugDefault].join(", ")}), [${slugExtract}])[1]`;
  const tmpRegexArms = pb.TMP_REGEX_RULES.map(
    ([pattern, bucket]) => `match(pb_p, ${sqlLit(pattern)}), ${sqlLit(bucket)}`,
  );
  const scratchChecks = pb.SCRATCH_TMP_PREFIXES.map(
    (pref) => `startsWith(pb_p, ${sqlLit(pref)})`,
  ).join(" OR ");
  return [
    `pb_p = '' OR pb_p IN (${sqlList(pb.IGNORED_EXACT_PATHS)}) OR ${sysChecks}, ''`,
    "pb_p = '/tmp', 'scratch:tmp'",
    ...subdirRuleArms(pb.ORCA_BOTS_RULE),
    ...prefixRuleArms(pb.HOME_PREFIX_RULES),
    "(position(pb_p, '/codex-accounts/') > 0 AND position(pb_p, '/memories') > 0) " +
      "OR pb_p = '~/.codex/memories' OR startsWith(pb_p, '~/.codex/memories/'), " +
      "'system:codex-memories'",
    ...subdirRuleArms(pb.PROJECTS_SCRATCH_RULE),
    ...prefixRuleArms(pb.PERSONAL_DOCS_PREFIX_RULES),
    `match(pb_p, ${sqlLit(pb.CLAUDE_SLUG_RE)}), ${slugExpr}`,
    ...tmpRegexArms,
    ...prefixRuleArms(pb.EXTERNAL_PREFIX_RULES),
    `${scratchChecks}, 'scratch:tmp'`,
    ...repoExtractArms(),
    "''",
  ];
}

export function pathBucketSql(expr: string): string {
  const normP = normPathSql(expr);
  const arms = pathBucketArms();
  const resolvedRaw = `arrayMap(pb_p -> multiIf(${arms.join(", ")}), [${normP}])[1]`;
  const canonOnce = canonRepoTokenSql(
    "if(startsWith(pb_res, '@@eval:'), substring(pb_res, 8), substring(pb_res, 7))",
  );
  const evalPrefix =
    "if(startsWith(pb_res, '@@eval:'), concat('eval:', pb_c), pb_c)";
  return (
    "arrayMap(pb_res -> if(startsWith(pb_res, '@@'), " +
    `arrayMap(pb_c -> if(pb_c = '', '', ${evalPrefix}), [${canonOnce}])[1], ` +
    `pb_res), [${resolvedRaw}])[1]`
  );
}

export function repoKeyFallbackSql(expr: string): string {
  const fbKeys = Object.keys(pb.REPO_KEY_FALLBACKS)
    .map((k) => sqlLit(k))
    .join(", ");
  const fbVals = Object.values(pb.REPO_KEY_FALLBACKS)
    .map(([bucket]) => sqlLit(bucket))
    .join(", ");
  const fallbackExpr =
    "if(startsWith(pb_rk, 'build-all-hands'), 'docs:planning', " +
    `${canonRepoTokenSql("pb_rk")})`;
  return (
    "arrayMap(pb_rk -> if(" +
    `pb_rk = '' OR pb_rk IN (${sqlList(pb.IGNORED_REPO_KEYS)}), '', ` +
    `transform(pb_rk, [${fbKeys}], [${fbVals}], ${fallbackExpr})` +
    `), [trimBoth(toString(${expr}))])[1]`
  );
}

export function sqlParts(): Record<string, string> {
  return {
    pb_raw_path: pathBucketSql("raw_path"),
    pb_tool_workdir: pathBucketSql("workdir"),
    pb_tool_target_elem: pathBucketSql("pb_t_elem"),
    pb_tool_repo_key: repoKeyFallbackSql("repo_key"),
    pb_diag_repo_key: repoKeyFallbackSql("repo_key"),
    pb_bucket_class_sb: bucketClassSql("project_bucket"),
    pb_bucket_class_tool: bucketClassSql("project_bucket"),
    pb_bucket_class_diag: bucketClassSql("project_bucket"),
    pb_non_interactive_bucket_classes: sqlList(
      pb.NON_INTERACTIVE_BUCKET_CLASSES,
    ),
    pb_env_failure_categories: sqlList(pb.ENV_FAILURE_CATEGORIES),
  };
}
