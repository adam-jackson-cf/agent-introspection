/**
 * SQL template asset loader with optional in-memory overrides.
 *
 * Resolves `src/agent_introspection/facts/sql/*.sql` relative to this module
 * (with repository-root and cwd fallbacks) and supports pre-registered inline
 * assets so standalone CLI bundles can embed SQL templates without filesystem I/O.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SQL_REL_PATH = join("src", "agent_introspection", "facts", "sql");

let assetOverrides: Map<string, string> | null = null;
let cachedDir: string | null = null;
const diskCache = new Map<string, string>();

function isDirectory(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function walkAncestorsForSqlDir(startDir: string): string | null {
  let current = resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(current, SQL_REL_PATH);
    if (isDirectory(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** Resolve the on-disk directory holding SQL assets. */
export function resolveSqlAssetDir(): string {
  if (cachedDir !== null && isDirectory(cachedDir)) {
    return cachedDir;
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, "..", "..", SQL_REL_PATH),
    resolve(moduleDir, "..", SQL_REL_PATH),
    resolve(moduleDir, "sql"),
  ];
  for (const candidate of candidates) {
    if (isDirectory(candidate)) {
      cachedDir = candidate;
      return candidate;
    }
  }
  const fromModule = walkAncestorsForSqlDir(moduleDir);
  if (fromModule !== null) {
    cachedDir = fromModule;
    return fromModule;
  }
  const fromCwd = walkAncestorsForSqlDir(process.cwd());
  if (fromCwd !== null) {
    cachedDir = fromCwd;
    return fromCwd;
  }
  throw new Error(
    `unable to locate SQL assets directory (${SQL_REL_PATH}) from ${moduleDir}`,
  );
}

/** Replace the in-memory SQL asset override map (null clears overrides). */
export function setSqlAssetOverrides(
  overrides: Readonly<Record<string, string>> | null,
): void {
  diskCache.clear();
  if (overrides === null) {
    assetOverrides = null;
    return;
  }
  assetOverrides = new Map(Object.entries(overrides));
}

/** Register/merge inline SQL asset contents for bundled runtimes. */
export function registerSqlAssets(
  assets: Readonly<Record<string, string>>,
): void {
  diskCache.clear();
  if (assetOverrides === null) {
    assetOverrides = new Map();
  }
  for (const [name, content] of Object.entries(assets)) {
    assetOverrides.set(name, content);
  }
}

/** Clear any registered in-memory SQL asset overrides. */
export function clearSqlAssetOverrides(): void {
  assetOverrides = null;
  diskCache.clear();
}

function validateAssetName(name: string): string {
  if (!name || basename(name) !== name || name === "." || name === "..") {
    throw new Error(`invalid SQL asset name: ${JSON.stringify(name)}`);
  }
  return name;
}

/** Look up an in-memory SQL asset override without touching the filesystem. */
export function getSqlAssetOverride(name: string): string | undefined {
  return assetOverrides?.get(validateAssetName(name));
}

/** Load a SQL (or registry) asset by filename from overrides or disk. */
export function loadSqlAsset(name: string): string {
  const safeName = validateAssetName(name);
  const override = assetOverrides?.get(safeName);
  if (override !== undefined) return override;
  const cached = diskCache.get(safeName);
  if (cached !== undefined) return cached;
  const content = readFileSync(join(resolveSqlAssetDir(), safeName), "utf8");
  diskCache.set(safeName, content);
  return content;
}

export const readSqlAsset = loadSqlAsset;

/** List available `.sql` asset filenames from overrides or disk. */
export function listSqlAssets(): string[] {
  const names = new Set<string>();
  if (assetOverrides !== null) {
    for (const key of assetOverrides.keys()) {
      if (key.endsWith(".sql")) names.add(key);
    }
  }
  try {
    const dir = resolveSqlAssetDir();
    for (const entry of readdirSync(dir)) {
      if (entry.endsWith(".sql")) names.add(entry);
    }
  } catch {
    if (names.size === 0) throw new Error("no SQL assets available");
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
  return Array.from(names).sort();
}
