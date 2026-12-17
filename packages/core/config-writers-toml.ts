/**
 * Comment-preserving TOML table updater and key remover.
 * Exact TypeScript port of the TOML editing routines in
 * `src/agent_introspection/foundation/config_writers.py`.
 */

import {
  ConfigFileError,
  deepEqual,
  descendTable,
  detectNewline,
  isPlainObject,
  parseTomlDocument,
  splitLines,
  tablePath,
  tomlKey,
  tomlValue,
  withTableValues,
  type ConfigValues,
  type TableUpdate,
} from "./config-writers-shared";
import {
  collectMovedComments,
  collectReplacedLines,
  definedElsewhere,
  maskQuoted,
  pathEquals,
  pathStartsWith,
  scanStatements,
  type Statement,
} from "./config-writers-toml-scan";
import { parseToml, TomlParseError } from "./toml";

class UnsafeEditError extends ConfigFileError {
  override readonly name = "UnsafeEditError";
}

function rewriteKeyLine(line: string, value: unknown): string {
  const masked = maskQuoted(line);
  const equals = masked.indexOf("=");
  const body = line.replace(/\r?\n$/, "");
  const ending = line.slice(body.length);
  const after = body.slice(equals + 1);
  const gap = after.slice(
    0,
    after.length - after.replace(/^[ \t]+/, "").length,
  );
  const comment = masked.indexOf("#", equals + 1);
  const trailing = comment !== -1 ? ` ${body.slice(comment)}` : "";
  return `${body.slice(0, equals + 1)}${gap}${tomlValue(value)}${trailing}${ending}`;
}

function isSimpleSingleLineOwner(owners: readonly Statement[]): boolean {
  return (
    owners.length === 1 &&
    !owners[0]!.dotted &&
    owners[0]!.first === owners[0]!.last
  );
}

function resolveAnchor(
  section: readonly Statement[],
  header: Statement | undefined,
): number {
  const lastInSection = section[section.length - 1];
  if (lastInSection) return lastInSection.last;
  return header ? header.last : -1;
}

function editInPlace(
  lines: readonly string[],
  statements: readonly Statement[],
  path: readonly string[],
  values: ConfigValues,
): string {
  const header = statements.find(
    (item) => item.header && pathEquals(item.table, path),
  );
  const section = statements.filter(
    (item) => !item.header && pathEquals(item.table, path),
  );
  const replaced = new Map<number, string>();
  const added: string[] = [];
  const newline = detectNewline(lines.join(""));
  for (const [key, value] of Object.entries(values)) {
    const owners = section.filter((item) => item.key === key);
    if (owners.length === 0) {
      added.push(`${tomlKey(key)} = ${tomlValue(value)}${newline}`);
    } else if (!isSimpleSingleLineOwner(owners)) {
      throw new UnsafeEditError(key);
    } else {
      const lineIndex = owners[0]!.first;
      replaced.set(lineIndex, rewriteKeyLine(lines[lineIndex]!, value));
    }
  }
  const anchor = resolveAnchor(section, header);
  const edited = lines.map((line, index) => replaced.get(index) ?? line);
  if (added.length > 0 && anchor >= 0 && !edited[anchor]!.endsWith("\n")) {
    edited[anchor] += newline;
  }
  return [
    ...edited.slice(0, anchor + 1),
    ...added,
    ...edited.slice(anchor + 1),
  ].join("");
}

function regenerateTable(
  lines: readonly string[],
  statements: readonly Statement[],
  path: readonly string[],
  table: Readonly<Record<string, unknown>>,
): TableUpdate {
  const headers = statements.filter(
    (item) => item.header && pathStartsWith(item.table, path),
  );
  const dropped = collectReplacedLines(statements, headers);
  const comments = collectMovedComments(lines, statements, path, dropped);
  const newline = detectNewline(lines.join(""));
  const name = path.map((part) => tomlKey(part)).join(".");
  const block = [
    `[${name}]${newline}`,
    ...(comments.get("") ?? []).map((comment) => `${comment}${newline}`),
  ];
  for (const [key, value] of Object.entries(table)) {
    for (const comment of comments.get(key) ?? []) {
      block.push(`${comment}${newline}`);
    }
    block.push(`${tomlKey(key)} = ${tomlValue(value)}${newline}`);
  }
  const start = Math.min(...headers.map((header) => header.first));
  const kept = lines.filter((_, idx) => !dropped.has(idx) && idx < start);
  const rest = lines.filter((_, idx) => !dropped.has(idx) && idx > start);
  let moved = 0;
  for (const list of comments.values()) moved += list.length;
  const note =
    `[${name}] could not be edited line by line (sub-tables, dotted keys, or a value ` +
    "across lines), so it was rewritten as one table of inline values" +
    (moved > 0
      ? `; its ${moved} comment line(s) now sit above the key each described`
      : "");
  return { text: [...kept, ...block, ...rest].join(""), notes: [note] };
}

