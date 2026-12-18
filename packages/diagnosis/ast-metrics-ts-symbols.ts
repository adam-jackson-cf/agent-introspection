/**
 * TypeScript and JavaScript symbol extraction helpers.
 *
 * Exact TypeScript port of lines 1386-1616 in
 * `src/agent_introspection/diagnosis/ast_metrics.py`.
 */

import {
  analyzeBraceBody,
  braceBodyStart,
  findBodyOpen,
  findSignatureBlockEnd,
  joinedSignature,
} from "./ast-metrics-brace-body";
import { findBlockEnd } from "./ast-metrics-brace-strip";
import {
  findArrowBodyStart,
  findExpressionEnd,
  tsSwallowedCatches,
  tsTypeEscapes,
} from "./ast-metrics-ts-expr";
import {
  countChar,
  countParams,
  countSlocPrefix,
  sourceFingerprint,
  type SymbolMetrics,
} from "./ast-metrics-types";

export { tsSwallowedCatches, tsTypeEscapes };

const TS_CLASS_RE =
  /^\s*(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)\b[^{]*\{/;
const TS_FUNC_RE =
  /^\s*(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)[^{;]*\{/;
const TS_ARROW_GENERICS = "(?:<(?:[^<>]|<[^<>]*>)*>\\s*)?";
const TS_ARROW_BLOCK_RE = new RegExp(
  `^\\s*(export\\s+)?(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:${TS_ARROW_GENERICS}\\(([^)]*)\\)|([A-Za-z_$][\\w$]*))\\s*(?::[^=]+)?=>\\s*\\{`,
);
const TS_ARROW_EXPR_RE = new RegExp(
  `^\\s*(export\\s+)?(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:${TS_ARROW_GENERICS}\\(([^)]*)\\)|([A-Za-z_$][\\w$]*))\\s*(?::[^=]+)?=>\\s*(?!\\{)\\S`,
);
const TS_METHOD_RE =
  /^\s*(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)[^{;]*\{/;

const TS_CONTROL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "new",
  "else",
  "do",
  "try",
]);

interface TsHeader {
  readonly qname: string;
  readonly kind: string;
  readonly startIdx: number;
  readonly endIdx: number;
  readonly paramCount: number;
  readonly isExported: boolean;
}

interface TsLines {
  readonly code: readonly string[];
  readonly comment: readonly string[];
  readonly raw: readonly string[];
}

function tsBuildSymbol(
  lines: TsLines,
  header: TsHeader,
  exprBody: readonly [number, number] | null = null,
): SymbolMetrics {
  const bodyStart =
    exprBody ?? braceBodyStart(lines.code, header.startIdx, true);
  const body = analyzeBraceBody(lines.code, bodyStart, header.endIdx, true);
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
    type_escapes: tsTypeEscapes(codeSlice, commentSlice),
    swallowed_catches: tsSwallowedCatches(codeSlice),
    is_exported: header.isExported,
    method_count: 0,
    body_hash: sourceFingerprint(
      lines.raw.slice(header.startIdx, header.endIdx + 1),
    ),
  };
}

function aggregateClassSymbol(
  lines: TsLines,
  className: string,
  span: readonly [number, number, boolean],
  methods: readonly SymbolMetrics[],
): SymbolMetrics {
  const [startIdx, endIdx, isExported] = span;
  const codeSlice = lines.code.slice(startIdx, endIdx + 1);
  const commentSlice = lines.comment.slice(startIdx, endIdx + 1);
  let cycSum = 0;
  let cogSum = 0;
  let maxNest = 0;
  let branchSum = 0;
  let returnSum = 0;
  for (const m of methods) {
    cycSum += m.cyclomatic_complexity - 1;
    cogSum += m.cognitive_complexity;
    if (m.max_nesting_depth > maxNest) maxNest = m.max_nesting_depth;
    branchSum += m.branch_count;
    returnSum += m.return_count;
  }
  return {
    qualified_name: className,
    kind: "class",
    start_line: startIdx + 1,
    end_line: endIdx + 1,
    sloc: countSlocPrefix(codeSlice, null),
    cyclomatic_complexity: Math.max(1, cycSum + 1),
    cognitive_complexity: cogSum,
    max_nesting_depth: maxNest,
    param_count: 0,
    branch_count: branchSum,
    return_count: returnSum,
    type_escapes: tsTypeEscapes(codeSlice, commentSlice),
    swallowed_catches: tsSwallowedCatches(codeSlice),
    is_exported: isExported,
    method_count: methods.length,
    body_hash: sourceFingerprint(lines.raw.slice(startIdx, endIdx + 1)),
  };
}

function matchClassMethod(
  lines: TsLines,
  className: string,
  idx: number,
): readonly [SymbolMetrics, number] | null {
  const [sig] = joinedSignature(lines.code, idx, true);
  const m = TS_METHOD_RE.exec(sig);
  const mName = m?.[1];
  if (!m || !mName || TS_CONTROL_KEYWORDS.has(mName)) return null;
  const mEnd = findSignatureBlockEnd(lines.code, idx, true);
  const sym = tsBuildSymbol(lines, {
    qname: `${className}.${mName}`,
    kind: "method",
    startIdx: idx,
    endIdx: mEnd,
    paramCount: countParams(m[2] ?? ""),
    isExported: !mName.startsWith("_"),
  });
  return [sym, mEnd];
}

function tsExtractClass(
  lines: TsLines,
  startIdx: number,
  match: RegExpExecArray,
): readonly [SymbolMetrics, SymbolMetrics[], number] {
  const className = match[2] ?? "";
  const opener = findBodyOpen(lines.code, startIdx, true);
  const endIdx =
    opener !== null
      ? findBlockEnd(lines.code, opener[0], opener[1])
      : findBlockEnd(lines.code, startIdx);
  const methods: SymbolMetrics[] = [];
  let depth = 1;
  let idx = (opener !== null ? opener[0] : startIdx) + 1;
  while (idx < endIdx) {
    if (depth === 1) {
      const hit = matchClassMethod(lines, className, idx);
      if (hit !== null) {
        methods.push(hit[0]);
        idx = hit[1] + 1;
        continue;
      }
    }
    const line = lines.code[idx] ?? "";
    depth += countChar(line, "{") - countChar(line, "}");
    idx += 1;
  }
  const clsSym = aggregateClassSymbol(
    lines,
    className,
    [startIdx, endIdx, Boolean(match[1])],
    methods,
  );
  return [clsSym, methods, endIdx];
}

function matchArrowMatch(
  m: RegExpExecArray,
  bodyStart: readonly [number, number] | null,
): readonly [string, number, boolean, readonly [number, number] | null] {
  const params = m[3] ?? m[4] ?? "";
  return [m[2] ?? "", countParams(params), Boolean(m[1]), bodyStart];
}

function tsMatchTopFunc(
  codeLines: readonly string[],
  idx: number,
): readonly [string, number, boolean, readonly [number, number] | null] | null {
  let [sig, sigEnd] = joinedSignature(codeLines, idx, true);
  if (sig.trimEnd().endsWith("=>") && sigEnd + 1 < codeLines.length) {
    sigEnd += 1;
    sig = `${sig} ${codeLines[sigEnd] ?? ""}`;
  }
  const fnMatch = TS_FUNC_RE.exec(sig);
  if (fnMatch) {
    return [
      fnMatch[2] ?? "",
      countParams(fnMatch[3] ?? ""),
      Boolean(fnMatch[1]),
      null,
    ];
  }
  const arrMatch = TS_ARROW_BLOCK_RE.exec(sig);
  if (arrMatch) return matchArrowMatch(arrMatch, null);
  const exprMatch = TS_ARROW_EXPR_RE.exec(sig);
  return exprMatch
    ? matchArrowMatch(exprMatch, findArrowBodyStart(codeLines, idx))
    : null;
}

export function tsExtractSymbols(
  codeLines: readonly string[],
  commentLines: readonly string[],
  rawLines: readonly string[],
): SymbolMetrics[] {
  const lines: TsLines = {
    code: codeLines,
    comment: commentLines,
    raw: rawLines,
  };
  const symbols: SymbolMetrics[] = [];
  let depth = 0;
  let idx = 0;
  while (idx < codeLines.length) {
    const line = codeLines[idx] ?? "";
    if (depth === 0) {
      const [sig] = joinedSignature(codeLines, idx, true);
      const clsMatch = TS_CLASS_RE.exec(sig);
      if (clsMatch) {
        const [clsSym, methods, endIdx] = tsExtractClass(lines, idx, clsMatch);
        symbols.push(clsSym, ...methods);
        idx = endIdx + 1;
        continue;
      }
      const fnInfo = tsMatchTopFunc(codeLines, idx);
      if (fnInfo !== null) {
        const [name, params, isExported, exprBody] = fnInfo;
        const endIdx =
          exprBody === null
            ? findSignatureBlockEnd(codeLines, idx, true)
            : findExpressionEnd(codeLines, exprBody[0], exprBody[1]);
        symbols.push(
          tsBuildSymbol(
            lines,
            {
              qname: name,
              kind: "function",
              startIdx: idx,
              endIdx,
              paramCount: params,
              isExported,
            },
            exprBody,
          ),
        );
        idx = endIdx + 1;
        continue;
      }
    }
    depth = Math.max(0, depth + countChar(line, "{") - countChar(line, "}"));
    idx += 1;
  }
  return symbols;
}
