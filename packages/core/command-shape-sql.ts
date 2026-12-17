/**
 * ClickHouse SQL template parts for `command_shape`.
 *
 * Byte-for-byte parity with `src/agent_introspection/foundation/command_shape.py:sql_parts()`.
 */

const words = (text: string): string[] => text.split(" ");

const ENV_ASSIGNMENT = "^[A-Za-z_][A-Za-z0-9_]*=";
const SUBCOMMAND = "^[a-z][a-z0-9:_.-]*$";
const VALID_HEAD = "^(?:[A-Za-z0-9]|_[A-Za-z0-9])[A-Za-z0-9_.+-]*$";
const SEPARATOR = "\\s*(?:&&|\\|\\||;|\\||\\n)\\s*";
const WHITESPACE = "\\s+";
const WRAPPER_PREFIX_TOKENS =
  "(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|\\\"(?:[^\\\"\\\\]|\\\\.)*\\\"|\\$\\([^()]*\\)|\\S*)|" +
  "(?:\\S*/)?(?:env|timeout|nice|nohup|time|sudo|caffeinate|command|builtin|exec)|" +
  "(?:-[uCsSkngafo]|--(?:unset|chdir|signal|kill-after|user|group|adjustment|format|output))\\s+\\S+|" +
  "-[A-Za-z0-9_.-]+|[0-9.]+[smhd]?)";
const SHELL_C_PREFIX =
  `((?:^|&&|\\|\\||;|\\||\\n)\\s*)(?:${WRAPPER_PREFIX_TOKENS}\\s+)*` +
  "(?:\\S*/)?(?:bash|sh|zsh)\\s+(?:-[a-zA-Z]+\\s+)*-[a-zA-Z]*c\\s+";
const SHELL_C_DBL = `(?s)${SHELL_C_PREFIX}"((?:[^"\\\\]|\\\\.)*)"`;
const SHELL_C_SGL = `(?s)${SHELL_C_PREFIX}'([^']*)'`;
const SHELL_C =
  `(?s)^\\s*(?:${WRAPPER_PREFIX_TOKENS}\\s+)*` +
  "(?:\\S*/)?(?:bash|sh|zsh)\\s+(?:-[a-zA-Z]+\\s+)*-[a-zA-Z]*c\\s+(.*?)\\s*$";
const QUOTES = "^[\\\"']|[\\\"']$";
const HEREDOC_TAGS =
  "EOF|END|EOT|PY|PYTHON|SH|SQL|JSON|MD|TXT|YAML|TOML|HEREDOC|SCRIPT|CODE|MARKER|BODY|MSG|COMMIT|PATCH|DIFF";
const HEREDOC_NAMED =
  `<<-?\\s*['\\"]?(?:${HEREDOC_TAGS})['\\"]?[^\\n]*\\n[\\s\\S]*?` +
  `(?:\\n[ \\t]*(?:${HEREDOC_TAGS})(?:\\r?\\n|$)|$)`;
const HEREDOC_TAIL =
  "<<-?\\s*['\\\"]?[A-Za-z_][A-Za-z0-9_-]*['\\\"]?[^\\n]*\\n[\\s\\S]*$";
const QUOTED_HEAD =
  "((?:^|&&|\\|\\||;|\\||\\n)\\s*(?:[A-Za-z_][A-Za-z0-9_]*=\\S+\\s+)*)[\"']([^\"'\\s;&|\\n()]+)[\"'](\\s|$)";
const QUOTED_TEXT = "'(?:[^']*)'|\\\"(?:[^\\\"\\\\]|\\\\.)*\\\"";
const ARITH_SUB = "\\$\\(\\([^()]*\\)\\)";
const CMD_SUB = "\\$\\([^()]*\\)";
const CMD_SUB_UNCLOSED = "\\$\\([^)]*$";
const BACKTICK_SUB = "`[^`]*`";
const ARRAY_ASSIGN = "([A-Za-z_][A-Za-z0-9_]*=)\\([^()]*\\)";
const GROUP_OPEN = "^[({\\s]+";
const GROUP_CLOSE = "[)}\\s]+$";
const COMMAND_LOOKUP_FLAG = "^-[a-zA-Z]*[vV][a-zA-Z]*$";
const PYTHON = "^python[0-9.]*$";
const DURATION = "^[0-9.]+[smhd]?$";