function appendTable(
  text: string,
  path: readonly string[],
  values: ConfigValues,
): string {
  const newline = detectNewline(text);
  const body = !text || text.endsWith("\n") ? text : `${text}${newline}`;
  const header = `[${path.map((part) => tomlKey(part)).join(".")}]${newline}`;
  const entries = Object.entries(values)
    .map(([key, value]) => `${tomlKey(key)} = ${tomlValue(value)}${newline}`)
    .join("");
  return `${body}${body.trim() ? newline : ""}${header}${entries}`;
}

interface TomlEditContext {
  readonly text: string;
  readonly lines: readonly string[];
  readonly statements: readonly Statement[];
  readonly path: readonly string[];
  readonly values: ConfigValues;
  readonly intended: Readonly<Record<string, unknown>>;
}

function selectAttempts(ctx: TomlEditContext): Array<() => TableUpdate> {
  const { text, lines, statements, path, values, intended } = ctx;
  const headers = statements.filter(
    (item) => item.header && pathStartsWith(item.table, path),
  );
  const inPlace = (): TableUpdate => ({
    text: editInPlace(lines, statements, path, values),
    notes: [],
  });
  const appended = (): TableUpdate => ({
    text: appendTable(text, path, values),
    notes: [],
  });
  const regenerate = (): TableUpdate =>
    regenerateTable(
      lines,
      statements,
      path,
      descendTable(intended, path, "TOML"),
    );
  if (path.length === 0) return [inPlace];
  if (headers.length === 0) return [appended];
  if (headers.some((header) => !pathEquals(header.table, path))) {
    return [regenerate];
  }
  return [inPlace, regenerate];
}

export function updateToml(
  text: string,
  table: string | readonly string[],
  values: ConfigValues,
): TableUpdate {
  const path = tablePath(table);
  const document = parseTomlDocument(text);
  descendTable(document, path, "TOML");
  const intended = withTableValues(document, path, values);
  const lines = splitLines(text);
  const statements = scanStatements(lines);
  if (path.length > 0 && definedElsewhere(statements, path)) {
    throw new ConfigFileError(
      `[${path.join(".")}] is written as an inline or dotted key; change it by hand`,
    );
  }
  const attempts = selectAttempts({
    text,
    lines,
    statements,
    path,
    values,
    intended,
  });
  for (const attempt of attempts) {
    try {
      const result = attempt();
      if (deepEqual(parseToml(result.text), intended)) return result;
    } catch (error) {
      if (error instanceof UnsafeEditError || error instanceof TomlParseError) {
        continue;
      }
      throw error;
    }
  }
  throw new ConfigFileError(
    `cannot rewrite [${path.join(".")}] safely; change it by hand`,
  );
}

function deleteNestedKey(
  document: Record<string, unknown>,
  path: readonly string[],
): void {
  let node: unknown = document;
  for (let i = 0; i < path.length - 1; i += 1) {
    node = isPlainObject(node) ? node[path[i]!] : undefined;
  }
  if (isPlainObject(node) && path.length > 0) {
    delete node[path[path.length - 1]!];
  }
}

export function removeTomlKeys(
  text: string,
  paths: readonly (readonly string[])[],
): string {
  const intended = parseTomlDocument(text);
  for (const path of paths) deleteNestedKey(intended, path);
  const lines = splitLines(text);
  const dropped = new Set<number>();
  for (const st of scanStatements(lines)) {
    const owner = st.header ? st.table : [...st.table, st.key];
    if (paths.some((path) => pathStartsWith(owner, path))) {
      for (let i = st.first; i <= st.last; i += 1) dropped.add(i);
    }
  }
  const result = lines.filter((_, index) => !dropped.has(index)).join("");
  try {
    if (deepEqual(parseToml(result), intended)) return result;
  } catch (error) {
    if (!(error instanceof TomlParseError)) throw error;
  }
  const names = paths.map((path) => path.join(".")).join(", ");
  throw new ConfigFileError(
    `cannot remove ${names} safely; delete them by hand`,
  );
}
