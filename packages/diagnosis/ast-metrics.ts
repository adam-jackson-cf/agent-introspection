/**
 * Multi-language AST/structural metrics and snapshot diffing.
 *
 * Exact TypeScript port of `src/agent_introspection/diagnosis/ast_metrics.py`.
 * Pure ES2022 / Node >=18 compatible with zero third-party dependencies.
 */

import { analyzeGo } from "./ast-metrics-go";
import { analyzeLightweight } from "./ast-metrics-lightweight";
import { analyzePython } from "./ast-metrics-python";
import { analyzeTsJs } from "./ast-metrics-ts";
import {
  detectLanguage,
  isTestFile,
  normalizePosixPath,
  type FileSnapshot,
  type SymbolDelta,
  type SymbolMetrics,
  type TestQualityMetrics,
} from "./ast-metrics-types";

export {
  detectLanguage,
  isTestFile,
  type FileSnapshot,
  type SymbolDelta,
  type SymbolMetrics,
  type TestQualityMetrics,
};

export function analyzeSource(path: string, source: string): FileSnapshot {
  const filePath = normalizePosixPath(path);
  const language = detectLanguage(filePath);
  const testFlag = isTestFile(filePath);
  if (language === "python") {
    return analyzePython(filePath, source, testFlag);
  }
  if (language === "typescript" || language === "javascript") {
    return analyzeTsJs(filePath, source, language, testFlag);
  }
  if (language === "go") {
    return analyzeGo(filePath, source, testFlag);
  }
  return analyzeLightweight(filePath, source, language);
}

const SYMBOL_COMPARE_KEYS: readonly (keyof SymbolMetrics)[] = [
  "kind",
  "sloc",
  "cyclomatic_complexity",
  "cognitive_complexity",
  "max_nesting_depth",
  "param_count",
  "branch_count",
  "return_count",
  "type_escapes",
  "swallowed_catches",
  "method_count",
  "is_exported",
  "body_hash",
];

function symbolChanged(before: SymbolMetrics, after: SymbolMetrics): boolean {
  return SYMBOL_COMPARE_KEYS.some((key) => before[key] !== after[key]);
}

interface SnapshotMeta {
  readonly filePath: string;
  readonly language: string;
  readonly isTest: boolean;
}

function buildCreatedDelta(
  meta: SnapshotMeta,
  after: SymbolMetrics,
): SymbolDelta {
  return {
    file_path: meta.filePath,
    language: meta.language,
    is_test_file: meta.isTest,
    qualified_name: after.qualified_name,
    kind: after.kind,
    change_type: "created",
    before_sloc: null,
    after_sloc: after.sloc,
    delta_sloc: after.sloc,
    before_cyclomatic: null,
    after_cyclomatic: after.cyclomatic_complexity,
    delta_cyclomatic: after.cyclomatic_complexity,
    before_cognitive: null,
    after_cognitive: after.cognitive_complexity,
    delta_cognitive: after.cognitive_complexity,
    before_max_nesting: null,
    after_max_nesting: after.max_nesting_depth,
    delta_max_nesting: after.max_nesting_depth,
    before_param_count: null,
    after_param_count: after.param_count,
    before_type_escapes: null,
    after_type_escapes: after.type_escapes,
    delta_type_escapes: after.type_escapes,
    before_swallowed_catches: null,
    after_swallowed_catches: after.swallowed_catches,
    delta_swallowed_catches: after.swallowed_catches,
  };
}

