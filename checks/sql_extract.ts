import { readFileSync } from "node:fs";

export const PLACEHOLDER_COL = "__placeholder_col__";

const DOLLAR_IDENT_RE = /([A-Za-z0-9_]+)\$\$([A-Za-z0-9_]+)/g;
const CH_PARAM_RE = /\{[A-Za-z_][A-Za-z0-9_]*:[^}]+\}/g;
const TS_TABLE_CONST_RE =
  /const\s+([A-Z0-9_]+)\s*=\s*["'](introspection\.[a-z0-9_]+)["']/g;
const TS_TEMPLATE_TABLE_CONST_RE =
  /const\s+([A-Z0-9_]+)\s*=\s*`\$\{[^}]+\}\.([a-z0-9_]+)`/g;
const SQL_SELECT_RE = /\bSELECT\b/i;
const SQL_FROM_RE = /\bFROM\b/i;
const WITH_PLACEHOLDER_COMMA_RE = /\bWITH\s+1\s*,/gi;
const WITH_PLACEHOLDER_CTE_RE =
  /\bWITH\s+1\s*\n\s*([A-Za-z_][A-Za-z0-9_]*\s+AS\s*\()/gi;
const LEADING_PLACEHOLDER_SELECT_RE = /^\s*1\s+(?=SELECT\b)/i;
const MIDDLE_PLACEHOLDER_LINE_RE = /(,\s*\n\s*)1(\s*\n\s*[A-Za-z_(])/g;
const FROM_PLACEHOLDER_RE = /\b(FROM|JOIN)\s+1\b/gi;
const REGEX_PREV_TOKENS = new Set(["", ..."(=,:[{;!?&|\n"]);

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_]/.test(ch);
}

export function cleanClickhouse(sql: string): string {
  return sql.replace(DOLLAR_IDENT_RE, "$1__$2");
}

export function normalizeSqlFragments(sql: string): string {
  let out = sql.replace(CH_PARAM_RE, "1");
  out = out.replace(WITH_PLACEHOLDER_COMMA_RE, "WITH __c0 AS (SELECT 1),");
  out = out.replace(WITH_PLACEHOLDER_CTE_RE, "WITH $1");
  out = out.replace(LEADING_PLACEHOLDER_SELECT_RE, "");
  out = out.replace(
    MIDDLE_PLACEHOLDER_LINE_RE,
    "$11 AS __placeholder_expr__,$2",
  );
  out = out.replace(FROM_PLACEHOLDER_RE, "$1 __placeholder_tbl__");
  return cleanClickhouse(out);
}

function skipQuoted(text: string, start: number): number {
  const quote = text[start];
  let idx = start + 1;
  while (idx < text.length && text[idx] !== quote) {
    idx += text[idx] === "\\" ? 2 : 1;
  }
  return idx + 1;
}

function unescapeQuoted(text: string, start: number, end: number): string {
  const inner = text.slice(start + 1, Math.max(start + 1, end - 1));
  return inner
    .replaceAll("\\n", "\n")
    .replaceAll("\\r", "\r")
    .replaceAll("\\t", "\t")
    .replaceAll('\\"', '"')
    .replaceAll("\\'", "'")
    .replaceAll("\\\\", "\\");
}

function skipRegex(text: string, start: number): number {
  let idx = start + 1;
  let inClass = false;
  while (idx < text.length) {
    const ch = text[idx]!;
    if (ch === "\\") {
      idx += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return idx + 1;
    else if (ch === "\n") return idx;
    idx += 1;
  }
  return idx;
}

function skipComment(text: string, start: number): number {
  if (text.startsWith("//", start)) {
    const nl = text.indexOf("\n", start);
    return nl < 0 ? text.length : nl + 1;
  }
  const end = text.indexOf("*/", start + 2);
  return end < 0 ? text.length : end + 2;
}

function scanTsInterp(text: string, start: number): number {
  let depth = 1;
  let idx = start + 2;
  while (idx < text.length && depth > 0) {
    const ch = text[idx]!;
    if (ch === "{") {
      depth += 1;
      idx += 1;
    } else if (ch === "}") {
      depth -= 1;
      idx += 1;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      idx = skipQuoted(text, idx);
    } else {
      idx += 1;
    }
  }
  return idx;
}

function unescapeTemplateEscape(nextCh: string): string {
  if (nextCh === "n") return "\n";
  if (nextCh === "r") return "\r";
  if (nextCh === "t") return "\t";
  if (nextCh === "`" || nextCh === "$" || nextCh === "\\") return nextCh;
  return `\\${nextCh}`;
}

function scanTsTemplate(text: string, start: number): [string, number] {
  const parts: string[] = [];
  let idx = start + 1;
  while (idx < text.length && text[idx] !== "`") {
    if (text[idx] === "\\") {
      parts.push(unescapeTemplateEscape(text[idx + 1] ?? ""));
      idx += 2;
    } else if (text.startsWith("${", idx)) {
      const end = scanTsInterp(text, idx);
      parts.push(text.slice(idx, end));
      idx = end;
    } else {
      parts.push(text[idx]!);
      idx += 1;
    }
  }
  return [parts.join(""), idx + 1];
}

function lineNumberAt(text: string, index: number): number {
  let count = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") count += 1;
  }
  return count;
}

function isCommentStart(text: string, idx: number): boolean {
  return text[idx] === "/" && (text[idx + 1] === "/" || text[idx + 1] === "*");
}

function readStringChain(
  text: string,
  start: number,
): { body: string; end: number; keep: boolean } {
  const first = readStringLikeAtom(text, start)!;
  const pieces = [first[0]];
  let cursor = first[1];
  let sawTemplate = text[start] === "`";
  while (true) {
    const afterWs = skipWsAndComments(text, cursor);
    if (text[afterWs] !== "+") break;
    const nextPos = skipWsAndComments(text, afterWs + 1);
    const atom = readStringLikeAtom(text, nextPos);
    if (!atom) break;
    if (text[nextPos] === "`") sawTemplate = true;
    pieces.push(atom[0]);
    cursor = atom[1];
  }
  return {
    body: pieces.join(""),
    end: cursor,
    keep: sawTemplate || pieces.length > 1,
  };
}

export function extractTsTemplates(text: string): [number, string][] {
  const templates: [number, string][] = [];
  let idx = 0;
  let prev = "";
  while (idx < text.length) {
    const ch = text[idx]!;
    if (isCommentStart(text, idx)) {
      idx = skipComment(text, idx);
    } else if (ch === "/" && REGEX_PREV_TOKENS.has(prev)) {
      idx = skipRegex(text, idx);
      prev = "/";
    } else if (ch === '"' || ch === "'") {
      idx = skipQuoted(text, idx);
      prev = ch;
    } else if (ch === "`") {
      const [body, nextIdx] = scanTsTemplate(text, idx);
      templates.push([lineNumberAt(text, idx), body]);
      idx = nextIdx;
      prev = "`";
    } else {
      if (!/\s/.test(ch)) prev = ch;
      idx += 1;
    }
  }
  return templates;
}

function skipWsAndComments(text: string, start: number): number {
  let idx = start;
  while (idx < text.length) {
    const ch = text[idx]!;
    if (/\s/.test(ch)) idx += 1;
    else if (isCommentStart(text, idx)) idx = skipComment(text, idx);
    else break;
  }
  return idx;
}

function readStringLikeAtom(
  text: string,
  start: number,
): [string, number] | null {
  const ch = text[start];
  if (ch === "`") return scanTsTemplate(text, start);
  if (ch === '"' || ch === "'") {
    const end = skipQuoted(text, start);
    return [unescapeQuoted(text, start, end), end];
  }
  return null;
}

function extractTsStringChains(text: string): [number, string][] {
  const results: [number, string][] = [];
  let idx = 0;
  let prev = "";
  while (idx < text.length) {
    const ch = text[idx]!;
    if (isCommentStart(text, idx)) {
      idx = skipComment(text, idx);
    } else if (ch === "/" && REGEX_PREV_TOKENS.has(prev)) {
      idx = skipRegex(text, idx);
      prev = "/";
    } else if (ch === "`" || ch === '"' || ch === "'") {
      const line = lineNumberAt(text, idx);
      const chain = readStringChain(text, idx);
      if (chain.keep) results.push([line, chain.body]);
      idx = chain.end;
      prev = ch;
    } else {
      if (!/\s/.test(ch)) prev = ch;
      idx += 1;
    }
  }
  return results;
}

function collectTableConsts(text: string): Map<string, string> {
  const tableConsts = new Map<string, string>();
  for (const match of text.matchAll(TS_TABLE_CONST_RE)) {
    if (match[1] && match[2]) tableConsts.set(match[1], match[2]);
  }
  for (const match of text.matchAll(TS_TEMPLATE_TABLE_CONST_RE)) {
    if (match[1] && match[2]) {
      tableConsts.set(match[1], `introspection.${match[2]}`);
    }
  }
  return tableConsts;
}

function resolveInterpReplacement(
  expr: string,
  prev: string,
  nxt: string,
  tableConsts: ReadonlyMap<string, string>,
): string {
  const fromConst = tableConsts.get(expr);
  if (fromConst !== undefined) return fromConst;
  if (prev !== "." && nxt === ".") return "introspection";
  if ((nxt && isIdentChar(nxt)) || (prev && isIdentChar(prev))) return "";
  if (prev === ".") return PLACEHOLDER_COL;
  return "1";
}

export function normalizeTsSql(
  raw: string,
  tableConsts: ReadonlyMap<string, string>,
): string {
  const text = raw.replace(CH_PARAM_RE, "1");
  const out: string[] = [];
  let idx = 0;
  while (idx < text.length) {
    if (text.startsWith("${", idx)) {
      const end = scanTsInterp(text, idx);
      const expr = text.slice(idx + 2, end - 1).trim();
      const nxt = text[end] ?? "";
      const lastPiece = out[out.length - 1] ?? "";
      const prev = lastPiece.slice(-1);
      out.push(resolveInterpReplacement(expr, prev, nxt, tableConsts));
      idx = end;
    } else {
      out.push(text[idx]!);
      idx += 1;
    }
  }
  return normalizeSqlFragments(out.join(""));
}

export function extractTsSql(filePath: string): [number, string][] {
  const text = readFileSync(filePath, "utf8");
  const tableConsts = collectTableConsts(text);
  const constNames = Array.from(tableConsts.keys());
  const found: [number, string][] = [];
  for (const [line, body] of extractTsStringChains(text)) {
    if (!SQL_SELECT_RE.test(body) || !SQL_FROM_RE.test(body)) continue;
    const hasTableRef =
      body.includes("introspection.") ||
      constNames.some((name) => body.includes(name)) ||
      /\$\{[^}]+\}\.[a-z0-9_]+/i.test(body);
    if (!hasTableRef) continue;
    const normalized = normalizeTsSql(body, tableConsts);
    if (normalized.includes("introspection.")) {
      found.push([line, normalized]);
    }
  }
  return found;
}
