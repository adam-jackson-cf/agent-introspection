/**
 * Static asset collector, in-memory hydrator, and Node >=18 bundle verifier
 * for single-file `dist/agent-introspection.mjs` builds.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clearSqlAssetOverrides,
  setSqlAssetOverrides,
} from "../facts/sql-assets";
import { clearProfileAssets, setProfileAssets } from "../host/profiles";
import { clearRuntimeAssets, setRuntimeAssets } from "../host/runtime-assets";

export interface EmbeddedAssetBundle {
  readonly sql: Readonly<Record<string, string>>;
  readonly profiles: Readonly<Record<string, string>>;
  readonly runtime: Readonly<Record<string, string>>;
}

export interface Node18BundleVerification {
  readonly ok: true;
  readonly checkedImports: readonly string[];
}

export class Node18BundleError extends Error {
  readonly violations: readonly string[];

  constructor(violations: readonly string[]) {
    super(
      `Node >=18 bundle verification failed:\n${violations.map((v) => `- ${v}`).join("\n")}`,
    );
    this.name = "Node18BundleError";
    this.violations = violations;
  }
}

const SQL_EXTENSIONS = new Set([".sql", ".toml", ".json"]);
const SQL_REL_DIR = join("packages", "facts", "sql");
const THRESHOLDS_REL_PATH = join(
  "packages",
  "facts",
  "prompt_label_thresholds.json",
);
const PROFILES_REL_DIR = join("packages", "host", "harness_profiles");
const RUNTIME_PRIMARY_REL_DIR = join("telemetry", "dist");
const RUNTIME_FALLBACK_REL_DIR = join("packages", "host", "runtime");

const STATIC_FROM_RE =
  /(?:^|[;\n])[ \t]*(?:import|export)\s*(?:\*\s*(?:as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\}|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s*as\s+[A-Za-z_$][\w$]*|\{[^}]*\}))?)\s*from\s*["']([^"']+)["']/g;
const SIDE_EFFECT_IMPORT_RE = /(?:^|[;\n])[ \t]*import\s*["']([^"']+)["']/g;
const IMMUTABLE_ARRAY_RE = new RegExp(
  ["\\.to(?:", "Sorted|Reversed)\\s*\\("].join(""),
  "g",
);
const BUN_GLOBAL_RE = new RegExp(["(?<![\\w.$])", "Bun", "\\."].join(""), "g");

function isDirectory(target: string): boolean {
  try {
    return existsSync(target) && statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFile(target: string): boolean {
  try {
    return existsSync(target) && statSync(target).isFile();
  } catch {
    return false;
  }
}

function hasExtension(name: string, allowed: ReadonlySet<string>): boolean {
  for (const ext of allowed) {
    if (name.endsWith(ext)) return true;
  }
  return false;
}

function walkAncestorsForRepoRoot(startDir: string): string | null {
  let current = resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (isDirectory(join(current, SQL_REL_DIR))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** Locate the repository root containing `packages/facts/sql`. */
export function resolveRepoRoot(repoRoot?: string): string {
  if (repoRoot !== undefined) return resolve(repoRoot);
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const fromModule = walkAncestorsForRepoRoot(moduleDir);
  if (fromModule !== null) return fromModule;
  const fromCwd = walkAncestorsForRepoRoot(process.cwd());
  if (fromCwd !== null) return fromCwd;
  throw new Error(
    `unable to locate repository root containing ${SQL_REL_DIR} from ${moduleDir}`,
  );
}

function collectFlatDir(
  dir: string,
  extensions: ReadonlySet<string>,
): Record<string, string> {
  if (!isDirectory(dir)) {
    throw new Error(`asset directory not found: ${dir}`);
  }
  const names = [...readdirSync(dir)]
    .filter((name) => hasExtension(name, extensions))
    .sort();
  const out: Record<string, string> = {};
  for (const name of names) {
    const fullPath = join(dir, name);
    if (isRegularFile(fullPath)) {
      out[name] = readFileSync(fullPath, "utf8");
    }
  }
  return out;
}

export interface CollectEmbeddedAssetsOptions {
  readonly embedTelemetryBundles?: boolean | undefined;
}

function isIncludedRuntimeAsset(
  rel: string,
  embedTelemetryBundles: boolean,
): boolean {
  if (rel === "relay.mjs" || rel === "gateway.mjs") {
    return embedTelemetryBundles;
  }
  if (rel.startsWith("omp/")) {
    const base = rel.slice(rel.lastIndexOf("/") + 1);
    return (
      !base.startsWith(".") && !base.endsWith(".map") && !base.endsWith(".pyc")
    );
  }
  return false;
}

