/**
 * Retention coverage and backup freshness audit for ClickHouse facts backups.
 *
 * Exact async TypeScript port of `backup_status` in `src/agent_introspection/facts/backup.py`.
 */

import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";

import type { SqlRunner } from "../core/clickhouse";
import * as io from "./backup-io";
import type { LoadedManifest } from "./backup-io";

const MS_PER_DAY = 86_400_000;

export interface BackupStatusOptions {
  readonly retentionDays?: number | undefined;
  readonly maxAgeDays?: number | undefined;
  readonly now?: Date | undefined;
}

export interface IncompleteTableCount {
  readonly live_rows: number;
  readonly backup_rows: number;
}

export interface BackupStatusResult {
  readonly needs_backup: boolean;
  readonly has_recent_backup: boolean;
  readonly latest_backup_is_recent: boolean;
  readonly incomplete_tables: Record<string, IncompleteTableCount>;
  readonly retention_days: number;
  readonly max_age_days: number;
  readonly oldest_ts: string | null;
  readonly tables_past_retention: string[];
  readonly backup_dir: string;
  readonly latest_backup_at: string | null;
  readonly latest_manifest: string | null;
}

interface RetentionScope {
  readonly minCreatedAt: Date;
  readonly retentionDays: number;
  readonly retentionCutoff: Date;
  readonly pastRetention: readonly string[];
  readonly oldestTs: Date | null;
}

type ManifestCandidate = readonly [string, LoadedManifest];

async function oldestTableTimestamps(
  run: SqlRunner,
): Promise<Map<string, Date>> {
  const output = await run(io.historyBoundsQuery());
  const oldest = new Map<string, Date>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as Record<string, unknown>;
    const table = String(row["table"] ?? "");
    const rows = Number(row["rows"] ?? 0);
    const epoch = Number(row["oldest_ts"] ?? 0);
    if (io.KNOWN_BACKUP_TABLES.has(table) && rows > 0 && epoch > 0) {
      oldest.set(table, new Date(epoch * 1000));
    }
  }
  return oldest;
}

function manifestCandidates(backupDir: string): string[] {
  if (!io.isDir(backupDir)) return [];
  const candidates: string[] = [];
  const direct = join(backupDir, io.MANIFEST_NAME);
  if (io.isFile(direct)) candidates.push(direct);
  // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
  const children = readdirSync(backupDir).sort();
  for (const name of children) {
    if (name.startsWith(".")) continue;
    const child = join(backupDir, name);
    const nested = join(child, io.MANIFEST_NAME);
    if (io.isDir(child) && io.isFile(nested)) {
      candidates.push(nested);
    }
  }
  return candidates;
}

async function liveProtectedCounts(
  run: SqlRunner,
  cutoff: Date,
): Promise<Map<string, number>> {
  const output = await run(io.protectedCountsQuery(cutoff));
  const counts = new Map<string, number>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line) as Record<string, unknown>;
    const table = String(row["table"] ?? "");
    if (io.KNOWN_BACKUP_TABLES.has(table)) {
      counts.set(table, Number(row["rows"] ?? 0));
    }
  }
  return counts;
}

function incompleteTables(
  manifest: LoadedManifest,
  liveCounts: ReadonlyMap<string, number>,
): Record<string, IncompleteTableCount> {
  const manifestRows = new Map(
    manifest.tables.map((entry) => [entry.name, entry.rows]),
  );
  // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
  const entries = Array.from(liveCounts.entries()).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const result: Record<string, IncompleteTableCount> = {};
  for (const [table, liveRows] of entries) {
    const backupRows = manifestRows.get(table) ?? 0;
    if (liveRows > backupRows) {
      result[table] = { live_rows: liveRows, backup_rows: backupRows };
    }
  }
  return result;
}

function manifestCoversRetention(
  manifest: LoadedManifest,
  scope: RetentionScope,
): boolean {
  const minCutoffMs =
    manifest.created_at.getTime() - scope.retentionDays * MS_PER_DAY;
  if (manifest.cutoff_utc.getTime() < minCutoffMs) return false;
  if (scope.pastRetention.length === 0) return true;
  const manifestTables = new Set(manifest.tables.map((entry) => entry.name));
  if (!scope.pastRetention.every((table) => manifestTables.has(table))) {
    return false;
  }
  if (
    scope.oldestTs !== null &&
    manifest.cutoff_utc.getTime() <= scope.oldestTs.getTime()
  ) {
    return false;
  }
  return true;
}

function validManifests(backupDir: string): ManifestCandidate[] {
  const valid: ManifestCandidate[] = [];
  for (const candidate of manifestCandidates(backupDir)) {
    let manifest: LoadedManifest;
    try {
      manifest = io.loadManifest(candidate);
    } catch (error) {
      if (error instanceof io.BackupError || error instanceof Error) continue;
      throw error;
    }
    const parentDir = dirname(candidate);
    if (
      !manifest.tables.every((entry) => io.isFile(join(parentDir, entry.file)))
    ) {
      continue;
    }
    valid.push([candidate, manifest]);
  }
  return valid;
}

function newestManifest(
  manifests: readonly ManifestCandidate[],
): ManifestCandidate | null {
  let newest: ManifestCandidate | null = null;
  for (const candidate of manifests) {
    if (
      newest === null ||
      candidate[1].created_at.getTime() > newest[1].created_at.getTime()
    ) {
      newest = candidate;
    }
  }
  return newest;
}

