/**
 * Signal support TOML validation and table parsing helpers.
 *
 * Parity port of the parsing section of `src/agent_introspection/facts/registry.py`.
 */

import { requirements } from "./capabilities-parse";
import { parseExcluded, parseRoutes, parseStrays } from "./registry-sections";
import {
  HARNESS_GROUPS,
  isRecord,
  requireCondition,
  requireText,
  type Registry,
  type RegistryRow,
} from "./registry-types";

const ALIGNMENTS = new Set<string>([
  "aligned",
  "differs",
  "not applicable",
  "not emitted",
]);
const ROUTELESS = new Set<string>(["not applicable", "not emitted"]);

export function asStringMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function expandSupport(
  declared: Readonly<Record<string, unknown>>,
): Map<string, Record<string, string>> {
  const expanded = new Map<string, Record<string, string>>();
  for (const [key, value] of Object.entries(declared)) {
    const isGroup = Object.hasOwn(HARNESS_GROUPS, key);
    const members = isGroup ? HARNESS_GROUPS[key]! : [key];
    const table = asStringMap(value);
    for (const harness of members) {
      if (isGroup && Object.hasOwn(declared, harness)) continue;
      expanded.set(harness, table);
    }
  }
  return expanded;
}

function validateSupportCell(
  signal: string,
  harness: string,
  cell: Readonly<Record<string, string>>,
  coveredBy: ReadonlyMap<string, readonly string[]>,
): { alignment: string; route: string; note: string } {
  const alignment = cell["alignment"] ?? "";
  requireCondition(
    ALIGNMENTS.has(alignment),
    `${signal}/${harness}: unknown alignment`,
  );
  const route = cell["route"] ?? "";
  const note = cell["note"] ?? "";
  if (ROUTELESS.has(alignment)) {
    requireCondition(
      route === "",
      `${signal}/${harness}: ${alignment} has no route`,
    );
  } else {
    const covered = coveredBy.get(route) ?? [];
    requireCondition(
      covered.includes(harness),
      `${signal}/${harness}: bad route`,
    );
  }
  requireCondition(
    alignment === "aligned" || note !== "",
    `${signal}/${harness}: ${alignment} needs a note`,
  );
  return { alignment, route, note };
}

function parseSupport(
  signal: string,
  unit: string,
  declared: Readonly<Record<string, unknown>>,
  harnesses: Readonly<Record<string, string>>,
  coveredBy: ReadonlyMap<string, readonly string[]>,
): RegistryRow[] {
  const expanded = expandSupport(declared);
  const harnessNames = Object.keys(harnesses);
  const sameSet =
    expanded.size === harnessNames.length &&
    harnessNames.every((h) => expanded.has(h));
  requireCondition(sameSet, `${signal}: support must cover every harness`);
  const rows: RegistryRow[] = [];
  for (const [harness, label] of Object.entries(harnesses)) {
    const cell = expanded.get(harness)!;
    const { alignment, route, note } = validateSupportCell(
      signal,
      harness,
      cell,
      coveredBy,
    );
    rows.push({
      signal,
      harness,
      harness_label: label,
      route,
      unit,
      alignment,
      note,
    });
  }
  requireCondition(
    rows.some((row) => row["route"] !== ""),
    `${signal}: no harness emits it; list it under [[excluded]]`,
  );
  return rows;
}

function parseSignalEntry(
  raw: unknown,
  order: number,
  seen: Set<string>,
  views: Readonly<Record<string, string>>,
  viewNames: readonly string[],
): {
  row: RegistryRow;
  signal: string;
  unit: string;
  scope: string;
  declared: Record<string, unknown>;
} {
  requireCondition(isRecord(raw), "signal: each entry must be a table");
  const signal = requireText(raw, "id", "signal");
  requireCondition(!seen.has(signal), `duplicate signal ${signal}`);
  seen.add(signal);
  const view = requireText(raw, "view", signal);
  requireCondition(
    Object.hasOwn(views, view),
    `${signal}: unknown view ${view}`,
  );
  const scope = raw["scope"] ?? "harness";
  requireCondition(
    scope === "harness" || scope === "system",
    `${signal}: scope must be harness or system`,
  );
  const unit = requireText(raw, "unit", signal);
  const row: RegistryRow = {
    signal,
    view,
    view_title: views[view]!,
    view_order: viewNames.indexOf(view),
    title: requireText(raw, "title", signal),
    question: requireText(raw, "question", signal),
    unit,
    formula: requireText(raw, "formula", signal),
    scope,
    sort: order,
  };
  const declared = isRecord(raw["support"]) ? raw["support"] : {};
  return { row, signal, unit, scope, declared };
}

function parseSignalsAndSupport(
  entries: readonly unknown[],
  harnesses: Readonly<Record<string, string>>,
  views: Readonly<Record<string, string>>,
  coveredBy: ReadonlyMap<string, readonly string[]>,
): { signals: RegistryRow[]; support: RegistryRow[] } {
  const viewNames = Object.keys(views);
  const seen = new Set<string>();
  const signals: RegistryRow[] = [];
  const support: RegistryRow[] = [];
  for (let order = 0; order < entries.length; order += 1) {
    const parsed = parseSignalEntry(
      entries[order],
      order,
      seen,
      views,
      viewNames,
    );
    signals.push(parsed.row);
    if (parsed.scope === "system") {
      requireCondition(
        Object.keys(parsed.declared).length === 0,
        `${parsed.signal}: system signals have no per-harness support`,
      );
    } else {
      support.push(
        ...parseSupport(
          parsed.signal,
          parsed.unit,
          parsed.declared,
          harnesses,
          coveredBy,
        ),
      );
    }
  }
  return { signals, support };
}

export function parseRegistry(
  document: Readonly<Record<string, unknown>>,
): Registry {
  const harnesses = asStringMap(document["harnesses"]);
  const views = asStringMap(document["views"]);
  requireCondition(
    Object.keys(harnesses).length > 0 && Object.keys(views).length > 0,
    "registry needs [harnesses] and [views]",
  );
  const routeEntries = Array.isArray(document["route"])
    ? document["route"]
    : [];
  const signalEntries = Array.isArray(document["signal"])
    ? document["signal"]
    : [];
  const excludedEntries = Array.isArray(document["excluded"])
    ? document["excluded"]
    : [];
  const strayEntries = Array.isArray(document["stray"])
    ? document["stray"]
    : [];
  const producers = asStringMap(document["producers"]);

  const { rows: routes, coveredBy } = parseRoutes(routeEntries, harnesses);
  const { signals, support } = parseSignalsAndSupport(
    signalEntries,
    harnesses,
    views,
    coveredBy,
  );
  const excluded = parseExcluded(excludedEntries, harnesses, views);
  const listed = new Set(signals.map((row) => String(row["signal"])));
  requireCondition(
    excluded.every((row) => !listed.has(String(row["signal"]))),
    "a signal cannot be both listed and excluded",
  );
  const reqs = Object.hasOwn(document, "capability")
    ? requirements(document)
    : {};
  return Object.freeze({
    signals,
    routes,
    support,
    strays: parseStrays(strayEntries, harnesses, producers),
    excluded,
    harnesses,
    views,
    requires: reqs,
    producers,
  });
}