function visitRuntimeEntry(
  baseDir: string,
  rel: string,
  target: Record<string, string>,
  embedTelemetryBundles: boolean,
): void {
  const full = join(baseDir, ...rel.split("/"));
  if (isDirectory(full)) {
    if (rel === "omp" || rel.startsWith("omp/")) {
      collectRuntimeTree(baseDir, rel, target, embedTelemetryBundles);
    }
    return;
  }
  if (
    isRegularFile(full) &&
    isIncludedRuntimeAsset(rel, embedTelemetryBundles) &&
    !Object.hasOwn(target, rel)
  ) {
    target[rel] = readFileSync(full, "utf8");
  }
}

function collectRuntimeTree(
  baseDir: string,
  relPrefix: string,
  target: Record<string, string>,
  embedTelemetryBundles: boolean,
): void {
  const dir = relPrefix ? join(baseDir, relPrefix) : baseDir;
  if (!isDirectory(dir)) return;
  for (const entry of [...readdirSync(dir)].sort()) {
    if (entry === "__pycache__" || entry.startsWith(".")) continue;
    const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
    visitRuntimeEntry(baseDir, rel, target, embedTelemetryBundles);
  }
}

function sortRecordKeys(
  source: Readonly<Record<string, string>>,
): Record<string, string> {
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(source).sort()) {
    sorted[key] = source[key]!;
  }
  return sorted;
}

/** Collect all SQL, threshold, harness profile, and packaged runtime assets. */
export function collectEmbeddedAssets(
  repoRoot?: string,
  options: CollectEmbeddedAssetsOptions = {},
): EmbeddedAssetBundle {
  const embedTelemetryBundles = options.embedTelemetryBundles ?? true;
  const root = resolveRepoRoot(repoRoot);
  const sql = collectFlatDir(join(root, SQL_REL_DIR), SQL_EXTENSIONS);
  const thresholdsPath = join(root, THRESHOLDS_REL_PATH);
  if (isRegularFile(thresholdsPath)) {
    sql["prompt_label_thresholds.json"] = readFileSync(thresholdsPath, "utf8");
  }
  const profiles = collectFlatDir(
    join(root, PROFILES_REL_DIR),
    new Set([".toml"]),
  );
  const runtime: Record<string, string> = {};
  if (embedTelemetryBundles) {
    collectRuntimeTree(join(root, RUNTIME_PRIMARY_REL_DIR), "", runtime, true);
  }
  collectRuntimeTree(
    join(root, RUNTIME_FALLBACK_REL_DIR),
    "",
    runtime,
    embedTelemetryBundles,
  );
  return {
    sql: sortRecordKeys(sql),
    profiles: sortRecordKeys(profiles),
    runtime: sortRecordKeys(runtime),
  };
}

/** Hydrate in-memory SQL, profile, and runtime asset stores for a bundled CLI. */
export function hydrateEmbeddedAssets(bundle: EmbeddedAssetBundle): void {
  setSqlAssetOverrides(bundle.sql);
  setProfileAssets(bundle.profiles);
  setRuntimeAssets(bundle.runtime);
}

/** Clear all in-memory asset overrides registered by `hydrateEmbeddedAssets`. */
export function clearEmbeddedAssets(): void {
  clearSqlAssetOverrides();
  clearProfileAssets();
  clearRuntimeAssets();
}

function extractStaticImports(code: string): string[] {
  const specs: string[] = [];
  for (const pattern of [STATIC_FROM_RE, SIDE_EFFECT_IMPORT_RE]) {
    pattern.lastIndex = 0;
    let match = pattern.exec(code);
    while (match !== null) {
      const spec = match[1];
      if (spec !== undefined) specs.push(spec);
      match = pattern.exec(code);
    }
  }
  return specs;
}

/** Inspect bundled JS and return all Node >=18 portability violations. */
export function findNode18BundleViolations(code: string): {
  readonly violations: string[];
  readonly imports: string[];
} {
  const violations: string[] = [];
  const imports = extractStaticImports(code);
  for (const spec of imports) {
    if (spec.startsWith("bun:")) {
      violations.push(`forbidden bun static import: '${spec}'`);
    } else if (!spec.startsWith("node:")) {
      violations.push(`forbidden non-node static import: '${spec}'`);
    }
  }
  IMMUTABLE_ARRAY_RE.lastIndex = 0;
  let arrayMatch = IMMUTABLE_ARRAY_RE.exec(code);
  while (arrayMatch !== null) {
    violations.push(
      `forbidden ES2023 immutable array call: '${arrayMatch[0]}'`,
    );
    arrayMatch = IMMUTABLE_ARRAY_RE.exec(code);
  }
  BUN_GLOBAL_RE.lastIndex = 0;
  if (BUN_GLOBAL_RE.test(code)) {
    violations.push("forbidden Bun global reference in bundled runtime code");
  }
  return { violations, imports };
}

/** Assert that a bundled JS artifact is strictly Node >=18 and zero-dep safe. */
export function verifyNode18Bundle(code: string): Node18BundleVerification {
  const { violations, imports } = findNode18BundleViolations(code);
  if (violations.length > 0) {
    throw new Node18BundleError(violations);
  }
  return { ok: true, checkedImports: imports };
}
