/**
 * TOML statement scanner and comment-preservation helpers for `config-writers-toml.ts`.
 */

import {
  ConfigFileError,
  deepEqual,
  isPlainObject,
} from "./config-writers-shared";
import { parseToml, TomlParseError } from "./toml";

const QUOTED_RE = /"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/g;

export interface Statement {
  readonly first: number;
  readonly last: number;
  readonly table: readonly string[];
  readonly key: string;
  readonly header: boolean;
  readonly dotted: boolean;
}

export function pathEquals(
  a: readonly string[],
  b: readonly string[],
): boolean {
  return a.length === b.length && a.every((part, idx) => part === b[idx]);
}

export function pathStartsWith(
  full: readonly string[],
  prefix: readonly string[],
): boolean {
  return (
    full.length >= prefix.length &&
    prefix.every((part, idx) => full[idx] === part)
  );
}

export function maskQuoted(line: string): string {
  return line.replace(QUOTED_RE, (match) => "_".repeat(match.length));
}

function statementEnd(
  lines: readonly string[],
  first: number,
): { last: number; parsed: Record<string, unknown> } {
  for (let last = first; last < lines.length; last += 1) {
    try {
      const parsed = parseToml(lines.slice(first, last + 1).join(""));
      return { last, parsed };
    } catch (error) {
      if (error instanceof TomlParseError) continue;
      throw error;
    }
  }
  throw new ConfigFileError(
    `cannot read the TOML statement on line ${first + 1}`,
  );
}

function headerPath(parsed: Readonly<Record<string, unknown>>): string[] {
  const path: string[] = [];
  let node: unknown = parsed;
  while (isPlainObject(node)) {
    const entries = Object.entries(node);
    if (entries.length !== 1) break;
    const [key, next] = entries[0]!;
    path.push(key);
    node = next;
  }
  return path;
}

export function scanStatements(lines: readonly string[]): Statement[] {
  const statements: Statement[] = [];
  let table: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const content = lines[index]!.trim();
    if (!content || content.startsWith("#")) {
      index += 1;
      continue;
    }
    const { last, parsed } = statementEnd(lines, index);
    if (content.startsWith("[")) {
      table = headerPath(parsed);
      statements.push({
        first: index,
        last,
        table,
        key: "",
        header: true,
        dotted: false,
      });
    } else {
      const lhs = maskQuoted(lines[index]!).split("=", 1)[0] ?? "";
      const key = Object.keys(parsed)[0] ?? "";
      statements.push({
        first: index,
        last,
        table,
        key,
        header: false,
        dotted: lhs.includes("."),
      });
    }
    index = last + 1;
  }
  return statements;
}

export function definedElsewhere(
  statements: readonly Statement[],
  path: readonly string[],
): boolean {
  return statements.some(
    (statement) =>
      !statement.header &&
      statement.table.length < path.length &&
      pathEquals(path.slice(0, statement.table.length + 1), [
        ...statement.table,
        statement.key,
      ]),
  );
}

function sectionEnd(
  statements: readonly Statement[],
  header: Statement,
): number {
  let end = header.last;
  const startIndex = statements.indexOf(header) + 1;
  for (let i = startIndex; i < statements.length; i += 1) {
    if (statements[i]!.header) break;
    end = statements[i]!.last;
  }
  return end;
}

function extractLineComment(
  lines: readonly string[],
  statement: Statement,
  index: number,
): string {
  const span = lines.slice(statement.first, statement.last + 1);
  const parsed = parseToml(span.join(""));
  const line = lines[index]!;
  const body = line.replace(/\r?\n$/, "");
  const masked = maskQuoted(body);
  let start = masked.indexOf("#");
  while (start !== -1) {
    const trimmed = [...span];
    trimmed[index - statement.first] =
      body.slice(0, start) + line.slice(body.length);
    try {
      if (deepEqual(parseToml(trimmed.join("")), parsed)) {
        return body.slice(start).trimEnd();
      }
    } catch (error) {
      if (!(error instanceof TomlParseError)) throw error;
    }
    start = masked.indexOf("#", start + 1);
  }
  return "";
}

function commentOwner(statement: Statement, path: readonly string[]): string {
  const inner = statement.table.slice(path.length);
  if (inner.length > 0) return inner[0]!;
  return statement.header ? "" : statement.key;
}

export function collectMovedComments(
  lines: readonly string[],
  statements: readonly Statement[],
  path: readonly string[],
  dropped: ReadonlySet<number>,
): Map<string, string[]> {
  const starts = new Map(statements.map((st) => [st.first, st]));
  const comments = new Map<string, string[]>();
  let pending: string[] = [];
  let covered = -1;
  for (const index of [...dropped].toSorted((a, b) => a - b)) {
    const statement = starts.get(index);
    if (statement !== undefined) {
      const found: string[] = [];
      for (let row = index; row <= statement.last; row += 1) {
        const comment = extractLineComment(lines, statement, row);
        if (comment) found.push(comment);
      }
      const owner = commentOwner(statement, path);
      const bucket = comments.get(owner) ?? [];
      bucket.push(...pending, ...found);
      comments.set(owner, bucket);
      pending = [];
      covered = statement.last;
    } else if (index > covered && lines[index]!.trimStart().startsWith("#")) {
      pending.push(lines[index]!.trim());
    }
  }
  return comments;
}

export function collectReplacedLines(
  statements: readonly Statement[],
  headers: readonly Statement[],
): Set<number> {
  const inStatements = new Set<number>();
  for (const st of statements) {
    for (let i = st.first; i <= st.last; i += 1) inStatements.add(i);
  }
  const start = Math.min(...headers.map((header) => header.first));
  const replaced = new Set<number>();
  for (const header of headers) {
    let first = header.first;
    while (first - 1 > start && !inStatements.has(first - 1)) first -= 1;
    const end = sectionEnd(statements, header);
    for (let i = first; i <= end; i += 1) replaced.add(i);
  }
  return replaced;
}
