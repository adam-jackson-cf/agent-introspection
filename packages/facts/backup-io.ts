import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import type { SqlRunner } from "../core/clickhouse";
import { dataDir } from "../core/config";
import {
  BACKUP_FORMAT,
  BACKUP_TABLES,
  INSERT_BATCH_SIZE,
  type BackupTable,
} from "./backup-manifest";
import { DATABASE } from "./registry";
import { formatUtcDateTime } from "./schema-ddl";

export * from "./backup-manifest";

export interface StagedTableEntry {
  readonly file: string;
  readonly name: string;
  readonly rows: number;
  readonly time_column: string;
}

export function expandBackupPath(inputPath: string): string {
  if (inputPath === "~") return resolve(homedir());
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return resolve(join(homedir(), inputPath.slice(2)));
  }
  return resolve(inputPath);
}

export function defaultBackupDir(): string {
  return join(dataDir(), "backups");
}

export function exportQuery(table: BackupTable, cutoff: Date): string {
  const cutoffSql = formatUtcDateTime(cutoff);
  return (
    `SELECT * FROM ${DATABASE}.${table.name} FINAL ` +
    `WHERE ${table.time_column} < toDateTime64('${cutoffSql}', ${table.precision}, 'UTC') ` +
    `FORMAT ${BACKUP_FORMAT}`
  );
}

export function historyBoundsQuery(): string {
  const branches = BACKUP_TABLES.map(
    (table) =>
      `SELECT '${table.name}' AS table, count() AS rows, ` +
      `toUnixTimestamp(toDateTime(min(${table.time_column}))) AS oldest_ts ` +
      `FROM ${DATABASE}.${table.name} FINAL HAVING count() > 0`,
  );
  return `SELECT table, rows, oldest_ts FROM (${branches.join(" UNION ALL ")}) FORMAT JSONEachRow`;
}

export function protectedCountsQuery(cutoff: Date): string {
  const cutoffSql = formatUtcDateTime(cutoff);
  const branches = BACKUP_TABLES.map(
    (table) =>
      `SELECT '${table.name}' AS table, count() AS rows ` +
      `FROM ${DATABASE}.${table.name} FINAL ` +
      `WHERE ${table.time_column} < toDateTime64('${cutoffSql}', ${table.precision}, 'UTC')`,
  );
  return `SELECT table, rows FROM (${branches.join(" UNION ALL ")}) FORMAT JSONEachRow`;
}

const WRITE_CHUNK_LINES = 512;

function writeJsonlStreamed(destPath: string, output: string): number {
  const tmpPath = `${destPath}.${process.pid}.tmp`;
  const fd = openSync(tmpPath, "w", 0o600);
  let rows = 0;
  try {
    let pos = 0;
    const len = output.length;
    const chunk: string[] = [];
    while (pos < len) {
      let nl = output.indexOf("\n", pos);
      if (nl === -1) nl = len;
      const line =
        nl > pos && output.charCodeAt(nl - 1) === 13
          ? output.slice(pos, nl - 1)
          : output.slice(pos, nl);
      if (line.trim() !== "") {
        chunk.push(line);
        rows += 1;
        if (chunk.length >= WRITE_CHUNK_LINES) {
          writeSync(fd, `${chunk.join("\n")}\n`, null, "utf8");
          chunk.length = 0;
        }
      }
      pos = nl + 1;
    }
    if (chunk.length > 0) {
      writeSync(fd, `${chunk.join("\n")}\n`, null, "utf8");
    }
  } catch (error) {
    closeSync(fd);
    try {
      unlinkSync(tmpPath);
    } catch {
      void tmpPath;
    }
    throw error;
  }
  closeSync(fd);
  renameSync(tmpPath, destPath);
  return rows;
}

export async function stageTables(
  run: SqlRunner,
  staging: string,
  cutoff: Date,
): Promise<StagedTableEntry[]> {
  const entries: StagedTableEntry[] = [];
  for (const table of BACKUP_TABLES) {
    const output = await run(exportQuery(table, cutoff));
    const filename = `${table.name}.jsonl`;
    const rows = writeJsonlStreamed(join(staging, filename), output);
    entries.push({
      file: filename,
      name: table.name,
      rows,
      time_column: table.time_column,
    });
  }
  return entries;
}

export function publishStaged(
  staging: string,
  target: string,
  filenames: readonly string[],
): void {
  const previous = join(staging, ".previous");
  mkdirSync(previous);
  const movedPrev: string[] = [];
  const published: string[] = [];
  try {
    for (const name of filenames) {
      const dest = join(target, name);
      if (existsSync(dest)) {
        renameSync(dest, join(previous, name));
        movedPrev.push(name);
      }
      renameSync(join(staging, name), dest);
      published.push(name);
    }
  } catch (error) {
    for (const name of published) {
      const dest = join(target, name);
      if (existsSync(dest)) unlinkSync(dest);
    }
    for (const name of movedPrev) {
      renameSync(join(previous, name), join(target, name));
    }
    throw error;
  }
}

export async function insertBatches(
  run: SqlRunner,
  table: string,
  lines: readonly string[],
): Promise<void> {
  for (let start = 0; start < lines.length; start += INSERT_BATCH_SIZE) {
    const batch = lines.slice(start, start + INSERT_BATCH_SIZE).join("\n");
    await run(
      `INSERT INTO ${DATABASE}.${table} FORMAT ${BACKUP_FORMAT}\n${batch}`,
    );
  }
}
