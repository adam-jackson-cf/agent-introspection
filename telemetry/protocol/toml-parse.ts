import {
  formatLocation,
  isDisallowedControl,
  readBareValue,
  setTableProp,
  TomlParseError,
  type TomlTable,
} from "./toml-scalars";
import {
  readMultilineString,
  readSingleString,
  type TomlCursor,
} from "./toml-strings";

export { TomlParseError, type TomlTable };
export type TomlSection = Record<string, unknown>;
export type TomlDoc = Record<string, TomlSection>;

const BARE_KEY_RE = /^[A-Za-z0-9_-]+/;

class TomlParser implements TomlCursor {
  pos = 0;
  private readonly root: TomlTable = {};
  private cur: TomlTable = this.root;
  private readonly explicit = new WeakSet<object>();
  private readonly inline = new WeakSet<object>();
  private readonly dotted = new WeakSet<object>();
  private readonly arrayTables = new WeakSet<object>();

  constructor(readonly src: string) {}

  parse(): TomlTable {
    while (this.pos < this.src.length) {
      this.skipWsAndComments();
      if (this.pos >= this.src.length) break;
      if (this.src[this.pos] === "[") {
        this.parseHeader();
      } else {
        this.parseKeyValue(this.cur);
      }
      this.expectLineEnd();
    }
    return this.root;
  }

  fail(message: string): never {
    throw new TomlParseError(
      `${message} (at ${formatLocation(this.src, this.pos)})`,
    );
  }

  skipHorizontalWs(): void {
    while (this.src[this.pos] === " " || this.src[this.pos] === "\t") {
      this.pos += 1;
    }
  }

  consumeNewline(): boolean {
    const ch = this.src[this.pos];
    if (ch === "\n") {
      this.pos += 1;
      return true;
    }
    if (ch === "\r" && this.src[this.pos + 1] === "\n") {
      this.pos += 2;
      return true;
    }
    if (ch === "\r") this.fail("bare carriage return is not allowed");
    return false;
  }

  private skipComment(): void {
    while (this.pos < this.src.length) {
      const ch = this.src[this.pos]!;
      if (ch === "\n" || ch === "\r") break;
      if (isDisallowedControl(ch.charCodeAt(0), false)) {
        this.fail("invalid control character in comment");
      }
      this.pos += 1;
    }
  }

  private skipWsAndComments(): void {
    while (this.pos < this.src.length) {
      this.skipHorizontalWs();
      if (this.src[this.pos] === "#") this.skipComment();
      if (!this.consumeNewline()) break;
    }
  }

  private expectLineEnd(): void {
    this.skipHorizontalWs();
    if (this.src[this.pos] === "#") this.skipComment();
    if (this.pos < this.src.length && !this.consumeNewline()) {
      this.fail(`unexpected character '${this.src[this.pos]}'`);
    }
  }

  private parseHeader(): void {
    const isArray = this.src.startsWith("[[", this.pos);
    this.pos += isArray ? 2 : 1;
    this.skipHorizontalWs();
    const path = this.parseKeyPath();
    this.skipHorizontalWs();
    const close = isArray ? "]]" : "]";
    if (!this.src.startsWith(close, this.pos)) {
      this.fail(`expected '${close}' to close table header`);
    }
    this.pos += close.length;
    const parent = this.descendHeaderParents(path);
    const key = path[path.length - 1]!;
    this.cur = isArray
      ? this.enterArrayTable(parent, key, path)
      : this.enterTable(parent, key, path);
  }

  private nextHeaderTable(cur: unknown, key: string): TomlTable {
    const candidate =
      Array.isArray(cur) && this.arrayTables.has(cur)
        ? cur[cur.length - 1]
        : cur;
    if (
      candidate !== null &&
      typeof candidate === "object" &&
      !Array.isArray(candidate) &&
      (candidate !== cur || !this.inline.has(candidate))
    ) {
      return candidate as TomlTable;
    }
    this.fail(`cannot traverse non-table key '${key}'`);
  }

  private descendHeaderParents(path: readonly string[]): TomlTable {
    let node = this.root;
    for (let i = 0; i < path.length - 1; i += 1) {
      const key = path[i]!;
      const cur = Object.hasOwn(node, key) ? node[key] : undefined;
      if (cur === undefined) {
        const created: TomlTable = {};
        setTableProp(node, key, created);
        node = created;
      } else {
        node = this.nextHeaderTable(cur, key);
      }
    }
    return node;
  }

  private enterTable(
    parent: TomlTable,
    key: string,
    path: readonly string[],
  ): TomlTable {
    const cur = Object.hasOwn(parent, key) ? parent[key] : undefined;
    if (cur === undefined) {
      const created: TomlTable = {};
      this.explicit.add(created);
      setTableProp(parent, key, created);
      return created;
    }
    if (
      cur !== null &&
      typeof cur === "object" &&
      !Array.isArray(cur) &&
      !this.explicit.has(cur) &&
      !this.inline.has(cur) &&
      !this.dotted.has(cur)
    ) {
      this.explicit.add(cur);
      return cur as TomlTable;
    }
    this.fail(`cannot redefine table '${path.join(".")}'`);
  }

