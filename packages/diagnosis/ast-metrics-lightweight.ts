/**
 * Lightweight analyzers for Shell, SQL, Markdown, and unknown languages.
 *
 * Exact TypeScript port of lines 1902-2000 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import {
  countChar,
  countSlocPrefix,
  sourceFingerprint,
  splitLines,
  type FileSnapshot,
  type SymbolMetrics,
} from "./ast-metrics-types";

const SHELL_FUNC_RE =
  /^\s*(?:function\s+([A-Za-z_][\w-]*)\s*(?:\(\s*\))?|([A-Za-z_][\w-]*)\s*\(\s*\))\s*\{/;
const SQL_SECTION_RE =
  /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+)?(?:MATERIALIZED\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w.]*)/i;
const MD_HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;

interface LightweightRule {
  readonly pattern: RegExp;
  readonly nameGroups: readonly number[];
  readonly kind: string;
  readonly commentPrefix: string | null;
  readonly findEnd: (
    lines: readonly string[],
    start: number,
    limit: number,
  ) => number;
}

function shellFunctionEnd(
  lines: readonly string[],
  start: number,
  limit: number,
): number {
  let depth = 0;
  for (let idx = start; idx < limit; idx += 1) {
    const line = lines[idx] ?? "";
    if (line.trimStart().startsWith("#")) continue;
    depth += countChar(line, "{") - countChar(line, "}");
    if (depth <= 0) return idx;
  }
  return limit - 1;
}

function sqlSectionEnd(
  lines: readonly string[],
  start: number,
  limit: number,
): number {
  for (let idx = start; idx < limit; idx += 1) {
    const code = (lines[idx] ?? "").split("--", 1)[0] ?? "";
    if (code.trimEnd().endsWith(";")) return idx;
  }
  return limit - 1;
}

const LIGHTWEIGHT_RULES: Readonly<Record<string, LightweightRule>> = {
  shell: {
    pattern: SHELL_FUNC_RE,
    nameGroups: [1, 2],
    kind: "function",
    commentPrefix: "#",
    findEnd: shellFunctionEnd,
  },
  sql: {
    pattern: SQL_SECTION_RE,
    nameGroups: [1],
    kind: "section",
    commentPrefix: "--",
    findEnd: sqlSectionEnd,
  },
  markdown: {
    pattern: MD_HEADING_RE,
    nameGroups: [2],
    kind: "section",
    commentPrefix: null,
    findEnd: (_lines, _start, limit) => limit - 1,
  },
};

function lightweightSymbols(
  lines: readonly string[],
  rule: LightweightRule,
): SymbolMetrics[] {
  const starts: Array<readonly [string, number]> = [];
  for (let idx = 0; idx < lines.length; idx += 1) {
    const match = rule.pattern.exec(lines[idx] ?? "");
    if (!match) continue;
    const rawName = rule.nameGroups
      .map((g) => match[g])
      .find((v) => Boolean(v));
    if (rawName) starts.push([rawName.trim(), idx]);
  }
  return starts.map(([name, start], pos) => {
    const limit = starts[pos + 1]?.[1] ?? lines.length;
    const end = rule.findEnd(lines, start, limit);
    const body = lines.slice(start, end + 1);
    return {
      qualified_name: name,
      kind: rule.kind,
      start_line: start + 1,
      end_line: start + body.length,
      sloc: countSlocPrefix(body, rule.commentPrefix),
      cyclomatic_complexity: 1,
      cognitive_complexity: 0,
      max_nesting_depth: 0,
      param_count: 0,
      branch_count: 0,
      return_count: 0,
      type_escapes: 0,
      swallowed_catches: 0,
      is_exported: true,
      method_count: 0,
      body_hash: sourceFingerprint(body),
    };
  });
}

export function analyzeLightweight(
  filePath: string,
  source: string,
  language: string,
): FileSnapshot {
  const lines = splitLines(source);
  const rule = LIGHTWEIGHT_RULES[language];
  const sloc = countSlocPrefix(lines, rule ? rule.commentPrefix : null);
  const symbols = rule ? lightweightSymbols(lines, rule) : [];
  return {
    file_path: filePath,
    language,
    is_test_file: false,
    sloc,
    total_lines: lines.length,
    import_fanout: 0,
    export_count: symbols.length,
    type_escapes: 0,
    swallowed_catches: 0,
    symbols,
    test_quality: null,
    parse_error: false,
  };
}
