/**
 * AE-18 path classifiers, ls-tree parser, and baseline snapshot builder.
 *
 * Parity port of classification helpers in
 * `src/agent_introspection/diagnosis/scope_baseline.py`.
 */

import { posix } from "node:path";
import { splitLines } from "./ast-metrics-types";
import { compareCodePoints } from "./fault-linkage-time";

export const GATE_NAMES = [
  "agent_rails",
  "agents_md",
  "ci",
  "gate_script",
  "linter_typecheck",
  "pre_commit",
  "skills",
  "tests",
] as const;

export type GateName = (typeof GATE_NAMES)[number];

const LANGUAGE_BY_SUFFIX: Readonly<Record<string, string>> = {
  ".py": "python",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".js": "javascript",
  ".jsx": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".go": "go",
  ".sh": "shell",
  ".bash": "shell",
  ".sql": "sql",
  ".md": "markdown",
  ".markdown": "markdown",
};

const PRE_COMMIT_EXACT = new Set([
  ".pre-commit-config.yaml",
  ".pre-commit-config.yml",
  "checks/install.sh",
]);

const GATE_SCRIPT_EXACT = new Set([
  "Makefile",
  "justfile",
  "Justfile",
  "scripts/run-ci-quality-gates.sh",
]);

const CI_EXACT = new Set([
  ".gitlab-ci.yml",
  ".circleci/config.yml",
  "azure-pipelines.yml",
  ".buildkite/pipeline.yml",
]);

const LINTER_TYPECHECK_NAMES = new Set([
  "pyproject.toml",
  "ruff.toml",
  ".ruff.toml",
  "mypy.ini",
  ".mypy.ini",
  "pyrightconfig.json",
  ".flake8",
  ".pylintrc",
  "oxlint.config.ts",
  ".oxlintrc.json",
  "tsconfig.json",
  "biome.json",
  ".golangci.yml",
  ".golangci.yaml",
]);

const TEST_DIR_NAMES = new Set(["tests", "test", "__tests__", "spec"]);
const TEST_FILE_RE =
  /(^test_.*\.py$|_test\.(?:py|go)$|\.(?:test|spec)\.[jt]sx?$|\.deferred\.ts$)/;
const ESLINT_NAME_RE = /^(?:eslint\.config\..+|\.eslintrc(?:\..+)?)$/;
const AGENT_RAILS_ROOT_RE = /^\.agent-?rails(?:\.[^/]+)?$/;
const GATE_SCRIPT_RE = /^scripts\/.*(?:gate|check).*\.sh$/;
const INT_RE = /^[+-]?\d+$/;

export interface RepoBaselineSnapshot {
  readonly project_bucket: string;
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly languages: Record<string, number>;
  readonly gates: Record<string, boolean>;
  readonly governance_files: Record<string, number>;
  readonly total_governance_bytes: number;
}

export interface GateChangepoint {
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly subject: string;
  readonly paths: readonly string[];
  readonly categories: readonly string[];
}

export interface CommitRecord {
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly subject: string;
  readonly paths: readonly string[];
}

function sortedRecord<T>(map: Readonly<Record<string, T>>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(map).sort(compareCodePoints)) {
    out[key] = map[key]!;
  }
  return out;
}

export function repoBaselineSnapshotToDict(
  snap: RepoBaselineSnapshot,
): RepoBaselineSnapshot {
  return {
    project_bucket: snap.project_bucket,
    commit_sha: snap.commit_sha,
    commit_ts: snap.commit_ts,
    languages: sortedRecord(snap.languages),
    gates: sortedRecord(snap.gates),
    governance_files: sortedRecord(snap.governance_files),
    total_governance_bytes: snap.total_governance_bytes,
  };
}

export function gateChangepointToDict(cp: GateChangepoint): {
  readonly commit_sha: string;
  readonly commit_ts: string;
  readonly subject: string;
  readonly paths: string[];
  readonly categories: string[];
} {
  return {
    commit_sha: cp.commit_sha,
    commit_ts: cp.commit_ts,
    subject: cp.subject,
    paths: [...cp.paths],
    categories: [...cp.categories],
  };
}

export function parseLsTreeLines(
  output: string,
): (readonly [string, number])[] {
  const entries: (readonly [string, number])[] = [];
  for (const line of splitLines(output)) {
    const tabIdx = line.indexOf("\t");
    if (tabIdx < 0) continue;
    const meta = line.slice(0, tabIdx);
    const relPath = line.slice(tabIdx + 1);
    const parts = meta.trim().split(/\s+/);
    if (parts.length < 4 || parts[1] !== "blob" || parts[3] === "-") continue;
    const sizeText = parts[3]!;
    if (!INT_RE.test(sizeText)) continue;
    const size = Number.parseInt(sizeText, 10);
    entries.push([relPath, size]);
  }
  return entries;
}

function isPreCommitPath(relPath: string): boolean {
  return (
    PRE_COMMIT_EXACT.has(relPath) ||
    relPath.startsWith(".husky/") ||
    relPath.startsWith(".githooks/")
  );
}

