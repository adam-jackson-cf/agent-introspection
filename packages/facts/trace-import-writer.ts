import { FactsError, type SqlRunner } from "../core/clickhouse";
import { formatTsNs, type ParsedSession } from "./trace-import-rows";
import {
  DEFAULT_ROLLUP_HISTORY_DAYS,
  INSERT_BATCH_ROWS,
} from "./trace-import-sources";

export type TableName = "spans" | "logs" | "hook_events";

export interface BackfillDailyRollupsParams {
  readonly startDate: string;
  readonly endDate: string;
  readonly progress?: ((message: string) => void) | undefined;
  readonly includeRollupDates: boolean;
  readonly tombstoneMissing: boolean;
}

export interface ImportCallbacks {
  readonly progress?: ((message: string) => void) | undefined;
  readonly refreshSnapshots?:
    ((run: SqlRunner) => Promise<void> | void) | undefined;
  readonly backfillDailyRollups?:
    | ((
        run: SqlRunner,
        params: BackfillDailyRollupsParams,
      ) =>
        | Promise<Record<string, unknown> | null>
        | Record<string, unknown>
        | null)
    | undefined;
  readonly database?: string | undefined;
  readonly rollupHistoryDays?: number | undefined;
}

export interface HarnessImportSummary {
  readonly harness: string;
  readonly sub_harnesses: string[];
  readonly files_scanned: number;
  readonly sessions_parsed: number;
  readonly sessions_imported: number;
  readonly sessions_skipped_existing: number;
  readonly sessions_empty: number;
  readonly turns: number;
  readonly model_calls: number;
  readonly tool_calls: number;
  readonly rows: {
    readonly spans: number;
    readonly logs: number;
    readonly hook_events: number;
  };
  readonly malformed_lines: number;
  readonly earliest_ts: string | null;
  readonly latest_ts: string | null;
}

export interface RefreshSummary {
  readonly snapshots_refreshed: boolean;
  readonly archive_rollups: Record<string, unknown> | null;
}

export interface ImportReport {
  readonly schema_version: string;
  readonly mode: "dry_run" | "import";
  readonly host_name: string;
  readonly include_existing: boolean;
  readonly window: {
    readonly days: number | null;
    readonly since: string | null;
    readonly until: string | null;
    readonly max_files_per_harness: number;
  };
  readonly harnesses: HarnessImportSummary[];
  readonly totals: {
    readonly files_scanned: number;
    readonly sessions_imported: number;
    readonly sessions_skipped_existing: number;
    readonly turns: number;
    readonly model_calls: number;
    readonly tool_calls: number;
    readonly rows: {
      readonly spans: number;
      readonly logs: number;
      readonly hook_events: number;
    };
    readonly total_rows: number;
    readonly earliest_ts: string | null;
    readonly latest_ts: string | null;
  };
  readonly refresh: RefreshSummary;
}

export class HarnessSummary {
  readonly harness: string;
  filesScanned = 0;
  sessionsParsed = 0;
  sessionsImported = 0;
  sessionsSkippedExisting = 0;
  sessionsEmpty = 0;
  turns = 0;
  modelCalls = 0;
  toolCalls = 0;
  spans = 0;
  logs = 0;
  hookEvents = 0;
  malformedLines = 0;
  minTsNs: bigint | null = null;
  maxTsNs: bigint | null = null;
  readonly subHarnesses = new Set<string>();

  constructor(harness: string) {
    this.harness = harness;
  }

  noteTs(tsNs: bigint | null): void {
    if (tsNs === null) return;
    if (this.minTsNs === null || tsNs < this.minTsNs) this.minTsNs = tsNs;
    if (this.maxTsNs === null || tsNs > this.maxTsNs) this.maxTsNs = tsNs;
  }

  recordSession(session: ParsedSession): void {
    this.subHarnesses.add(session.harness);
    this.sessionsImported += 1;
    this.turns += session.turns;
    this.modelCalls += session.model_calls;
    this.toolCalls += session.tool_calls;
    this.spans += session.spans.length;
    this.logs += session.logs.length;
    this.hookEvents += session.hook_events.length;
    this.noteTs(session.min_ts_ns);
    this.noteTs(session.max_ts_ns);
  }

  toDict(): HarnessImportSummary {
    return {
      harness: this.harness,
      sub_harnesses: [...this.subHarnesses].sort(),
      files_scanned: this.filesScanned,
      sessions_parsed: this.sessionsParsed,
      sessions_imported: this.sessionsImported,
      sessions_skipped_existing: this.sessionsSkippedExisting,
      sessions_empty: this.sessionsEmpty,
      turns: this.turns,
      model_calls: this.modelCalls,
      tool_calls: this.toolCalls,
      rows: {
        spans: this.spans,
        logs: this.logs,
        hook_events: this.hookEvents,
      },
      malformed_lines: this.malformedLines,
      earliest_ts: this.minTsNs !== null ? formatTsNs(this.minTsNs) : null,
      latest_ts: this.maxTsNs !== null ? formatTsNs(this.maxTsNs) : null,
    };
  }
}

