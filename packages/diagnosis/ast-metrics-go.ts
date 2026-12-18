/**
 * Go structural metrics and test-quality analyzer.
 *
 * Exact TypeScript port of lines 1697-1900 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import {
  analyzeBraceBody,
  braceBodyStart,
  findSignatureBlockEnd,
  joinedSignature,
} from "./ast-metrics-brace-body";
import { findBlockEnd, stripBraceSource } from "./ast-metrics-brace-strip";
import {
  countChar,
  countParams,
  countSlocPrefix,
  mockRatio,
  sourceFingerprint,
  splitLines,
  type FileSnapshot,
  type SymbolMetrics,
  type TestQualityMetrics,
} from "./ast-metrics-types";

const GO_NOLINT_COMMENT_G = /\bnolint\b/gi;
const GO_IGNORED_ERR =
  /(?:^|[;{]\s*)(?:_|[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s*,\s*_)\s*:?=/;

const GO_SINGLE_IMPORT_G = /^\s*import\s+(?:[A-Za-z_.]\w*\s+)?"([^"]+)"/gm;
const GO_IMPORT_BLOCK_G = /^\s*import\s*\((.*?)\)/gms;
const GO_QUOTED_STR_G = /"([^"]+)"/g;
const GO_METHOD_RE =
  /^\s*func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*\)\s*([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(([^)]*)\)[^{]*\{/;
const GO_FUNC_RE =
  /^\s*func\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*\(([^)]*)\)[^{]*\{/;
const GO_STRUCT_RE =
  /^\s*type\s+([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*struct\s*\{/;

const GO_ASSERT_G =
  /\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(|\b(?:assert|require)\.\w+\s*\(/g;
const GO_TEST_CF_G = /\b(?:if|for|switch|select)\b/g;
const GO_MOCK_G =
  /\bgomock\.\w+|\bNewMock[A-Z]\w*|\bmock\.\w+|\b[A-Za-z_]\w*(?:Mock|Stub|Spy)\s*\{/g;
const GO_SKIP_G = /\bt\.(?:Skip|Skipf|SkipNow)\s*\(/g;
const GO_SLEEP_G = /\btime\.(?:Sleep|After)\s*\(/g;
const GO_HELPER_G = /\bt\.(?:Helper|Cleanup|Run)\s*\(/g;

interface GoHeader {
  readonly qname: string;
  readonly kind: string;
  readonly startIdx: number;
  readonly endIdx: number;
  readonly paramCount: number;
  readonly isExported: boolean;
}

interface GoLines {
  readonly code: readonly string[];
  readonly comment: readonly string[];
  readonly raw: readonly string[];
}

function countAll(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

function isGoExported(name: string): boolean {
  const first = name.slice(0, 1);
  return (
    first.length > 0 &&
    first === first.toUpperCase() &&
    first !== first.toLowerCase()
  );
}

function goImportFanout(source: string): number {
  const imports = new Set<string>();
  for (const m of source.matchAll(GO_SINGLE_IMPORT_G)) {
    if (m[1]) imports.add(m[1]);
  }
  for (const block of source.matchAll(GO_IMPORT_BLOCK_G)) {
    for (const q of (block[1] ?? "").matchAll(GO_QUOTED_STR_G)) {
      if (q[1]) imports.add(q[1]);
    }
  }
  return imports.size;
}

function goTypeEscapes(commentSlice: readonly string[]): number {
  let hits = 0;
  for (const line of commentSlice) hits += countAll(line, GO_NOLINT_COMMENT_G);
  return hits;
}

function goSwallowedCatches(codeSlice: readonly string[]): number {
  let count = 0;
  for (const line of codeSlice) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("for ")) continue;
    if (GO_IGNORED_ERR.test(stripped)) count += 1;
  }
  return count;
}

function goBuildSymbol(lines: GoLines, header: GoHeader): SymbolMetrics {
  const body = analyzeBraceBody(
    lines.code,
    braceBodyStart(lines.code, header.startIdx, false),
    header.endIdx,
    false,
  );
  const codeSlice = lines.code.slice(header.startIdx, header.endIdx + 1);
  const commentSlice = lines.comment.slice(header.startIdx, header.endIdx + 1);
  return {
    qualified_name: header.qname,
    kind: header.kind,
    start_line: header.startIdx + 1,
    end_line: header.endIdx + 1,
    sloc: countSlocPrefix(codeSlice, null),
    cyclomatic_complexity: body.cyclomatic,
    cognitive_complexity: body.cognitive,
    max_nesting_depth: body.maxNesting,
    param_count: header.paramCount,
    branch_count: body.branches,
    return_count: body.returns,
    type_escapes: goTypeEscapes(commentSlice),
    swallowed_catches: goSwallowedCatches(codeSlice),
    is_exported: header.isExported,
    method_count: 0,
    body_hash: sourceFingerprint(
      lines.raw.slice(header.startIdx, header.endIdx + 1),
    ),
  };
}

function goBuildStruct(
  lines: GoLines,
  name: string,
  idx: number,
  endIdx: number,
): SymbolMetrics {
  const codeSlice = lines.code.slice(idx, endIdx + 1);
  const commentSlice = lines.comment.slice(idx, endIdx + 1);
  return {
    qualified_name: name,
    kind: "struct",
    start_line: idx + 1,
    end_line: endIdx + 1,
    sloc: countSlocPrefix(codeSlice, null),
    cyclomatic_complexity: 1,
    cognitive_complexity: 0,
    max_nesting_depth: 0,
    param_count: 0,
    branch_count: 0,
    return_count: 0,
    type_escapes: goTypeEscapes(commentSlice),
    swallowed_catches: 0,
    is_exported: isGoExported(name),
    method_count: 0,
    body_hash: sourceFingerprint(lines.raw.slice(idx, endIdx + 1)),
  };
}

function goMatchTopSymbol(
  lines: GoLines,
  idx: number,
): readonly [SymbolMetrics | null, number, string] {
  const [line] = joinedSignature(lines.code, idx, false);
  const mMatch = GO_METHOD_RE.exec(line);
  if (mMatch) {
    const receiver = mMatch[1] ?? "";
    const name = mMatch[2] ?? "";
    const endIdx = findSignatureBlockEnd(lines.code, idx, false);
    const sym = goBuildSymbol(lines, {
      qname: `${receiver}.${name}`,
      kind: "method",
      startIdx: idx,
      endIdx,
      paramCount: countParams(mMatch[3] ?? ""),
      isExported: isGoExported(name),
    });
    return [sym, endIdx, receiver];
  }
  const fMatch = GO_FUNC_RE.exec(line);
  if (fMatch) {
    const name = fMatch[1] ?? "";
    const endIdx = findSignatureBlockEnd(lines.code, idx, false);
    const sym = goBuildSymbol(lines, {
      qname: name,
      kind: "function",
      startIdx: idx,
      endIdx,
      paramCount: countParams(fMatch[2] ?? ""),
      isExported: isGoExported(name),
    });
    return [sym, endIdx, ""];
  }
  const sMatch = GO_STRUCT_RE.exec(line);
  if (sMatch) {
    const name = sMatch[1] ?? "";
    const endIdx = findBlockEnd(lines.code, idx);
    return [goBuildStruct(lines, name, idx, endIdx), endIdx, ""];
  }
  return [null, idx, ""];
}

function goExtractSymbols(lines: GoLines): SymbolMetrics[] {
  const symbols: SymbolMetrics[] = [];
  const methodCounts = new Map<string, number>();
  let depth = 0;
  let idx = 0;
  while (idx < lines.code.length) {
    const line = lines.code[idx] ?? "";
    if (depth === 0) {
      const [sym, endIdx, receiver] = goMatchTopSymbol(lines, idx);
      if (sym !== null) {
        symbols.push(sym);
        if (receiver) {
          methodCounts.set(receiver, (methodCounts.get(receiver) ?? 0) + 1);
        }
        idx = endIdx + 1;
        continue;
      }
    }
    depth = Math.max(0, depth + countChar(line, "{") - countChar(line, "}"));
    idx += 1;
  }
  return symbols.map((sym) =>
    sym.kind === "struct"
      ? { ...sym, method_count: methodCounts.get(sym.qualified_name) ?? 0 }
      : sym,
  );
}

function analyzeGoTests(
  codeLines: readonly string[],
  symbols: readonly SymbolMetrics[],
): TestQualityMetrics {
  const testSyms = symbols.filter(
    (sym) => sym.kind === "function" && sym.qualified_name.startsWith("Test"),
  );
  let assertionCount = 0;
  let zeroAssertion = 0;
  let controlFlow = 0;
  for (const sym of testSyms) {
    const block = codeLines.slice(sym.start_line - 1, sym.end_line).join("\n");
    const asserts = countAll(block, GO_ASSERT_G);
    assertionCount += asserts;
    if (asserts === 0) zeroAssertion += 1;
    controlFlow += countAll(block, GO_TEST_CF_G);
  }
  const codeText = codeLines.join("\n");
  const mockCount = countAll(codeText, GO_MOCK_G);
  return {
    test_count: testSyms.length,
    assertion_count: assertionCount,
    zero_assertion_tests: zeroAssertion,
    in_test_control_flow: controlFlow,
    fixture_depth: countAll(codeText, GO_HELPER_G),
    mock_count: mockCount,
    mock_to_assertion_ratio: mockRatio(mockCount, assertionCount),
    private_symbol_imports: 0,
    skip_xfail_count: countAll(codeText, GO_SKIP_G),
    sleep_wait_markers: countAll(codeText, GO_SLEEP_G),
  };
}

export function analyzeGo(
  filePath: string,
  source: string,
  isTest: boolean,
): FileSnapshot {
  const rawLines = splitLines(source);
  const [codeLines, commentLines] = stripBraceSource(source, false, false);
  const symbols = goExtractSymbols({
    code: codeLines,
    comment: commentLines,
    raw: rawLines,
  });
  const exportCount = symbols.filter((sym) => sym.is_exported).length;
  return {
    file_path: filePath,
    language: "go",
    is_test_file: isTest,
    sloc: countSlocPrefix(codeLines, null),
    total_lines: codeLines.length,
    import_fanout: goImportFanout(source),
    export_count: exportCount,
    type_escapes: goTypeEscapes(commentLines),
    swallowed_catches: goSwallowedCatches(codeLines),
    symbols,
    test_quality: isTest ? analyzeGoTests(codeLines, symbols) : null,
    parse_error: false,
  };
}
