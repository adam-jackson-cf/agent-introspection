/**
 * Atomic ClickHouse facts backup and manifest-verified restore.
 *
 * Exact async TypeScript port of `src/agent_introspection/facts/backup.py`.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { SqlRunner } from "../core/clickhouse";
import { atomicWrite } from "../core/config-writers";
import {
  BACKUP_FORMAT,
  BackupError,
  DEFAULT_RETENTION_DAYS,
  MANIFEST_NAME,
  SCHEMA_VERSION,
  expandBackupPath,
  formatUtcIso,
  insertBatches,
  isDir,
  loadManifest,
  publishStaged,
  readTableRows,
  stageTables,
  validateNonNegativeInt,
  type StagedTableEntry,
} from "./backup-io";
import { DATABASE } from "./registry";

export * from "./backup-io";
export * from "./backup-status";

const MS_PER_DAY = 86_400_000;

export interface BackupFactsOptions {
  readonly olderThanDays?: number | undefined;
  readonly now?: Date | undefined;
}

export interface BackupFactsResult {
  readonly backup_dir: string;
  readonly manifest: string;
  readonly schema_version: string;
  readonly created_at: string;
  readonly cutoff_utc: string;
  readonly older_than_days: number;
  readonly rows: Record<string, number>;
  readonly total_rows: number;
}

export interface RestoreFactsResult {
  readonly source_dir: string;
  readonly schema_version: string;
  readonly cutoff_utc: string;
  readonly rows: Record<string, number>;
  readonly total_rows: number;
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
    for (const key of Object.keys(value).sort()) {
      out[key] = sortJsonValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Export facts tables older than `olderThanDays` into an atomic manifest-backed directory. */
export async function backupFacts(
  run: SqlRunner,
  targetDir: string,
  options: BackupFactsOptions = {},
): Promise<BackupFactsResult> {
  const days = validateNonNegativeInt(
    options.olderThanDays ?? DEFAULT_RETENTION_DAYS,
    "older_than_days",
  );
  const moment = options.now ?? new Date();
  const cutoff = new Date(moment.getTime() - days * MS_PER_DAY);
  const target = expandBackupPath(targetDir);
  mkdirSync(target, { recursive: true });

  const staging = mkdtempSync(join(target, ".backup-staging-"));
  const createdIso = formatUtcIso(moment);
  const cutoffIso = formatUtcIso(cutoff);
  let tableEntries: StagedTableEntry[];
  try {
    tableEntries = await stageTables(run, staging, cutoff);
    const manifest = {
      backup_format: BACKUP_FORMAT,
      created_at: createdIso,
      cutoff_utc: cutoffIso,
      database: DATABASE,
      older_than_days: days,
      schema_version: SCHEMA_VERSION,
      tables: tableEntries,
    };
    atomicWrite(
      join(staging, MANIFEST_NAME),
      `${JSON.stringify(sortJsonValue(manifest), null, 2)}\n`,
      0o600,
    );
    const filenames = [
      ...tableEntries.map((entry) => entry.file),
      MANIFEST_NAME,
    ];
    publishStaged(staging, target, filenames);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }

  const rows: Record<string, number> = {};
  let totalRows = 0;
  for (const entry of tableEntries) {
    rows[entry.name] = entry.rows;
    totalRows += entry.rows;
  }
  return {
    backup_dir: target,
    manifest: join(target, MANIFEST_NAME),
    schema_version: SCHEMA_VERSION,
    created_at: createdIso,
    cutoff_utc: cutoffIso,
    older_than_days: days,
    rows,
    total_rows: totalRows,
  };
}

/** Validate and restore a manifest-backed facts backup directory into ClickHouse. */
export async function restoreFacts(
  run: SqlRunner,
  sourceDir: string,
): Promise<RestoreFactsResult> {
  const source = expandBackupPath(sourceDir);
  if (!isDir(source)) {
    throw new BackupError(`backup directory does not exist: ${source}`);
  }
  const manifest = loadManifest(join(source, MANIFEST_NAME));
  const payloads = manifest.tables.map((entry) => ({
    entry,
    lines: readTableRows(source, entry),
  }));
  const restored: Record<string, number> = {};
  let totalRows = 0;
  for (const { entry, lines } of payloads) {
    if (lines.length > 0) {
      await insertBatches(run, entry.name, lines);
    }
    restored[entry.name] = lines.length;
    totalRows += lines.length;
  }
  return {
    source_dir: source,
    schema_version: manifest.schema_version,
    cutoff_utc: formatUtcIso(manifest.cutoff_utc),
    rows: restored,
    total_rows: totalRows,
  };
}

export const backup = backupFacts;
export const restore = restoreFacts;