export class BatchWriter {
  private readonly run: SqlRunner;
  private readonly database: string;
  private readonly buf: Record<TableName, string[]> = {
    spans: [],
    logs: [],
    hook_events: [],
  };

  constructor(run: SqlRunner, database: string) {
    this.run = run;
    this.database = database;
  }

  async add(table: TableName, items: readonly object[]): Promise<void> {
    const bucket = this.buf[table];
    for (const item of items) {
      bucket.push(JSON.stringify(item));
      if (bucket.length >= INSERT_BATCH_ROWS) {
        await this.flushTable(table);
      }
    }
  }

  private async flushTable(table: TableName): Promise<void> {
    const bucket = this.buf[table];
    if (bucket.length === 0) return;
    const payload = bucket.join("\n");
    bucket.length = 0;
    await this.run(
      `INSERT INTO ${this.database}.${table} FORMAT JSONEachRow\n${payload}`,
    );
  }

  async flushAll(): Promise<void> {
    for (const table of ["spans", "logs", "hook_events"] as const) {
      await this.flushTable(table);
    }
  }
}

export async function checkFactsTables(
  run: SqlRunner,
  database: string,
): Promise<void> {
  const sql =
    `SELECT name FROM system.tables WHERE database = '${database}' ` +
    "AND name IN ('spans', 'logs', 'hook_events') FORMAT JSONEachRow";
  const found = new Set<string>();
  const output = await run(sql);
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parsed = JSON.parse(line) as { name?: unknown };
    if (typeof parsed.name === "string") found.add(parsed.name);
  }
  const missing = (["spans", "logs", "hook_events"] as const)
    .filter((name) => !found.has(name))
    .sort();
  if (missing.length > 0) {
    throw new FactsError(
      `introspection tables missing (${missing.join(", ")}); ` +
        "run `agent-introspection facts install` or `agent-introspection setup` first",
    );
  }
}

function sinceNsPredicate(sinceNs: bigint | null | undefined): string {
  if (sinceNs === null || sinceNs === undefined || sinceNs <= 0n) return "";
  const iso = new Date(Number(sinceNs / 1_000_000n))
    .toISOString()
    .replace("T", " ")
    .replace("Z", "");
  return ` AND ts >= toDateTime64('${iso}', 9, 'UTC')`;
}

export async function fetchExistingSessions(
  run: SqlRunner,
  database: string,
  sinceNs?: bigint | null,
): Promise<Set<string>> {
  const timeClause = sinceNsPredicate(sinceNs);
  const sql =
    "SELECT DISTINCT sid FROM (" +
    `SELECT attrs_string['session.id'] AS sid FROM ${database}.spans WHERE attrs_string['session.id'] != ''${timeClause} ` +
    "UNION ALL " +
    `SELECT attrs_string['thread.id'] AS sid FROM ${database}.spans WHERE attrs_string['thread.id'] != ''${timeClause} ` +
    "UNION ALL " +
    `SELECT attrs_string['gen_ai.conversation.id'] AS sid FROM ${database}.spans WHERE attrs_string['gen_ai.conversation.id'] != ''${timeClause} ` +
    "UNION ALL " +
    `SELECT attrs_string['conversation.id'] AS sid FROM ${database}.logs WHERE attrs_string['conversation.id'] != ''${timeClause} ` +
    "UNION ALL " +
    `SELECT attrs_string['session.id'] AS sid FROM ${database}.logs WHERE attrs_string['session.id'] != ''${timeClause}` +
    ") FORMAT JSONEachRow";
  const existing = new Set<string>();
  const output = await run(sql);
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parsed = JSON.parse(line) as { sid?: unknown };
    existing.add(typeof parsed.sid === "string" ? parsed.sid : "");
  }
  return existing;
}

function utcDateIso(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export async function refreshAfterImport(
  run: SqlRunner,
  minTsNs: bigint | null,
  now: Date,
  callbacks: ImportCallbacks,
): Promise<RefreshSummary> {
  callbacks.progress?.("facts import: refreshing snapshots and daily rollups");
  let snapshotsRefreshed = false;
  if (callbacks.refreshSnapshots !== undefined) {
    await callbacks.refreshSnapshots(run);
    snapshotsRefreshed = true;
  }
  let archiveResult: Record<string, unknown> | null = null;
  if (minTsNs !== null && callbacks.backfillDailyRollups !== undefined) {
    const oldestDay = utcDateIso(new Date(Number(minTsNs / 1_000_000n)));
    const historyDays =
      callbacks.rollupHistoryDays ?? DEFAULT_ROLLUP_HISTORY_DAYS;
    const archiveEnd = utcDateIso(
      new Date(now.getTime() - (historyDays + 1) * 86_400_000),
    );
    if (oldestDay <= archiveEnd) {
      archiveResult = await callbacks.backfillDailyRollups(run, {
        startDate: oldestDay,
        endDate: archiveEnd,
        progress: callbacks.progress,
        includeRollupDates: false,
        tombstoneMissing: false,
      });
    }
  }
  return {
    snapshots_refreshed: snapshotsRefreshed,
    archive_rollups: archiveResult,
  };
}
