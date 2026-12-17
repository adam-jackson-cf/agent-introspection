/**
 * Capability schema parsing and signal requirement validation.
 *
 * Parity port of the parsing half of `src/agent_introspection/facts/capabilities.py`.
 */

import { parseToml } from "../core/toml";
import {
  RegistryError,
  isRecord,
  readRegistryText,
  requireCondition,
  requireText,
} from "./registry-types";

export const CAPABILITY_IDS = [
  "export",
  "session_identity",
  "task_boundary",
  "model_usage",
  "reasoning_usage",
  "model_identity",
  "model_outcome",
  "tool_calls",
  "tool_arguments",
  "tool_failure",
  "user_friction",
  "approvals",
  "delegation",
  "prompt_text",
] as const;

export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export const HINT_KINDS = [
  "span_names",
  "event_names",
  "attribute_keys",
] as const;

export type HintKind = (typeof HINT_KINDS)[number];

export const STATUSES = [
  "native",
  "hook",
  "hook_available",
  "missing",
  "not_applicable",
  "unverified",
] as const;

export type CapabilityStatus = (typeof STATUSES)[number];

export const PRESENT: ReadonlySet<string> = new Set(["native", "hook"]);

const CAPABILITY_ID_SET = new Set<string>(CAPABILITY_IDS);
const HINT_KIND_SET = new Set<string>(HINT_KINDS);
const CAPABILITY_KEYS = new Set<string>([
  "id",
  "title",
  "need",
  "check",
  "hints",
]);

export type CapabilityHints = Readonly<Record<HintKind, readonly string[]>>;

export interface Capability {
  readonly id: string;
  readonly title: string;
  readonly need: string;
  readonly check: string;
  readonly hints: CapabilityHints;
  matches(kind: HintKind | string, name: string): boolean;
}

export interface CapabilityClaim {
  readonly status: string;
  readonly evidence: string;
  readonly route?: string | undefined;
  readonly lacks?: readonly string[] | undefined;
  readonly not_applicable?: readonly string[] | undefined;
}

function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compileHintPattern(pattern: unknown, where: string): RegExp {
  requireCondition(
    typeof pattern === "string" && pattern !== "",
    `${where}: a hint must be text`,
  );
  try {
    return new RegExp(pattern, "i");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new RegistryError(
      `${where}: hint '${pattern}' is not a regex: ${detail}`,
    );
  }
}

function parseHints(
  value: unknown,
  where: string,
): {
  hints: CapabilityHints;
  compiled: Readonly<Record<string, readonly RegExp[]>>;
} {
  const keys = isRecord(value) ? Object.keys(value) : [];
  const exactMatch =
    isRecord(value) &&
    keys.length === HINT_KINDS.length &&
    keys.every((k) => HINT_KIND_SET.has(k));
  requireCondition(
    exactMatch,
    `${where}: hints must be a table of ${HINT_KINDS.join(", ")}`,
  );
  const record = value as Record<string, unknown>;
  const hints: Record<string, readonly string[]> = {};
  const compiled: Record<string, readonly RegExp[]> = {};
  for (const kind of HINT_KINDS) {
    const raw = record[kind];
    requireCondition(
      Array.isArray(raw),
      `${where}: hints.${kind} must be a list`,
    );
    const compiledList = raw.map((pat) =>
      compileHintPattern(pat, `${where} hints.${kind}`),
    );
    hints[kind] = raw as string[];
    compiled[kind] = compiledList;
  }
  return {
    hints: hints as unknown as CapabilityHints,
    compiled,
  };
}

function parseCapability(entry: unknown): Capability {
  requireCondition(isRecord(entry), "capability: each entry must be a table");
  const capabilityId = requireText(entry, "id", "capability");
  const where = `capability ${capabilityId}`;
  requireCondition(
    CAPABILITY_ID_SET.has(capabilityId),
    `${where}: unknown id; known: ${CAPABILITY_IDS.join(", ")}`,
  );
  const unknown = Object.keys(entry)
    .filter((k) => !CAPABILITY_KEYS.has(k))
    .sort(compareCodePoints);
  requireCondition(
    unknown.length === 0,
    `${where}: unknown key ${unknown.join(", ")}`,
  );
  const { hints, compiled } = parseHints(entry["hints"], where);
  return Object.freeze({
    id: capabilityId,
    title: requireText(entry, "title", where),
    need: requireText(entry, "need", where),
    check: requireText(entry, "check", where),
    hints,
    matches(kind: HintKind | string, name: string): boolean {
      const patterns = compiled[kind];
      if (patterns === undefined) {
        throw new Error(`unknown hint kind: ${kind}`);
      }
      return patterns.some((re) => re.test(name));
    },
  });
}

function findRepeatedIds(ids: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const id of ids) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([id]) => id)
    .sort(compareCodePoints);
}

export function loadCapabilities(
  document?: Readonly<Record<string, unknown>> | null,
): readonly Capability[] {
  const source = document ?? parseToml(readRegistryText());
  const rawEntries = source["capability"] ?? [];
  requireCondition(
    Array.isArray(rawEntries),
    "capability must be an array of tables",
  );
  const capabilities = rawEntries.map((entry) => parseCapability(entry));
  const ids = capabilities.map((c) => c.id);
  const repeated = findRepeatedIds(ids);
  requireCondition(
    repeated.length === 0,
    `capability: duplicate id ${repeated.join(", ")}`,
  );
  const declaredSet = new Set(ids);
  const undeclared = CAPABILITY_IDS.filter((id) => !declaredSet.has(id));
  requireCondition(
    undeclared.length === 0,
    `capability: ${undeclared.join(", ")} not declared`,
  );
  return capabilities;
}

function parseRequiredIds(value: unknown, signal: string): readonly string[] {
  requireCondition(
    Array.isArray(value) && value.length > 0,
    `${signal}: requires must list the capabilities the signal needs`,
  );
  const unknown = value
    .filter((item) => typeof item !== "string" || !CAPABILITY_ID_SET.has(item))
    .map((item) => String(item));
  requireCondition(
    unknown.length === 0,
    `${signal}: requires unknown capability ${unknown.join(", ")}`,
  );
  const required = value as string[];
  requireCondition(
    new Set(required).size === required.length,
    `${signal}: requires repeats a capability`,
  );
  return required;
}

export function requirements(
  registryDocument: Readonly<Record<string, unknown>>,
): Record<string, readonly string[]> {
  loadCapabilities(registryDocument);
  const required: Record<string, readonly string[]> = {};
  const rawSignals = registryDocument["signal"] ?? [];
  const signals = Array.isArray(rawSignals) ? rawSignals : [];
  for (const entry of signals) {
    requireCondition(isRecord(entry), "signal: each entry must be a table");
    const signal = requireText(entry, "id", "signal");
    const scope = entry["scope"] ?? "harness";
    if (scope === "system") {
      requireCondition(
        !Object.hasOwn(entry, "requires"),
        `${signal}: a system signal has no requires`,
      );
    } else {
      required[signal] = parseRequiredIds(entry["requires"], signal);
    }
  }
  return required;
}
