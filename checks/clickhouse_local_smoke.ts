import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSeedStatements, SMOKE_HARNESSES } from "./clickhouse_local_seeds";
import {
  buildDdlStatements,
  buildDiagnosisQueries,
  collectSmokeQueries,
  defaultPlaceholders,
  extractDashboardQueries,
  extractViewNames,
  formatMultiqueryBatch,
  stripTrailingFormat,
  substitutePlaceholders,
} from "./clickhouse_local_smoke_queries";
import { isolatedEnvironment } from "./process";

export {
  buildDdlStatements,
  buildDiagnosisQueries,
  buildSeedStatements,
  collectSmokeQueries,
  defaultPlaceholders,
  extractDashboardQueries,
  extractViewNames,
  formatMultiqueryBatch,
  SMOKE_HARNESSES,
  stripTrailingFormat,
  substitutePlaceholders,
};

export interface SmokeFailure {
  readonly name: string;
  readonly stage: string;
  readonly error: string;
  readonly sqlPreview: string;
}

export interface SmokeReport {
  readonly skipped: boolean;
  readonly skipReason: string;
  readonly ddlStatements: number;
  readonly seedStatements: number;
  readonly queriesChecked: number;
  readonly failures: readonly SmokeFailure[];
  readonly passed: boolean;
}

export type SmokeScope = "all" | "views" | "dashboard" | "diagnosis";

export interface SmokeConfig {
  readonly requireBinary?: boolean;
  readonly scope?: SmokeScope;
  readonly includeDashboard?: boolean;
  readonly explainOnly?: boolean;
  readonly keepDir?: string | null;
}

export type SqlExec = (dbDir: string, sql: string) => void;
export type WhichFn = (name: string) => string | null;

export interface SmokeOptions {
  readonly which?: WhichFn;
  readonly executor?: SqlExec;
  readonly dashboardExtractor?: () => Record<string, string>;
}

const defaultWhich: WhichFn = (name) => Bun.which(name);

export function findClickhouseLocal(
  which: WhichFn = defaultWhich,
): string[] | null {
  const clickhouseBin = which("clickhouse");
  if (clickhouseBin) return [clickhouseBin, "local"];
  const localBin = which("clickhouse-local");
  return localBin ? [localBin] : null;
}

