import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { viewQueriesFor } from "./views";

interface HookTimeoutViolation {
  hook: string;
  line: number;
  arg: string;
}

const SKIP_DIRS = new Set(["node_modules", "dist"]);
const HOOK_CALL_RE = /^(beforeAll|afterAll)\s*\(/;
const IDENT_CHAR_RE = /[A-Za-z0-9_$]/;
const LEADING_NUMBER_RE = /^(?:[+-]\s*)?\d/;

const scanStringLiteral = (source: string, start: number): number => {
  const quote = source[start];
  let idx = start + 1;
  while (idx < source.length) {
    const ch = source[idx];
    if (ch === "\\") {
      idx += 2;
      continue;
    }
    if (ch === quote) {
      return idx + 1;
    }
    idx += 1;
  }
  return source.length;
};

const skipNonCode = (source: string, index: number): number => {
  const ch = source[index];
  if (ch === "'" || ch === '"' || ch === "`") {
    return scanStringLiteral(source, index);
  }
  if (ch === "/" && source[index + 1] === "/") {
    const newline = source.indexOf("\n", index + 2);
    return newline < 0 ? source.length : newline + 1;
  }
  if (ch === "/" && source[index + 1] === "*") {
    const end = source.indexOf("*/", index + 2);
    return end < 0 ? source.length : end + 2;
  }
  return -1;
};

const delimiterDelta = (ch: string | undefined): number => {
  if (ch === "(" || ch === "{" || ch === "[") {
    return 1;
  }
  if (ch === ")" || ch === "}" || ch === "]") {
    return -1;
  }
  return 0;
};

const extractCallSecondArg = (
  source: string,
  openParen: number,
): string | null => {
  let depth = 1;
  let idx = openParen + 1;
  let secondArgStart = -1;
  while (idx < source.length) {
    const skipped = skipNonCode(source, idx);
    if (skipped >= 0) {
      idx = skipped;
      continue;
    }
    const ch = source[idx];
    depth += delimiterDelta(ch);
    if (depth === 0) {
      return secondArgStart >= 0 ? source.slice(secondArgStart, idx) : null;
    }
    if (depth === 1 && ch === "," && secondArgStart < 0) {
      secondArgStart = idx + 1;
    }
    idx += 1;
  }
  return null;
};

const stripLeadingTrivia = (text: string): string => {
  let idx = 0;
  while (idx < text.length) {
    const ch = text[idx] ?? "";
    if (/\s/.test(ch)) {
      idx += 1;
      continue;
    }
    if (ch === "/" && (text[idx + 1] === "/" || text[idx + 1] === "*")) {
      idx = skipNonCode(text, idx);
      continue;
    }
    break;
  }
  return text.slice(idx);
};

const lineNumberAt = (source: string, offset: number): number =>
  source.slice(0, offset).split("\n").length;

const findNumericHookTimeoutArgs = (source: string): HookTimeoutViolation[] => {
  const violations: HookTimeoutViolation[] = [];
  let idx = 0;
  while (idx < source.length) {
    const skipped = skipNonCode(source, idx);
    if (skipped >= 0) {
      idx = skipped;
      continue;
    }
    const prev = idx > 0 ? (source[idx - 1] ?? "") : "";
    if (IDENT_CHAR_RE.test(prev)) {
      idx += 1;
      continue;
    }
    const match = HOOK_CALL_RE.exec(source.slice(idx));
    if (!match) {
      idx += 1;
      continue;
    }
    const hook = match[1] ?? "";
    const openParen = idx + match[0].length - 1;
    const secondArg = extractCallSecondArg(source, openParen);
    if (secondArg !== null) {
      const cleaned = stripLeadingTrivia(secondArg);
      if (LEADING_NUMBER_RE.test(cleaned)) {
        violations.push({
          hook,
          line: lineNumberAt(source, idx),
          arg: cleaned.trim(),
        });
      }
    }
    idx = openParen + 1;
  }
  return violations;
};

const collectDashboardTestFiles = (dir: string): string[] => {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        results.push(...collectDashboardTestFiles(join(dir, entry.name)));
      }
      continue;
    }
    if (
      entry.name.endsWith(".deferred.ts") ||
      entry.name.endsWith(".test.ts")
    ) {
      results.push(join(dir, entry.name));
    }
  }
  return results;
};

describe("deferred & T1 dashboard syntax and SQL guards", () => {
  test("hook timeout detector catches Bun 1.3 numeric 2nd arg on beforeAll/afterAll without false positives", () => {
    const bad = [
      "beforeAll(async () => {",
      "  await seed(1, 2);",
      "}, 180_000);",
      "afterAll(() => {}, 30000);",
    ].join("\n");
    const good = [
      "beforeAll(async () => {",
      "  await seed(1, 2);",
      "});",
      'test("allows test timeout", async () => {}, 120_000);',
    ].join("\n");

    expect(findNumericHookTimeoutArgs(bad)).toEqual([
      { hook: "beforeAll", line: 1, arg: "180_000" },
      { hook: "afterAll", line: 4, arg: "30000" },
    ]);
    expect(findNumericHookTimeoutArgs(good)).toEqual([]);
  });

  test("no dashboard *.deferred.ts or *.test.ts passes a numeric 2nd arg to beforeAll or afterAll", () => {
    const dashboardRoot = resolve(import.meta.dir, "..");
    const files = collectDashboardTestFiles(dashboardRoot);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const hit of findNumericHookTimeoutArgs(source)) {
        violations.push(
          `${relative(dashboardRoot, file)}:${hit.line}: ${hit.hook}() passes numeric 2nd arg (${hit.arg}); Bun 1.3 rejects numeric timeouts on lifecycle hooks`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("tools.mcp_connections filters session_buckets_cache by session_id without selecting nonexistent harness", () => {
    for (const mode of ["calendar", "active"] as const) {
      const sql = viewQueriesFor("tools", mode)["mcp_connections"] ?? "";
      expect(sql).toContain("FROM introspection.session_buckets_cache");
      expect(sql).toContain(
        "r.session_id IN (SELECT session_id FROM introspection.session_buckets_cache",
      );
      expect(sql).not.toMatch(
        /SELECT\b(?:(?!\b(?:SELECT|FROM)\b)[\s\S])*?\bharness\b(?:(?!\b(?:SELECT|FROM)\b)[\s\S])*?\bFROM\s+introspection\.session_buckets_cache\b/i,
      );
    }
  });
});
