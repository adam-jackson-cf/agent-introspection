import { PLACEHOLDER_COL } from "./sql_extract";
import { findMatchingParen, type SqlToken } from "./sql_lexer";

export interface SchemaScope {
  readonly known: ReadonlyMap<string, string>;
  readonly other: ReadonlySet<string>;
  readonly scalars: ReadonlySet<string>;
  readonly source: string;
  readonly line: number;
}

export interface SelectContext {
  readonly scope: SchemaScope;
  readonly localKnown: ReadonlyMap<string, string>;
  readonly hasOtherSrc: boolean;
  readonly visibleAliases: ReadonlySet<string>;
  readonly catalog: ReadonlyMap<string, ReadonlySet<string>>;
}

export type SubqueryValidator = (
  tokens: readonly SqlToken[],
  scope: SchemaScope,
) => string[];

const SQL_NON_COLUMN_WORDS = new Set(
  (
    "ALL AND ANY APPLY ARRAY AS ASC BETWEEN BOOL BOOLEAN BOTH BY CASE CAST COLLATE CROSS CURRENT " +
    "DATE DATE32 DATETIME DATETIME64 DAY DAYS DECIMAL DEFAULT DESC DISTINCT ELSE END ESCAPE EXCEPT " +
    "EXISTS EXTRACT FALSE FETCH FILTER FINAL FIRST FLOAT32 FLOAT64 FOLLOWING FOR FORMAT FROM FULL " +
    "GLOBAL GROUP GROUPS HAVING HOUR HOURS ILIKE IN INNER INT INT8 INT16 INT32 INT64 INT128 INT256 " +
    "INTEGER INTERSECT INTERVAL IS JOIN JSONEACHROW LAST LEADING LEFT LIKE LIMIT LOCAL LOWCARDINALITY " +
    "MAP MICROSECOND MICROSECONDS MILLISECOND MILLISECONDS MINUTE MINUTES MONTH MONTHS NAN NANOSECOND " +
    "NANOSECONDS NEXT NOT NULL NULLABLE NULLS OFFSET ON ONLY OR ORDER OUTER OVER PARTITION PRECEDING " +
    "PREWHERE QUALIFY QUARTER QUARTERS RANGE REPLACE RIGHT ROW ROWS SAMPLE SECOND SECONDS SELECT SEMI " +
    "SETTINGS SOME STRING THEN TIES TO TRAILING TRUE TUPLE UINT8 UINT16 UINT32 UINT64 UINT128 UINT256 " +
    "UNBOUNDED UNION USING UTC UUID VALUES WEEK WEEKS WHEN WHERE WINDOW WITH YEAR YEARS"
  ).split(" "),
);

interface WalkEnv {
  readonly ctx: SelectContext;
  readonly lambdas: ReadonlySet<string>;
  readonly issues: string[];
  readonly validateSubquery: SubqueryValidator;
}

function checkQualifiedColumn(
  tbl: string,
  name: string,
  ctx: SelectContext,
  lambdas: ReadonlySet<string>,
): string | null {
  if (
    !name ||
    name === PLACEHOLDER_COL ||
    /^\d+$/.test(name) ||
    lambdas.has(tbl) ||
    ctx.scope.other.has(tbl)
  ) {
    return null;
  }
  const target = ctx.scope.known.get(tbl);
  if (target === undefined || ctx.catalog.get(target)?.has(name)) return null;
  return `${ctx.scope.source}:${ctx.scope.line}: unknown column ${tbl}.${name} on introspection.${target}`;
}

function checkUnqualifiedColumn(
  name: string,
  ctx: SelectContext,
  lambdas: ReadonlySet<string>,
): string | null {
  if (
    !name ||
    name === PLACEHOLDER_COL ||
    lambdas.has(name) ||
    ctx.visibleAliases.has(name) ||
    ctx.localKnown.size === 0 ||
    ctx.hasOtherSrc
  ) {
    return null;
  }
  for (const target of ctx.localKnown.values()) {
    if (ctx.catalog.get(target)?.has(name)) return null;
  }
  const tables = Array.from(new Set(ctx.localKnown.values()))
    .toSorted()
    .join(", ");
  return `${ctx.scope.source}:${ctx.scope.line}: unknown column ${name} on introspection.${tables}`;
}

function findLambdaBodyEnd(tokens: readonly SqlToken[], start: number): number {
  let depth = 0;
  for (let i = start; i < tokens.length; i += 1) {
    const val = tokens[i]!.value;
    if (val === "(" || val === "[") depth += 1;
    else if (val === ")" || val === "]") {
      if (depth === 0) return i;
      depth -= 1;
    } else if (val === "," && depth === 0) {
      return i;
    }
  }
  return tokens.length;
}

