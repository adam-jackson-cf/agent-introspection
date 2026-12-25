import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { buildCatalog } from "./sql_catalog";
import { extractTsSql, normalizeSqlFragments } from "./sql_extract";
import {
  findMatchingParen,
  splitTokenStatements,
  splitTopLevelByComma,
  tokenizeSql,
  type SqlToken,
} from "./sql_lexer";
import {
  CLAUSE_SPLIT_KEYWORDS,
  extractExplicitSelectAliases,
  findLastTopLevelAs,
  POST_CLAUSE_KEYWORDS,
  splitSetBranches,
  splitTailClauses,
} from "./sql_schema_clauses";
import {
  walkExprTokens,
  type SchemaScope,
  type SelectContext,
} from "./sql_schema_expr";
import {
  extractSelectSources,
  findTopLevelKeyword,
  unwrapParens,
  type ParsedSource,
} from "./sql_select_parse";

export { buildCatalog };

export const DASHBOARD_SQL_FILES = [
  "dashboard/server/views.ts",
  "dashboard/server/pipeline.ts",
] as const;
export const DASHBOARD_VIEWS_DIR = "dashboard/server/views";
export const DASHBOARD_PIPELINE_DIR = "dashboard/server/pipeline";
export const DIAGNOSIS_DIR = "packages/diagnosis";
export const FACTS_DIR = "packages/facts";

const TEST_FILE_RE =
  /(?:\.test|-test-(?:fixtures|fakes|helpers|sql-oracle))\.ts$/;

type Catalog = ReadonlyMap<string, ReadonlySet<string>>;

function isTableCteItem(item: readonly SqlToken[]): boolean {
  return (
    item[0]?.kind === "word" &&
    item[1]?.upper === "AS" &&
    item[2]?.value === "("
  );
}

function validateWithClause(
  withTokens: readonly SqlToken[],
  catalog: Catalog,
  outer: SchemaScope,
): { scalars: Set<string>; issues: string[] } {
  const scalars = new Set(outer.scalars);
  const issues: string[] = [];
  for (const item of splitTopLevelByComma(withTokens)) {
    if (isTableCteItem(item)) {
      const close = findMatchingParen(item, 2);
      const cteScope: SchemaScope = {
        known: new Map(),
        other: new Set(),
        scalars: new Set(scalars),
        source: outer.source,
        line: outer.line,
      };
      issues.push(
        ...validateQueryTokens(item.slice(3, close), catalog, cteScope),
      );
      continue;
    }
    const lastAs = findLastTopLevelAs(item);
    const alias = lastAs >= 0 ? item[lastAs + 1] : undefined;
    if (alias?.kind === "word") scalars.add(alias.value);
  }
  return { scalars, issues };
}

function bindSources(
  sources: readonly ParsedSource[],
  catalog: Catalog,
  outer: SchemaScope,
  scalars: ReadonlySet<string>,
): {
  known: Map<string, string>;
  other: Set<string>;
  localKnown: Map<string, string>;
  hasOther: boolean;
  issues: string[];
} {
  const known = new Map(outer.known);
  const other = new Set(outer.other);
  const localKnown = new Map<string, string>();
  let hasOther = false;
  const issues: string[] = [];

  for (const src of sources) {
    if (
      src.kind === "table" &&
      src.db === "introspection" &&
      catalog.has(src.name)
    ) {
      const alias = src.alias || src.name;
      localKnown.set(alias, src.name);
      known.set(alias, src.name);
      other.delete(alias);
      continue;
    }
    hasOther = true;
    if (src.alias) {
      other.add(src.alias);
      known.delete(src.alias);
    }
    if (src.kind === "subquery" && src.subqueryTokens) {
      const subScope: SchemaScope = {
        known,
        other,
        scalars,
        source: outer.source,
        line: outer.line,
      };
      issues.push(
        ...validateQueryTokens(src.subqueryTokens, catalog, subScope),
      );
    }
  }
  return { known, other, localKnown, hasOther, issues };
}

