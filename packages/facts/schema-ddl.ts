/**
 * Loader DDL, command-shape SQL rendering, and backfill window statement builders.
 *
 * Parity port of loader/select/backfill builders from `src/agent_introspection/facts/schema.py`.
 */

import { sqlString } from "../core/clickhouse";
import { fill, sqlParts as commandShapeSqlParts } from "../core/command-shape";
import { canonicalServiceSql, registryHarnesses } from "./registry";
import {
  BACKFILL_WINDOW_MS,
  BACKFILL_WINDOWS,
  DATABASE,
  LOAD_SETTINGS,
  LOADER_RETRY_SETTINGS,
  LOADERS,
  MINUTE_SCHEDULE,
  SELECT_FILES,
  SWEEP_RETRY_SETTINGS,
  type Loader,
} from "./schema-constants";
import { redactSqlParts } from "./schema-redact";
import { loadSqlAsset } from "./sql-assets";

const selectTemplateCache = new Map<string, string>();

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Format a Date as ClickHouse UTC datetime (`YYYY-MM-DD HH:MM:SS`). */
export function formatUtcDateTime(dt: Date): string {
  return (
    `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())} ` +
    `${pad2(dt.getUTCHours())}:${pad2(dt.getUTCMinutes())}:${pad2(dt.getUTCSeconds())}`
  );
}

/** Render an arbitrary SQL asset with `{placeholder}` substitutions. */
export function renderSql(
  fileName: string,
  values: Readonly<Record<string, string>> = {},
): string {
  const template = loadSqlAsset(fileName);
  return Object.keys(values).length === 0 ? template : fill(template, values);
}

export function commandShapeSql(): string {
  return fill(loadSqlAsset("command_shape.sql"), commandShapeSqlParts());
}

function renderSelectTemplate(selectFile: string): string {
  const raw = loadSqlAsset(selectFile);
  const key = `${selectFile}\u0000${raw}`;
  const cached = selectTemplateCache.get(key);
  if (cached !== undefined) return cached;
  let select = raw;
  if (select.includes("{command_shape}")) {
    select = fill(select, {
      command_shape: commandShapeSql().replace(/\n+$/, ""),
    });
  }
  const services = registryHarnesses().map(sqlString).join(", ");
  const values: Record<string, string> = {
    services,
    window: "{window}",
    canonical_log_service: canonicalServiceSql(
      "resource.`service.name`::String",
    ),
    canonical_span_service: canonicalServiceSql(
      "distributed_signoz_index_v3.serviceName",
    ),
    ...redactSqlParts(),
  };
  const rendered = fill(select, values);
  selectTemplateCache.set(key, rendered);
  return rendered;
}

export function renderSelect(selectFile: string, window: string): string {
  return renderSelectTemplate(selectFile).replaceAll("{window}", () => window);
}

export function loaderDdl(loader: Loader): string {
  const retry =
    loader.schedule === MINUTE_SCHEDULE
      ? LOADER_RETRY_SETTINGS
      : SWEEP_RETRY_SETTINGS;
  return (
    `CREATE MATERIALIZED VIEW ${DATABASE}.${loader.name}\n` +
    `REFRESH ${loader.schedule}\n` +
    `SETTINGS ${retry}\n` +
    `APPEND TO ${DATABASE}.${loader.target} EMPTY\n` +
    `AS\n${renderSelect(loader.select_file, loader.window).trimEnd()}\n` +
    `SETTINGS ${LOAD_SETTINGS}`
  );
}

export function loaderStatements(): string[] {
  return LOADERS.map(loaderDdl);
}

export function backfillWindows(start: Date, end: Date): [Date, Date][] {
  const windows: [Date, Date][] = [];
  let lowerMs = start.getTime();
  const endMs = end.getTime();
  while (lowerMs < endMs) {
    const upperMs = Math.min(lowerMs + BACKFILL_WINDOW_MS, endMs);
    windows.push([new Date(lowerMs), new Date(upperMs)]);
    lowerMs = upperMs;
  }
  return windows;
}

export function backfillStatement(
  target: string,
  lower: Date,
  upper: Date,
): string {
  const template = BACKFILL_WINDOWS[target];
  const selectFile = SELECT_FILES[target];
  if (template === undefined || selectFile === undefined) {
    throw new Error(`unknown backfill target: ${target}`);
  }
  const window = fill(template, {
    start: formatUtcDateTime(lower),
    end: formatUtcDateTime(upper),
  });
  return (
    `INSERT INTO ${DATABASE}.${target}\n` +
    `${renderSelect(selectFile, window)}\n` +
    `SETTINGS ${LOAD_SETTINGS}`
  );
}
