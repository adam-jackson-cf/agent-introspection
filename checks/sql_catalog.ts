import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderViewSql, SNAPSHOTS, VIEW_FILES } from "../packages/facts/schema";
import { cleanClickhouse } from "./sql_extract";
import {
  findMatchingParen,
  splitTokenStatements,
  splitTopLevelByComma,
  tokenizeSql,
  type SqlToken,
} from "./sql_lexer";
import {
  CLAUSE_END_KEYWORDS,
  extractSelectSources,
  findTopLevelKeyword,
  findTopLevelSetOp,
  NON_ALIAS_KEYWORDS,
  readTableRef,
  skipOptionalTokens,
  unwrapParens,
  type ParsedSource,
} from "./sql_select_parse";

export const FACTS_SQL_DIR = "packages/facts/sql";
export const DDL_FILES = [
  "001_tables.sql",
  "002_registry.sql",
  "006_rollups.sql",
  "007_pipeline_rollups.sql",
] as const;

const DDL_NON_COL_KEYWORDS = new Set(
  "INDEX CONSTRAINT PRIMARY PROJECTION TTL SETTINGS ENGINE ORDER PARTITION".split(
    " ",
  ),
);

function isIntrospectionDb(db: string): boolean {
  return db === "" || db === "introspection";
}

function addColumnDefs(
  cols: Set<string>,
  bodyTokens: readonly SqlToken[],
): void {
  for (const part of splitTopLevelByComma(bodyTokens)) {
    const first = part[0];
    if (first?.kind === "word" && !DDL_NON_COL_KEYWORDS.has(first.upper)) {
      cols.add(first.value);
    }
  }
}

function ingestCreateTable(
  stmt: readonly SqlToken[],
  catalog: Map<string, Set<string>>,
): void {
  let idx = skipOptionalTokens(stmt, 1, ["OR", "REPLACE"]);
  if (stmt[idx]?.upper !== "TABLE") return;
  idx = skipOptionalTokens(stmt, idx + 1, ["IF", "NOT", "EXISTS"]);
  const ref = readTableRef(stmt, idx);
  if (!ref || !isIntrospectionDb(ref.db) || stmt[ref.next]?.value !== "(") {
    return;
  }
  const close = findMatchingParen(stmt, ref.next);
  const cols = catalog.get(ref.name) ?? new Set<string>();
  addColumnDefs(cols, stmt.slice(ref.next + 1, close));
  catalog.set(ref.name, cols);
}

function addAlteredColumns(
  cols: Set<string>,
  stmt: readonly SqlToken[],
  start: number,
): void {
  for (let i = start; i < stmt.length; i += 1) {
    if (stmt[i]?.upper !== "ADD" || stmt[i + 1]?.upper !== "COLUMN") continue;
    const colIdx = skipOptionalTokens(stmt, i + 2, ["IF", "NOT", "EXISTS"]);
    const colTok = stmt[colIdx];
    if (colTok?.kind === "word") cols.add(colTok.value);
  }
}

function ingestAlterTable(
  stmt: readonly SqlToken[],
  catalog: Map<string, Set<string>>,
): void {
  if (stmt[1]?.upper !== "TABLE") return;
  const idx = skipOptionalTokens(stmt, 2, ["IF", "EXISTS"]);
  const ref = readTableRef(stmt, idx);
  if (!ref || !isIntrospectionDb(ref.db)) return;
  const cols = catalog.get(ref.name) ?? new Set<string>();
  addAlteredColumns(cols, stmt, ref.next);
  catalog.set(ref.name, cols);
}

export function ingestDdl(
  sqlText: string,
  catalog: Map<string, Set<string>>,
): void {
  const tokens = tokenizeSql(cleanClickhouse(sqlText));
  for (const stmt of splitTokenStatements(tokens)) {
    const head = stmt[0]?.upper;
    if (head === "CREATE") ingestCreateTable(stmt, catalog);
    else if (head === "ALTER") ingestAlterTable(stmt, catalog);
  }
}

function lastTopLevelAsIndex(expr: readonly SqlToken[]): number {
  let depth = 0;
  let lastAsIdx = -1;
  for (let i = 0; i < expr.length; i += 1) {
    const val = expr[i]!.value;
    if (val === "(" || val === "[") depth += 1;
    else if (val === ")" || val === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && expr[i]!.upper === "AS") lastAsIdx = i;
  }
  return lastAsIdx;
}

