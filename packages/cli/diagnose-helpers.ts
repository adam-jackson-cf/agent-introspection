/**
 * Output writers, summary formatters, and Jev runner builder for `diagnose` CLI.
 *
 * Parity port of output and Jev helpers in `src/agent_introspection/cli/diagnose.py`.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { sanitizeJson } from "../core/egress";
import { expandHomePath } from "../diagnosis/extract-sources";
import {
  evaluateFlaggedSlice,
  type EvaluateFlaggedSliceOptions,
  type FlaggedSliceSummary,
} from "../diagnosis/jev-actions";
import { compareCodePoint } from "../diagnosis/sql";
import { type AsyncJevSliceRunner } from "../diagnosis/theme-runner";
import { JevUnavailableError, apiKey } from "../facts/classify";
import { boolArg, type ParsedArgs } from "./args";
import { appConfig, type CliContext } from "./context";

export const HYGIENE_CHOICES = [
  "structural_clean",
  "clean_interactive",
  "all",
] as const;

export const WINDOW_MODE_CHOICES = [
  "calendar",
  "active",
  "active_days",
] as const;

export const SAFETY_FAMILY_CHOICES = [
  "secret_exposure",
  "pii_exposure",
  "tool_refusal",
  "sensitive_access",
] as const;

export const SAFETY_TIER_CHOICES = [
  "compromise",
  "test_fixture_warning",
  "all",
] as const;

type RowRecord = Readonly<Record<string, unknown>>;

export type JevSliceEvaluator = (
  actionId: string,
  items: readonly RowRecord[],
  options: EvaluateFlaggedSliceOptions,
) => Promise<FlaggedSliceSummary | RowRecord> | RowRecord;

export function normalizeThemesWindowMode(mode: string): string {
  return mode === "active" ? "active_days" : mode;
}

export function writeDiagnoseOutput(
  outputPath: string | null,
  payload: Record<string, unknown>,
): void {
  if (outputPath === null) return;
  const resolved = expandHomePath(outputPath);
  mkdirSync(dirname(resolved), { recursive: true });
  const [serialized] = sanitizeJson(payload, { indent: 2, sortKeys: true });
  writeFileSync(resolved, `${serialized}\n`, "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function scopeOutputSummary(
  outputPath: string,
  result: RowRecord,
): Record<string, unknown> {
  const rawBuckets = result["buckets"];
  const bucketList = Array.isArray(rawBuckets) ? rawBuckets : [];
  return {
    output: expandHomePath(outputPath),
    manifest_version: result["manifest_version"],
    bucket_count: bucketList.length,
    buckets: bucketList
      .filter(isRecord)
      .map((item) => String(item["project_bucket"] ?? "")),
  };
}

export function extractOutputSummary(
  outputPath: string,
  result: RowRecord,
): Record<string, unknown> {
  const rawGit = result["git"];
  const gitMap = isRecord(rawGit) ? rawGit : {};
  const rawCaveats = result["caveats"];
  const rawBridges = result["bridges"];
  return {
    output: expandHomePath(outputPath),
    project_bucket: String(result["project_bucket"] ?? ""),
    clickhouse_enriched: Boolean(result["clickhouse_enriched"]),
    commit_count: gitMap["commit_count"] ?? 0,
    bridges: isRecord(rawBridges)
      ? Object.keys(rawBridges).sort(compareCodePoint)
      : [],
    caveat_count: Array.isArray(rawCaveats) ? rawCaveats.length : 0,
  };
}

export function themesOutputSummary(
  outputPath: string,
  result: RowRecord,
): Record<string, unknown> {
  const rawPackets = result["packets"];
  const packetsMap = isRecord(rawPackets) ? rawPackets : {};
  let packetCount = 0;
  for (const items of Object.values(packetsMap)) {
    if (Array.isArray(items)) packetCount += items.length;
  }
  return {
    output: expandHomePath(outputPath),
    schema_version: result["schema_version"],
    bucket_count: result["bucket_count"] ?? Object.keys(packetsMap).length,
    buckets: Object.keys(packetsMap).sort(compareCodePoint),
    packet_count: packetCount,
    jev_enabled: Boolean(result["jev_enabled"]),
    windows: result["windows"] ?? {},
  };
}

export interface DiagnoseCaveat {
  code: string;
  severity: string;
  message: string;
}

export function jevUnavailableCaveat(message: string): DiagnoseCaveat {
  return { code: "jev_unavailable", severity: "warning", message };
}

export function buildJevRunner(
  args: ParsedArgs,
  ctx: CliContext,
  evaluator: JevSliceEvaluator = evaluateFlaggedSlice,
): readonly [AsyncJevSliceRunner | null, DiagnoseCaveat[], string[]] {
  if (!boolArg(args, "run_jev")) return [null, [], []];
  const config = appConfig(args);
  let key: string;
  try {
    key = apiKey(config.labelsTypesafeKeyCommand, ctx.typesafe);
  } catch (err) {
    if (err instanceof JevUnavailableError) {
      return [null, [jevUnavailableCaveat(err.message)], []];
    }
    throw err;
  }
  const rejected: string[] = [];
  const runner: AsyncJevSliceRunner = async (actionId, items) => {
    if (rejected.length === 0) {
      try {
        return (await evaluator(actionId, items, { key })) as RowRecord;
      } catch (err) {
        if (err instanceof JevUnavailableError) rejected.push(err.message);
        else throw err;
      }
    }
    return { action_id: actionId, status: "unavailable", reason: rejected[0]! };
  };
  return [runner, [], rejected];
}