const MAX_UNWRAPS = 3;
const MAX_ENV_FLAG_SKIPS = 8;
const MAX_GIT_FLAG_SKIPS = 8;
const ENV_VALUE_FLAGS = words("-u --unset -C --chdir -S --split-string");
const TIMEOUT_VALUE_FLAGS = words("-k --kill-after -s --signal");
const NICE_VALUE_FLAGS = words("-n --adjustment");
const EXEC_VALUE_FLAGS = words("-a");
const SUDO_VALUE_FLAGS = words(
  "-u --user -g --group -C --close-from -h --host -p --prompt",
);
const TIME_VALUE_FLAGS = words("-f --format -o --output");
const SKIPPED_HEADS = words("cd pushd popd export set source");
const SKIPPED_GIT_SUBS = words("add stage");
const GIT_VALUE_FLAGS = words(
  "-C -c --git-dir --work-tree --namespace --config-env",
);
const GIT_PRECEDING_SUBS = words("add stage status diff fetch");
const GIT_MUTATING_SUBS = words(
  "commit push merge rebase cherry-pick revert reset pull tag stash checkout switch am apply",
);
const GIT_CHAIN_SUBS = [...GIT_PRECEDING_SUBS, ...GIT_MUTATING_SUBS];
const SHELLS = words("bash sh zsh");
const SCRIPT_RUNNERS = words("npm pnpm yarn bun");
const SIMPLE_WRAPPERS = words(
  "uvx npx bunx time nohup sudo caffeinate nice builtin exec",
);
const PAIR_WRAPPERS = [
  "uv run",
  "pnpm exec",
  "pnpm dlx",
  "npm exec",
  "yarn dlx",
  "poetry run",
  "pipx run",
];
const SUBCOMMAND_HEADS = words(
  "aws brew bun bunx cargo claude clawpatch codex defaults deno docker gcloud gh git go hdiutil helm infisical just kubectl launchctl make npm npx omp orca pip pipx pnpm poetry security systemctl terraform uv volta yarn",
);

const RUNNERS = "^(?:npm|pnpm|yarn|bun|make|just)(?: run)? ";
const alias = (names: string): string => `${RUNNERS}(?:${names})(?: |$)`;
const PYTEST_INTEGRATION =
  "^(?:pytest|py\\.test)(?: |.* )(?:-m (?:integration|t2)(?: |$)|\\S*tests?/(?:integration|component)(?:$|/| ))";
const PYTEST_E2E =
  "^(?:pytest|py\\.test)(?: |.* )(?:-m (?:e2e|t3)(?: |$)|\\S*tests?/e2e(?:$|/| ))";
const TEST_PROGRAMS =
  "pytest|py\\.test|unittest|vitest|jest|mocha|ava|tap|rspec|phpunit";
const SMOKE_FLAG = `^(?:${TEST_PROGRAMS})(?: |.* )--smoke(?: |$)`;
const GATE_NAMES =
  "(?:run-)?(?:ci|gates?|quality-gates?|check-all)(?:\\.\\w+)?";

const GATE_PATTERNS: readonly string[] = [
  `^${GATE_NAMES}(?: |$)`,
  "^run\\.sh (?:--[a-z0-9-]+ )*(?:--tier[ =](?:ci|commit)|hook)(?: |$)",
  "^(?:pre-commit|lefthook|husky)(?: |$)",
  `^python[0-9.]* (?:\\S*/)?${GATE_NAMES}(?: |$)`,
  "^(?:(?:npm|bun|pnpm) run|yarn(?: run)?) (?:check|ci|verify|validate|qa|all|gate|gates|precommit|pre-commit)(?: |$)",
  "^(?:make|just) (?:check|ci|all|verify)(?: |$)",
];

