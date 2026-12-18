import { findMatchingParen, type SqlToken } from "./sql_lexer";

export const CLAUSE_END_KEYWORDS = new Set(
  "WHERE PREWHERE GROUP HAVING ORDER LIMIT UNION INTERSECT SETTINGS FORMAT QUALIFY WINDOW".split(
    " ",
  ),
);

export const JOIN_MODIFIERS = new Set(
  "GLOBAL LOCAL ANY ALL ASOF INNER LEFT RIGHT FULL CROSS SEMI ANTI OUTER PASTE JOIN".split(
    " ",
  ),
);

export const NON_ALIAS_KEYWORDS = new Set([
  ...CLAUSE_END_KEYWORDS,
  ...JOIN_MODIFIERS,
  ..."ON USING ARRAY FINAL SAMPLE AS SELECT FROM WITH CASE WHEN THEN ELSE END AND OR NOT IN IS NULL TRUE FALSE DISTINCT BY ASC DESC OVER".split(
    " ",
  ),
]);

export interface ParsedSource {
  readonly kind: "table" | "subquery";
  readonly db: string;
  readonly name: string;
  readonly alias: string;
  readonly subqueryTokens?: readonly SqlToken[];
}

export interface SelectSourceScan {
  readonly sources: ParsedSource[];
  readonly fromIndex: number;
  readonly onRanges: readonly (readonly [number, number])[];
  readonly arrayJoinAliases: readonly string[];
  readonly clauseEndIndex: number;
}

export function isSetOperatorAt(
  tokens: readonly SqlToken[],
  idx: number,
): boolean {
  const tok = tokens[idx];
  if (!tok || tok.kind !== "word") return false;
  if (tok.upper === "UNION" || tok.upper === "INTERSECT") return true;
  if (tok.upper === "EXCEPT") {
    return tokens[idx - 1]?.value !== "*" && tokens[idx + 1]?.value !== "(";
  }
  return false;
}

export function findTopLevelSetOp(
  tokens: readonly SqlToken[],
  start = 0,
): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.value === "(") depth += 1;
    else if (tok.value === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && isSetOperatorAt(tokens, i)) return i;
  }
  return -1;
}

export function readTableRef(
  tokens: readonly SqlToken[],
  start: number,
): { db: string; name: string; next: number } | null {
  const first = tokens[start];
  if (!first || first.kind !== "word") return null;
  if (tokens[start + 1]?.value === "." && tokens[start + 2]?.kind === "word") {
    return { db: first.value, name: tokens[start + 2]!.value, next: start + 3 };
  }
  return { db: "", name: first.value, next: start + 1 };
}

export function skipOptionalTokens(
  tokens: readonly SqlToken[],
  start: number,
  seq: readonly string[],
): number {
  let idx = start;
  for (const kw of seq) {
    if (tokens[idx]?.upper !== kw) return start;
    idx += 1;
  }
  return idx;
}

export function unwrapParens(tokens: readonly SqlToken[]): readonly SqlToken[] {
  let cur = tokens;
  while (
    cur.length >= 2 &&
    cur[0]?.value === "(" &&
    findMatchingParen(cur, 0) === cur.length - 1
  ) {
    cur = cur.slice(1, -1);
  }
  return cur;
}

export function findTopLevelKeyword(
  tokens: readonly SqlToken[],
  keywords: ReadonlySet<string>,
  start = 0,
): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.value === "(") depth += 1;
    else if (tok.value === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && tok.kind === "word" && keywords.has(tok.upper)) {
      return i;
    }
  }
  return -1;
}

function skipOptionalFinal(tokens: readonly SqlToken[], idx: number): number {
  return tokens[idx]?.upper === "FINAL" ? idx + 1 : idx;
}

export function readOptionalAlias(
  tokens: readonly SqlToken[],
  start: number,
): { alias: string; next: number } {
  const idx = skipOptionalFinal(tokens, start);
  const cur = tokens[idx];
  if (cur?.upper === "AS" && tokens[idx + 1]?.kind === "word") {
    return {
      alias: tokens[idx + 1]!.value,
      next: skipOptionalFinal(tokens, idx + 2),
    };
  }
  if (cur?.kind === "word" && !NON_ALIAS_KEYWORDS.has(cur.upper)) {
    return { alias: cur.value, next: skipOptionalFinal(tokens, idx + 1) };
  }
  return { alias: "", next: idx };
}

