/**
 * Harness profile TOML asset loader with optional in-memory overrides for
 * single-file bundles.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareCodePoints } from "./profiles-paths";

const PROFILES_REL_PATH = join(
  "src",
  "agent_introspection",
  "host",
  "harness_profiles",
);

let assetOverrides: Map<string, string> | null = null;
let cachedDir: string | null = null;

function isDirectory(target: string): boolean {
  try {
    return existsSync(target) && statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function walkAncestorsForProfileDir(startDir: string): string | null {
  let current = resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(current, PROFILES_REL_PATH);
    if (isDirectory(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** Resolve the on-disk directory holding bundled harness profile TOMLs. */
export function resolveProfileAssetDir(): string {
  if (cachedDir !== null && isDirectory(cachedDir)) return cachedDir;
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(moduleDir, "..", "..", PROFILES_REL_PATH),
    resolve(moduleDir, "..", PROFILES_REL_PATH),
    resolve(moduleDir, "harness_profiles"),
  ];
  for (const candidate of candidates) {
    if (isDirectory(candidate)) {
      cachedDir = candidate;
      return candidate;
    }
  }
  const fromModule = walkAncestorsForProfileDir(moduleDir);
  if (fromModule !== null) {
    cachedDir = fromModule;
    return fromModule;
  }
  const fromCwd = walkAncestorsForProfileDir(process.cwd());
  if (fromCwd !== null) {
    cachedDir = fromCwd;
    return fromCwd;
  }
  throw new Error(
    `unable to locate harness profiles directory (${PROFILES_REL_PATH}) from ${moduleDir}`,
  );
}

/** Replace in-memory profile TOML assets (pass null to revert to disk). */
export function setProfileAssets(
  assets: Readonly<Record<string, string>> | null,
): void {
  if (assets === null) {
    assetOverrides = null;
    return;
  }
  assetOverrides = new Map(Object.entries(assets));
}

/** Merge inline profile TOML assets into the in-memory override map. */
export function registerProfileAssets(
  assets: Readonly<Record<string, string>>,
): void {
  if (assetOverrides === null) {
    assetOverrides = new Map();
  }
  for (const [name, content] of Object.entries(assets)) {
    assetOverrides.set(name, content);
  }
}

/** Clear all in-memory profile TOML overrides. */
export function clearProfileAssets(): void {
  assetOverrides = null;
}

/** Return sorted `[filename, tomlText]` pairs for all bundled `.toml` profiles. */
export function readProfileAssetEntries(): readonly (readonly [
  string,
  string,
])[] {
  if (assetOverrides !== null) {
    return Array.from(assetOverrides.entries())
      .filter(([name]) => name.endsWith(".toml"))
      .sort(([a], [b]) => compareCodePoints(a, b));
  }
  const dir = resolveProfileAssetDir();
  const names = readdirSync(dir)
    .filter((entry) => entry.endsWith(".toml"))
    .sort(compareCodePoints);
  return names.map((name) => [name, readFileSync(join(dir, name), "utf8")]);
}
