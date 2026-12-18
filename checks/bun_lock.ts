import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const TRAILING_COMMA_RE = /,(\s*[}\]])/g;
const IGNORED_DIRS = new Set([
  ".git",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  ".venv",
  "__pycache__",
  "dist",
  "node_modules",
  "venv",
]);

export class BunLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BunLockError";
  }
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readBunLock(lockPath: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    const raw = readFileSync(lockPath, "utf8");
    parsed = JSON.parse(raw.replace(TRAILING_COMMA_RE, "$1"));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new BunLockError(`cannot read ${lockPath}: ${msg}`);
  }
  if (!isPlainRecord(parsed)) {
    throw new BunLockError(`${lockPath} is not a JSON object`);
  }
  return parsed;
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).toSorted();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function stripYamlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (
      ch === "#" &&
      (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")
    ) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export interface SetupBunStep {
  readonly bunVersionFile: string | null;
}

function isStepEnd(
  indent: number,
  trimmed: string,
  stepIndent: number,
): boolean {
  return (
    indent < stepIndent || (indent <= stepIndent && trimmed.startsWith("-"))
  );
}

function parseStepWithBlock(
  lines: readonly string[],
  startIndex: number,
  stepIndent: number,
): string | null {
  let withIndent = -1;
  for (let i = startIndex; i < lines.length; i += 1) {
    const clean = stripYamlComment(lines[i]!);
    const trimmed = clean.trimStart();
    if (trimmed === "") continue;
    const indent = clean.length - trimmed.length;
    if (isStepEnd(indent, trimmed, stepIndent)) break;
    if (withIndent >= 0 && indent <= withIndent) withIndent = -1;
    if (withIndent < 0) {
      if (/^with\s*:\s*$/.test(trimmed)) withIndent = indent;
      continue;
    }
    const match = /^bun-version-file\s*:\s*(.+)$/.exec(trimmed);
    if (match?.[1]) return unquoteYaml(match[1]);
  }
  return null;
}

export function extractSetupBunSteps(yamlText: string): SetupBunStep[] {
  const lines = yamlText.split(/\r?\n/);
  const steps: SetupBunStep[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripYamlComment(lines[i]!);
    const match = /^(\s*)(?:-\s+)?uses\s*:\s*(.+)$/.exec(clean);
    if (!match?.[2]) continue;
    const usesVal = unquoteYaml(match[2]);
    if (!usesVal.startsWith("oven-sh/setup-bun@")) continue;
    const stepIndent = match[1]!.length;
    steps.push({
      bunVersionFile: parseStepWithBlock(lines, i + 1, stepIndent),
    });
  }
  return steps;
}

function normalizeExclude(spec: string): string {
  return spec
    .replace(/^:\(exclude\)/, "")
    .replace(/^:\(glob,exclude\)/, "")
    .replace(/^\.\//, "")
    .replace(/\/\*\*$/, "")
    .replace(/\/\*$/, "")
    .replace(/\/+$/, "");
}

function isExcludedPath(
  relPosix: string,
  excludes: readonly string[],
): boolean {
  for (const prefix of excludes) {
    if (!prefix) continue;
    if (relPosix === prefix || relPosix.startsWith(`${prefix}/`)) return true;
  }
  return false;
}

function walkDir(
  rootAbs: string,
  dirAbs: string,
  excludes: readonly string[],
  out: string[],
): void {
  const entries = readdirSync(dirAbs, { withFileTypes: true }).toSorted(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
    const full = join(dirAbs, entry.name);
    const rel = relative(rootAbs, full).replaceAll("\\", "/");
    if (isExcludedPath(rel, excludes)) continue;
    if (entry.isDirectory()) {
      walkDir(rootAbs, full, excludes, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

export function walkProjectFiles(
  rootDir: string,
  targets: readonly string[],
  rawExcludes: readonly string[],
): string[] {
  const rootAbs = resolve(rootDir);
  const excludes = rawExcludes.map(normalizeExclude).filter(Boolean);
  const found = new Set<string>();
  for (const target of targets) {
    const abs = resolve(rootAbs, target);
    if (!existsSync(abs)) continue;
    const stat = statSync(abs);
    if (stat.isFile()) {
      const rel = relative(rootAbs, abs).replaceAll("\\", "/");
      if (!isExcludedPath(rel, excludes)) found.add(rel);
    } else if (stat.isDirectory()) {
      const batch: string[] = [];
      walkDir(rootAbs, abs, excludes, batch);
      for (const item of batch) found.add(item);
    }
  }
  return Array.from(found).toSorted();
}
