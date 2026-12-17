/**
 * Discovery, preview, and idempotent ClickHouse import of local harness trace
 * files.
 *
 * Parity port of `src/agent_introspection/facts/trace_import.py` accepting
 * optional `SqlRunner` and refresh/backfill callbacks so this module has zero
 * circular dependency on `store.ts` or `rollups.ts`.
 */

import { FactsError, type SqlRunner } from "../core/clickhouse";
import { parseAgyFile } from "./trace-import-agy";
import { parseClaudeFile } from "./trace-import-claude";
import { parseCodexFile } from "./trace-import-codex";
import { collectRootFiles, eligibleFiles } from "./trace-import-discover";
import { parseOmpFile } from "./trace-import-omp";
import {
  SUPPORTED_HARNESSES,
  defaultHostName,
  formatTsNs,
  type ParseOptions,
  type ParsedSession,
  type SupportedHarness,
} from "./trace-import-rows";
import {
  DEFAULT_DATABASE,
  DEFAULT_DAYS,
  SCHEMA_VERSION,
  dedupPaths,
  resolveHarnessRoots,
  resolveWindow,
  type ImportOptions,
} from "./trace-import-sources";
import {
  BatchWriter,
  HarnessSummary,
  checkFactsTables,
  fetchExistingSessions,
  refreshAfterImport,
  type ImportCallbacks,
  type ImportReport,
  type RefreshSummary,
} from "./trace-import-writer";

export { parseAgyFile } from "./trace-import-agy";
export { parseClaudeFile } from "./trace-import-claude";
export { parseCodexFile } from "./trace-import-codex";
export { parseOmpFile } from "./trace-import-omp";
export {
  discoverSources,
  discoverTraces,
  type DiscoverReport,
  type HarnessDiscoverReport,
  type HarnessRootReport,
} from "./trace-import-discover";
export {
  DEFAULT_DATABASE,
  DEFAULT_DAYS,
  DEFAULT_ROLLUP_HISTORY_DAYS,
  INSERT_BATCH_ROWS,
  SCHEMA_VERSION,
  defaultSourceRoots,
  parseSourceArg,
  resolveWindow,
  type ImportOptions,
  type SourceOverride,
} from "./trace-import-sources";
export type {
  BackfillDailyRollupsParams,
  HarnessImportSummary,
  ImportCallbacks,
  ImportReport,
  RefreshSummary,
} from "./trace-import-writer";

type ParserFn = (
  filePath: string,
  options: ParseOptions,
) => ParsedSession | null;

const PARSERS: Readonly<Record<SupportedHarness, ParserFn>> = {
  "claude-code": parseClaudeFile,
  codex: parseCodexFile,
  "oh-my-pi": parseOmpFile,
  "antigravity-cli": parseAgyFile,
};

interface RunContext {
  readonly parseOpts: ParseOptions;
  readonly existing: ReadonlySet<string>;
  readonly writer: BatchWriter | null;
  readonly options: ImportOptions;
  readonly progress: ((message: string) => void) | undefined;
}

function tryParseFile(
  parser: ParserFn,
  filePath: string,
  parseOpts: ParseOptions,
): ParsedSession | null {
  try {
    return parser(filePath, parseOpts);
  } catch {
    return null;
  }
}

async function processHarness(
  harness: SupportedHarness,
  files: readonly string[],
  rctx: RunContext,
): Promise<HarnessSummary> {
  const summary = new HarnessSummary(harness);
  const parser = PARSERS[harness];
  const seenInRun = new Set<string>();
  const total = files.length;
  for (let idx = 1; idx <= total; idx += 1) {
    summary.filesScanned += 1;
    const session = tryParseFile(parser, files[idx - 1]!, rctx.parseOpts);
    if (session === null) {
      summary.sessionsEmpty += 1;
      continue;
    }
    summary.sessionsParsed += 1;
    summary.malformedLines += session.malformed_lines;
    const dedupKey = `${session.harness}:${session.session_id}`;
    if (
      !rctx.options.includeExisting &&
      rctx.existing.has(session.session_id) &&
      !seenInRun.has(dedupKey)
    ) {
      summary.sessionsSkippedExisting += 1;
      continue;
    }
    seenInRun.add(dedupKey);
    summary.recordSession(session);
    if (rctx.writer !== null) {
      await rctx.writer.add("spans", session.spans);
      await rctx.writer.add("logs", session.logs);
      await rctx.writer.add("hook_events", session.hook_events);
    }
    if (rctx.progress !== undefined && (idx % 50 === 0 || idx === total)) {
      rctx.progress(`facts import: ${harness} (${idx}/${total} files)`);
    }
  }
  return summary;
}

function minBigInt(a: bigint | null, b: bigint | null): bigint | null {
  if (b === null) return a;
  return a === null || b < a ? b : a;
}

function maxBigInt(a: bigint | null, b: bigint | null): bigint | null {
  if (b === null) return a;
  return a === null || b > a ? b : a;
}

