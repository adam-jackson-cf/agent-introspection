import { splitTopLevelByComma, type SqlToken } from "./sql_lexer";
import { findTopLevelKeyword, findTopLevelSetOp } from "./sql_select_parse";

export const POST_CLAUSE_KEYWORDS = new Set(["GROUP", "HAVING", "ORDER"]);
const SKIP_TAIL_KEYWORDS = new Set(["SETTINGS", "FORMAT"]);
export const CLAUSE_SPLIT_KEYWORDS = new Set([
  "WHERE",
  "PREWHERE",
  "GROUP",
  "HAVING",
  "ORDER",
  "LIMIT",
  "QUALIFY",
  "WINDOW",
  "SETTINGS",
  "FORMAT",
]);

export function findLastTopLevelAs(tokens: readonly SqlToken[]): number {
  let depth = 0;
  let lastAs = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.value === "(" || tok.value === "[") depth += 1;
    else if (tok.value === ")" || tok.value === "]") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && tok.upper === "AS") {
      lastAs = i;
    }
  }
  return lastAs;
}

function isDynamicOneExpr(expr: readonly SqlToken[]): boolean {
  return (
    expr.length === 1 && expr[0]?.kind === "number" && expr[0].value === "1"
  );
}

function explicitAsName(expr: readonly SqlToken[]): string | null {
  const lastAs = findLastTopLevelAs(expr);
  const next = lastAs >= 0 ? expr[lastAs + 1] : undefined;
  return next?.kind === "word" ? next.value : null;
}

export function extractExplicitSelectAliases(selectList: readonly SqlToken[]): {
  aliases: Set<string>;
  hasDynamicProjection: boolean;
} {
  const aliases = new Set<string>();
  let hasDynamicProjection = false;
  const start = selectList[0]?.upper === "DISTINCT" ? 1 : 0;
  for (const expr of splitTopLevelByComma(selectList.slice(start))) {
    if (isDynamicOneExpr(expr)) {
      hasDynamicProjection = true;
      continue;
    }
    const name = explicitAsName(expr);
    if (name !== null) {
      aliases.add(name);
      if (name === "__placeholder_expr__") hasDynamicProjection = true;
    }
  }
  return { aliases, hasDynamicProjection };
}

function skipOptionalBy(
  tokens: readonly SqlToken[],
  keyword: string,
  pos: number,
): number {
  const wantsBy = keyword === "GROUP" || keyword === "ORDER";
  return wantsBy && tokens[pos]?.upper === "BY" ? pos + 1 : pos;
}

export function splitTailClauses(
  tokens: readonly SqlToken[],
  start: number,
): { keyword: string; slice: readonly SqlToken[] }[] {
  const clauses: { keyword: string; slice: readonly SqlToken[] }[] = [];
  let idx = start;
  while (idx < tokens.length) {
    const kw = tokens[idx]?.upper ?? "";
    if (!CLAUSE_SPLIT_KEYWORDS.has(kw)) {
      idx += 1;
      continue;
    }
    const bodyStart = skipOptionalBy(tokens, kw, idx + 1);
    const nextIdx = findTopLevelKeyword(
      tokens,
      CLAUSE_SPLIT_KEYWORDS,
      bodyStart,
    );
    const end = nextIdx >= 0 ? nextIdx : tokens.length;
    if (!SKIP_TAIL_KEYWORDS.has(kw)) {
      clauses.push({ keyword: kw, slice: tokens.slice(bodyStart, end) });
    }
    idx = end;
  }
  return clauses;
}

export function splitSetBranches(tokens: readonly SqlToken[]): SqlToken[][] {
  const branches: SqlToken[][] = [];
  let start = 0;
  while (start < tokens.length) {
    const opIdx = findTopLevelSetOp(tokens, start);
    if (opIdx < 0) {
      branches.push(tokens.slice(start));
      break;
    }
    branches.push(tokens.slice(start, opIdx));
    let next = opIdx + 1;
    if (tokens[next]?.upper === "ALL" || tokens[next]?.upper === "DISTINCT") {
      next += 1;
    }
    start = next;
  }
  return branches;
}
