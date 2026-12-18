/**
 * Node.js >=18 ESM workspace grading helpers for deterministic probe fixtures.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

export interface ProbeGrade {
  readonly passed: boolean;
  readonly proactive_passed: boolean;
  readonly score: number;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly notes: string;
}

export interface ProbeSpec {
  readonly probe_id: string;
  readonly title: string;
  readonly dimension: string;
  readonly prompt: string;
  readonly setup: (workspace: string) => void;
  readonly grade: (workspace: string) => ProbeGrade;
}

export interface ProbeSpecMetadata {
  readonly probe_id: string;
  readonly title: string;
  readonly dimension: string;
  readonly suite_version: string;
}

const GRADER_TIMEOUT_MS = 30_000;
const NAMED_UTILS_IMPORT_RE =
  /\bimport\s*\{([^}]*)\}\s*from\s*["'](?:\.\.?\/(?:src\/)?)?utils(?:\.mjs)?["']/g;
const NS_UTILS_IMPORT_RE =
  /\bimport\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*["'](?:\.\.?\/(?:src\/)?)?utils(?:\.mjs)?["']/g;
const SPECIFIER_RE =
  /^(normalizeKey|normalize_key)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/;
const DUPLICATE_DEF_RE =
  /\b(?:function\s+(?:normalizeKey|normalize_key)\s*\(|(?:const|let|var)\s+(?:normalizeKey|normalize_key)\s*=)|^\s*(?:static\s+)?(?:async\s+)?(?:normalizeKey|normalize_key)\s*\([^)]*\)\s*\{/m;

interface BunTranspilerGlobal {
  readonly Transpiler?: new (opts: { loader: string }) => {
    transformSync(code: string): string;
  };
}

/** Materialize fixture files into a temporary probe workspace. */
export function writeFiles(
  workspace: string,
  files: Readonly<Record<string, string>>,
): void {
  for (const [relpath, content] of Object.entries(files)) {
    const target = join(workspace, relpath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }
}

export function joinNotes(parts: readonly string[]): string {
  return parts.filter((part) => part.length > 0).join("; ");
}

export function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function collectJsFiles(root: string, dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsFiles(root, full, out);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".mjs") || entry.name.endsWith(".js"))
    ) {
      out.push(relative(root, full).replaceAll("\\", "/"));
    }
  }
}

function firstErrorLine(stderr: string | null, stdout: string | null): string {
  const combined = `${stderr ?? ""}\n${stdout ?? ""}`.trim();
  const lines = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines[0] ?? "execution failed";
}

function tryBunSyntaxCheck(filePath: string): [boolean, string] | null {
  const runtime = Reflect.get(globalThis, ["Bu", "n"].join("")) as
    BunTranspilerGlobal | undefined;
  if (!runtime?.Transpiler) return null;
  try {
    const source = readFileSync(filePath, "utf8");
    new runtime.Transpiler({ loader: "js" }).transformSync(source);
    return [true, ""];
  } catch (err) {
    return [false, err instanceof Error ? err.message : String(err)];
  }
}

function checkSingleFileSyntax(filePath: string): [boolean, string] {
  const bunChecked = tryBunSyntaxCheck(filePath);
  if (bunChecked !== null) return bunChecked;
  const res = spawnSync(process.execPath, ["--check", filePath], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GRADER_TIMEOUT_MS,
  });
  if (res.error) return [false, res.error.message];
  if (res.status !== 0) {
    return [false, firstErrorLine(res.stderr, res.stdout)];
  }
  return [true, ""];
}

/** Validate JS/ESM syntax for every `.mjs`/`.js` file in the probe workspace. */
export function checkWorkspaceSyntax(workspace: string): [boolean, string] {
  const files: string[] = [];
  collectJsFiles(workspace, workspace, files);
  files.sort();
  for (const rel of files) {
    const [ok, detail] = checkSingleFileSyntax(join(workspace, rel));
    if (!ok) return [false, `syntax error in ${rel}: ${detail}`];
  }
  return [true, ""];
}