  private enterArrayTable(
    parent: TomlTable,
    key: string,
    path: readonly string[],
  ): TomlTable {
    const cur = Object.hasOwn(parent, key) ? parent[key] : undefined;
    let list: unknown[];
    if (cur === undefined) {
      list = [];
      this.arrayTables.add(list);
      setTableProp(parent, key, list);
    } else if (Array.isArray(cur) && this.arrayTables.has(cur)) {
      list = cur;
    } else {
      this.fail(`cannot append array table to '${path.join(".")}'`);
    }
    const entry: TomlTable = {};
    list.push(entry);
    return entry;
  }

  private parseKeyValue(target: TomlTable): void {
    const path = this.parseKeyPath();
    this.skipHorizontalWs();
    if (this.src[this.pos] !== "=") this.fail("expected '=' after key");
    this.pos += 1;
    this.skipHorizontalWs();
    this.assignKeyPath(target, path, this.parseValue());
  }

  private assignKeyPath(
    target: TomlTable,
    path: readonly string[],
    value: unknown,
  ): void {
    let node = target;
    for (let i = 0; i < path.length - 1; i += 1) {
      const key = path[i]!;
      const cur = Object.hasOwn(node, key) ? node[key] : undefined;
      if (cur === undefined) {
        const created: TomlTable = {};
        this.dotted.add(created);
        setTableProp(node, key, created);
        node = created;
      } else if (
        cur !== null &&
        typeof cur === "object" &&
        !Array.isArray(cur) &&
        !this.inline.has(cur) &&
        !this.explicit.has(cur)
      ) {
        node = cur as TomlTable;
      } else {
        this.fail(`cannot extend '${key}' with dotted key`);
      }
    }
    const last = path[path.length - 1]!;
    if (Object.hasOwn(node, last)) {
      this.fail(`duplicate key '${path.join(".")}'`);
    }
    setTableProp(node, last, value);
  }

  private parseKeyPath(): string[] {
    const parts = [this.parseKeySegment()];
    while (this.pos < this.src.length) {
      this.skipHorizontalWs();
      if (this.src[this.pos] !== ".") break;
      this.pos += 1;
      this.skipHorizontalWs();
      parts.push(this.parseKeySegment());
    }
    return parts;
  }

  private parseKeySegment(): string {
    const ch = this.src[this.pos];
    if (ch === '"' || ch === "'") return readSingleString(this, ch);
    const match = BARE_KEY_RE.exec(this.src.slice(this.pos));
    if (!match) this.fail("expected key");
    this.pos += match[0].length;
    return match[0];
  }

  private parseValue(): unknown {
    const ch = this.src[this.pos];
    if (ch === undefined) this.fail("expected value");
    if (ch === '"' || ch === "'") {
      return this.src.startsWith(ch.repeat(3), this.pos)
        ? readMultilineString(this, ch)
        : readSingleString(this, ch);
    }
    if (ch === "[") return this.parseArray();
    if (ch === "{") return this.parseInlineTable();
    return readBareValue(this);
  }

  private parseArray(): unknown[] {
    this.pos += 1;
    const items: unknown[] = [];
    while (this.pos < this.src.length) {
      this.skipWsAndComments();
      if (this.src[this.pos] === "]") {
        this.pos += 1;
        return items;
      }
      items.push(this.parseValue());
      this.skipWsAndComments();
      const next = this.src[this.pos];
      if (next === ",") {
        this.pos += 1;
      } else if (next === "]") {
        this.pos += 1;
        return items;
      } else {
        this.fail("expected ',' or ']' in array");
      }
    }
    this.fail("unterminated array");
  }

  private parseInlineTable(): TomlTable {
    this.pos += 1;
    const table: TomlTable = {};
    this.inline.add(table);
    this.skipHorizontalWs();
    if (this.src[this.pos] === "}") {
      this.pos += 1;
      return table;
    }
    while (this.pos < this.src.length) {
      this.skipHorizontalWs();
      this.parseKeyValue(table);
      this.skipHorizontalWs();
      const next = this.src[this.pos];
      if (next === ",") {
        this.pos += 1;
      } else if (next === "}") {
        this.pos += 1;
        return table;
      } else {
        this.fail("expected ',' or '}' in inline table");
      }
    }
    this.fail("unterminated inline table");
  }
}

export function parseToml(text: string): Record<string, unknown> {
  return new TomlParser(text).parse();
}

function collectSections(node: TomlTable, prefix: string, out: TomlDoc): void {
  const section: TomlSection = (out[prefix] ??= {});
  for (const [key, value] of Object.entries(node)) {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const childPath = prefix ? `${prefix}.${key}` : key;
      collectSections(value as TomlTable, childPath, out);
    } else {
      section[key] = value;
    }
  }
}

export function flattenTomlSections(parsed: Record<string, unknown>): TomlDoc {
  const doc: TomlDoc = { "": {} };
  collectSections(parsed, "", doc);
  return doc;
}

export function parseSimpleToml(text: string): TomlDoc {
  return flattenTomlSections(parseToml(text));
}
