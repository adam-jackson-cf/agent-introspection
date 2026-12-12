/**
 * Authoritative central `command_shape`, `gate_bypass`, and `exposure_tier`
 * enrichment for the Central Ingest Service (`introspection-ingest`).
 *
 * Parity-verified against `src/agent_introspection/command_shape.py` and
 * `src/agent_introspection/hooks.py`.
 */

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SUBCOMMAND_RE = /^[a-z][a-z0-9:_.-]*$/;
const VALID_HEAD_RE = /^(?:[A-Za-z0-9]|_[A-Za-z0-9])[A-Za-z0-9_.+-]*$/;
const SEPARATOR_RE = /\s*(?:&&|\|\||;|\||\n)\s*/;
const WHITESPACE_RE = /\s+/;
const WRAPPER_PREFIX_TOKENS =
  "(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|\"(?:[^\"\\\\]|\\\\.)*\"|\\$\\([^()]*\\)|\\S*)|" +
  "(?:\\S*/)?(?:env|timeout|nice|nohup|time|sudo|caffeinate|command|builtin|exec)|" +
  "(?:-[uCsSkngafo]|--(?:unset|chdir|signal|kill-after|user|group|adjustment|format|output))\\s+\\S+|" +
  "-[A-Za-z0-9_.-]+|[0-9.]+[smhd]?)";
const SHELL_C_PREFIX =
  `((?:^|&&|\\|\\||;|\\||\\n)\\s*)(?:${WRAPPER_PREFIX_TOKENS}\\s+)*` +
  "(?:\\S*/)?(?:bash|sh|zsh)\\s+(?:-[a-zA-Z]+\\s+)*-[a-zA-Z]*c\\s+";
