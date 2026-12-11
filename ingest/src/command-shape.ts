/**
 * Authoritative central `command_shape`, `gate_bypass`, and `exposure_tier`
 * enrichment for the Central Ingest Service (`introspection-ingest`).
 *
 * Parity-verified against `src/agent_introspection/command_shape.py` and
 * `src/agent_introspection/hooks.py`.
 */

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SUBCOMMAND_RE = /^[a-z][a-z0-9:_.-]*$/;
const SEPARATOR_RE = /\s*(?:&&|\|\||;|\||\n)\s*/;
const WHITESPACE_RE = /\s+/;
const SHELL_C_RE = /^\s*(?:\S*\/)?(?:bash|sh|zsh)\s+-[a-z]*c\s+([\s\S]*?)\s*$/;
const OUTER_QUOTES_RE = /^["']|["']$/g;
const HEREDOC_TAGS =
  "EOF|END|EOT|PY|PYTHON|SH|SQL|JSON|MD|TXT|YAML|TOML|HEREDOC|SCRIPT|CODE|MARKER|BODY|MSG|COMMIT|PATCH|DIFF";
const HEREDOC_NAMED_RE = new RegExp(
  `<<-?\\s*['"]?(?:${HEREDOC_TAGS})['"]?[^\\n]*\\n[\\s\\S]*?(?:\\n[ \\t]*(?:${HEREDOC_TAGS})(?:\\r?\\n|$)|$)`,
  "g",
);
const HEREDOC_TAIL_RE =
  /<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_-]*['"]?[^\n]*\n[\s\S]*$/g;
const QUOTED_TEXT_RE = /'(?:[^']*)'|"(?:[^"\\]|\\.)*"/g;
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

const TEST_FIXTURE_RE =
  /(?:^|[/\\])(?:tests?|__tests__|fixtures?|mocks?|specs?|testdata|examples?|samples?)(?:[/\\]|$)|(?:\.test\.|\.spec\.|_test\.py$|test_[^/\\]+\.py$|canary|dummy|example|fake|placeholder)/i;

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

function scriptSkip(tokens: string[]): number {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (!tok.startsWith("-")) return tok.endsWith(".sh") ? i : 0;
  }
  return 0;
}

function pythonModuleSkip(head: string, tokens: string[]): number {
  return PYTHON_RE.test(head) && tokens[1] === "-m" && tokens.length > 2
    ? 2
    : 0;
}

function wrapperSkip(tokens: string[]): number {
  const head = basename(tokens[0] ?? "");
  const second = tokens[1] ?? "";
  if (SIMPLE_WRAPPERS.has(head)) return 1;
  if (PAIR_WRAPPERS.has(`${head} ${second}`)) return 2;
  if (head === "timeout") return DURATION_RE.test(second) ? 2 : 1;
  return (
    pythonModuleSkip(head, tokens) ||
    (SHELLS.has(head) ? scriptSkip(tokens) : 0)
  );
}

function unwrap(tokens: string[]): string[] {
  let current = tokens;
  for (let i = 0; i < MAX_UNWRAPS; i += 1) {
    const skip = wrapperSkip(current);
    const rest = skip ? stripFlags(current.slice(skip)) : [];
    if (rest.length === 0) break;
    current = rest;
  }
  return current;
}

function unwrapEnv(tokens: string[]): string[] {
  if (tokens.length === 0 || basename(tokens[0]!) !== "env") return tokens;
  let rest = tokens.slice(1);
  for (let i = 0; i < MAX_ENV_FLAG_SKIPS && rest.length > 0; i += 1) {
    const first = rest[0]!;
    if (
      ENV_ASSIGNMENT_RE.test(first) ||
      first === "exec" ||
      first.startsWith("-")
    ) {
      rest = rest.slice(ENV_VALUE_FLAGS.has(first) ? 2 : 1);
    } else {
      break;
    }
  }
  return rest.length > 0 ? rest : [tokens[0]!];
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

function extractSegments(command: string): string[][] {
  const shellMatch = SHELL_C_RE.exec(command);
  let text = shellMatch?.[1]
    ? shellMatch[1].replace(OUTER_QUOTES_RE, "")
    : command;
  text = text
    .replace(HEREDOC_NAMED_RE, "\n")
    .replace(HEREDOC_TAIL_RE, " ")
    .replace(QUOTED_TEXT_RE, "_");

  const found: string[][] = [];
  for (const piece of text.split(SEPARATOR_RE)) {
    const tokens = piece.split(WHITESPACE_RE).filter(Boolean);
    const lead = tokens.findIndex(
      (t) => !ENV_ASSIGNMENT_RE.test(t) && t !== "exec",
    );
    if (lead >= 0) {
      found.push(stripGitFlags(unwrap(unwrapEnv(tokens.slice(lead)))));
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

export function classifyExposureTier(params: {
  targets?: string[];
  snippet?: string;
  commandHead?: string;
}): "compromise" | "test_fixture_warning" {
  const targets = params.targets ?? [];
  if (targets.length > 0 && targets.every((t) => TEST_FIXTURE_RE.test(t))) {
    return "test_fixture_warning";
  }
  const head = (params.commandHead ?? "").toLowerCase();
  if (
    (head === "pytest" || head === "vitest" || head === "jest") &&
    params.snippet &&
    TEST_FIXTURE_RE.test(params.snippet)
  ) {
    return "test_fixture_warning";
  }
  return "compromise";
}
