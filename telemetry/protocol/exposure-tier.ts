/**
 * Gate-bypass detection and exposure-tier classification shared across
 * `telemetry/protocol/command-shape.ts`, Central Ingest, and `packages/core`.
 */

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SEPARATOR_RE = /\s*(?:&&|\|\||;|\||\n)\s*/;
const WHITESPACE_RE = /\s+/;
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
  /(?:^|[/\\])(?:\.ssh[/\\][^/\\]+|id_(?:rsa|ed25519|ecdsa))$|(?:^|[/\\])[^/\\]+\.(?:pem|key|p12|pfx)$/i;
const SAFE_SSH_FILE_RE =
  /(?:(?:^|[/\\])\.ssh[/\\](?:config|known_hosts|authorized_keys|environment|rc)|\.pub)$/i;
const SENSITIVE_CREDENTIAL_FILE_RE =
  /(?:^|[/\\])(?:\.aws[/\\]credentials|\.npmrc|\.netrc|\.pypirc|\.docker[/\\]config\.json|[^/\\]*credentials[^/\\]*\.json|[^/\\]*secrets?[^/\\]*\.(?:json|ya?ml|toml))$/i;
const SAFE_SCANNER_FILE_RE =
  /(?:detect[_-]secrets|secret[_-]scanning|secret[_-]detector|secret[_-]pattern|secret[_-]isolation|secret[_-]proof|gitleaks|trufflehog)/i;
const TEST_FIXTURE_DIR_RE =
  /(?:^|[/\\])(?:tests?|__tests__|specs?|fixtures?|__fixtures__|testdata|test_data|mocks?|__mocks__|stubs?|fakes?|canaries|scaffold(?:ing)?|examples?|samples?|benchmarks?|evals?)(?:[/\\]|$)/i;
const TEST_FIXTURE_FILE_RE =
  /(?:^|[/\\])(?:test_[^/\\]+\.[^/\\]+|[^/\\]+(?:_test|\.test|\.spec|_spec)\.[^/\\]+|conftest\.py|[^/\\]*(?:fixture|canary|mock)[^/\\]*)$/i;
const TEST_FIXTURE_CAMEL_RE = /(?:^|[/\\])[^/\\]*(?:Tests?|Spec)\.[^/\\]+$/;
const TEST_FIXTURE_SNIPPET_RE =
  /(?:canary|synthetic|dummy|fake_|mock_|placeholder|test_fixture|test-user:)/i;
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

function basename(token: string): string {
  const parts = token.split("/");
  return parts[parts.length - 1] ?? "";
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

export function detectGateBypassFromSanitized(
  strippedCommand: string,
  commandHead = "",
): number {
  if (!strippedCommand) return 0;
  const segments = strippedCommand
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

const BYPASS_QUOTED_ARG_RE =
  /(^|[\s;&|(])(?<!(?:^|\s)(?:-m|-F|--message|--file)\s+)(["'])((?:[A-Za-z_][A-Za-z0-9_]*=|-)[^"'\\\s;&|()<>`$]*)\2(?=[\s;&|)]|$)/g;

export function unquoteBypassArgs(text: string): string {
  return text.replace(BYPASS_QUOTED_ARG_RE, "$1$3");
}

function isSensitiveExposureTarget(target: string): boolean {
  const trimmed = target.trim();
  if (!trimmed) return false;
  if (SENSITIVE_ENV_RE.test(trimmed) && !SAFE_ENV_EXAMPLE_RE.test(trimmed)) {
    return true;
  }
  if (SENSITIVE_KEY_RE.test(trimmed) && !SAFE_SSH_FILE_RE.test(trimmed)) {
    return true;
  }
  return (
    SENSITIVE_CREDENTIAL_FILE_RE.test(trimmed) &&
    !SAFE_SCANNER_FILE_RE.test(trimmed)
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