export function projectExprAlias(expr: readonly SqlToken[]): string | null {
  const lastAsIdx = lastTopLevelAsIndex(expr);
  const asTok = lastAsIdx >= 0 ? expr[lastAsIdx + 1] : undefined;
  if (asTok?.kind === "word") return asTok.value;
  const last = expr[expr.length - 1];
  if (last?.kind === "word" && !NON_ALIAS_KEYWORDS.has(last.upper)) {
    return last.value;
  }
  return null;
}

function readExceptColumns(
  expr: readonly SqlToken[],
  exceptIdx: number,
): Set<string> {
  const excluded = new Set<string>();
  if (
    expr[exceptIdx]?.upper !== "EXCEPT" ||
    expr[exceptIdx + 1]?.value !== "("
  ) {
    return excluded;
  }
  const close = findMatchingParen(expr, exceptIdx + 1);
  for (const tok of expr.slice(exceptIdx + 2, close)) {
    if (tok.kind === "word") excluded.add(tok.value);
  }
  return excluded;
}

function addFilteredCols(
  out: Set<string>,
  cols: ReadonlySet<string> | undefined,
  excluded: ReadonlySet<string>,
): void {
  if (!cols) return;
  for (const col of cols) {
    if (!excluded.has(col)) out.add(col);
  }
}

function isQualifiedStar(expr: readonly SqlToken[]): boolean {
  return (
    expr[0]?.kind === "word" && expr[1]?.value === "." && expr[2]?.value === "*"
  );
}

function projectSelectColumns(
  selectList: readonly SqlToken[],
  sources: ReadonlyMap<string, ReadonlySet<string>>,
  allSrc: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  const start = selectList[0]?.upper === "DISTINCT" ? 1 : 0;
  for (const expr of splitTopLevelByComma(selectList.slice(start))) {
    if (expr[0]?.value === "*") {
      addFilteredCols(out, allSrc, readExceptColumns(expr, 1));
    } else if (isQualifiedStar(expr)) {
      addFilteredCols(
        out,
        sources.get(expr[0]!.value),
        readExceptColumns(expr, 3),
      );
    } else {
      const alias = projectExprAlias(expr);
      if (alias) out.add(alias);
    }
  }
  return out;
}

function collectViewCtes(
  withTokens: readonly SqlToken[],
  catalog: ReadonlyMap<string, ReadonlySet<string>>,
  outerCtes: ReadonlyMap<string, ReadonlySet<string>>,
): Map<string, ReadonlySet<string>> {
  const ctes = new Map<string, ReadonlySet<string>>(outerCtes);
  for (const item of splitTopLevelByComma(withTokens)) {
    if (
      item[0]?.kind === "word" &&
      item[1]?.upper === "AS" &&
      item[2]?.value === "("
    ) {
      const close = findMatchingParen(item, 2);
      ctes.set(
        item[0].value,
        queryOutputColumns(item.slice(3, close), catalog, ctes),
      );
    }
  }
  return ctes;
}