async function collectSummaries(
  options: ImportOptions,
  sinceNs: bigint | null,
  rctx: RunContext,
): Promise<[HarnessSummary[], bigint | null, bigint | null]> {
  const harnesses = options.harnesses ?? SUPPORTED_HARNESSES;
  const maxFiles = options.maxFilesPerHarness ?? 0;
  const summaries: HarnessSummary[] = [];
  let minTsNs: bigint | null = null;
  let maxTsNs: bigint | null = null;
  for (const harness of harnesses) {
    const allFiles: string[] = [];
    for (const [root] of resolveHarnessRoots(harness, options)) {
      allFiles.push(...collectRootFiles(harness, root));
    }
    const { selected } = eligibleFiles(dedupPaths(allFiles), sinceNs, maxFiles);
    const summary = await processHarness(harness, selected, rctx);
    summaries.push(summary);
    minTsNs = minBigInt(minTsNs, summary.minTsNs);
    maxTsNs = maxBigInt(maxTsNs, summary.maxTsNs);
  }
  return [summaries, minTsNs, maxTsNs];
}

function buildImportTotals(
  summaries: readonly HarnessSummary[],
  minTsNs: bigint | null,
  maxTsNs: bigint | null,
): ImportReport["totals"] {
  const spans = summaries.reduce((acc, s) => acc + s.spans, 0);
  const logs = summaries.reduce((acc, s) => acc + s.logs, 0);
  const hookEvents = summaries.reduce((acc, s) => acc + s.hookEvents, 0);
  return {
    files_scanned: summaries.reduce((acc, s) => acc + s.filesScanned, 0),
    sessions_imported: summaries.reduce(
      (acc, s) => acc + s.sessionsImported,
      0,
    ),
    sessions_skipped_existing: summaries.reduce(
      (acc, s) => acc + s.sessionsSkippedExisting,
      0,
    ),
    turns: summaries.reduce((acc, s) => acc + s.turns, 0),
    model_calls: summaries.reduce((acc, s) => acc + s.modelCalls, 0),
    tool_calls: summaries.reduce((acc, s) => acc + s.toolCalls, 0),
    rows: { spans, logs, hook_events: hookEvents },
    total_rows: spans + logs + hookEvents,
    earliest_ts: minTsNs !== null ? formatTsNs(minTsNs) : null,
    latest_ts: maxTsNs !== null ? formatTsNs(maxTsNs) : null,
  };
}

async function prepareExistingSessions(
  run: SqlRunner | null,
  database: string,
  dryRun: boolean,
  includeExisting: boolean,
): Promise<Set<string>> {
  if (run === null) {
    if (!dryRun) {
      throw new FactsError(
        "ClickHouse connection is required unless --dry-run is set",
      );
    }
    return new Set<string>();
  }
  await checkFactsTables(run, database);
  return includeExisting
    ? new Set<string>()
    : fetchExistingSessions(run, database);
}

async function maybeRefreshImport(
  run: SqlRunner | null,
  shouldRefresh: boolean,
  minTsNs: bigint | null,
  now: Date,
  callbacks: ImportCallbacks,
): Promise<RefreshSummary> {
  if (!shouldRefresh || run === null) {
    return { snapshots_refreshed: false, archive_rollups: null };
  }
  return refreshAfterImport(run, minTsNs, now, callbacks);
}

function buildImportWindow(
  options: ImportOptions,
  sinceNs: bigint | null,
  untilNs: bigint | null,
): ImportReport["window"] {
  return {
    days: options.days === undefined ? DEFAULT_DAYS : options.days,
    since: sinceNs !== null ? formatTsNs(sinceNs) : null,
    until: untilNs !== null ? formatTsNs(untilNs) : null,
    max_files_per_harness: options.maxFilesPerHarness ?? 0,
  };
}

function createWriter(
  run: SqlRunner | null,
  dryRun: boolean,
  database: string,
): BatchWriter | null {
  return dryRun || run === null ? null : new BatchWriter(run, database);
}

export async function importTraces(
  run: SqlRunner | null,
  options: ImportOptions = {},
  callbacks: ImportCallbacks = {},
): Promise<ImportReport> {
  const [sinceNs, untilNs] = resolveWindow(options);
  const hostName = defaultHostName(options.hostName);
  const dryRun = options.dryRun === true;
  const includeExisting = options.includeExisting === true;
  const database = callbacks.database ?? DEFAULT_DATABASE;
  const existing = await prepareExistingSessions(
    run,
    database,
    dryRun,
    includeExisting,
  );
  const writer = createWriter(run, dryRun, database);
  const [summaries, minTsNs, maxTsNs] = await collectSummaries(
    options,
    sinceNs,
    {
      parseOpts: { hostName, sinceNs, untilNs },
      existing,
      writer,
      options,
      progress: callbacks.progress,
    },
  );
  if (writer !== null) await writer.flushAll();
  const totals = buildImportTotals(summaries, minTsNs, maxTsNs);
  const shouldRefresh =
    !dryRun && options.refresh !== false && totals.total_rows > 0;
  const refreshInfo = await maybeRefreshImport(
    run,
    shouldRefresh,
    minTsNs,
    options.now ?? new Date(),
    callbacks,
  );
  return {
    schema_version: SCHEMA_VERSION,
    mode: dryRun ? "dry_run" : "import",
    host_name: hostName,
    include_existing: includeExisting,
    window: buildImportWindow(options, sinceNs, untilNs),
    harnesses: summaries.map((s) => s.toDict()),
    totals,
    refresh: refreshInfo,
  };
}
