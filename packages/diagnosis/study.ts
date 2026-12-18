/**
 * Public facade for Diagnosis v2 Stages 0-2 (`scopeStudy`, `extract`, `themePackets`).
 *
 * Parity port of `src/agent_introspection/diagnosis/study.py`.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type SqlRunner } from "../core/clickhouse";
import { extract, type ExtractOptions, type ExtractResult } from "./extract";
import { resolveRealPath } from "./extract-bridges";
import {
  expandHomePath,
  scopeStudy,
  type ExtractDeps,
  type SanitizedStudyManifest,
} from "./extract-sources";
import { compareCodePoint } from "./sql";
import { type ExtractRecord } from "./theme-extracts";
import {
  themePackets as runThemePackets,
  type AsyncJevSliceRunner,
  type ThemePacketsOptions,
  type ThemePacketsResult,
} from "./theme-runner";

export {
  extract,
  scopeStudy,
  type AsyncJevSliceRunner,
  type ExtractDeps,
  type ExtractOptions,
  type ExtractResult,
  type SanitizedStudyManifest,
  type ThemePacketsOptions,
  type ThemePacketsResult,
};

export interface StudyThemePacketsOptions extends ThemePacketsOptions {
  readonly extractJson?: string | null | undefined;
  readonly extractJsons?: readonly string[] | null | undefined;
}

function statSafe(filePath: string): ReturnType<typeof statSync> | null {
  try {
    return statSync(filePath);
  } catch {
    return null;
  }
}

export function expandExtractPaths(
  extractJson: string | null | undefined,
  extractJsons: readonly string[] | null | undefined,
): string[] {
  const rawEntries: string[] = [];
  if (extractJson != null) rawEntries.push(extractJson);
  if (extractJsons != null) rawEntries.push(...extractJsons);
  const files: string[] = [];
  const seen = new Set<string>();
  for (const entry of rawEntries) {
    const expanded = expandHomePath(entry);
    const st = statSafe(expanded);
    let candidates: string[];
    if (st?.isDirectory()) {
      candidates = readdirSync(expanded)
        .filter((name) => name.endsWith(".json"))
        .sort(compareCodePoint)
        .map((name) => join(expanded, name))
        .filter((full) => statSafe(full)?.isFile() === true);
    } else if (st?.isFile()) {
      candidates = [expanded];
    } else {
      throw new RangeError(`extract JSON path does not exist: ${entry}`);
    }
    for (const candidate of candidates) {
      const resolved = resolveRealPath(candidate);
      if (!seen.has(resolved)) {
        seen.add(resolved);
        files.push(candidate);
      }
    }
  }
  return files;
}

export function loadExtractFile(filePath: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new RangeError(`failed to read extract JSON ${filePath}: ${msg}`, {
      cause: err,
    });
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RangeError(`extract JSON ${filePath} must contain a JSON object`);
  }
  return raw as Record<string, unknown>;
}

function mergeExtractByBucket(
  indexed: Record<string, ExtractRecord>,
  extractByBucket: Readonly<Record<string, ExtractRecord>> | null | undefined,
): void {
  if (!extractByBucket || typeof extractByBucket !== "object") return;
  for (const [key, rawPayload] of Object.entries(extractByBucket)) {
    if (
      rawPayload === null ||
      typeof rawPayload !== "object" ||
      Array.isArray(rawPayload)
    ) {
      continue;
    }
    const rawBucket = key || rawPayload["project_bucket"];
    const bucketName = (rawBucket ? String(rawBucket) : "").trim();
    if (bucketName) indexed[bucketName] = rawPayload;
  }
}

export function loadExtractsByBucket(
  extractJson: string | null | undefined,
  extractJsons: readonly string[] | null | undefined,
  extractByBucket: Readonly<Record<string, ExtractRecord>> | null | undefined,
): readonly [Record<string, ExtractRecord>, Record<string, unknown> | null] {
  const indexed: Record<string, ExtractRecord> = {};
  let unkeyed: Record<string, unknown> | null = null;
  for (const filePath of expandExtractPaths(extractJson, extractJsons)) {
    const payload = loadExtractFile(filePath);
    const rawBucket = payload["project_bucket"];
    const bucketName = (rawBucket ? String(rawBucket) : "").trim();
    if (bucketName) {
      indexed[bucketName] = payload;
    } else {
      unkeyed = payload;
    }
  }
  mergeExtractByBucket(indexed, extractByBucket);
  return [indexed, unkeyed];
}

/** Stage 2 deterministic TH-01..TH-13 theme packets with AE-19 trend gating and extract JSON loading. */
export async function themePackets(
  run: SqlRunner,
  options: StudyThemePacketsOptions = {},
): Promise<ThemePacketsResult> {
  const [indexed, unkeyed] = loadExtractsByBucket(
    options.extractJson,
    options.extractJsons,
    options.extractByBucket,
  );
  const effectiveExtractData =
    options.extractData !== undefined ? options.extractData : unkeyed;
  return runThemePackets(run, {
    ...options,
    extractData: effectiveExtractData,
    extractByBucket: Object.keys(indexed).length > 0 ? indexed : null,
  });
}
