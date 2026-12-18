/**
 * TypeScript and JavaScript file snapshot and test-quality analyzer.
 *
 * Exact TypeScript port of lines 1396-1404 and 1618-1695 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import {
  findChainedCallEnd,
  stripBraceSource,
} from "./ast-metrics-brace-strip";
import {
  tsExtractSymbols,
  tsSwallowedCatches,
  tsTypeEscapes,
} from "./ast-metrics-ts-symbols";
import {
  countSlocPrefix,
  mockRatio,
  splitLines,
  type FileSnapshot,
  type TestQualityMetrics,
} from "./ast-metrics-types";

const TS_IMPORT_FROM_G =
  /\b(?:import|export)\b[^;\n]*?\bfrom\s*["']([^"']+)["']/g;
const TS_IMPORT_BARE_G = /^\s*import\s+["']([^"']+)["']/gm;
const TS_REQUIRE_G = /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g;
const TS_PRIVATE_IMPORT_G = /\bimport\s*\{([^}]+)\}\s*from\b/g;
const TS_EXPORT_DECL_G =
  /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum|\{)/gm;

const TS_TEST_START_RE =
  /\b(?:it|test)(?:\.(?:only|skip|todo|failing|each(?:\([^)]*\))?))?\s*\(|\b(?:xit|xtest)\s*\(/;
const TS_ASSERT_G = /\bexpect\s*\(|\bassert(?:\.\w+)?\s*\(/g;
const TS_TEST_CF_G = /\b(?:if|for|while|try|switch)\b/g;
const TS_MOCK_G =
  /\b(?:jest|vi)\.(?:fn|spyOn|mock|doMock)\b|\bspyOn\s*\(|\b(?:mock|stub)\s*\(|\bsinon\.(?:stub|spy|mock)\b/g;
const TS_SKIP_G =
  /\b(?:it|test|describe)\.(?:skip|todo|failing)\b|\b(?:xit|xtest|xdescribe)\b/g;
const TS_SLEEP_G = /\b(?:setTimeout|setInterval|sleep)\s*\(/g;
const TS_DESCRIBE_RE = /\bdescribe(?:\.(?:only|skip|each))?\s*\(/;
const TS_HOOK_G = /\b(?:beforeEach|beforeAll|afterEach|afterAll)\s*\(/g;

function countAll(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

function tsImportAndExportCounts(
  source: string,
  codeLines: readonly string[],
): readonly [number, number] {
  const imports = new Set<string>();
  for (const m of source.matchAll(TS_IMPORT_FROM_G)) {
    if (m[1]) imports.add(m[1]);
  }
  for (const m of source.matchAll(TS_IMPORT_BARE_G)) {
    if (m[1]) imports.add(m[1]);
  }
  for (const m of source.matchAll(TS_REQUIRE_G)) {
    if (m[1]) imports.add(m[1]);
  }
  const exportsCount = countAll(codeLines.join("\n"), TS_EXPORT_DECL_G);
  return [imports.size, exportsCount];
}

function tsPrivateImportCount(source: string): number {
  let count = 0;
  for (const m of source.matchAll(TS_PRIVATE_IMPORT_G)) {
    const block = m[1] ?? "";
    for (const item of block.split(",")) {
      const ident = (item.trim().split(" as ")[0] ?? "").trim();
      if (ident.startsWith("_") && ident.length > 1) count += 1;
    }
  }
  return count;
}

function tsScanTestBlocks(
  codeLines: readonly string[],
): readonly [number, number, number, number, number] {
  let testCount = 0;
  let assertionCount = 0;
  let zeroAssertion = 0;
  let controlFlow = 0;
  let describeDepth = 0;
  let idx = 0;
  while (idx < codeLines.length) {
    const line = codeLines[idx] ?? "";
    if (TS_DESCRIBE_RE.test(line)) describeDepth += 1;
    const testMatch = TS_TEST_START_RE.exec(line);
    if (testMatch) {
      const openCol = testMatch.index + testMatch[0].length - 1;
      const endIdx = findChainedCallEnd(codeLines, idx, openCol);
      const block = codeLines.slice(idx, endIdx + 1).join("\n");
      testCount += 1;
      const asserts = countAll(block, TS_ASSERT_G);
      assertionCount += asserts;
      const hasCallback = block.includes("=>") || block.includes("function");
      if (asserts === 0 && hasCallback) zeroAssertion += 1;
      controlFlow += countAll(block, TS_TEST_CF_G);
      idx = endIdx + 1;
      continue;
    }
    idx += 1;
  }
  return [testCount, assertionCount, zeroAssertion, controlFlow, describeDepth];
}

function analyzeTsTests(
  codeLines: readonly string[],
  source: string,
): TestQualityMetrics {
  const [testCount, assertionCount, zeroAssertion, controlFlow, descDepth] =
    tsScanTestBlocks(codeLines);
  const codeText = codeLines.join("\n");
  const mockCount = countAll(codeText, TS_MOCK_G);
  return {
    test_count: testCount,
    assertion_count: assertionCount,
    zero_assertion_tests: zeroAssertion,
    in_test_control_flow: controlFlow,
    fixture_depth: descDepth + countAll(codeText, TS_HOOK_G),
    mock_count: mockCount,
    mock_to_assertion_ratio: mockRatio(mockCount, assertionCount),
    private_symbol_imports: tsPrivateImportCount(source),
    skip_xfail_count: countAll(codeText, TS_SKIP_G),
    sleep_wait_markers: countAll(codeText, TS_SLEEP_G),
  };
}

export function analyzeTsJs(
  filePath: string,
  source: string,
  language: string,
  isTest: boolean,
): FileSnapshot {
  const rawLines = splitLines(source);
  const [codeLines, commentLines] = stripBraceSource(source, true, true);
  const symbols = tsExtractSymbols(codeLines, commentLines, rawLines);
  const [importFanout, exportCount] = tsImportAndExportCounts(
    source,
    codeLines,
  );
  return {
    file_path: filePath,
    language,
    is_test_file: isTest,
    sloc: countSlocPrefix(codeLines, null),
    total_lines: codeLines.length,
    import_fanout: importFanout,
    export_count: exportCount,
    type_escapes: tsTypeEscapes(codeLines, commentLines),
    swallowed_catches: tsSwallowedCatches(codeLines),
    symbols,
    test_quality: isTest ? analyzeTsTests(codeLines, source) : null,
    parse_error: false,
  };
}
