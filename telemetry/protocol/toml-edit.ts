/**
 * Zero-dependency TOML section updater that preserves comments, formatting,
 * and unrelated tables/keys.
 */

const BARE_TOML_KEY = /^[A-Za-z0-9_-]+$/;

export function tomlKey(key: string): string {
  return BARE_TOML_KEY.test(key) ? key : JSON.stringify(key);
}

export function tomlValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => tomlValue(item)).join(", ")}]`;
  }
  if (value && typeof value === "object") {
    const pairs = Object.entries(value as Record<string, unknown>).map(
      ([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`,
    );
    return pairs.length > 0 ? `{ ${pairs.join(", ")} }` : "{}";
  }
  throw new Error(`cannot encode value as TOML: ${typeof value}`);
}

interface TomlSectionSpan {
  headerIndex: number;
  endIndex: number;
  name: string;
}

function isTomlArrayHeader(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[[")) return false;
  const close = trimmed.indexOf("]]", 2);
  if (close <= 2) return false;
  const rest = trimmed.slice(close + 2).trim();
  return !rest || rest.startsWith("#");
}

function parseTomlHeaderName(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[") || trimmed.startsWith("[[")) return null;
  const close = trimmed.indexOf("]");
  if (close <= 1) return null;
  const rest = trimmed.slice(close + 1).trim();
  if (rest && !rest.startsWith("#")) return null;
  return trimmed.slice(1, close).trim();
}

function findTomlSections(lines: string[]): TomlSectionSpan[] {
  const sections: TomlSectionSpan[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isTomlArrayHeader(line)) {
      const prev = sections[sections.length - 1];
      if (prev && prev.endIndex === lines.length) prev.endIndex = i;
      continue;
    }
    const name = parseTomlHeaderName(line);
    if (name === null) continue;
    const prev = sections[sections.length - 1];
    if (prev && prev.endIndex === lines.length) prev.endIndex = i;
    sections.push({ headerIndex: i, endIndex: lines.length, name });
  }
  return sections;
}

function keyFromTomlLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) {
    return null;
  }
  const eq = trimmed.indexOf("=");
  if (eq <= 0) return null;
  const raw = trimmed.slice(0, eq).trim();
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

function toggleQuote(
  state: { inDouble: boolean; inSingle: boolean; escaped: boolean },
  ch: string,
): boolean {
  if (state.escaped) {
    state.escaped = false;
    return true;
  }
  if (ch === "\\" && state.inDouble) {
    state.escaped = true;
    return true;
  }
  if (ch === '"' && !state.inSingle) {
    state.inDouble = !state.inDouble;
    return true;
  }
  if (ch === "'" && !state.inDouble) {
    state.inSingle = !state.inSingle;
    return true;
  }
  return state.inDouble || state.inSingle;
}

function stepBracketChar(
  state: { inDouble: boolean; inSingle: boolean; escaped: boolean },
  ch: string,
): number | "comment" {
  if (toggleQuote(state, ch)) return 0;
  if (ch === "#") return "comment";
  if (ch === "[" || ch === "{") return 1;
  if (ch === "]" || ch === "}") return -1;
  return 0;
}

function countBracketDelta(line: string): number {
  let delta = 0;
  const state = { inDouble: false, inSingle: false, escaped: false };
  for (const ch of line) {
    const step = stepBracketChar(state, ch);
    if (step === "comment") break;
    delta += step;
  }
  return delta;
}

function statementEndLine(
  lines: string[],
  start: number,
  limit: number,
): number {
  let depth = countBracketDelta(lines[start]!);
  let cursor = start;
  while (depth > 0 && cursor + 1 < limit) {
    cursor += 1;
    depth += countBracketDelta(lines[cursor]!);
  }
  return cursor;
}

function stripConflictingSubtables(
  lines: string[],
  section: string,
  keys: Set<string>,
): string[] {
  if (keys.size === 0) return lines;
  const sections = findTomlSections(lines);
  const dropRanges: Array<[number, number]> = [];
  for (const sec of sections) {
    for (const key of keys) {
      const prefix = `${section}.${key}`;
      if (sec.name === prefix || sec.name.startsWith(`${prefix}.`)) {
        dropRanges.push([sec.headerIndex, sec.endIndex]);
        break;
      }
    }
  }
  if (dropRanges.length === 0) return lines;
  return lines.filter(
    (_, idx) => !dropRanges.some(([s, e]) => idx >= s && idx < e),
  );
}

function patchExistingSection(
  lines: string[],
  span: TomlSectionSpan,
  updates: Record<string, unknown>,
): string[] {
  const remaining = new Map(Object.entries(updates));
  const out: string[] = lines.slice(0, span.headerIndex + 1);
  let i = span.headerIndex + 1;
  while (i < span.endIndex) {
    const line = lines[i]!;
    const key = keyFromTomlLine(line);
    if (key !== null && remaining.has(key)) {
      const end = statementEndLine(lines, i, span.endIndex);
      out.push(`${tomlKey(key)} = ${tomlValue(remaining.get(key))}`);
      remaining.delete(key);
      i = end + 1;
      continue;
    }
    out.push(line);
    i += 1;
  }
  if (remaining.size > 0) {
    let insertAt = out.length;
    while (
      insertAt > span.headerIndex + 1 &&
      out[insertAt - 1]!.trim() === ""
    ) {
      insertAt -= 1;
    }
    const added = [...remaining.entries()].map(
      ([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`,
    );
    out.splice(insertAt, 0, ...added);
  }
  out.push(...lines.slice(span.endIndex));
  return out;
}

export function updateTomlSection(
  text: string,
  section: string,
  updates: Record<string, unknown>,
): string {
  const entries = Object.entries(updates).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return text;
  const cleanUpdates = Object.fromEntries(entries);
  const rawLines = text ? text.replace(/\r\n/g, "\n").split("\n") : [];
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") {
    rawLines.pop();
  }
  const inlineKeys = new Set(
    entries
      .filter(
        ([, v]) => v !== null && typeof v === "object" && !Array.isArray(v),
      )
      .map(([k]) => k),
  );
  const lines = stripConflictingSubtables(rawLines, section, inlineKeys);
  const span = findTomlSections(lines).find((s) => s.name === section);
  let nextLines: string[];
  if (span) {
    nextLines = patchExistingSection(lines, span, cleanUpdates);
  } else {
    nextLines = [...lines];
    if (
      nextLines.length > 0 &&
      nextLines[nextLines.length - 1]!.trim() !== ""
    ) {
      nextLines.push("");
    }
    nextLines.push(`[${section}]`);
    for (const [k, v] of entries) {
      nextLines.push(`${tomlKey(k)} = ${tomlValue(v)}`);
    }
  }
  return `${nextLines.join("\n").replace(/\n+$/, "")}\n`;
}
