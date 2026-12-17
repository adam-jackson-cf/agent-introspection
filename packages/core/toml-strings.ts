/**
 * TOML 1.0 basic, literal, and multiline string readers shared by `toml.ts`.
 */

import { isDisallowedControl, SIMPLE_ESCAPES } from "./toml-scalars";

const HEX_RE = /^[0-9A-Fa-f]+$/;

export interface TomlCursor {
  readonly src: string;
  pos: number;
  fail(message: string): never;
  skipHorizontalWs(): void;
  consumeNewline(): boolean;
}

function readUnicodeEscape(cursor: TomlCursor, len: number): string {
  const hex = cursor.src.slice(cursor.pos, cursor.pos + len);
  if (hex.length !== len || !HEX_RE.test(hex)) {
    cursor.fail("invalid unicode escape");
  }
  cursor.pos += len;
  const cp = Number.parseInt(hex, 16);
  if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
    cursor.fail(`invalid unicode scalar U+${hex}`);
  }
  return String.fromCodePoint(cp);
}

function readEscape(cursor: TomlCursor): string {
  const esc = cursor.src[cursor.pos++];
  if (esc === undefined) cursor.fail("unterminated escape sequence");
  if (Object.hasOwn(SIMPLE_ESCAPES, esc)) return SIMPLE_ESCAPES[esc]!;
  if (esc === "u") return readUnicodeEscape(cursor, 4);
  if (esc === "U") return readUnicodeEscape(cursor, 8);
  cursor.fail(`invalid escape sequence '\\${esc}'`);
}

export function readSingleString(cursor: TomlCursor, quote: '"' | "'"): string {
  cursor.pos += 1;
  let out = "";
  while (cursor.pos < cursor.src.length) {
    const ch = cursor.src[cursor.pos++]!;
    if (ch === quote) return out;
    if (quote === '"' && ch === "\\") {
      out += readEscape(cursor);
    } else if (isDisallowedControl(ch.charCodeAt(0), false)) {
      cursor.fail("invalid control character in string");
    } else {
      out += ch;
    }
  }
  cursor.fail("unterminated string");
}

function eatClosingQuotes(cursor: TomlCursor, quote: string): string | null {
  let count = 0;
  while (cursor.src[cursor.pos + count] === quote) count += 1;
  if (count < 3) return null;
  if (count > 5) {
    cursor.fail("too many consecutive quotes in multiline string");
  }
  cursor.pos += count;
  return quote.repeat(count - 3);
}

function eatLineTrim(cursor: TomlCursor): boolean {
  const saved = cursor.pos;
  cursor.skipHorizontalWs();
  if (!cursor.consumeNewline()) {
    cursor.pos = saved;
    return false;
  }
  while (cursor.pos < cursor.src.length) {
    cursor.skipHorizontalWs();
    if (!cursor.consumeNewline()) break;
  }
  return true;
}

function readMultilineChar(cursor: TomlCursor): string {
  if (cursor.src[cursor.pos] === "\r") {
    if (cursor.src[cursor.pos + 1] !== "\n") {
      cursor.fail("bare carriage return in multiline string");
    }
    cursor.pos += 2;
    return "\n";
  }
  const ch = cursor.src[cursor.pos++]!;
  if (isDisallowedControl(ch.charCodeAt(0), true)) {
    cursor.fail("invalid control character in multiline string");
  }
  return ch;
}

export function readMultilineString(
  cursor: TomlCursor,
  quote: '"' | "'",
): string {
  cursor.pos += 3;
  cursor.consumeNewline();
  let out = "";
  while (cursor.pos < cursor.src.length) {
    if (cursor.src[cursor.pos] === quote) {
      const extra = eatClosingQuotes(cursor, quote);
      if (extra !== null) return out + extra;
      out += cursor.src[cursor.pos++]!;
    } else if (quote === '"' && cursor.src[cursor.pos] === "\\") {
      cursor.pos += 1;
      if (!eatLineTrim(cursor)) out += readEscape(cursor);
    } else {
      out += readMultilineChar(cursor);
    }
  }
  cursor.fail("unterminated multiline string");
}