const KIND_RULES: readonly (readonly [string, readonly string[], string])[] = [
  [
    "unit_test",
    [
      `^(?:${TEST_PROGRAMS})(?: |$)`,
      "^(?:bun|cargo|go|dotnet|swift|mix) test(?: |$)",
      alias("test|tests|unit|test:unit|test:\\S*unit\\S*"),
      "^run\\.sh t1(?: |$)",
    ],
    `${PYTEST_INTEGRATION}|${PYTEST_E2E}|${SMOKE_FLAG}`,
  ],
  [
    "integration_test",
    [
      PYTEST_INTEGRATION,
      alias("integration|component|test:integration|test:component|itest|t2"),
      "^run\\.sh t2(?: |$)",
    ],
    "",
  ],
  [
    "e2e_test",
    [
      "^(?:playwright|cypress|detox|k6|newman)(?: |$)",
      PYTEST_E2E,
      alias("e2e|test:e2e|t3"),
      "^run\\.sh t3(?: |$)",
    ],
    "",
  ],
  ["smoke", [SMOKE_FLAG, alias("smoke|test:smoke")], ""],
  ["full_gate_suite", GATE_PATTERNS, ""],
  [
    "build",
    [
      "^(?:cargo|go|dotnet|swift|bazel|blaze|docker) build(?: |$)",
      "^(?:vite|webpack|esbuild|rollup|tsup|parcel) build(?: |$)",
      "^tsc(?: |.* )(?:-b|--build)(?: |$)",
      "^(?:mvn|mvnw) (?:compile|test-compile|package)(?: |$)",
      "^(?:gradle|gradlew) (?:build|assemble|compile\\S*)(?: |$)",
      alias("build|build:\\S+|compile"),
    ],
    "",
  ],
  [
    "lint_format",
    [
      "^(?:ruff|eslint|oxlint|prettier|black|isort|flake8|pylint|shellcheck|stylelint|gofmt|dprint)(?: |$)",
      "^biome (?:check|lint|format)(?: |$)",
      "^cargo (?:clippy|fmt)(?: |$)",
      "^go vet(?: |$)",
      alias("lint|format|fmt|lint:\\S+|format:\\S+|style"),
      "^run\\.sh static(?: |$)",
    ],
    "",
  ],
  [
    "typecheck",
    [
      "^(?:tsc|mypy|pyright|basedpyright|flow)(?: |$)",
      "^cargo check(?: |$)",
      alias("typecheck|types|check-types|tsc"),
      "^run\\.sh static(?: |$)",
    ],
    "",
  ],
  [
    "ci_remote",
    [
      "^(?:act|circleci|gitlab-runner)(?: |$)",
      "^gh (?:run|workflow) (?:view|watch|list)(?: |$)",
      "^gh pr checks(?: |$)",
    ],
    "",
  ],
];

