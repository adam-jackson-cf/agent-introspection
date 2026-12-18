/**
 * TypeScript/JavaScript expression-arrow boundary and escape-hatch helpers.
 *
 * Used by `ast-metrics-ts-symbols.ts` and `ast-metrics-ts.ts`.
 */

const TS_TYPE_ESCAPE_COMMENT_G =
  /(?:@ts-ignore\b|@ts-expect-error\b|@ts-nocheck\b|eslint-disable\b|oxlint-disable\b)/gi;
const TS_ANY_CODE_G = /(?::\s*any\b|\bas\s+any\b|<\s*any\s*>|,\s*any\s*>)/g;
const TS_EMPTY_CATCH_G = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g;

const TS_EXPR_CONTINUE_END = [
  "=>",
  "?",
  ":",
  "&&",
  "||",
  "??",
  "+",
  "-",
  "*",
  "/",
  ",",
  "=",
  "(",
] as const;
const TS_EXPR_CONTINUE_START = [
  "?",
  ":",
  ".",
  "&&",
  "||",
  "??",
  "+",
  "-",
  "*",
  "/",
] as const;
const EXPR_OPEN = new Set(["(", "[", "{"]);
const EXPR_CLOSE = new Set([")", "]", "}"]);

function countAll(text: string, re: RegExp): number {
  return text.match(re)?.length ?? 0;
}

export function tsTypeEscapes(
  codeSlice: readonly string[],
  commentSlice: readonly string[],
): number {
  let hits = 0;
  for (const line of codeSlice) hits += countAll(line, TS_ANY_CODE_G);
  for (const line of commentSlice) {
    hits += countAll(line, TS_TYPE_ESCAPE_COMMENT_G);
  }
  return hits;
}

export function tsSwallowedCatches(codeSlice: readonly string[]): number {
  return countAll(codeSlice.join("\n"), TS_EMPTY_CATCH_G);
}

export function findArrowBodyStart(
  codeLines: readonly string[],
  startIdx: number,
): readonly [number, number] {
  let depth = 0;
  for (let idx = startIdx; idx < codeLines.length; idx += 1) {
    const line = codeLines[idx] ?? "";
    for (let col = 0; col < line.length; col += 1) {
      const ch = line[col];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      else if (depth === 0 && line.startsWith("=>", col)) return [idx, col + 2];
    }
  }
  return [startIdx, codeLines[startIdx]?.length ?? 0];
}

function nextNonEmptyLine(
  codeLines: readonly string[],
  afterIdx: number,
): string {
  for (let j = afterIdx + 1; j < codeLines.length; j += 1) {
    const trimmed = (codeLines[j] ?? "").trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function scanExprSlice(
  slice: string,
  depth: number,
): readonly [number, boolean] {
  let d = depth;
  for (const ch of slice) {
    if (EXPR_OPEN.has(ch)) d += 1;
    else if (EXPR_CLOSE.has(ch)) d -= 1;
    else if (ch === ";" && d <= 0) return [d, true];
  }
  return [d, false];
}

export function findExpressionEnd(
  codeLines: readonly string[],
  startIdx: number,
  startCol: number,
): number {
  let depth = 0;
  const last = codeLines.length - 1;
  for (let idx = startIdx; idx <= last; idx += 1) {
    const line = codeLines[idx] ?? "";
    const slice = idx === startIdx ? line.slice(startCol) : line;
    const [nextDepth, hitSemi] = scanExprSlice(slice, depth);
    depth = nextDepth;
    if (hitSemi) return idx;
    if (depth > 0) continue;
    const tail = slice.trim();
    if (!tail || TS_EXPR_CONTINUE_END.some((tok) => tail.endsWith(tok))) {
      continue;
    }
    const nxt = nextNonEmptyLine(codeLines, idx);
    if (!TS_EXPR_CONTINUE_START.some((tok) => nxt.startsWith(tok))) return idx;
  }
  return last;
}
