/**
 * Minimal zero-dependency TOML parser used by `relay.mjs`, `gateway.mjs`,
 * and host configuration loaders.
 */

export type TomlSection = Record<string, unknown>;
export type TomlDoc = Record<string, TomlSection>;

interface QuoteState {
  inSingle: boolean;
  inDouble: boolean;
  escaped: boolean;
}

function stepQuoteState(state: QuoteState, ch: string): boolean {
  if (state.escaped) {
    state.escaped = false;
    return true;
  }
  if (ch === "\\" && state.inDouble) {
    state.escaped = true;
    return true;
  }
  if (ch === "'" && !state.inDouble) state.inSingle = !state.inSingle;
  else if (ch === '"' && !state.inSingle) state.inDouble = !state.inDouble;
  return false;
}

function stripTomlComment(line: string): string {
  const state: QuoteState = {
    inSingle: false,
    inDouble: false,
    escaped: false,
  };
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (stepQuoteState(state, ch)) continue;
    if (ch === "#" && !state.inSingle && !state.inDouble)
      return line.slice(0, i);
  }
  return line;
}

function parseTomlString(raw: string): string | null {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return raw.slice(1, -1);
    }
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) {
    return raw.slice(1, -1);
  }
  return null;
}

function splitArrayItems(inner: string): string[] {
  const items: string[] = [];
  let current = "";
  const state: QuoteState = {
    inSingle: false,
    inDouble: false,
    escaped: false,
  };
  for (const ch of inner) {
    if (stepQuoteState(state, ch)) {
      current += ch;
      continue;
    }
    if (ch === "," && !state.inSingle && !state.inDouble) {
      if (current.trim()) items.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

function parseTomlValue(raw: string): unknown {
  const trimmed = raw.trim();
  const str = parseTomlString(trimmed);
  if (str !== null) return str;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return splitArrayItems(inner).map((item) => parseTomlValue(item));
  }
  return trimmed;
}

export function parseSimpleToml(text: string): TomlDoc {
  const doc: TomlDoc = { "": {} };
  let currentSection = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      currentSection = sectionMatch[1].trim();
      doc[currentSection] ??= {};
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    const section = (doc[currentSection] ??= {});
    section[key] = parseTomlValue(val);
  }
  return doc;
}
