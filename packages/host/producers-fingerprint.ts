/**
 * Producer schema fingerprinting, atomic persistence, and baseline drift
 * comparison.
 */

import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { SqlRunner } from "../core/clickhouse";
import { dataDir } from "../core/config";
import { atomicWrite } from "../core/config-writers";
import {
  FINGERPRINT_KINDS,
  FINGERPRINT_LIMIT,
  FINGERPRINT_SCHEMA,
  ProducerError,
  checkDays,
  checkService,
  collect,
  countsOf,
  formatIsoUtcSeconds,
  type Telemetry,
} from "./producers-sql";
import { compareCodePoints, isRecord } from "./profiles-paths";

const SERVICE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export interface FingerprintRecord {
  readonly schema: string;
  readonly service: string;
  readonly days: number;
  readonly span_names: Record<string, number>;
  readonly event_names: Record<string, number>;
  readonly attribute_keys: Record<string, number>;
  readonly truncated: Record<string, number>;
  readonly saved_at?: string;
}

export interface DriftEntry {
  readonly service: string;
  readonly status: "no_baseline" | "invalid_baseline" | "unchanged" | "drifted";
  readonly saved_at: string | null;
  readonly days: number | null;
  readonly added: Record<string, string[]>;
  readonly removed: Record<string, string[]>;
  readonly incomplete: string[];
  readonly error: string | null;
}

export function fingerprintDir(): string {
  return join(dataDir(), "fingerprints");
}

export function fingerprintOf(
  telemetry: Telemetry,
  service: string,
  days: number,
): FingerprintRecord {
  let attrDropped = 0;
  const attributeKeys: Record<string, number> = {};
  for (const [family, names] of Object.entries(telemetry.keys)) {
    attrDropped += names.dropped;
    for (const [name, rows] of Object.entries(countsOf(names))) {
      attributeKeys[`${family}:${name}`] = rows;
    }
  }
  const dropped: Record<string, number> = {
    span_names: telemetry.span_names.dropped,
    event_names: telemetry.event_names.dropped,
    attribute_keys: attrDropped,
  };
  const truncated: Record<string, number> = {};
  for (const [kind, count] of Object.entries(dropped)) {
    if (count > 0) truncated[kind] = count;
  }
  return {
    schema: FINGERPRINT_SCHEMA,
    service,
    days,
    span_names: countsOf(telemetry.span_names),
    event_names: countsOf(telemetry.event_names),
    attribute_keys: attributeKeys,
    truncated,
  };
}

export async function fingerprint(
  run: SqlRunner,
  services: readonly string[],
  days: number,
): Promise<Record<string, FingerprintRecord>> {
  const checkedDays = checkDays(days);
  const out: Record<string, FingerprintRecord> = {};
  for (const service of services) {
    const valid = checkService(service);
    const telemetry = await collect(run, valid, checkedDays, FINGERPRINT_LIMIT);
    out[service] = fingerprintOf(telemetry, service, checkedDays);
  }
  return out;
}

export function fingerprintPath(directory: string, service: string): string {
  if (!SERVICE_FILE_RE.test(service)) {
    throw new ProducerError(
      `service '${service}' cannot name a fingerprint file`,
    );
  }
  return join(directory, `${service}.json`);
}

export function saveFingerprint(
  record: Readonly<FingerprintRecord>,
  directory: string,
  now?: Date,
): string {
  const filePath = fingerprintPath(directory, record.service);
  mkdirSync(directory, { recursive: true });
  const savedAt = formatIsoUtcSeconds(now ?? new Date());
  const payload = `${JSON.stringify({ ...record, saved_at: savedAt }, null, 2)}\n`;
  atomicWrite(filePath, payload, 0o644);
  return filePath;
}

function isFile(target: string): boolean {
  try {
    return existsSync(target) && statSync(target).isFile();
  } catch {
    return false;
  }
}

export function loadFingerprint(
  directory: string,
  service: string,
): FingerprintRecord | null {
  const filePath = fingerprintPath(directory, service);
  if (!isFile(filePath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ProducerError(`${basename(filePath)} is unreadable: ${detail}`);
  }
  const valid =
    isRecord(parsed) &&
    parsed["schema"] === FINGERPRINT_SCHEMA &&
    typeof parsed["days"] === "number" &&
    Number.isInteger(parsed["days"]) &&
    FINGERPRINT_KINDS.every((kind) => isRecord(parsed[kind]));
  if (!valid) {
    throw new ProducerError(
      `${basename(filePath)} is not a ${FINGERPRINT_SCHEMA} fingerprint`,
    );
  }
  return { ...(parsed as unknown as FingerprintRecord) };
}

function emptyNameBuckets(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const kind of FINGERPRINT_KINDS) out[kind] = [];
  return out;
}

function diffKeys(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): string[] {
  return Object.keys(left)
    .filter((key) => !Object.hasOwn(right, key))
    .sort(compareCodePoints);
}

function compareFingerprints(
  saved: FingerprintRecord,
  current: FingerprintRecord,
): Pick<DriftEntry, "status" | "added" | "removed" | "incomplete"> {
  const savedTrunc = isRecord(saved.truncated) ? saved.truncated : {};
  const currentTrunc = current.truncated;
  const added: Record<string, string[]> = {};
  const removed: Record<string, string[]> = {};
  for (const kind of FINGERPRINT_KINDS) {
    added[kind] = Object.hasOwn(savedTrunc, kind)
      ? []
      : diffKeys(current[kind], saved[kind]);
    removed[kind] = Object.hasOwn(currentTrunc, kind)
      ? []
      : diffKeys(saved[kind], current[kind]);
  }
  const changed =
    Object.values(added).some((items) => items.length > 0) ||
    Object.values(removed).some((items) => items.length > 0);
  const incomplete = Array.from(
    new Set([...Object.keys(savedTrunc), ...Object.keys(currentTrunc)]),
  ).sort(compareCodePoints);
  return {
    status: changed ? "drifted" : "unchanged",
    added,
    removed,
    incomplete,
  };
}

export async function driftEntry(
  run: SqlRunner,
  savedDir: string,
  service: string,
): Promise<DriftEntry> {
  const base: DriftEntry = {
    service,
    status: "no_baseline",
    saved_at: null,
    days: null,
    added: emptyNameBuckets(),
    removed: emptyNameBuckets(),
    incomplete: [],
    error: null,
  };
  let saved: FingerprintRecord | null;
  try {
    saved = loadFingerprint(savedDir, service);
  } catch (error) {
    if (error instanceof ProducerError) {
      return { ...base, status: "invalid_baseline", error: error.message };
    }
    throw error;
  }
  if (saved === null) return base;
  const days = Math.trunc(saved.days);
  const telemetry = await collect(run, service, days, FINGERPRINT_LIMIT);
  const current = fingerprintOf(telemetry, service, days);
  return {
    ...base,
    saved_at: typeof saved.saved_at === "string" ? saved.saved_at : null,
    days,
    ...compareFingerprints(saved, current),
  };
}