function skipTypeAnnotation(
  tokens: readonly SqlToken[],
  start: number,
): number {
  let idx = start;
  if (tokens[idx]?.kind !== "word") return idx;
  idx += 1;
  if (tokens[idx]?.value === "(") {
    idx = findMatchingParen(tokens, idx) + 1;
  }
  return idx;
}

function startsWithSubquery(tokens: readonly SqlToken[]): boolean {
  let idx = 0;
  while (tokens[idx]?.value === "(") idx += 1;
  const upper = tokens[idx]?.upper;
  return upper === "SELECT" || upper === "WITH";
}

function tryParenLambdaParams(
  tokens: readonly SqlToken[],
  openIdx: number,
  closeIdx: number,
): string[] | null {
  if (tokens[closeIdx + 1]?.kind !== "arrow") return null;
  const params: string[] = [];
  for (let j = openIdx + 1; j < closeIdx; j += 1) {
    const tok = tokens[j]!;
    if (tok.kind === "word") params.push(tok.value);
    else if (tok.value !== ",") return null;
  }
  return params;
}

function walkLambdaBody(
  tokens: readonly SqlToken[],
  bodyStart: number,
  params: readonly string[],
  env: WalkEnv,
): number {
  const bodyEnd = findLambdaBodyEnd(tokens, bodyStart);
  const nextEnv: WalkEnv = {
    ...env,
    lambdas: new Set([...env.lambdas, ...params]),
  };
  walkTokensInternal(tokens.slice(bodyStart, bodyEnd), nextEnv);
  return bodyEnd - 1;
}

function handleParenToken(
  tokens: readonly SqlToken[],
  idx: number,
  env: WalkEnv,
): number {
  const close = findMatchingParen(tokens, idx);
  const lambdaParams = tryParenLambdaParams(tokens, idx, close);
  if (lambdaParams !== null) {
    return walkLambdaBody(tokens, close + 2, lambdaParams, env);
  }
  const inner = tokens.slice(idx + 1, close);
  if (startsWithSubquery(inner)) {
    env.issues.push(...env.validateSubquery(inner, env.ctx.scope));
    return close;
  }
  walkTokensInternal(inner, env);
  return close;
}

function handleDottedWord(
  tokens: readonly SqlToken[],
  idx: number,
  env: WalkEnv,
): number {
  const tok = tokens[idx]!;
  const member = tokens[idx + 2];
  let issue: string | null = null;
  if (member?.kind === "word" && tokens[idx + 3]?.value !== "(") {
    issue = checkQualifiedColumn(tok.value, member.value, env.ctx, env.lambdas);
  } else if (member?.kind === "number" && !env.ctx.scope.known.has(tok.value)) {
    issue = checkUnqualifiedColumn(tok.value, env.ctx, env.lambdas);
  }
  if (issue !== null) env.issues.push(issue);
  return idx + 2;
}

function handleWordToken(
  tokens: readonly SqlToken[],
  idx: number,
  env: WalkEnv,
): number {
  const tok = tokens[idx]!;
  if (tok.upper === "AS") return skipTypeAnnotation(tokens, idx + 1) - 1;
  if (tokens[idx + 1]?.kind === "arrow") {
    return walkLambdaBody(tokens, idx + 2, [tok.value], env);
  }
  if (tokens[idx + 1]?.value === ".") return handleDottedWord(tokens, idx, env);
  if (tokens[idx + 1]?.value === "(" || SQL_NON_COLUMN_WORDS.has(tok.upper)) {
    return idx;
  }
  const issue = checkUnqualifiedColumn(tok.value, env.ctx, env.lambdas);
  if (issue !== null) env.issues.push(issue);
  return idx;
}

function walkTokensInternal(tokens: readonly SqlToken[], env: WalkEnv): void {
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (tok.value === "(") {
      i = handleParenToken(tokens, i, env);
    } else if (tok.value === "::") {
      i = skipTypeAnnotation(tokens, i + 1) - 1;
    } else if (tok.kind === "word") {
      i = handleWordToken(tokens, i, env);
    }
  }
}

export function walkExprTokens(
  tokens: readonly SqlToken[],
  ctx: SelectContext,
  lambdas: ReadonlySet<string>,
  issues: string[],
  validateSubquery: SubqueryValidator,
): void {
  walkTokensInternal(tokens, { ctx, lambdas, issues, validateSubquery });
}
