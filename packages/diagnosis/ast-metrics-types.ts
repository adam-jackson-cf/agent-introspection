/**
 * Shared types, language/test classifiers, and hashing helpers for AST metrics.
 *
 * Exact TypeScript port of shared foundations in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import { createHash } from "node:crypto";
import { posix } from "node:path";

export interface SymbolMetrics {
  readonly qualified_name: string;
  readonly kind: string;
  readonly start_line: number;
  readonly end_line: number;
  readonly sloc: number;
  readonly cyclomatic_complexity: number;
  readonly cognitive_complexity: number;
  readonly max_nesting_depth: number;
  readonly param_count: number;
  readonly branch_count: number;
  readonly return_count: number;
  readonly type_escapes: number;
  readonly swallowed_catches: number;
  readonly is_exported: boolean;
  readonly method_count: number;
  readonly body_hash: string;
}

export interface TestQualityMetrics {
  readonly test_count: number;
  readonly assertion_count: number;
  readonly zero_assertion_tests: number;
  readonly in_test_control_flow: number;
  readonly fixture_depth: number;
  readonly mock_count: number;
  readonly mock_to_assertion_ratio: number;
  readonly private_symbol_imports: number;
  readonly skip_xfail_count: number;
  readonly sleep_wait_markers: number;
}

export interface FileSnapshot {
  readonly file_path: string;
  readonly language: string;
  readonly is_test_file: boolean;
  readonly sloc: number;
  readonly total_lines: number;
  readonly import_fanout: number;
  readonly export_count: number;
  readonly type_escapes: number;
  readonly swallowed_catches: number;
  readonly symbols: readonly SymbolMetrics[];
  readonly test_quality: TestQualityMetrics | null;
  readonly parse_error: boolean;
}

export interface SymbolDelta {
  readonly file_path: string;
  readonly language: string;
  readonly is_test_file: boolean;
  readonly qualified_name: string;
  readonly kind: string;
  readonly change_type: "created" | "modified" | "deleted";
  readonly before_sloc: number | null;
  readonly after_sloc: number | null;
  readonly delta_sloc: number;
  readonly before_cyclomatic: number | null;
  readonly after_cyclomatic: number | null;
  readonly delta_cyclomatic: number;
  readonly before_cognitive: number | null;
  readonly after_cognitive: number | null;
  readonly delta_cognitive: number;
  readonly before_max_nesting: number | null;
  readonly after_max_nesting: number | null;
  readonly delta_max_nesting: number;
  readonly before_param_count: number | null;
  readonly after_param_count: number | null;
  readonly before_type_escapes: number | null;
  readonly after_type_escapes: number | null;
  readonly delta_type_escapes: number;
  readonly before_swallowed_catches: number | null;
  readonly after_swallowed_catches: number | null;
  readonly delta_swallowed_catches: number;
}

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, string>> = {
  ".py": "python",
  ".pyi": "python",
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
  ".zsh": "shell",
  ".sql": "sql",
  ".md": "markdown",
  ".markdown": "markdown",
};

export function normalizePosixPath(rawPath: string): string {
  const replaced = rawPath.replaceAll("\\", "/");
  if (!replaced) return ".";
  let normalized = posix.normalize(replaced);
  if (normalized.length > 1 && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function pathParts(filePath: string): {
  readonly name: string;
  readonly parentParts: ReadonlySet<string>;
} {
  const norm = normalizePosixPath(filePath);
  const rawSegments = norm.split("/").filter((seg) => seg.length > 0);
  const name = rawSegments[rawSegments.length - 1] ?? "";
  const parents = new Set<string>();
  for (let i = 0; i < rawSegments.length - 1; i += 1) {
    const part = rawSegments[i];
    if (part) parents.add(part.toLowerCase());
  }
  return { name, parentParts: parents };
}

export function detectLanguage(filePath: string): string {
  const { name } = pathParts(filePath);
  const ext = posix.extname(name).toLowerCase();
  if (!ext || ext === ".") return "unknown";
  return EXTENSION_TO_LANGUAGE[ext] ?? "unknown";
}

export function isTestFile(filePath: string): boolean {
  const { name, parentParts } = pathParts(filePath);
  const lowerName = name.toLowerCase();
  const lang = detectLanguage(filePath);
  if (lang === "python") {
    return (
      lowerName.startsWith("test_") ||
      lowerName.endsWith("_test.py") ||
      parentParts.has("tests")
    );
  }
  if (lang === "typescript" || lang === "javascript") {
    return (
      lowerName.includes(".test.") ||
      lowerName.includes(".spec.") ||
      lowerName.includes(".deferred.") ||
      parentParts.has("__tests__")
    );
  }
  if (lang === "go") {
    return lowerName.endsWith("_test.go");
  }
  return false;
}

export function roundHalfEven(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const floored = Math.floor(scaled);
  const diff = scaled - floored;
  const rounded =
    Math.abs(diff - 0.5) < 1e-12
      ? floored % 2 === 0
        ? floored
        : floored + 1
      : Math.round(scaled);
  return rounded / factor;
}

export function mockRatio(mockCount: number, assertionCount: number): number {
  if (assertionCount > 0) {
    return roundHalfEven(mockCount / assertionCount, 4);
  }
  return mockCount > 0 ? mockCount : 0;
}

export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (text.endsWith("\n") || text.endsWith("\r")) {
    lines.pop();
  }
  return lines;
}

export function countSlocPrefix(
  lines: readonly string[],
  commentPrefix: string | null,
): number {
  let count = 0;
  for (const line of lines) {
    const stripped = line.trim();
    if (!stripped) continue;
    if (commentPrefix !== null && stripped.startsWith(commentPrefix)) continue;
    count += 1;
  }
  return count;
}

function commonIndentPrefix(a: string, b: string): string {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) {
    i += 1;
  }
  return a.slice(0, i);
}

function dedentNonBlank(lines: readonly string[]): string {
  if (lines.length === 0) return "";
  let margin: string | null = null;
  for (const line of lines) {
    const match = /^[ \t]*/.exec(line);
    const indent = match ? match[0] : "";
    margin = margin === null ? indent : commonIndentPrefix(margin, indent);
    if (margin.length === 0) break;
  }
  if (!margin) return lines.join("\n");
  const prefixLen = margin.length;
  return lines.map((line) => line.slice(prefixLen)).join("\n");
}

export function sourceFingerprint(lines: readonly string[]): string {
  const nonBlank: string[] = [];
  for (const line of lines) {
    if (line.trim().length > 0) {
      nonBlank.push(line.trimEnd());
    }
  }
  const normalized = dedentNonBlank(nonBlank);
  return createHash("sha256")
    .update(normalized, "utf8")
    .digest("hex")
    .slice(0, 16);
}

const PARAM_OPEN = new Set(["(", "[", "{", "<"]);
const PARAM_CLOSE = new Set([")", "]", "}", ">"]);

export function countParams(paramText: string): number {
  let cleaned = paramText.trim();
  if (cleaned.endsWith(",")) cleaned = cleaned.slice(0, -1).trim();
  if (!cleaned) return 0;
  let depth = 0;
  let parts = 1;
  for (const ch of cleaned) {
    if (PARAM_OPEN.has(ch)) depth += 1;
    else if (PARAM_CLOSE.has(ch)) depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) parts += 1;
  }
  return parts;
}

export function countChar(text: string, target: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === target) count += 1;
  }
  return count;
}