function validateSelectBranch(
  selectTokens: readonly SqlToken[],
  catalog: Catalog,
  outer: SchemaScope,
  scalars: ReadonlySet<string>,
): string[] {
  const scan = extractSelectSources(selectTokens);
  const bound = bindSources(scan.sources, catalog, outer, scalars);
  const issues = [...bound.issues];

  const listEnd =
    scan.fromIndex >= 0
      ? scan.fromIndex
      : findTopLevelKeyword(selectTokens, CLAUSE_SPLIT_KEYWORDS, 1);
  const selectList = selectTokens.slice(
    1,
    listEnd >= 0 ? listEnd : selectTokens.length,
  );
  const { aliases, hasDynamicProjection } =
    extractExplicitSelectAliases(selectList);
  const visibleAliases = new Set([
    ...aliases,
    ...scalars,
    ...scan.arrayJoinAliases,
  ]);
  const innerScope: SchemaScope = {
    known: bound.known,
    other: bound.other,
    scalars,
    source: outer.source,
    line: outer.line,
  };
  const ctx: SelectContext = {
    scope: innerScope,
    localKnown: bound.localKnown,
    hasOtherSrc: bound.hasOther,
    visibleAliases,
    catalog,
  };
  const postCtx: SelectContext = hasDynamicProjection
    ? { ...ctx, hasOtherSrc: true }
    : ctx;
  const subValidator = (toks: readonly SqlToken[], scope: SchemaScope) =>
    validateQueryTokens(toks, catalog, scope);

  walkExprTokens(selectList, ctx, new Set(), issues, subValidator);
  for (const [onStart, onEnd] of scan.onRanges) {
    walkExprTokens(
      selectTokens.slice(onStart, onEnd),
      ctx,
      new Set(),
      issues,
      subValidator,
    );
  }
  const tailStart =
    scan.fromIndex >= 0
      ? scan.clauseEndIndex
      : listEnd >= 0
        ? listEnd
        : selectTokens.length;
  for (const clause of splitTailClauses(selectTokens, tailStart)) {
    const clauseCtx = POST_CLAUSE_KEYWORDS.has(clause.keyword) ? postCtx : ctx;
    walkExprTokens(clause.slice, clauseCtx, new Set(), issues, subValidator);
  }
  return issues;
}

function validateQueryTokens(
  rawTokens: readonly SqlToken[],
  catalog: Catalog,
  outer: SchemaScope,
): string[] {
  const tokens = unwrapParens(rawTokens);
  if (tokens.length === 0) return [];
  let scalars = new Set(outer.scalars);
  const issues: string[] = [];
  let bodyStart = 0;

  if (tokens[0]?.upper === "WITH") {
    const selectIdx = findTopLevelKeyword(tokens, new Set(["SELECT"]), 1);
    if (selectIdx < 0) {
      return validateWithClause(tokens.slice(1), catalog, outer).issues;
    }
    const res = validateWithClause(tokens.slice(1, selectIdx), catalog, outer);
    scalars = res.scalars;
    issues.push(...res.issues);
    bodyStart = selectIdx;
  }

  for (const branch of splitSetBranches(tokens.slice(bodyStart))) {
    const unwrapped = unwrapParens(branch);
    if (unwrapped[0]?.upper === "SELECT") {
      issues.push(...validateSelectBranch(unwrapped, catalog, outer, scalars));
    } else if (unwrapped[0]?.upper === "WITH") {
      issues.push(...validateQueryTokens(unwrapped, catalog, outer));
    }
  }
  return issues;
}

export function checkSqlText(
  sql: string,
  catalog?: Catalog,
  options: { readonly source?: string; readonly line?: number } = {},
): string[] {
  const schemaCatalog = catalog ?? buildCatalog();
  const normalized = normalizeSqlFragments(sql);
  const tokens = tokenizeSql(normalized);
  const scope: SchemaScope = {
    known: new Map(),
    other: new Set(),
    scalars: new Set(),
    source: options.source ?? "<sql>",
    line: options.line ?? 1,
  };
  return splitTokenStatements(tokens).flatMap((stmt) =>
    validateQueryTokens(stmt, schemaCatalog, scope),
  );
}

function checkFile(filePath: string, catalog: Catalog): string[] {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) return [];
  const ext = extname(filePath);
  if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") {
    return extractTsSql(filePath).flatMap(([line, sql]) =>
      checkSqlText(sql, catalog, { source: filePath, line }),
    );
  }
  if (ext === ".sql") {
    return checkSqlText(readFileSync(filePath, "utf8"), catalog, {
      source: filePath,
      line: 1,
    });
  }
  return [];
}

function listDirFiles(
  dirPath: string,
  predicate: (name: string) => boolean,
): string[] {
  if (!existsSync(dirPath) || !statSync(dirPath).isDirectory()) return [];
  return readdirSync(dirPath)
    .filter(predicate)
    .toSorted()
    .map((name) => join(dirPath, name));
}

const isSourceTs = (name: string): boolean =>
  name.endsWith(".ts") && !TEST_FILE_RE.test(name);

export function defaultPaths(): string[] {
  return [
    ...DASHBOARD_SQL_FILES,
    ...listDirFiles(DASHBOARD_VIEWS_DIR, isSourceTs),
    ...listDirFiles(DASHBOARD_PIPELINE_DIR, isSourceTs),
    ...listDirFiles(DIAGNOSIS_DIR, isSourceTs),
    ...listDirFiles(FACTS_DIR, isSourceTs),
  ];
}

export function checkPaths(
  paths: readonly string[],
  catalog?: Catalog,
): string[] {
  const schemaCatalog = catalog ?? buildCatalog();
  return paths.flatMap((filePath) => checkFile(filePath, schemaCatalog));
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const paths = argv.length > 0 ? [...argv] : defaultPaths();
  const violations = checkPaths(paths);
  if (violations.length > 0) {
    console.error(violations.join("\n"));
    return 1;
  }
  console.log(`checks.sql_schema: ${paths.length} files, 0 violations`);
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
