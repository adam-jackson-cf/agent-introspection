import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

export const SCHEMA_VERSION = "agent-introspection.facts-backup/1";
export const BACKUP_FORMAT = "JSONEachRow";
export const MANIFEST_NAME = "manifest.json";
export const DEFAULT_RETENTION_DAYS = 90;
export const DEFAULT_MAX_AGE_DAYS = 30;
export const INSERT_BATCH_SIZE = 1000;

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

export interface BackupTable {
  readonly name: string;
  readonly time_column: string;
  readonly precision: number;
}

export const BACKUP_TABLES: readonly BackupTable[] = [
  { name: "spans", time_column: "ts", precision: 9 },
  { name: "logs", time_column: "ts", precision: 9 },
  { name: "hook_events", time_column: "occurred_at", precision: 6 },
  { name: "prompt_labels", time_column: "ts", precision: 9 },
];

export const KNOWN_BACKUP_TABLES: ReadonlySet<string> = new Set(
  BACKUP_TABLES.map((table) => table.name),
);

export interface ManifestTable {
  readonly name: string;
  readonly file: string;
  readonly rows: number;
}

export interface LoadedManifest {
  readonly schema_version: string;
  readonly created_at: Date;
  readonly cutoff_utc: Date;
  readonly tables: readonly ManifestTable[];
}

const TZ_SUFFIX_RE = /(?:[Zz]|[+-]\d{2}:\d{2})$/;
const pad2 = (n: number): string => String(n).padStart(2, "0");

export function validateNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new BackupError(`${field} must be a non-negative integer`);
  }
  return value;
}

export function parseUtcTimestamp(value: unknown, field: string): Date {
  if (typeof value !== "string" || !value.trim()) {
    throw new BackupError(`${field} must be an ISO-8601 UTC timestamp`);
  }
  if (!TZ_SUFFIX_RE.test(value.trim())) {
    throw new BackupError(`${field} must include a timezone offset or Z`);
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new BackupError(
      `${field} is not a valid ISO-8601 timestamp: ${JSON.stringify(value)}`,
    );
  }
  return new Date(ms);
}

export function formatUtcIso(moment: Date): string {
  return (
    `${moment.getUTCFullYear()}-${pad2(moment.getUTCMonth() + 1)}-${pad2(moment.getUTCDate())}T` +
    `${pad2(moment.getUTCHours())}:${pad2(moment.getUTCMinutes())}:${pad2(moment.getUTCSeconds())}Z`
  );
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

export function isDir(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function parseTableEntry(entry: unknown, seen: Set<string>): ManifestTable {
  if (!isPlainObject(entry)) {
    throw new BackupError("manifest table entry must be a JSON object");
  }
  const name = entry["name"];
  if (typeof name !== "string" || !KNOWN_BACKUP_TABLES.has(name)) {
    throw new BackupError(
      `manifest lists unknown table: ${JSON.stringify(name)}`,
    );
  }
  if (seen.has(name)) {
    throw new BackupError(`manifest lists duplicate table: ${name}`);
  }
  seen.add(name);
  const filename = entry["file"];
  if (
    typeof filename !== "string" ||
    !filename.trim() ||
    basename(filename) !== filename ||
    filename === "." ||
    filename === ".."
  ) {
    throw new BackupError(
      `manifest has invalid filename for ${name}: ${JSON.stringify(filename)}`,
    );
  }
  const rows = validateNonNegativeInt(entry["rows"], `tables[${name}].rows`);
  return { name, file: filename, rows };
}

export function loadManifest(manifestPath: string): LoadedManifest {
  if (!isFile(manifestPath)) {
    throw new BackupError(`backup manifest not found: ${manifestPath}`);
  }
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BackupError(
      `backup manifest is unreadable: ${manifestPath}: ${reason}`,
    );
  }
  if (!isPlainObject(document)) {
    throw new BackupError("backup manifest must be a JSON object");
  }
  const version = document["schema_version"];
  if (version !== SCHEMA_VERSION) {
    throw new BackupError(
      `unsupported backup schema_version ${JSON.stringify(version)}; expected ${JSON.stringify(SCHEMA_VERSION)}`,
    );
  }
  const createdAt = parseUtcTimestamp(document["created_at"], "created_at");
  const cutoffUtc = parseUtcTimestamp(document["cutoff_utc"], "cutoff_utc");
  const rawTables = document["tables"];
  if (!Array.isArray(rawTables) || rawTables.length === 0) {
    throw new BackupError(
      "backup manifest must contain a non-empty tables list",
    );
  }
  const seen = new Set<string>();
  const tables = rawTables.map((item) => parseTableEntry(item, seen));
  return {
    schema_version: version,
    created_at: createdAt,
    cutoff_utc: cutoffUtc,
    tables,
  };
}

function validateJsonlRow(
  entry: ManifestTable,
  line: string,
  lineNum: number,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BackupError(
      `${entry.file} line ${lineNum} is invalid JSON: ${reason}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new BackupError(
      `${entry.file} line ${lineNum} must be a JSON object`,
    );
  }
}

export async function validateTableRowsStreaming(
  sourceDir: string,
  entry: ManifestTable,
): Promise<number> {
  const dataPath = join(sourceDir, entry.file);
  if (!isFile(dataPath)) {
    throw new BackupError(
      `backup data file missing for ${entry.name}: ${dataPath}`,
    );
  }
  const stream = createReadStream(dataPath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let count = 0;
  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (line === "") continue;
      count += 1;
      validateJsonlRow(entry, line, count);
    }
  } catch (error) {
    if (error instanceof BackupError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new BackupError(
      `backup data file unreadable for ${entry.name}: ${reason}`,
    );
  } finally {
    rl.close();
    stream.destroy();
  }
  if (count !== entry.rows) {
    throw new BackupError(
      `${entry.file} has ${count} row(s), but manifest expects ${entry.rows}`,
    );
  }
  return count;
}

export async function streamTableBatches(
  sourceDir: string,
  entry: ManifestTable,
  batchSize: number,
  onBatch: (lines: readonly string[]) => Promise<void>,
): Promise<number> {
  const dataPath = join(sourceDir, entry.file);
  if (!isFile(dataPath)) {
    throw new BackupError(
      `backup data file missing for ${entry.name}: ${dataPath}`,
    );
  }
  const stream = createReadStream(dataPath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let batch: string[] = [];
  let total = 0;
  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (line === "") continue;
      total += 1;
      batch.push(line);
      if (batch.length >= batchSize) {
        await onBatch(batch);
        batch = [];
      }
    }
    if (batch.length > 0) {
      await onBatch(batch);
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return total;
}

export function readTableRows(
  sourceDir: string,
  entry: ManifestTable,
): string[] {
  const dataPath = join(sourceDir, entry.file);
  if (!isFile(dataPath)) {
    throw new BackupError(
      `backup data file missing for ${entry.name}: ${dataPath}`,
    );
  }
  let text: string;
  try {
    text = readFileSync(dataPath, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new BackupError(
      `backup data file unreadable for ${entry.name}: ${reason}`,
    );
  }
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  for (let idx = 0; idx < lines.length; idx += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[idx]!);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new BackupError(
        `${entry.file} line ${idx + 1} is invalid JSON: ${reason}`,
      );
    }
    if (!isPlainObject(parsed)) {
      throw new BackupError(
        `${entry.file} line ${idx + 1} must be a JSON object`,
      );
    }
  }
  if (lines.length !== entry.rows) {
    throw new BackupError(
      `${entry.file} has ${lines.length} row(s), but manifest expects ${entry.rows}`,
    );
  }
  return lines;
}