function buildDeletedDelta(
  meta: SnapshotMeta,
  before: SymbolMetrics,
): SymbolDelta {
  return {
    file_path: meta.filePath,
    language: meta.language,
    is_test_file: meta.isTest,
    qualified_name: before.qualified_name,
    kind: before.kind,
    change_type: "deleted",
    before_sloc: before.sloc,
    after_sloc: null,
    delta_sloc: -before.sloc,
    before_cyclomatic: before.cyclomatic_complexity,
    after_cyclomatic: null,
    delta_cyclomatic: -before.cyclomatic_complexity,
    before_cognitive: before.cognitive_complexity,
    after_cognitive: null,
    delta_cognitive: -before.cognitive_complexity,
    before_max_nesting: before.max_nesting_depth,
    after_max_nesting: null,
    delta_max_nesting: -before.max_nesting_depth,
    before_param_count: before.param_count,
    after_param_count: null,
    before_type_escapes: before.type_escapes,
    after_type_escapes: null,
    delta_type_escapes: -before.type_escapes,
    before_swallowed_catches: before.swallowed_catches,
    after_swallowed_catches: null,
    delta_swallowed_catches: -before.swallowed_catches,
  };
}

function buildModifiedDelta(
  meta: SnapshotMeta,
  before: SymbolMetrics,
  after: SymbolMetrics,
): SymbolDelta {
  return {
    file_path: meta.filePath,
    language: meta.language,
    is_test_file: meta.isTest,
    qualified_name: after.qualified_name,
    kind: after.kind,
    change_type: "modified",
    before_sloc: before.sloc,
    after_sloc: after.sloc,
    delta_sloc: after.sloc - before.sloc,
    before_cyclomatic: before.cyclomatic_complexity,
    after_cyclomatic: after.cyclomatic_complexity,
    delta_cyclomatic:
      after.cyclomatic_complexity - before.cyclomatic_complexity,
    before_cognitive: before.cognitive_complexity,
    after_cognitive: after.cognitive_complexity,
    delta_cognitive: after.cognitive_complexity - before.cognitive_complexity,
    before_max_nesting: before.max_nesting_depth,
    after_max_nesting: after.max_nesting_depth,
    delta_max_nesting: after.max_nesting_depth - before.max_nesting_depth,
    before_param_count: before.param_count,
    after_param_count: after.param_count,
    before_type_escapes: before.type_escapes,
    after_type_escapes: after.type_escapes,
    delta_type_escapes: after.type_escapes - before.type_escapes,
    before_swallowed_catches: before.swallowed_catches,
    after_swallowed_catches: after.swallowed_catches,
    delta_swallowed_catches: after.swallowed_catches - before.swallowed_catches,
  };
}

function indexSymbols(snap: FileSnapshot | null): Map<string, SymbolMetrics> {
  const map = new Map<string, SymbolMetrics>();
  if (snap === null) return map;
  for (const sym of snap.symbols) {
    map.set(sym.qualified_name, sym);
  }
  return map;
}

function diffSymbolMaps(
  meta: SnapshotMeta,
  beforeMap: ReadonlyMap<string, SymbolMetrics>,
  afterMap: ReadonlyMap<string, SymbolMetrics>,
): SymbolDelta[] {
  const deltas: SymbolDelta[] = [];
  for (const [name, afterSym] of afterMap.entries()) {
    const beforeSym = beforeMap.get(name);
    if (beforeSym === undefined) deltas.push(buildCreatedDelta(meta, afterSym));
    else if (symbolChanged(beforeSym, afterSym)) {
      deltas.push(buildModifiedDelta(meta, beforeSym, afterSym));
    }
  }
  for (const [name, beforeSym] of beforeMap.entries()) {
    if (!afterMap.has(name)) deltas.push(buildDeletedDelta(meta, beforeSym));
  }
  return deltas;
}

export function diffFileSnapshots(
  before: FileSnapshot | null,
  after: FileSnapshot | null,
): SymbolDelta[] {
  const anchor = after ?? before;
  if (anchor === null || before?.parse_error || after?.parse_error) return [];
  const meta: SnapshotMeta = {
    filePath: anchor.file_path,
    language: anchor.language,
    isTest: anchor.is_test_file,
  };
  return diffSymbolMaps(meta, indexSymbols(before), indexSymbols(after));
}