function resolveSourceColumns(
  src: ParsedSource,
  catalog: ReadonlyMap<string, ReadonlySet<string>>,
  ctes: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> {
  if (src.kind === "subquery" && src.subqueryTokens) {
    return queryOutputColumns(src.subqueryTokens, catalog, ctes);
  }
  if (src.kind === "table") {
    if (!src.db && ctes.has(src.name)) return ctes.get(src.name)!;
    if (isIntrospectionDb(src.db) && catalog.has(src.name)) {
      return catalog.get(src.name)!;
    }
  }
  return new Set();
}

function collectQuerySources(
  sources: readonly ParsedSource[],
  catalog: ReadonlyMap<string, ReadonlySet<string>>,
  ctes: ReadonlyMap<string, ReadonlySet<string>>,
): { sourceCols: Map<string, ReadonlySet<string>>; allSrc: Set<string> } {
  const sourceCols = new Map<string, ReadonlySet<string>>();
  const allSrc = new Set<string>();
  for (const src of sources) {
    const cols = resolveSourceColumns(src, catalog, ctes);
    for (const c of cols) allSrc.add(c);
    if (src.alias) sourceCols.set(src.alias, cols);
  }
  return { sourceCols, allSrc };
}

export function queryOutputColumns(
  rawTokens: readonly SqlToken[],
  catalog: ReadonlyMap<string, ReadonlySet<string>>,
  outerCtes: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const tokens = unwrapParens(rawTokens);
  let ctes = new Map<string, ReadonlySet<string>>(outerCtes);
  let selectIdx = 0;
  if (tokens[0]?.upper === "WITH") {
    selectIdx = findTopLevelKeyword(tokens, new Set(["SELECT"]), 1);
    if (selectIdx < 0) return new Set();
    ctes = collectViewCtes(tokens.slice(1, selectIdx), catalog, outerCtes);
  } else if (tokens[0]?.upper !== "SELECT") {
    return new Set();
  }
  const unionIdx = findTopLevelSetOp(tokens, selectIdx + 1);
  const firstSelect =
    unionIdx >= 0 ? tokens.slice(selectIdx, unionIdx) : tokens.slice(selectIdx);
  const { sources, fromIndex } = extractSelectSources(firstSelect);
  const { sourceCols, allSrc } = collectQuerySources(sources, catalog, ctes);
  const listEnd =
    fromIndex >= 0
      ? fromIndex
      : findTopLevelKeyword(firstSelect, CLAUSE_END_KEYWORDS, 1);
  return projectSelectColumns(
    firstSelect.slice(1, listEnd >= 0 ? listEnd : firstSelect.length),
    sourceCols,
    allSrc,
  );
}

function ingestViews(sqlText: string, catalog: Map<string, Set<string>>): void {
  const tokens = tokenizeSql(cleanClickhouse(sqlText));
  for (const stmt of splitTokenStatements(tokens)) {
    if (stmt[0]?.upper !== "CREATE") continue;
    let idx = skipOptionalTokens(stmt, 1, ["OR", "REPLACE"]);
    if (stmt[idx]?.upper !== "VIEW") continue;
    idx = skipOptionalTokens(stmt, idx + 1, ["IF", "NOT", "EXISTS"]);
    const ref = readTableRef(stmt, idx);
    if (!ref || !isIntrospectionDb(ref.db)) continue;
    const asIdx = findTopLevelKeyword(stmt, new Set(["AS"]), ref.next);
    if (asIdx < 0) continue;
    catalog.set(
      ref.name,
      queryOutputColumns(stmt.slice(asIdx + 1), catalog, new Map()),
    );
  }
}

function populateDerivedTables(catalog: Map<string, Set<string>>): void {
  const sbCols = catalog.get("session_buckets");
  if (sbCols) catalog.set("session_buckets_cache", new Set(sbCols));
  const cshCols = catalog.get("codex_session_harnesses");
  if (cshCols) catalog.set("codex_session_harnesses_cache", new Set(cshCols));
  const cssCols = catalog.get("codex_spawn_sessions");
  if (cssCols) catalog.set("codex_spawn_sessions_cache", new Set(cssCols));
  for (const snap of SNAPSHOTS) {
    const cols = catalog.get(snap.view);
    if (!cols) continue;
    for (const suffix of ["_snapshot", "_history", "_recent"] as const) {
      catalog.set(`${snap.view}${suffix}`, new Set(cols));
    }
  }
}

let cachedCatalog: ReadonlyMap<string, ReadonlySet<string>> | null = null;

export function buildCatalog(
  sqlDir: string = FACTS_SQL_DIR,
): ReadonlyMap<string, ReadonlySet<string>> {
  if (sqlDir === FACTS_SQL_DIR && cachedCatalog !== null) return cachedCatalog;
  const catalog = new Map<string, Set<string>>();
  for (const filename of DDL_FILES) {
    const filePath = join(sqlDir, filename);
    if (existsSync(filePath)) {
      ingestDdl(readFileSync(filePath, "utf8"), catalog);
    }
  }
  for (const viewsFile of VIEW_FILES) {
    ingestViews(renderViewSql(viewsFile), catalog);
    populateDerivedTables(catalog);
  }
  if (sqlDir === FACTS_SQL_DIR) cachedCatalog = catalog;
  return catalog;
}
