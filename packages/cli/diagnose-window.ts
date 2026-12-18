/**
 * Extract JSON loading and `--since`/`--until`/`--as-of` window merging for `diagnose themes`.
 *
 * Parity port of extract-window helpers in `src/agent_introspection/cli/diagnose.py`.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { canonicalizeIsoBound } from "../diagnosis/extract-bridges";
import { expandHomePath } from "../diagnosis/extract-sources";
import { compareCodePoint } from "../diagnosis/sql";
import { isValidIsoDate } from "../diagnosis/theme-runner-window";
import { parseIsoUtc } from "../diagnosis/themes";
import { CliValidationError, optStrArg, type ParsedArgs } from "./args";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function statSafe(filePath: string): ReturnType<typeof statSync> | null {
  try {
    return statSync(filePath);
  } catch {
    return null;
  }
}

export function loadExtractJson(filePath: string): Record<string, unknown> {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(expandHomePath(filePath), "utf8"));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CliValidationError(`failed to read --extract-json: ${msg}`);
  }
  if (!isRecord(raw)) {
    throw new CliValidationError("--extract-json must contain a JSON object");
  }
  return raw;
}

export function loadExtractJsons(
  paths: readonly string[],
): Record<string, unknown>[] {
  const payloads: Record<string, unknown>[] = [];
  for (const entry of paths) {
    const resolved = expandHomePath(entry);
    const st = statSafe(resolved);
    const candidates = st?.isDirectory()
      ? readdirSync(resolved)
          .filter((name) => name.endsWith(".json"))
          .sort(compareCodePoint)
          .map((name) => join(resolved, name))
          .filter((full) => statSafe(full)?.isFile() === true)
      : [resolved];
    for (const candidate of candidates) {
      payloads.push(loadExtractJson(candidate));
    }
  }
  return payloads;
}

export function extractWindowBounds(
  extractData: Readonly<Record<string, unknown>>,
): readonly [string | null, string | null] {
  const rawWindow = extractData["window"];
  const win = isRecord(rawWindow) ? rawWindow : {};
  const since = win["since"];
  let until = win["until"];
  if (!until) {
    const block = extractData["fault_linkage"];
    if (isRecord(block)) until = block["observation_cutoff"];
  }
  return [
    typeof since === "string" && since.trim() ? since : null,
    typeof until === "string" && until.trim() ? until : null,
  ];
}

function parseExtractEpoch(
  value: string,
  endOfDay: boolean,
  name: string,
): readonly [number | null, string] {
  try {
    const canon = canonicalizeIsoBound(value, { endOfDay, fieldName: name });
    return [parseIsoUtc(canon), canon];
  } catch {
    return [parseIsoUtc(value), value];
  }
}

function mergeCliBound(
  name: string,
  cliValue: string,
  extractValues: readonly string[],
  endOfDay: boolean,
): string {
  let canonCli: string;
  try {
    canonCli = canonicalizeIsoBound(cliValue, {
      endOfDay,
      fieldName: `--${name}`,
    });
  } catch {
    throw new CliValidationError(
      `--${name} must be an ISO-8601 timestamp: '${cliValue}'`,
    );
  }
  const cliEpoch = parseIsoUtc(canonCli);
  for (const extractValue of extractValues) {
    const [extEpoch] = parseExtractEpoch(extractValue, endOfDay, name);
    if (extEpoch !== cliEpoch) {
      throw new CliValidationError(
        `--${name} '${cliValue}' does not match --extract-json window ` +
          `${name} '${extractValue}'`,
      );
    }
  }
  return canonCli;
}

export function mergeWindowBound(
  name: string,
  cliValue: string | null,
  extractValues: readonly string[],
  pickMax: boolean,
): string | null {
  const endOfDay = name === "until";
  if (cliValue !== null) {
    return mergeCliBound(name, cliValue, extractValues, endOfDay);
  }
  const parsed: [number, string][] = [];
  for (const val of extractValues) {
    const [epoch, canon] = parseExtractEpoch(val, endOfDay, name);
    if (epoch !== null) parsed.push([epoch, canon]);
  }
  if (parsed.length === 0) return extractValues[0] ?? null;
  let chosen = parsed[0]!;
  for (let i = 1; i < parsed.length; i += 1) {
    const item = parsed[i]!;
    if (pickMax ? item[0] > chosen[0] : item[0] < chosen[0]) chosen = item;
  }
  return chosen[1];
}

export function resolveThemesWindow(
  args: ParsedArgs,
  extractPayloads: readonly Readonly<Record<string, unknown>>[],
): readonly [string | null, string | null] {
  const sinces: string[] = [];
  const untils: string[] = [];
  for (const payload of extractPayloads) {
    const [extSince, extUntil] = extractWindowBounds(payload);
    if (extSince !== null) sinces.push(extSince);
    if (extUntil !== null) untils.push(extUntil);
  }
  return [
    mergeWindowBound("since", optStrArg(args, "since"), sinces, false),
    mergeWindowBound("until", optStrArg(args, "until"), untils, true),
  ];
}

export function parseAsOf(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!isValidIsoDate(trimmed)) {
    throw new CliValidationError(
      `--as-of must be an ISO date (YYYY-MM-DD): '${raw}'`,
    );
  }
  return trimmed;
}
