/**
 * Signal support registry loader, service aliasing, and ClickHouse DDL/SQL builders.
 *
 * Exact TypeScript port of `src/agent_introspection/facts/registry.py`.
 */

import { sqlString } from "../core/clickhouse";
import { ConfigurationError } from "../core/config";
import { parseToml } from "../core/toml";
import { asStringMap, parseRegistry } from "./registry-parse";
import {
  DATABASE,
  ENABLED_HARNESSES,
  HARNESS_GROUPS,
  REACHES,
  REGISTRY_FILE,
  SERVICE_ALIASES,
  SOURCE_TABLES,
  readRegistryText,
  requireCondition,
  type Registry,
  type RegistryRow,
} from "./registry-types";

export { parseRegistry } from "./registry-parse";
export {
  DATABASE,
  ENABLED_HARNESSES,
  HARNESS_GROUPS,
  REACHES,
  REGISTRY_FILE,
  RegistryError,
  SERVICE_ALIASES,
  SOURCE_TABLES,
  type Registry,
  type RegistryRow,
} from "./registry-types";

let cachedRegistryHarnesses: readonly string[] | null = null;
const parsedRegistryCache = new Map<string, Registry>();

function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function canonicalServiceName(serviceName: string): string {
  return Object.hasOwn(SERVICE_ALIASES, serviceName)
    ? SERVICE_ALIASES[serviceName]!
    : serviceName;
}

export function canonicalServiceSql(expr: string): string {
  const entries = Object.entries(SERVICE_ALIASES);
  if (entries.length === 0) return expr;
  if (entries.length === 1) {
    const [raw, canonical] = entries[0]!;
    return `if((${expr}) = ${sqlString(raw)}, ${sqlString(canonical)}, (${expr}))`;
  }
  const arms = entries
    .map(
      ([raw, canonical]) =>
        `(${expr}) = ${sqlString(raw)}, ${sqlString(canonical)}`,
    )
    .join(", ");
  return `multiIf(${arms}, (${expr}))`;
}

export function serviceNamesWithAliases(
  canonicalNames: Iterable<string>,
): readonly string[] {
  const names = Array.from(canonicalNames);
  const canonicalSet = new Set(names);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    if (!seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  for (const [raw, canonical] of Object.entries(SERVICE_ALIASES)) {
    if (canonicalSet.has(canonical) && !seen.has(raw)) {
      seen.add(raw);
      result.push(raw);
    }
  }
  return result;
}

export function harnessGroupMembers(harness: string): readonly string[] {
  return Object.hasOwn(HARNESS_GROUPS, harness)
    ? HARNESS_GROUPS[harness]!
    : [harness];
}

export function enabledFilter(column = "harness"): string {
  return `${column} IN ${ENABLED_HARNESSES}`;
}

export function registryHarnesses(): readonly string[] {
  if (cachedRegistryHarnesses !== null) return cachedRegistryHarnesses;
  const doc = parseToml(readRegistryText(REGISTRY_FILE));
  const harnesses = asStringMap(doc["harnesses"]);
  const keys = Object.keys(harnesses);
  requireCondition(keys.length > 0, "registry needs [harnesses]");
  cachedRegistryHarnesses = keys;
  return cachedRegistryHarnesses;
}

function parseRegistryText(raw: string): Registry {
  const cached = parsedRegistryCache.get(raw);
  if (cached !== undefined) return cached;
  const parsed = parseRegistry(parseToml(raw));
  if (parsedRegistryCache.size >= 4) {
    const oldest = parsedRegistryCache.keys().next().value;
    if (oldest !== undefined) parsedRegistryCache.delete(oldest);
  }
  parsedRegistryCache.set(raw, parsed);
  return parsed;
}

export function loadRegistry(): Registry {
  return parseRegistryText(readRegistryText(REGISTRY_FILE));
}

export function enabledHarnesses(
  registry: Registry,
  enabled: readonly string[] | null,
): readonly string[] {
  const allHarnesses = Object.keys(registry.harnesses);
  if (enabled === null) return allHarnesses;
  const unknown = enabled.filter(
    (key) =>
      !Object.hasOwn(registry.harnesses, key) &&
      !Object.hasOwn(HARNESS_GROUPS, key),
  );
  if (unknown.length > 0) {
    const known = [...allHarnesses, ...Object.keys(HARNESS_GROUPS)].join(", ");
    throw new ConfigurationError(
      `harnesses.enabled: unknown harness ${unknown.join(", ")}; known: ${known}`,
    );
  }
  const chosen = new Set<string>();
  for (const key of enabled) {
    for (const member of harnessGroupMembers(key)) {
      chosen.add(member);
    }
  }
  return allHarnesses.filter((harness) => chosen.has(harness));
}

export function harnessRows(
  registry: Registry,
  enabled: readonly string[],
): RegistryRow[] {
  const enabledSet = new Set(enabled);
  return Object.entries(registry.harnesses).map(([harness, label]) => ({
    harness,
    label,
    enabled: enabledSet.has(harness) ? 1 : 0,
  }));
}

export function hiddenSignals(
  registry: Registry,
  enabled: readonly string[],
): RegistryRow[] {
  const enabledSet = new Set(enabled);
  const hidden: RegistryRow[] = [];
  for (const signal of registry.signals) {
    const byNote = new Map<string, string[]>();
    for (const row of registry.support) {
      if (
        row["signal"] === signal["signal"] &&
        enabledSet.has(String(row["harness"])) &&
        !REACHES.has(String(row["alignment"]))
      ) {
        const note = String(row["note"]);
        const labels = byNote.get(note) ?? [];
        labels.push(String(row["harness_label"]));
        byNote.set(note, labels);
      }
    }
    for (const [note, labels] of byNote.entries()) {
      hidden.push({
        signal: signal["signal"]!,
        view: signal["view"]!,
        title: signal["title"]!,
        missing: labels.join(", "),
        note,
      });
    }
  }
  return hidden;
}

export function registryStatements(
  registry: Registry,
  enabled: readonly string[],
): string[] {
  const tables: readonly (readonly [string, readonly RegistryRow[]])[] = [
    ["harnesses", harnessRows(registry, enabled)],
    ["signals", registry.signals],
    ["signal_routes", registry.routes],
    ["signal_support", registry.support],
    ["signal_strays", registry.strays],
    ["signal_exclusions", registry.excluded],
  ];
  return tables
    .filter(([, rows]) => rows.length > 0)
    .map(([table, rows]) => {
      const payload = rows.map((row) => JSON.stringify(row)).join("\n");
      return `INSERT INTO ${DATABASE}.${table} SELECT * FROM format(JSONEachRow, ${sqlString(payload)})`;
    });
}

export function routeCheckStatements(registry: Registry): string[] {
  const seen = new Set<string>();
  const pairs: (readonly [string, string])[] = [];
  for (const row of [...registry.routes, ...registry.strays]) {
    const source = String(row["source"]);
    const match = String(row["match"]);
    const key = `${source}\u0000${match}`;
    if (!seen.has(key)) {
      seen.add(key);
      pairs.push([source, match]);
    }
  }
  const sorted = [...pairs].sort(
    (a, b) => compareCodePoints(a[0], b[0]) || compareCodePoints(a[1], b[1]),
  );
  return sorted.map(
    ([source, match]) =>
      `SELECT countIf(${match}) FROM ${DATABASE}.${SOURCE_TABLES[source]!} WHERE 0 FORMAT Null`,
  );
}