function isGateScriptPath(relPath: string): boolean {
  return (
    GATE_SCRIPT_EXACT.has(relPath) ||
    relPath.startsWith("checks/") ||
    GATE_SCRIPT_RE.test(relPath)
  );
}

function isCiPath(relPath: string): boolean {
  return (
    CI_EXACT.has(relPath) ||
    (relPath.startsWith(".github/workflows/") &&
      (relPath.endsWith(".yml") || relPath.endsWith(".yaml")))
  );
}

function isLinterTypecheckPath(name: string): boolean {
  return LINTER_TYPECHECK_NAMES.has(name) || ESLINT_NAME_RE.test(name);
}

function isAgentRailsPath(relPath: string, firstPart: string): boolean {
  return (
    relPath.startsWith(".agentrails/") ||
    relPath.startsWith(".agent-rails/") ||
    AGENT_RAILS_ROOT_RE.test(firstPart)
  );
}

function isSkillsPath(relPath: string, name: string): boolean {
  return (
    relPath.startsWith(".agents/skills/") ||
    relPath.startsWith(".claude/skills/") ||
    name === "SKILL.md"
  );
}

function isTestPath(parts: readonly string[], name: string): boolean {
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (TEST_DIR_NAMES.has(parts[i]!)) return true;
  }
  return TEST_FILE_RE.test(name);
}

function isGovernancePath(
  relPath: string,
  firstPart: string,
  name: string,
): boolean {
  return (
    name === "AGENTS.md" ||
    name === "CLAUDE.md" ||
    name === "SKILL.md" ||
    relPath.startsWith(".agents/skills/") ||
    relPath.startsWith(".claude/skills/") ||
    isAgentRailsPath(relPath, firstPart)
  );
}

function posixParts(relPath: string): string[] {
  const norm = posix.normalize(relPath);
  if (norm === ".") return [];
  return norm.split("/").filter(Boolean);
}

function cleanChangepointPath(rawPath: string): string {
  let relPath = rawPath.trim();
  while (relPath.startsWith("./")) relPath = relPath.slice(2);
  return relPath.replace(/^\/+/, "");
}

export function classifyChangepointPath(rawPath: string): string[] {
  const relPath = cleanChangepointPath(rawPath);
  if (!relPath) return [];
  const parts = posixParts(relPath);
  if (parts.length === 0) return [];
  const name = parts[parts.length - 1]!;
  const firstPart = parts[0]!;
  const checks: readonly (readonly [string, boolean])[] = [
    ["ci", isCiPath(relPath)],
    ["pre_commit", isPreCommitPath(relPath)],
    ["gate_script", isGateScriptPath(relPath)],
    ["agents_md", name === "AGENTS.md" || name === "CLAUDE.md"],
    ["skills", isSkillsPath(relPath, name)],
    ["agent_rails", isAgentRailsPath(relPath, firstPart)],
    ["linter_typecheck", isLinterTypecheckPath(name)],
  ];
  return checks
    .filter(([, matched]) => matched)
    .map(([category]) => category)
    .sort(compareCodePoints);
}

function updateGatesForPath(
  gates: Record<string, boolean>,
  relPath: string,
  parts: readonly string[],
  name: string,
): void {
  for (const category of classifyChangepointPath(relPath)) {
    gates[category] = true;
  }
  if (isTestPath(parts, name)) {
    gates["tests"] = true;
  }
}

export function buildBaselineSnapshot(
  projectBucket: string,
  commitSha: string,
  commitTs: string,
  entries: readonly (readonly [string, number])[],
): RepoBaselineSnapshot {
  const languages: Record<string, number> = {};
  const gates: Record<string, boolean> = {};
  for (const gate of GATE_NAMES) gates[gate] = false;
  const governanceFiles: Record<string, number> = {};
  for (const [relPath, size] of entries) {
    const parts = posixParts(relPath);
    const name = parts[parts.length - 1] ?? "";
    const firstPart = parts[0] ?? "";
    const suffix = posix.extname(name).toLowerCase();
    const language = Object.hasOwn(LANGUAGE_BY_SUFFIX, suffix)
      ? LANGUAGE_BY_SUFFIX[suffix]
      : undefined;
    if (language !== undefined) {
      languages[language] = (languages[language] ?? 0) + 1;
    }
    updateGatesForPath(gates, relPath, parts, name);
    if (isGovernancePath(relPath, firstPart, name)) {
      governanceFiles[relPath] = size;
    }
  }
  const sortedGov = sortedRecord(governanceFiles);
  let totalGovBytes = 0;
  for (const size of Object.values(sortedGov)) totalGovBytes += size;
  return {
    project_bucket: projectBucket,
    commit_sha: commitSha,
    commit_ts: commitTs,
    languages: sortedRecord(languages),
    gates: sortedRecord(gates),
    governance_files: sortedGov,
    total_governance_bytes: totalGovBytes,
  };
}
