export type SqlTokenKind = "word" | "string" | "number" | "arrow" | "op";

export interface SqlToken {
  readonly kind: SqlTokenKind;
  readonly value: string;
  readonly upper: string;
  readonly quoted: boolean;
}

const TWO_CHAR_OPS = new Set(["::", "!=", "<>", "<=", ">=", "||"]);

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_]/.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function readSingleQuoted(sql: string, start: number): [SqlToken, number] {
  let idx = start + 1;
  while (idx < sql.length) {
    const ch = sql[idx]!;
    if (ch === "\\") {
      idx += 2;
      continue;
    }
    if (ch === "'") {
      if (sql[idx + 1] === "'") {
        idx += 2;
        continue;
      }
      idx += 1;
      break;
    }
    idx += 1;
  }
  return [
    { kind: "string", value: sql.slice(start, idx), upper: "", quoted: true },
    idx,
  ];
}

function readQuotedIdent(
  sql: string,
  start: number,
  quote: "`" | '"',
): [SqlToken, number] {
  let idx = start + 1;
  let value = "";
  while (idx < sql.length) {
    const ch = sql[idx]!;
    if (ch === "\\") {
      value += sql[idx + 1] ?? "";
      idx += 2;
      continue;
    }
    if (ch === quote) {
      if (sql[idx + 1] === quote) {
        value += quote;
        idx += 2;
        continue;
      }
      idx += 1;
      break;
    }
    value += ch;
    idx += 1;
  }
  return [{ kind: "word", value, upper: "", quoted: true }, idx];
}

function scanDigits(sql: string, start: number): number {
  let idx = start;
  while (idx < sql.length && isDigit(sql[idx]!)) idx += 1;
  return idx;
}

function readNumber(sql: string, start: number): [SqlToken, number] {
  let idx = scanDigits(sql, start);
  if (sql[idx] === "." && isDigit(sql[idx + 1] ?? "")) {
    idx = scanDigits(sql, idx + 1);
  }
  if (sql[idx] === "e" || sql[idx] === "E") {
    const sign = sql[idx + 1];
    const expStart = sign === "+" || sign === "-" ? idx + 2 : idx + 1;
    if (isDigit(sql[expStart] ?? "")) {
      idx = scanDigits(sql, expStart);
    }
  }
  const value = sql.slice(start, idx);
  return [{ kind: "number", value, upper: "", quoted: false }, idx];
}

function readWord(sql: string, start: number): [SqlToken, number] {
  let idx = start + 1;
  while (idx < sql.length && isIdentPart(sql[idx]!)) idx += 1;
  const value = sql.slice(start, idx);
  return [
    { kind: "word", value, upper: value.toUpperCase(), quoted: false },
    idx,
  ];
}

function skipSqlComment(sql: string, start: number): number | null {
  if (sql.startsWith("--", start)) {
    const nl = sql.indexOf("\n", start + 2);
    return nl < 0 ? sql.length : nl + 1;
  }
  if (sql.startsWith("/*", start)) {
    const end = sql.indexOf("*/", start + 2);
    return end < 0 ? sql.length : end + 2;
  }
  return null;
}

function readNextToken(sql: string, idx: number): [SqlToken, number] {
  const ch = sql[idx]!;
  if (ch === "'") return readSingleQuoted(sql, idx);
  if (ch === "`" || ch === '"') return readQuotedIdent(sql, idx, ch);
  if (isDigit(ch)) return readNumber(sql, idx);
  if (isIdentStart(ch)) return readWord(sql, idx);
  if (sql.startsWith("->", idx)) {
    return [{ kind: "arrow", value: "->", upper: "", quoted: false }, idx + 2];
  }
  const two = sql.slice(idx, idx + 2);
  if (TWO_CHAR_OPS.has(two)) {
    return [{ kind: "op", value: two, upper: "", quoted: false }, idx + 2];
  }
  return [{ kind: "op", value: ch, upper: "", quoted: false }, idx + 1];
}

export function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let idx = 0;
  while (idx < sql.length) {
    if (/\s/.test(sql[idx]!)) {
      idx += 1;
      continue;
    }
    const commentEnd = skipSqlComment(sql, idx);
    if (commentEnd !== null) {
      idx = commentEnd;
      continue;
    }
    const [tok, next] = readNextToken(sql, idx);
    tokens.push(tok);
    idx = next;
  }
  return tokens;
}

export function findMatchingParen(
  tokens: readonly SqlToken[],
  openIndex: number,
): number {
  let depth = 0;
  for (let i = openIndex; i < tokens.length; i += 1) {
    const val = tokens[i]!.value;
    if (val === "(") depth += 1;
    else if (val === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return tokens.length - 1;
}

export function splitTopLevelByComma(
  tokens: readonly SqlToken[],
): SqlToken[][] {
  const parts: SqlToken[][] = [];
  let current: SqlToken[] = [];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.value === "(" || tok.value === "[") depth += 1;
    else if (tok.value === ")" || tok.value === "]") {
      depth = Math.max(0, depth - 1);
    } else if (tok.value === "," && depth === 0) {
      if (current.length > 0) parts.push(current);
      current = [];
      continue;
    }
    current.push(tok);
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

export function splitTokenStatements(
  tokens: readonly SqlToken[],
): SqlToken[][] {
  const stmts: SqlToken[][] = [];
  let current: SqlToken[] = [];
  let depth = 0;
  for (const tok of tokens) {
    if (tok.value === "(") depth += 1;
    else if (tok.value === ")") depth = Math.max(0, depth - 1);
    else if (tok.value === ";" && depth === 0) {
      if (current.length > 0) stmts.push(current);
      current = [];
      continue;
    }
    current.push(tok);
  }
  if (current.length > 0) stmts.push(current);
  return stmts;
}