const lit = (text: string): string =>
  `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
const sqlList = (items: readonly string[]): string => items.map(lit).join(", ");

function kindArraySql(): string {
  const clauses = KIND_RULES.map(([kind, include, exclude]) => {
    let matched = include.map((p) => `match(j, ${lit(p)})`).join(" OR ");
    if (exclude) matched = `(${matched}) AND NOT match(j, ${lit(exclude)})`;
    return `if(arrayExists(j -> ${matched}, cs_shapes), ${lit(kind)}, '')`;
  });
  return `[${clauses.join(", ")}]`;
}

function envUnwrapStepSql(varName = "acc"): string {
  return (
    `if(notEmpty(${varName}) AND (match(${varName}[1], ${lit(ENV_ASSIGNMENT)}) ` +
    `OR startsWith(${varName}[1], '-')), ` +
    `arraySlice(${varName}, if(${varName}[1] IN (${sqlList(ENV_VALUE_FLAGS)}), 3, 2)), ${varName})`
  );
}

function gitFlagStepSql(varName = "gacc"): string {
  return (
    `if(arrayElement(splitByChar('/', ${varName}[1]), -1) = 'git' ` +
    `AND length(${varName}) > 1 AND startsWith(${varName}[2], '-') AND ${varName}[2] != '--', ` +
    `arrayConcat([${varName}[1]], arraySlice(${varName}, if(${varName}[2] IN (${sqlList(GIT_VALUE_FLAGS)}), 4, 3))), ${varName})`
  );
}

function stripFlagsSql(
  arrVar: string,
  idxVar: string,
  elemVar: string,
): string {
  return (
    `arrayMap(${idxVar} -> if(${idxVar} = 0, acc, arraySlice(${arrVar}, ${idxVar})), ` +
    `[arrayFirstIndex(${elemVar} -> NOT startsWith(${elemVar}, '-'), ${arrVar})])[1]`
  );
}

function wrapperStepSql(): string {
  const script =
    "arrayFirstIndex(xm -> NOT startsWith(xm, '-'), arraySlice(acc, 2))";
  const envRest = `arrayFold((ea, es) -> ${envUnwrapStepSql("ea")}, range(${MAX_ENV_FLAG_SKIPS}), arraySlice(acc, 2))`;
  const timeoutRest =
    "arrayFold((ta, ts) -> if(notEmpty(ta) AND startsWith(ta[1], '-'), " +
    `arraySlice(ta, if(ta[1] IN (${sqlList(TIMEOUT_VALUE_FLAGS)}), 3, 2)), ta), ` +
    `range(${MAX_ENV_FLAG_SKIPS}), arraySlice(acc, 2))`;
  const simpleRest =
    "arrayFold((sa, ss) -> if(notEmpty(sa) AND startsWith(sa[1], '-'), " +
    `arraySlice(sa, if((h = 'nice' AND sa[1] IN (${sqlList(NICE_VALUE_FLAGS)})) ` +
    `OR (h = 'exec' AND sa[1] IN (${sqlList(EXEC_VALUE_FLAGS)})) ` +
    `OR (h = 'sudo' AND sa[1] IN (${sqlList(SUDO_VALUE_FLAGS)})) ` +
    `OR (h = 'time' AND sa[1] IN (${sqlList(TIME_VALUE_FLAGS)})), 3, 2)), sa), ` +
    `range(${MAX_ENV_FLAG_SKIPS}), arraySlice(acc, 2))`;
  return (
    "arrayMap(h -> multiIf(" +
    `h = 'env', arrayMap(re -> if(notEmpty(re), re, acc), [${envRest}])[1], ` +
    `h = 'timeout', arrayMap(tv -> if(empty(tv), acc, if(match(tv[1], ${lit(DURATION)}), ` +
    `arrayMap(rt -> ${stripFlagsSql("rt", "kt", "xt")}, [arraySlice(tv, 2)])[1], tv)), [${timeoutRest}])[1], ` +
    `h IN (${sqlList(SIMPLE_WRAPPERS)}) OR (h = 'command' AND NOT match(acc[2], ${lit(COMMAND_LOOKUP_FLAG)})), ` +
    `arrayMap(rs -> if(empty(rs), acc, rs), [${simpleRest}])[1], ` +
    `concat(h, ' ', acc[2]) IN (${sqlList(PAIR_WRAPPERS)}) OR (match(h, ${lit(PYTHON)}) AND acc[2] = '-m' AND length(acc) > 2), ` +
    `arrayMap(rp -> ${stripFlagsSql("rp", "kp", "xp")}, [arraySlice(acc, 3)])[1], ` +
    `h IN (${sqlList(SHELLS)}), arrayMap(ms -> if(ms > 0 AND endsWith(acc[ms + 1], '.sh'), ` +
    `arrayMap(rsh -> ${stripFlagsSql("rsh", "ksh", "xsh")}, [arraySlice(acc, ms + 1)])[1], acc), [${script}])[1], ` +
    "acc), [arrayElement(splitByChar('/', acc[1]), -1)])[1]"
  );
}

/** ClickHouse SQL template parts matching `foundation/command_shape.py:sql_parts()`. */
export function sqlParts(): Record<string, string> {
  return {
    shell_c_dbl: lit(SHELL_C_DBL),
    shell_c_sgl: lit(SHELL_C_SGL),
    shell_c: lit(SHELL_C),
    quotes: lit(QUOTES),
    heredoc_named: lit(HEREDOC_NAMED),
    heredoc_tail: lit(HEREDOC_TAIL),
    quoted_head: lit(QUOTED_HEAD),
    quoted_text: lit(QUOTED_TEXT),
    arith_sub: lit(ARITH_SUB),
    cmd_sub: lit(CMD_SUB),
    cmd_sub_unclosed: lit(CMD_SUB_UNCLOSED),
    backtick_sub: lit(BACKTICK_SUB),
    array_assign: lit(ARRAY_ASSIGN),
    group_open: lit(GROUP_OPEN),
    group_close: lit(GROUP_CLOSE),
    valid_head: lit(VALID_HEAD),
    separator: lit(SEPARATOR),
    whitespace: lit(WHITESPACE),
    env_assignment: lit(ENV_ASSIGNMENT),
    subcommand: lit(SUBCOMMAND),
    python: lit(PYTHON),
    max_unwraps: String(MAX_UNWRAPS),
    max_env_flag_skips: String(MAX_ENV_FLAG_SKIPS),
    max_git_flag_skips: String(MAX_GIT_FLAG_SKIPS),
    env_unwrap_step: envUnwrapStepSql("eacc"),
    wrapper_step: wrapperStepSql(),
    git_flag_step: gitFlagStepSql("gacc"),
    skipped_heads: sqlList(SKIPPED_HEADS),
    skipped_git_subs: sqlList(SKIPPED_GIT_SUBS),
    git_mutating_subs: sqlList(GIT_MUTATING_SUBS),
    git_chain_subs: sqlList(GIT_CHAIN_SUBS),
    script_runners: sqlList(SCRIPT_RUNNERS),
    subcommand_heads: sqlList([...SUBCOMMAND_HEADS].sort()),
    kinds: kindArraySql(),
    gate: GATE_PATTERNS.map((p) => `match(j, ${lit(p)})`).join(" OR "),
  };
}
