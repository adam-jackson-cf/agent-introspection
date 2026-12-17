/**
 * Route, stray, and exclusion section parsers for the signal support registry.
 */

import {
  SOURCE_TABLES,
  isRecord,
  requireCondition,
  requireText,
  type RegistryRow,
} from "./registry-types";

const SOURCES = Object.keys(SOURCE_TABLES);
const SOURCE_SET = new Set<string>(SOURCES);

export function parseRoutes(
  entries: readonly unknown[],
  harnesses: Readonly<Record<string, string>>,
): { rows: RegistryRow[]; coveredBy: Map<string, readonly string[]> } {
  const rows: RegistryRow[] = [];
  const coveredBy = new Map<string, readonly string[]>();
  for (const raw of entries) {
    requireCondition(isRecord(raw), "route: each entry must be a table");
    const route = requireText(raw, "id", "route");
    requireCondition(!coveredBy.has(route), `duplicate route ${route}`);
    const source = requireText(raw, "source", route);
    requireCondition(
      SOURCE_SET.has(source),
      `${route}: source must be one of ${SOURCES.join(", ")}`,
    );
    const expect = raw["expect"] ?? "rows";
    requireCondition(
      expect === "rows" || expect === "events",
      `${route}: expect must be rows or events`,
    );
    const rawCovered = raw["harnesses"];
    const covered = Array.isArray(rawCovered) ? (rawCovered as string[]) : [];
    requireCondition(
      covered.length > 0 && covered.every((h) => Object.hasOwn(harnesses, h)),
      `${route}: unknown harness`,
    );
    coveredBy.set(route, covered);
    const match = requireText(raw, "match", route);
    const description = requireText(raw, "description", route);
    for (const harness of covered) {
      rows.push({
        route,
        harness,
        harness_label: harnesses[harness]!,
        source,
        match,
        expect,
        description,
      });
    }
  }
  return { rows, coveredBy };
}

export function parseStrays(
  entries: readonly unknown[],
  harnesses: Readonly<Record<string, string>>,
  producers: Readonly<Record<string, string>>,
): RegistryRow[] {
  const rows: RegistryRow[] = [];
  for (const raw of entries) {
    requireCondition(isRecord(raw), "stray: each entry must be a table");
    const stray = requireText(raw, "id", "stray");
    const harness = requireText(raw, "harness", stray);
    requireCondition(
      Object.hasOwn(harnesses, harness) || Object.hasOwn(producers, harness),
      `${stray}: unknown harness`,
    );
    const source = requireText(raw, "source", stray);
    requireCondition(
      SOURCE_SET.has(source),
      `${stray}: source must be one of ${SOURCES.join(", ")}`,
    );
    rows.push({
      stray,
      harness,
      source,
      match: requireText(raw, "match", stray),
      reason: requireText(raw, "reason", stray),
    });
  }
  return rows;
}

export function parseExcluded(
  entries: readonly unknown[],
  harnesses: Readonly<Record<string, string>>,
  views: Readonly<Record<string, string>>,
): RegistryRow[] {
  const harnessNames = Object.keys(harnesses);
  const rows: RegistryRow[] = [];
  for (const raw of entries) {
    requireCondition(isRecord(raw), "excluded: each entry must be a table");
    const signal = requireText(raw, "id", "excluded");
    const view = requireText(raw, "view", signal);
    requireCondition(
      Object.hasOwn(views, view),
      `${signal}: unknown view ${view}`,
    );
    const rawMissing = raw["missing"];
    const missing = Array.isArray(rawMissing) ? (rawMissing as string[]) : [];
    requireCondition(
      missing.every((h) => Object.hasOwn(harnesses, h)),
      `${signal}: unknown harness`,
    );
    const missingSet = new Set(missing);
    requireCondition(
      missingSet.size === harnessNames.length &&
        harnessNames.every((h) => missingSet.has(h)),
      `${signal}: [[excluded]] is for signals no harness produces; list it as a ` +
        "[[signal]] with `not emitted` for the harnesses that lack it",
    );
    rows.push({
      signal,
      view,
      title: requireText(raw, "title", signal),
      missing: missing.map((h) => harnesses[h]!).join(", "),
      reason: requireText(raw, "reason", signal),
    });
  }
  return rows;
}