export function makeSubprocessExecutor(binaryCmd: readonly string[]): SqlExec {
  const [executable, ...baseArgs] = binaryCmd;
  if (!executable) throw new Error("empty clickhouse binary command");
  return (dbDir: string, sql: string): void => {
    const proc = spawnSync(
      executable,
      [...baseArgs, "--path", dbDir, "--multiquery"],
      {
        input: sql,
        env: isolatedEnvironment(),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    if (proc.error) throw proc.error;
    if (proc.status !== 0) {
      const err =
        (proc.stderr || proc.stdout || "").trim() ||
        `exit code ${String(proc.status)}`;
      throw new Error(err);
    }
  };
}

function previewSql(sql: string, limit = 160): string {
  const compact = sql.trim().replace(/\s+/g, " ");
  return compact.length <= limit ? compact : `${compact.slice(0, limit)}...`;
}

function runLabeledBatch(
  executor: SqlExec,
  dbDir: string,
  items: readonly (readonly [string, string])[],
  stage: string,
  render: (sql: string) => string = (sql) => sql,
): { passed: [string, string][]; failures: SmokeFailure[] } {
  if (items.length === 0) return { passed: [], failures: [] };
  try {
    executor(dbDir, formatMultiqueryBatch(items.map(([, sql]) => render(sql))));
    return { passed: items.map(([name, sql]) => [name, sql]), failures: [] };
  } catch (batchErr) {
    const passed: [string, string][] = [];
    const failures: SmokeFailure[] = [];
    for (const [name, sql] of items) {
      try {
        executor(dbDir, render(sql));
        passed.push([name, sql]);
      } catch (err) {
        failures.push({
          name,
          stage,
          error: err instanceof Error ? err.message : String(err),
          sqlPreview: previewSql(sql),
        });
      }
    }
    if (failures.length === 0) {
      failures.push({
        name: stage,
        stage,
        error: batchErr instanceof Error ? batchErr.message : String(batchErr),
        sqlPreview: previewSql(items[0]![1]),
      });
    }
    return { passed, failures };
  }
}

export function validateQueries(
  executor: SqlExec,
  dbDir: string,
  queries: readonly (readonly [string, string])[],
  explainOnly = false,
): SmokeFailure[] {
  const cleaned: [string, string][] = queries.map(([name, sql]) => [
    name,
    stripTrailingFormat(sql),
  ]);
  const explain = runLabeledBatch(
    executor,
    dbDir,
    cleaned,
    "explain",
    (sql) => `EXPLAIN ${sql}`,
  );
  if (explainOnly || explain.passed.length === 0) return explain.failures;
  const exec = runLabeledBatch(
    executor,
    dbDir,
    explain.passed,
    "execute",
    (sql) => `${sql} FORMAT Null`,
  );
  return [...explain.failures, ...exec.failures];
}

function runStatementBatch(
  executor: SqlExec,
  dbDir: string,
  statements: readonly string[],
  stage: string,
): SmokeFailure[] {
  const items: [string, string][] = [];
  for (let i = 0; i < statements.length; i += 1) {
    const stmt = statements[i]!.trim();
    if (stmt) items.push([`${stage}[${i + 1}]`, stmt]);
  }
  return runLabeledBatch(executor, dbDir, items, stage).failures;
}

function makeReport(
  partial: Partial<Omit<SmokeReport, "passed">>,
): SmokeReport {
  const skipped = partial.skipped ?? false;
  const failures = partial.failures ?? [];
  return {
    skipped,
    skipReason: partial.skipReason ?? "",
    ddlStatements: partial.ddlStatements ?? 0,
    seedStatements: partial.seedStatements ?? 0,
    queriesChecked: partial.queriesChecked ?? 0,
    failures,
    passed: !skipped && failures.length === 0,
  };
}

function runInDir(
  executor: SqlExec,
  dbDir: string,
  config: SmokeConfig,
  dashboardExtractor?: () => Record<string, string>,
): SmokeReport {
  const ddl = buildDdlStatements();
  const ddlFailures = runStatementBatch(executor, dbDir, ddl, "ddl");
  if (ddlFailures.length > 0) {
    return makeReport({ ddlStatements: ddl.length, failures: ddlFailures });
  }
  const seeds = buildSeedStatements();
  const seedFailures = runStatementBatch(executor, dbDir, seeds, "seed");
  if (seedFailures.length > 0) {
    return makeReport({
      ddlStatements: ddl.length,
      seedStatements: seeds.length,
      failures: seedFailures,
    });
  }
  const queries = collectSmokeQueries({
    scope: config.scope ?? "all",
    includeDashboard: config.includeDashboard ?? true,
    ...(dashboardExtractor ? { dashboardExtractor } : {}),
  });
  const failures = validateQueries(
    executor,
    dbDir,
    queries,
    config.explainOnly ?? false,
  );
  return makeReport({
    ddlStatements: ddl.length,
    seedStatements: seeds.length,
    queriesChecked: queries.length,
    failures,
  });
}

function resolveExecutor(
  config: SmokeConfig,
  options: SmokeOptions,
): SqlExec | SmokeReport {
  if (options.executor) return options.executor;
  const binaryCmd = findClickhouseLocal(options.which ?? defaultWhich);
  if (binaryCmd) return makeSubprocessExecutor(binaryCmd);
  const reason =
    "clickhouse local binary not found (install via `brew install clickhouse` or run inside ci-gate container)";
  if (config.requireBinary) {
    return makeReport({
      failures: [
        { name: "binary", stage: "preflight", error: reason, sqlPreview: "" },
      ],
    });
  }
  return makeReport({ skipped: true, skipReason: reason });
}

export function runSmoke(
  config: SmokeConfig = {},
  options: SmokeOptions = {},
): SmokeReport {
  const resolved = resolveExecutor(config, options);
  if (typeof resolved !== "function") return resolved;
  if (config.keepDir) {
    mkdirSync(config.keepDir, { recursive: true });
    return runInDir(
      resolved,
      config.keepDir,
      config,
      options.dashboardExtractor,
    );
  }
  const tmpDir = mkdtempSync(join(tmpdir(), "ch-local-smoke-"));
  try {
    return runInDir(resolved, tmpDir, config, options.dashboardExtractor);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function parseArgs(argv: readonly string[]): SmokeConfig {
  const onlyIdx = argv.indexOf("--only");
  const keepIdx = argv.indexOf("--keep-dir");
  return {
    requireBinary: argv.includes("--require-binary"),
    explainOnly: argv.includes("--explain-only"),
    includeDashboard: !argv.includes("--skip-dashboard"),
    scope:
      onlyIdx >= 0 && argv[onlyIdx + 1]
        ? (argv[onlyIdx + 1] as SmokeScope)
        : "all",
    keepDir: keepIdx >= 0 ? (argv[keepIdx + 1] ?? null) : null,
  };
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  options: SmokeOptions = {},
): number {
  const report = runSmoke(parseArgs(argv), options);
  if (report.skipped) {
    console.log(`checks.clickhouse_local_smoke: SKIP (${report.skipReason})`);
    return 0;
  }
  if (!report.passed) {
    for (const item of report.failures) {
      console.error(
        `FAIL [${item.stage}] ${item.name}: ${item.error}\n  SQL: ${item.sqlPreview}`,
      );
    }
    return report.failures.some((f) => f.stage === "preflight") ? 2 : 1;
  }
  console.log(
    `checks.clickhouse_local_smoke: OK (${report.ddlStatements} DDL, ${report.seedStatements} seed, ${report.queriesChecked} queries checked)`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
