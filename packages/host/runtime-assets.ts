/**
 * Runtime asset loader for packaged telemetry bundles (`relay.mjs`, `gateway.mjs`, `omp/*`).
 *
 * Resolves `relay.mjs` / `gateway.mjs` from `telemetry/dist/` or a packaged sibling
 * `telemetry/` directory, and `omp/*` from `packages/host/runtime/`, with in-memory
 * overrides for single-file bundling.
 */

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PRIMARY_REL_PATH = join("telemetry", "dist");
const PACKAGE_TELEMETRY_REL_PATH = "telemetry";
const FALLBACK_REL_PATH = join("packages", "host", "runtime");

let assetOverrides: Map<string, string> | null = null;
let cachedDirs: readonly string[] | null = null;
const diskCache = new Map<string, string>();

function isDirectory(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function walkAncestorsForRelDir(
  startDir: string,
  relPath: string,
): string | null {
  let current = resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(current, relPath);
    if (isDirectory(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function collectCandidateDirs(moduleDir: string, relPath: string): string[] {
  const candidates = [
    resolve(moduleDir, "..", "..", relPath),
    resolve(moduleDir, "..", relPath),
  ];
  const fromModule = walkAncestorsForRelDir(moduleDir, relPath);
  if (fromModule !== null) candidates.push(fromModule);
  const fromCwd = walkAncestorsForRelDir(process.cwd(), relPath);
  if (fromCwd !== null) candidates.push(fromCwd);
  return candidates;
}

function safeRealpathDir(targetPath: string): string | null {
  try {
    return dirname(realpathSync(resolve(targetPath)));
  } catch {
    return null;
  }
}

function collectPackagedTelemetryDirs(moduleDir: string): string[] {
  const dirs: string[] = [];
  const anchors = [moduleDir];
  const invoked = process.argv[1];
  if (invoked) {
    const resolved = safeRealpathDir(invoked);
    if (resolved !== null) anchors.push(resolved);
  }
  const moduleReal = safeRealpathDir(fileURLToPath(import.meta.url));
  if (moduleReal !== null) anchors.push(moduleReal);
  for (const anchor of anchors) {
    dirs.push(resolve(anchor, "..", PACKAGE_TELEMETRY_REL_PATH));
    dirs.push(resolve(anchor, PACKAGE_TELEMETRY_REL_PATH));
  }
  return dirs;
}

function resolveRuntimeAssetDirs(): readonly string[] {
  if (cachedDirs !== null && cachedDirs.every((dir) => isDirectory(dir))) {
    return cachedDirs;
  }
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const raw = [
    ...collectPackagedTelemetryDirs(moduleDir),
    ...collectCandidateDirs(moduleDir, PRIMARY_REL_PATH),
    resolve(moduleDir, "runtime"),
    ...collectCandidateDirs(moduleDir, FALLBACK_REL_PATH),
  ];
  const seen = new Set<string>();
  const existing: string[] = [];
  for (const dir of raw) {
    if (!seen.has(dir) && isDirectory(dir)) {
      seen.add(dir);
      existing.push(dir);
    }
  }
  cachedDirs = existing;
  return existing;
}

/** Resolve the primary on-disk directory holding packaged runtime assets. */
export function resolveRuntimeAssetDir(): string {
  const dirs = resolveRuntimeAssetDirs();
  const primary = dirs[0];
  if (primary !== undefined) return primary;
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  throw new Error(
    `unable to locate runtime assets directory (${PRIMARY_REL_PATH} or ${FALLBACK_REL_PATH}) from ${moduleDir}`,
  );
}

function normalizeAssetName(name: string): string {
  const normalized = name.replaceAll("\\", "/");
  if (!normalized || normalized.startsWith("/") || normalized.includes(":")) {
    throw new Error(`invalid runtime asset name: ${JSON.stringify(name)}`);
  }
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error(`invalid runtime asset name: ${JSON.stringify(name)}`);
    }
  }
  return segments.join("/");
}

/** Replace the in-memory runtime asset override map (`null` clears overrides). */
export function setRuntimeAssets(
  overrides: Readonly<Record<string, string>> | null,
): void {
  diskCache.clear();
  cachedDirs = null;
  if (overrides === null) {
    assetOverrides = null;
    return;
  }
  const next = new Map<string, string>();
  for (const [key, value] of Object.entries(overrides)) {
    next.set(normalizeAssetName(key), value);
  }
  assetOverrides = next;
}

/** Merge additional in-memory runtime assets without removing existing overrides. */
export function registerRuntimeAssets(
  assets: Readonly<Record<string, string>>,
): void {
  diskCache.clear();
  if (assetOverrides === null) {
    assetOverrides = new Map();
  }
  for (const [key, value] of Object.entries(assets)) {
    assetOverrides.set(normalizeAssetName(key), value);
  }
}

/** Clear any registered in-memory runtime asset overrides. */
export function clearRuntimeAssets(): void {
  assetOverrides = null;
  cachedDirs = null;
  diskCache.clear();
}

/** Load a packaged runtime asset (`relay.mjs`, `gateway.mjs`, `omp/activity.ts`, etc.). */
export function loadRuntimeAsset(name: string): string {
  const safeName = normalizeAssetName(name);
  const override = assetOverrides?.get(safeName);
  if (override !== undefined) return override;
  const cached = diskCache.get(safeName);
  if (cached !== undefined) return cached;
  const dirs = resolveRuntimeAssetDirs();
  for (const dir of dirs) {
    const candidate = join(dir, ...safeName.split("/"));
    if (isRegularFile(candidate)) {
      const content = readFileSync(candidate, "utf8");
      diskCache.set(safeName, content);
      return content;
    }
  }
  throw new Error(
    `runtime asset ${JSON.stringify(safeName)} not found in ${dirs.join(", ") || PRIMARY_REL_PATH}`,
  );
}

/** Alias matching Python `telemetry_install.packaged_bundle`. */
export const packagedBundle = loadRuntimeAsset;