function readOneSource(
  tokens: readonly SqlToken[],
  start: number,
): { source: ParsedSource; next: number } | null {
  if (tokens[start]?.value === "(") {
    const close = findMatchingParen(tokens, start);
    const { alias, next } = readOptionalAlias(tokens, close + 1);
    return {
      source: {
        kind: "subquery",
        db: "",
        name: "",
        alias,
        subqueryTokens: tokens.slice(start + 1, close),
      },
      next,
    };
  }
  const ref = readTableRef(tokens, start);
  if (!ref) return null;
  if (tokens[ref.next]?.value === "(") {
    const close = findMatchingParen(tokens, ref.next);
    const { alias, next } = readOptionalAlias(tokens, close + 1);
    return { source: { kind: "table", db: "", name: "", alias }, next };
  }
  const { alias, next } = readOptionalAlias(tokens, ref.next);
  return {
    source: {
      kind: "table",
      db: ref.db,
      name: ref.name,
      alias: alias || ref.name,
    },
    next,
  };
}

function scanJoinPredicateEnd(
  tokens: readonly SqlToken[],
  start: number,
): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.value === "(") depth += 1;
    else if (tok.value === ")") depth = Math.max(0, depth - 1);
    else if (
      depth === 0 &&
      (CLAUSE_END_KEYWORDS.has(tok.upper) ||
        JOIN_MODIFIERS.has(tok.upper) ||
        tok.upper === "ARRAY")
    ) {
      return i;
    }
  }
  return tokens.length;
}

function collectArrayJoinAliases(
  tokens: readonly SqlToken[],
  start: number,
  end: number,
  out: string[],
): void {
  let depth = 0;
  for (let i = start; i < end; i += 1) {
    const tok = tokens[i]!;
    if (tok.value === "(") depth += 1;
    else if (tok.value === ")") depth = Math.max(0, depth - 1);
    else if (
      depth === 0 &&
      tok.upper === "AS" &&
      tokens[i + 1]?.kind === "word"
    ) {
      out.push(tokens[i + 1]!.value);
    }
  }
}

interface JoinScanState {
  readonly sources: ParsedSource[];
  readonly onRanges: [number, number][];
  readonly arrayJoinAliases: string[];
}

function advanceJoinClause(
  selectTokens: readonly SqlToken[],
  idx: number,
  state: JoinScanState,
): number | null {
  const tok = selectTokens[idx]!;
  if (CLAUSE_END_KEYWORDS.has(tok.upper)) return null;
  if (tok.upper === "ARRAY" && selectTokens[idx + 1]?.upper === "JOIN") {
    const end = scanJoinPredicateEnd(selectTokens, idx + 2);
    state.onRanges.push([idx + 2, end]);
    collectArrayJoinAliases(selectTokens, idx + 2, end, state.arrayJoinAliases);
    return end;
  }
  if (tok.upper === "JOIN") {
    const joined = readOneSource(selectTokens, idx + 1);
    if (joined) {
      state.sources.push(joined.source);
      return joined.next;
    }
  }
  if (tok.upper === "ON") {
    const end = scanJoinPredicateEnd(selectTokens, idx + 1);
    state.onRanges.push([idx + 1, end]);
    return end;
  }
  return idx + 1;
}

export function extractSelectSources(
  selectTokens: readonly SqlToken[],
): SelectSourceScan {
  const fromIndex = findTopLevelKeyword(selectTokens, new Set(["FROM"]), 1);
  if (fromIndex < 0) {
    return {
      sources: [],
      fromIndex: -1,
      onRanges: [],
      arrayJoinAliases: [],
      clauseEndIndex: selectTokens.length,
    };
  }
  const state: JoinScanState = {
    sources: [],
    onRanges: [],
    arrayJoinAliases: [],
  };
  let idx = fromIndex + 1;
  const first = readOneSource(selectTokens, idx);
  if (first) {
    state.sources.push(first.source);
    idx = first.next;
  }
  let depth = 0;
  while (idx < selectTokens.length) {
    const tok = selectTokens[idx]!;
    if (tok.value === "(") {
      depth += 1;
      idx += 1;
    } else if (tok.value === ")") {
      depth = Math.max(0, depth - 1);
      idx += 1;
    } else if (depth > 0) {
      idx += 1;
    } else {
      const next = advanceJoinClause(selectTokens, idx, state);
      if (next === null) break;
      idx = next;
    }
  }
  return { ...state, fromIndex, clauseEndIndex: idx };
}