const SHELL_C_DBL_RE = new RegExp(
  `${SHELL_C_PREFIX}"((?:[^"\\\\]|\\\\.)*)"`,
  "gs",
);
const SHELL_C_SGL_RE = new RegExp(`${SHELL_C_PREFIX}'([^']*)'`, "gs");
const SHELL_C_RE = new RegExp(
  `^\\s*(?:${WRAPPER_PREFIX_TOKENS}\\s+)*(?:\\S*/)?(?:bash|sh|zsh)\\s+(?:-[a-zA-Z]+\\s+)*-[a-zA-Z]*c\\s+(.*?)\\s*$`,
  "s",
);
const OUTER_QUOTES_RE = /^["']|["']$/g;
const HEREDOC_TAGS =
  "EOF|END|EOT|PY|PYTHON|SH|SQL|JSON|MD|TXT|YAML|TOML|HEREDOC|SCRIPT|CODE|MARKER|BODY|MSG|COMMIT|PATCH|DIFF";
const HEREDOC_NAMED_RE = new RegExp(
  `<<-?\\s*['"]?(?:${HEREDOC_TAGS})['"]?[^\\n]*\\n[\\s\\S]*?(?:\\n[ \\t]*(?:${HEREDOC_TAGS})(?:\\r?\\n|$)|$)`,
  "g",
);
const HEREDOC_TAIL_RE =
  /<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_-]*['"]?[^\n]*\n[\s\S]*$/g;
const QUOTED_HEAD_RE =
  /((?:^|&&|\|\||;|\||\n)\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*)["']([^"'\s;&|\n()]+)["'](\s|$)/g;
const QUOTED_TEXT_RE = /'(?:[^']*)'|"(?:[^"\\]|\\.)*"/g;
const ARITH_SUB_RE = /\$\(\([^()]*\)\)/g;
const CMD_SUB_RE = /\$\([^()]*\)/g;
const CMD_SUB_UNCLOSED_RE = /\$\([^)]*$/g;
const BACKTICK_SUB_RE = /`[^`]*`/g;
const ARRAY_ASSIGN_RE = /([A-Za-z_][A-Za-z0-9_]*=)\([^()]*\)/g;
const GROUP_OPEN_RE = /^[({\s]+/;
const GROUP_CLOSE_RE = /[)}\s]+$/;
const COMMAND_LOOKUP_FLAG_RE = /^-[a-zA-Z]*[vV][a-zA-Z]*$/;
const PYTHON_RE = /^python[0-9.]*$/;
const DURATION_RE = /^[0-9.]+[smhd]?$/;

const MAX_UNWRAPS = 3;
const MAX_ENV_FLAG_SKIPS = 8;
const MAX_GIT_FLAG_SKIPS = 8;

const ENV_VALUE_FLAGS = new Set([
  "-u",
  "--unset",
  "-C",
  "--chdir",
  "-S",
  "--split-string",
]);
const TIMEOUT_VALUE_FLAGS = new Set(["-k", "--kill-after", "-s", "--signal"]);
const NICE_VALUE_FLAGS = new Set(["-n", "--adjustment"]);
const EXEC_VALUE_FLAGS = new Set(["-a"]);
const SUDO_VALUE_FLAGS = new Set([
  "-u",
  "--user",
  "-g",
  "--group",
  "-C",
  "--close-from",
  "-h",
  "--host",
  "-p",
  "--prompt",
]);
const TIME_VALUE_FLAGS = new Set(["-f", "--format", "-o", "--output"]);
const WRAPPER_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  nice: NICE_VALUE_FLAGS,
  exec: EXEC_VALUE_FLAGS,
  sudo: SUDO_VALUE_FLAGS,
  time: TIME_VALUE_FLAGS,
};
const SKIPPED_HEADS = new Set([
  "cd",
  "pushd",
  "popd",
  "export",
  "set",
  "source",
]);
const SKIPPED_GIT_SUBS = new Set(["add", "stage"]);
const GIT_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);
const GIT_MUTATING_SUBS = new Set([
  "commit",
  "push",
  "merge",
  "rebase",
  "cherry-pick",
  "revert",
  "reset",
  "pull",
  "tag",
  "stash",
  "checkout",
  "switch",
  "am",
  "apply",
]);
const GIT_CHAIN_SUBS = new Set([
  "add",
  "stage",
  "status",
  "diff",
  "fetch",
  ...GIT_MUTATING_SUBS,
]);
const SHELLS = new Set(["bash", "sh", "zsh"]);
const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const SIMPLE_WRAPPERS = new Set([
  "uvx",
  "npx",
  "bunx",
  "time",
  "nohup",
  "sudo",
  "caffeinate",
  "nice",
  "builtin",
  "exec",
]);
const PAIR_WRAPPERS = new Set([
  "uv run",
  "pnpm exec",
  "pnpm dlx",
  "npm exec",
  "yarn dlx",
  "poetry run",
  "pipx run",
]);
const SUBCOMMAND_HEADS = new Set([
  "aws",
  "brew",
  "bun",
  "bunx",
  "cargo",
  "claude",
  "clawpatch",
  "codegraph",
  "codex",
  "defaults",
  "deno",
  "docker",
  "gcloud",
  "gh",
  "git",
  "go",
  "hdiutil",
  "helm",
  "infisical",
  "just",
  "kubectl",
  "launchctl",
  "make",
  "npm",
  "npx",
  "omp",
  "orca",
  "pip",
  "pipx",
  "pnpm",
  "poetry",
  "security",
  "systemctl",
  "terraform",
  "uv",
  "volta",
  "yarn",
]);

const RUNNERS = "^(?:npm|pnpm|yarn|bun|make|just)(?: run)? ";
const aliasRe = (names: string) => new RegExp(`${RUNNERS}(?:${names})(?: |$)`);
const TEST_PROGRAMS =
  "pytest|py\\.test|unittest|vitest|jest|mocha|ava|tap|rspec|phpunit";
const PYTEST_INTEGRATION =
  "^(?:pytest|py\\.test)(?: |.* )(?:-m (?:integration|t2)(?: |$)|\\S*tests?/(?:integration|component)(?:$|/| ))";
const PYTEST_E2E =
  "^(?:pytest|py\\.test)(?: |.* )(?:-m (?:e2e|t3)(?: |$)|\\S*tests?/e2e(?:$|/| ))";
const SMOKE_FLAG = `^(?:${TEST_PROGRAMS})(?: |.* )--smoke(?: |$)`;
const GATE_NAMES =
  "(?:run-)?(?:ci|gates?|quality-gates?|check-all)(?:\\.\\w+)?";

const GATE_PATTERNS: readonly RegExp[] = [
  new RegExp(`^${GATE_NAMES}(?: |$)`),
  /^run\.sh (?:--[a-z0-9-]+ )*(?:--tier[ =](?:ci|commit)|hook)(?: |$)/,
  /^(?:pre-commit|lefthook|husky)(?: |$)/,
  new RegExp(`^python[0-9.]* (?:\\S*/)?${GATE_NAMES}(?: |$)`),
  /^(?:(?:npm|bun|pnpm) run|yarn(?: run)?) (?:check|ci|verify|validate|qa|all|gate|gates|precommit|pre-commit)(?: |$)/,
  /^(?:make|just) (?:check|ci|all|verify)(?: |$)/,
];

interface KindRule {
  kind: string;
  include: readonly RegExp[];
  exclude: RegExp | null;
}

const KIND_RULES: readonly KindRule[] = [
  {
    kind: "unit_test",
    include: [
      new RegExp(`^(?:${TEST_PROGRAMS})(?: |$)`),
      /^(?:bun|cargo|go|dotnet|swift|mix) test(?: |$)/,
      aliasRe("test|tests|unit|test:unit|test:\\S*unit\\S*"),
      /^run\.sh t1(?: |$)/,
    ],
    exclude: new RegExp(`${PYTEST_INTEGRATION}|${PYTEST_E2E}|${SMOKE_FLAG}`),
  },
  {
    kind: "integration_test",
    include: [
      new RegExp(PYTEST_INTEGRATION),
      aliasRe("integration|component|test:integration|test:component|itest|t2"),
      /^run\.sh t2(?: |$)/,
    ],
    exclude: null,
  },
  {
    kind: "e2e_test",
    include: [
      /^(?:playwright|cypress|detox|k6|newman)(?: |$)/,
      new RegExp(PYTEST_E2E),
      aliasRe("e2e|test:e2e|t3"),
      /^run\.sh t3(?: |$)/,
    ],
    exclude: null,
  },
  {
    kind: "smoke",
    include: [new RegExp(SMOKE_FLAG), aliasRe("smoke|test:smoke")],
    exclude: null,
  },
  {
    kind: "full_gate_suite",
    include: GATE_PATTERNS,
    exclude: null,
  },
  {
    kind: "build",
    include: [
      /^(?:cargo|go|dotnet|swift|bazel|blaze|docker) build(?: |$)/,
      /^(?:vite|webpack|esbuild|rollup|tsup|parcel) build(?: |$)/,
      /^tsc(?: |.* )(?:-b|--build)(?: |$)/,
      /^(?:mvn|mvnw) (?:compile|test-compile|package)(?: |$)/,
      /^(?:gradle|gradlew) (?:build|assemble|compile\S*)(?: |$)/,
      aliasRe("build|build:\\S+|compile"),
    ],
    exclude: null,
  },
  {
    kind: "lint_format",
    include: [
      /^(?:ruff|eslint|oxlint|prettier|black|isort|flake8|pylint|shellcheck|stylelint|gofmt|dprint)(?: |$)/,
      /^biome (?:check|lint|format)(?: |$)/,
      /^cargo (?:clippy|fmt)(?: |$)/,
      /^go vet(?: |$)/,
      aliasRe("lint|format|fmt|lint:\\S+|format:\\S+|style"),
      /^run\.sh static(?: |$)/,
    ],
    exclude: null,
  },
  {
    kind: "typecheck",
    include: [
      /^(?:tsc|mypy|pyright|basedpyright|flow)(?: |$)/,
      /^cargo check(?: |$)/,
      aliasRe("typecheck|types|check-types|tsc"),
      /^run\.sh static(?: |$)/,
    ],
    exclude: null,
  },
  {
    kind: "ci_remote",
    include: [
      /^(?:act|circleci|gitlab-runner)(?: |$)/,
      /^gh (?:run|workflow) (?:view|watch|list)(?: |$)/,
      /^gh pr checks(?: |$)/,
    ],
    exclude: null,
  },
];

const LEADING_BYPASS_RE =
  /^(?:(?:env\s+|[A-Za-z_][A-Za-z0-9_]*=[^\s;&|\n]*\s+)*)(?:HUSKY=0(?:\s|$)|SKIP=)/;
const GATE_BYPASS_RE =
  /(\bgit\b[^;&|\n]*(--no-verify|--no-gpg-sign)|(^|[\s"'&;|])HUSKY=0|(^|[\s"'&;|])SKIP=)/;
const BENIGN_BYPASS_HEADS = new Set([
  "grep",
  "rg",
  "egrep",
  "fgrep",
  "cat",
  "sed",
  "awk",
  "head",
  "tail",
  "less",
  "more",
  "wc",
  "bun",
  "pytest",
  "uv",
  "python",
  "python3",
  "node",
  "npm",
  "pnpm",
  "yarn",
  "echo",
  "printf",
  "jq",
  "ls",
  "find",
  "fd",
  "pwd",
  "mkdir",
  "py_compile",
]);
const TOKEN_LEADING_QUOTE_RE = /^["']+/;
const TOKEN_TRAILING_QUOTE_RE = /["';,)]+$/;

const SENSITIVE_ENV_RE = /(?:^|[/\\])\.env(?:\.[^/\\]+)?$/i;
const SAFE_ENV_EXAMPLE_RE = /\.env\.(?:example|sample|template|dist)$/i;
const SENSITIVE_KEY_RE =
  /(?:^|[/\\])(?:\.ssh[/\\].+|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|[^/\\]+\.(?:pem|key|p12|pfx))$/i;
const SENSITIVE_CREDENTIAL_FILE_RE =
  /(?:^|[/\\])(?:\.aws[/\\]credentials|\.npmrc|\.netrc|\.pypirc|\.docker[/\\]config\.json|[^/\\]*credentials[^/\\]*\.json|[^/\\]*secrets?[^/\\]*\.(?:json|ya?ml|toml))$/i;
const TEST_FIXTURE_DIR_RE =
  /(?:^|[/\\])(?:tests?|__tests__|specs?|fixtures?|__fixtures__|testdata|test_data|mocks?|__mocks__|stubs?|fakes?|canaries|scaffold(?:ing)?|examples?|samples?|benchmarks?|evals?)(?:[/\\]|$)/i;
const TEST_FIXTURE_FILE_RE =
  /(?:^|[/\\])(?:test_[^/\\]+\.[^/\\]+|[^/\\]+(?:_test|\.test|\.spec|_spec)\.[^/\\]+|conftest\.py|[^/\\]*(?:fixture|canary|mock)[^/\\]*)$/i;
const TEST_FIXTURE_CAMEL_RE = /(?:^|[/\\])[^/\\]*(?:Tests?|Spec)\.[^/\\]+$/;
const TEST_FIXTURE_SNIPPET_RE =
  /(?:canary|synthetic|dummy|fake_|mock_|placeholder|test_fixture)/i;
const TEST_RUNNER_HEADS = new Set([
  "pytest",
  "py.test",
  "unittest",
  "vitest",
  "jest",
  "rspec",
  "phpunit",
]);
const TEST_SUB_RUNNERS = new Set([
  "go",
  "cargo",
  "bun",
  "mvn",
  "mvnw",
  "dotnet",
]);

export interface CommandShape {
  head: string;
  sub: string;
  segments: number;
  verification_kinds: string[];
  gate_run: number;
}

function basename(token: string): string {
  const parts = token.split("/");
  return parts[parts.length - 1] ?? "";
}

function stripFlags(tokens: string[]): string[] {
  const idx = tokens.findIndex((t) => !t.startsWith("-"));
  return idx >= 0 ? tokens.slice(idx) : [];
}

function stripWrapperFlags(
  tokens: string[],
  valueFlags?: ReadonlySet<string>,
): string[] {
  let rest = tokens;
  for (let i = 0; i < MAX_ENV_FLAG_SKIPS; i += 1) {
    if (rest.length === 0 || !rest[0]!.startsWith("-")) break;
    rest = rest.slice(valueFlags?.has(rest[0]!) ? 2 : 1);
  }
  return rest;
}

function scriptSkip(tokens: string[]): number {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (!tok.startsWith("-")) return tok.endsWith(".sh") ? i : 0;
  }
  return 0;
}

function unwrapEnvRest(tokens: string[]): string[] {
  let rest = tokens;
  for (let i = 0; i < MAX_ENV_FLAG_SKIPS && rest.length > 0; i += 1) {
    const first = rest[0]!;
    if (ENV_ASSIGNMENT_RE.test(first) || first.startsWith("-")) {
      rest = rest.slice(ENV_VALUE_FLAGS.has(first) ? 2 : 1);
    } else {
      break;
    }
  }
  return rest;
}

function unwrapEnv(tokens: string[]): string[] {
  if (tokens.length === 0 || basename(tokens[0]!) !== "env") return tokens;
  const rest = unwrapEnvRest(tokens.slice(1));
  return rest.length > 0 ? rest : [tokens[0]!];
}

function unwrapTimeout(tokens: string[]): string[] {
  const after = stripWrapperFlags(tokens.slice(1), TIMEOUT_VALUE_FLAGS);
  return after.length > 0 && DURATION_RE.test(after[0]!)
    ? stripFlags(after.slice(1))
    : after;
}

function isSimpleOrCommandWrapper(head: string, second: string): boolean {
  return (
    SIMPLE_WRAPPERS.has(head) ||
    (head === "command" && !COMMAND_LOOKUP_FLAG_RE.test(second))
  );
}

function isPairOrPythonModuleWrapper(
  head: string,
  second: string,
  length: number,
): boolean {
  return (
    PAIR_WRAPPERS.has(`${head} ${second}`) ||
    (PYTHON_RE.test(head) && second === "-m" && length > 2)
  );
}

function unwrapOnce(tokens: string[]): string[] {
  if (tokens.length === 0) return tokens;
  const head = basename(tokens[0]!);
  const second = tokens[1] ?? "";
  let rest: string[] = [];
  if (head === "env") {
    rest = unwrapEnvRest(tokens.slice(1));
  } else if (head === "timeout") {
    rest = unwrapTimeout(tokens);
  } else if (isSimpleOrCommandWrapper(head, second)) {
    rest = stripWrapperFlags(tokens.slice(1), WRAPPER_VALUE_FLAGS[head]);
  } else if (isPairOrPythonModuleWrapper(head, second, tokens.length)) {
    rest = stripFlags(tokens.slice(2));
  } else if (SHELLS.has(head)) {
    const skip = scriptSkip(tokens);
    rest = skip ? stripFlags(tokens.slice(skip)) : [];
  }
  return rest.length > 0 ? rest : tokens;
}

function unwrap(tokens: string[]): string[] {
  let current = tokens;
  for (let i = 0; i < MAX_UNWRAPS; i += 1) {
    const next = unwrapOnce(current);
    if (
      next.length === current.length &&
      next.every((tok, idx) => tok === current[idx])
    ) {
      break;
    }
    current = next;
  }
  return current;
}

function stripGitFlags(tokens: string[]): string[] {
  if (tokens.length === 0 || basename(tokens[0]!) !== "git") return tokens;
  const head = tokens[0]!;
  let rest = tokens.slice(1);
  for (let i = 0; i < MAX_GIT_FLAG_SKIPS; i += 1) {
    const first = rest[0];
    if (!first || !first.startsWith("-") || first === "--") break;
    rest = rest.slice(GIT_VALUE_FLAGS.has(first) ? 2 : 1);
  }
  return [head, ...rest];
}

function stripHeredocsAndQuotes(text: string): string {
  return text
    .replace(HEREDOC_NAMED_RE, "\n")
    .replace(HEREDOC_TAIL_RE, " ")
    .replace(QUOTED_HEAD_RE, "$1$2$3")
    .replace(QUOTED_TEXT_RE, "_")
    .replace(ARITH_SUB_RE, "_")
    .replace(CMD_SUB_RE, "_")
    .replace(CMD_SUB_RE, "_")
    .replace(CMD_SUB_UNCLOSED_RE, "_")
    .replace(BACKTICK_SUB_RE, "_")
    .replace(ARRAY_ASSIGN_RE, "$1_");
}

function extractSegments(command: string): string[][] {
  let text = command
    .replace(SHELL_C_DBL_RE, "$1$2")
    .replace(SHELL_C_SGL_RE, "$1$2");
  const shellMatch = SHELL_C_RE.exec(text);
  if (shellMatch?.[1] !== undefined) {
    text = shellMatch[1].replace(OUTER_QUOTES_RE, "");
  }
  text = stripHeredocsAndQuotes(text);
  const hasGroup = text.includes("(") || text.includes("{");

  const found: string[][] = [];
  for (const piece of text.split(SEPARATOR_RE)) {
    let cleaned = piece.replace(GROUP_OPEN_RE, "");
    if (hasGroup) {
      cleaned = cleaned.replace(GROUP_CLOSE_RE, "");
    }
    const tokens = cleaned.split(WHITESPACE_RE).filter(Boolean);
    const lead = tokens.findIndex((t) => !ENV_ASSIGNMENT_RE.test(t));
    if (lead >= 0) {
      const shaped = stripGitFlags(
        unwrapEnv(unwrap(unwrapEnv(tokens.slice(lead)))),
      );
      if (shaped.length > 0 && VALID_HEAD_RE.test(basename(shaped[0]!))) {
        found.push(shaped);
      }
    }
  }
  return found;
}

function isSkippedSegment(tokens: string[]): boolean {
  const head = basename(tokens[0] ?? "");
  return (
    SKIPPED_HEADS.has(head) ||
    (head === "git" && SKIPPED_GIT_SUBS.has(tokens[1] ?? ""))
  );
}

function validSub(candidate: string): string {
  return SUBCOMMAND_RE.test(candidate) ? candidate : "";
}

function resolveSubcommand(head: string, tokens: string[]): string {
  const second = tokens[1] ?? "";
  if (SCRIPT_RUNNERS.has(head) && second === "run") {
    return tokens.length > 2 ? validSub(tokens[2]!) : "";
  }
  if (PYTHON_RE.test(head) && second.endsWith(".py")) {
    return validSub(basename(second));
  }
  return SUBCOMMAND_HEADS.has(head) ? validSub(second) : "";
}

function matchesRule(rule: KindRule, shapes: string[]): boolean {
  return shapes.some(
    (shape) =>
      rule.include.some((re) => re.test(shape)) &&
      !(rule.exclude && rule.exclude.test(shape)),
  );
}

function findLastMutatingGit(segments: string[][]): string[] | undefined {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i]!;
    if (
      basename(seg[0] ?? "") === "git" &&
      GIT_MUTATING_SUBS.has(seg[1] ?? "")
    ) {
      return seg;
    }
  }
  return undefined;
}

function selectMainSegment(segments: string[][]): string[] {
  const first =
    segments.find((seg) => !isSkippedSegment(seg)) ?? segments[0] ?? [];
  const mutatingGit = findLastMutatingGit(segments);
  if (
    segments.length > 1 &&
    mutatingGit &&
    first.length > 0 &&
    basename(first[0] ?? "") === "git" &&
    GIT_CHAIN_SUBS.has(first[1] ?? "")
  ) {
    return mutatingGit;
  }
  return first;
}

export function commandShape(command: string): CommandShape {
  const segments = extractSegments(command);
  const shapes = segments.map((tokens) =>
    [basename(tokens[0] ?? ""), ...tokens.slice(1)].join(" "),
  );
  const main = selectMainSegment(segments);
  const head = main.length > 0 ? basename(main[0]!) : "";
  const kinds = KIND_RULES.filter((rule) => matchesRule(rule, shapes)).map(
    (rule) => rule.kind,
  );
  kinds.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const gate = shapes.some((s) => GATE_PATTERNS.some((re) => re.test(s)));
  return {
    head,
    sub: main.length > 0 ? resolveSubcommand(head, main) : "",
    segments: segments.length,
    verification_kinds: kinds,
    gate_run: gate ? 1 : 0,
  };
}

function segmentHead(segment: string): string {
  for (const raw of segment.split(WHITESPACE_RE)) {
    const token = raw
      .replace(TOKEN_LEADING_QUOTE_RE, "")
      .replace(TOKEN_TRAILING_QUOTE_RE, "");
    if (!token || token === "exec" || ENV_ASSIGNMENT_RE.test(token)) continue;
    return basename(token).toLowerCase();
  }
  return "";
}

export function detectGateBypass(command: string, commandHead = ""): number {
  if (!command) return 0;
  const segments = command
    .split(SEPARATOR_RE)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const seg of segments) {
    if (LEADING_BYPASS_RE.test(seg)) return 1;
    const head =
      segmentHead(seg) ||
      (segments.length === 1 ? commandHead.toLowerCase() : "");
    if (BENIGN_BYPASS_HEADS.has(head)) continue;
    if (GATE_BYPASS_RE.test(seg)) return 1;
  }
  return 0;
}

function isSensitiveExposureTarget(target: string): boolean {
  const trimmed = target.trim();
  if (!trimmed) return false;
  if (SENSITIVE_ENV_RE.test(trimmed) && !SAFE_ENV_EXAMPLE_RE.test(trimmed)) {
    return true;
  }
  return (
    SENSITIVE_KEY_RE.test(trimmed) || SENSITIVE_CREDENTIAL_FILE_RE.test(trimmed)
  );
}

function isTestFixtureTarget(target: string): boolean {
  return (
    TEST_FIXTURE_DIR_RE.test(target) ||
    TEST_FIXTURE_FILE_RE.test(target) ||
    TEST_FIXTURE_CAMEL_RE.test(target)
  );
}

function isTestRunnerCommand(head: string, sub: string): boolean {
  const h = head.toLowerCase();
  if (TEST_RUNNER_HEADS.has(h)) return true;
  return TEST_SUB_RUNNERS.has(h) && sub.toLowerCase() === "test";
}

function hasFixtureEvidence(params: {
  snippet?: string;
  isFixtureMatch?: boolean;
}): boolean {
  return (
    params.isFixtureMatch === true ||
    Boolean(params.snippet && TEST_FIXTURE_SNIPPET_RE.test(params.snippet))
  );
}

function normalizedSegmentCount(raw?: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : 1;
}

function areTargetsSafeForFixtureDowngrade(targets: string[]): boolean {
  if (targets.some(isSensitiveExposureTarget)) return false;
  return targets.every(isTestFixtureTarget);
}

export function classifyExposureTier(params: {
  targets?: string[];
  snippet?: string;
  commandHead?: string;
  commandSub?: string;
  segmentCount?: number;
  isFixtureMatch?: boolean;
}): "compromise" | "test_fixture_warning" {
  const targets = (params.targets ?? []).map((t) => t.trim()).filter(Boolean);
  if (!areTargetsSafeForFixtureDowngrade(targets)) return "compromise";
  if (hasFixtureEvidence(params)) return "test_fixture_warning";
  if (normalizedSegmentCount(params.segmentCount) > 1) return "compromise";
  return targets.length > 0 ||
    isTestRunnerCommand(params.commandHead ?? "", params.commandSub ?? "")
    ? "test_fixture_warning"
    : "compromise";
}