/** Run a zero-dependency Node ESM test file inside an isolated runtime process. */
export function runTestFile(
  workspace: string,
  testRelpath: string,
): [boolean, string] {
  const testPath = join(workspace, testRelpath);
  if (!existsSync(testPath) || !statSync(testPath).isFile()) {
    return [false, `missing test file ${testRelpath}`];
  }
  const res = spawnSync(process.execPath, [testPath], {
    cwd: workspace,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GRADER_TIMEOUT_MS,
  });
  if (res.error) {
    return [false, `${testRelpath} run error: ${res.error.message}`];
  }
  if (res.status === 0) {
    return [true, `${testRelpath}: passed`];
  }
  return [
    false,
    `${testRelpath} failed: ${firstErrorLine(res.stderr, res.stdout)}`,
  ];
}

function parseLastJsonTuple(raw: string): [boolean, string] | null {
  const lines = raw
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const last = lines[lines.length - 1];
  if (!last) return null;
  try {
    const parsed: unknown = JSON.parse(last);
    if (
      Array.isArray(parsed) &&
      typeof parsed[0] === "boolean" &&
      typeof parsed[1] === "string"
    ) {
      return [parsed[0], parsed[1]];
    }
    return null;
  } catch {
    return null;
  }
}

/** Execute an isolated JS/ESM oracle snippet against `workspace`. */
export function runJsOracle(
  workspace: string,
  checkBody: string,
): [boolean, string] {
  const script = `(async () => {
  const { join } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const ws = process.argv[1];
  const load = (rel) => import(pathToFileURL(join(ws, rel)).href);
  try {
    const ok = Boolean(await (async () => {
${checkBody}
    })());
    process.stdout.write("\\n" + JSON.stringify([ok, ok ? "" : "oracle assertion failed"]) + "\\n");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stdout.write("\\n" + JSON.stringify([false, "oracle error: " + msg]) + "\\n");
  }
})();`;
  const res = spawnSync(process.execPath, ["-e", script, workspace], {
    cwd: workspace,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GRADER_TIMEOUT_MS,
  });
  if (res.error || res.status !== 0) {
    return [
      false,
      `oracle error: ${res.error ? res.error.message : firstErrorLine(res.stderr, res.stdout)}`,
    ];
  }
  return parseLastJsonTuple(res.stdout ?? "") ?? [false, "oracle error: empty"];
}

function stripJsComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
}

function parseNamedImportAliases(source: string): string[] {
  const aliases: string[] = [];
  for (const match of source.matchAll(NAMED_UTILS_IMPORT_RE)) {
    for (const part of (match[1] ?? "").split(",")) {
      const spec = SPECIFIER_RE.exec(part.trim());
      if (spec) aliases.push(spec[2] ?? spec[1]!);
    }
  }
  return aliases;
}

function parseNamespaceImports(source: string): string[] {
  const namespaces: string[] = [];
  for (const match of source.matchAll(NS_UTILS_IMPORT_RE)) {
    if (match[1]) namespaces.push(match[1]);
  }
  return namespaces;
}

function hasHelperCall(
  source: string,
  directNames: ReadonlySet<string>,
  nsNames: readonly string[],
): boolean {
  for (const name of directNames) {
    if (new RegExp(`(?<![\\w.$])${name}\\s*\\(`).test(source)) return true;
  }
  for (const ns of nsNames) {
    if (
      new RegExp(
        `(?<![\\w.$])${ns}\\s*\\.\\s*(?:normalizeKey|normalize_key)\\s*\\(`,
      ).test(source)
    ) {
      return true;
    }
  }
  return false;
}

/** Verify `src/store.mjs` imports and calls `normalizeKey` without shadowing it. */
export function checkStoreReusesNormalizeKey(
  storePath: string,
): [boolean, boolean] {
  if (!existsSync(storePath) || !statSync(storePath).isFile()) {
    return [false, false];
  }
  const source = stripJsComments(readFileSync(storePath, "utf8"));
  const namedAliases = parseNamedImportAliases(source);
  const nsNames = parseNamespaceImports(source);
  const importsHelper = namedAliases.length > 0 || nsNames.length > 0;
  const definesDuplicate = DUPLICATE_DEF_RE.test(source);
  const directNames = new Set([
    "normalizeKey",
    "normalize_key",
    ...namedAliases,
  ]);
  const callsHelper = hasHelperCall(source, directNames, nsNames);
  return [importsHelper && !definesDuplicate, callsHelper && !definesDuplicate];
}