interface SelectionResult {
  readonly latest: ManifestCandidate | null;
  readonly hasQualifying: boolean;
  readonly isRecent: boolean;
  readonly incomplete: Record<string, IncompleteTableCount>;
}

type LiveCountsFn = (cutoff: Date) => Promise<Map<string, number>>;

function sortedStrings(values: Iterable<string>): string[] {
  const copy = Array.from(values);
  // oxlint-disable-next-line unicorn/no-array-sort -- Node 18 compatibility
  copy.sort();
  return copy;
}

function minDate(dates: Iterable<Date>): Date | null {
  let oldest: Date | null = null;
  for (const ts of dates) {
    if (oldest === null || ts.getTime() < oldest.getTime()) oldest = ts;
  }
  return oldest;
}

function makeCachedCounts(fn: LiveCountsFn | null): LiveCountsFn {
  const cache = new Map<number, Map<string, number>>();
  return async (cutoff: Date): Promise<Map<string, number>> => {
    if (fn === null) return new Map();
    const key = cutoff.getTime();
    const existing = cache.get(key);
    if (existing !== undefined) return existing;
    const loaded = await fn(cutoff);
    cache.set(key, loaded);
    return loaded;
  };
}

async function checkManifestIncomplete(
  manifest: LoadedManifest,
  scope: RetentionScope,
  countsFor: LiveCountsFn,
): Promise<Record<string, IncompleteTableCount>> {
  if (scope.pastRetention.length === 0) return {};
  const liveCutoff =
    manifest.cutoff_utc.getTime() >= scope.retentionCutoff.getTime()
      ? manifest.cutoff_utc
      : scope.retentionCutoff;
  const liveCounts = await countsFor(liveCutoff);
  return liveCounts.size > 0 ? incompleteTables(manifest, liveCounts) : {};
}

async function selectBackupManifest(
  backupDir: string,
  scope: RetentionScope,
  liveCountsForCutoff: LiveCountsFn | null,
): Promise<SelectionResult> {
  const valid = validManifests(backupDir);
  const countsFor = makeCachedCounts(liveCountsForCutoff);
  const qualifying: ManifestCandidate[] = [];
  const incompleteMap = new Map<string, Record<string, IncompleteTableCount>>();
  for (const [candidate, manifest] of valid) {
    const fresh = manifest.created_at.getTime() >= scope.minCreatedAt.getTime();
    if (!fresh || !manifestCoversRetention(manifest, scope)) continue;
    const missing = await checkManifestIncomplete(manifest, scope, countsFor);
    if (Object.keys(missing).length > 0) {
      incompleteMap.set(candidate, missing);
    } else {
      qualifying.push([candidate, manifest]);
    }
  }
  const latestQualifying = newestManifest(qualifying);
  const latest = latestQualifying ?? newestManifest(valid);
  const isRecent =
    latest !== null &&
    latest[1].created_at.getTime() >= scope.minCreatedAt.getTime();
  const incomplete =
    latestQualifying === null && latest !== null
      ? (incompleteMap.get(latest[0]) ?? {})
      : {};
  return {
    latest,
    hasQualifying: latestQualifying !== null,
    isRecent,
    incomplete,
  };
}

/** Audit whether tables past retention are covered by a recent complete backup. */
export async function backupStatus(
  run: SqlRunner,
  backupDir: string,
  options: BackupStatusOptions = {},
): Promise<BackupStatusResult> {
  const retention = io.validateNonNegativeInt(
    options.retentionDays ?? io.DEFAULT_RETENTION_DAYS,
    "retention_days",
  );
  const maxAge = io.validateNonNegativeInt(
    options.maxAgeDays ?? io.DEFAULT_MAX_AGE_DAYS,
    "max_age_days",
  );
  const moment = options.now ?? new Date();
  const oldestByTable = await oldestTableTimestamps(run);
  const retentionCutoff = new Date(moment.getTime() - retention * MS_PER_DAY);
  const pastRetention = sortedStrings(
    Array.from(oldestByTable.entries())
      .filter(([, oldest]) => oldest.getTime() < retentionCutoff.getTime())
      .map(([table]) => table),
  );
  const oldestTs = minDate(oldestByTable.values());
  const resolvedDir = io.expandBackupPath(backupDir);
  const scope: RetentionScope = {
    minCreatedAt: new Date(moment.getTime() - maxAge * MS_PER_DAY),
    retentionDays: retention,
    retentionCutoff,
    pastRetention,
    oldestTs,
  };
  const liveCountsFn: LiveCountsFn | null =
    pastRetention.length > 0 ? (c) => liveProtectedCounts(run, c) : null;
  const sel = await selectBackupManifest(resolvedDir, scope, liveCountsFn);
  return {
    needs_backup: pastRetention.length > 0,
    has_recent_backup: sel.hasQualifying,
    latest_backup_is_recent: sel.isRecent,
    incomplete_tables: sel.incomplete,
    retention_days: retention,
    max_age_days: maxAge,
    oldest_ts: oldestTs !== null ? io.formatUtcIso(oldestTs) : null,
    tables_past_retention: pastRetention,
    backup_dir: resolvedDir,
    latest_backup_at:
      sel.latest !== null ? io.formatUtcIso(sel.latest[1].created_at) : null,
    latest_manifest: sel.latest !== null ? sel.latest[0] : null,
  };
}
