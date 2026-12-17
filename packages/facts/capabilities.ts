/**
 * Capability projection and onboarding impact analysis.
 *
 * Exact TypeScript port of `src/agent_introspection/facts/capabilities.py`.
 */

import {
  CAPABILITY_IDS,
  PRESENT,
  type CapabilityClaim,
} from "./capabilities-parse";
import { enabledHarnesses, hiddenSignals } from "./registry";
import type { Registry, RegistryRow } from "./registry-types";

export {
  CAPABILITY_IDS,
  HINT_KINDS,
  PRESENT,
  STATUSES,
  loadCapabilities,
  requirements,
  type Capability,
  type CapabilityClaim,
  type CapabilityHints,
  type CapabilityId,
  type CapabilityStatus,
  type HintKind,
} from "./capabilities-parse";

export const REACHABLE = "reachable";
export const REACHABLE_WITH_WORK = "reachable_with_work";
export const UNKNOWN = "unknown";
export const UNREACHABLE = "unreachable";
export const NOT_APPLICABLE = "not_applicable";

export const OUTCOMES = [
  REACHABLE,
  REACHABLE_WITH_WORK,
  UNKNOWN,
  UNREACHABLE,
  NOT_APPLICABLE,
] as const;

export type CapabilityOutcome = (typeof OUTCOMES)[number];

const HIDING: readonly CapabilityOutcome[] = [
  UNREACHABLE,
  UNKNOWN,
  REACHABLE_WITH_WORK,
];
const HIDING_SET = new Set<string>(HIDING);

const CELL_OUTCOMES: Readonly<Record<string, CapabilityOutcome>> = {
  aligned: REACHABLE,
  differs: REACHABLE,
  "not applicable": NOT_APPLICABLE,
  "not emitted": UNREACHABLE,
};

export interface HiddenSignal {
  readonly signal: string;
  readonly title: string;
  readonly outcome: CapabilityOutcome;
  readonly missing: string[];
  readonly note: string;
}

export interface Impact {
  readonly candidate: string;
  readonly enabled: string[];
  readonly visible_now: string[];
  readonly visible_after: string[];
  readonly hidden: HiddenSignal[];
}

export interface CapabilityProfile {
  readonly key: string;
  readonly registryKeys: readonly string[];
  claims(registryKey?: string): Readonly<Record<string, CapabilityClaim>>;
}

export function statusesFor(
  claims: Readonly<Record<string, CapabilityClaim>>,
  signal: string,
  required: Iterable<string>,
): Record<string, string> {
  const statuses: Record<string, string> = {};
  for (const capability of required) {
    const claim = Object.hasOwn(claims, capability)
      ? claims[capability]
      : undefined;
    if (claim === undefined) {
      statuses[capability] = "unverified";
    } else if (claim.not_applicable?.includes(signal)) {
      statuses[capability] = "not_applicable";
    } else if (claim.lacks?.includes(signal)) {
      statuses[capability] = "missing";
    } else {
      statuses[capability] = claim.status;
    }
  }
  return statuses;
}

export function outcome(statuses: Iterable<string>): CapabilityOutcome {
  const present = new Set(statuses);
  if (present.has("not_applicable")) return NOT_APPLICABLE;
  if (present.has("missing")) return UNREACHABLE;
  if (present.has("unverified")) return UNKNOWN;
  if (present.has("hook_available")) return REACHABLE_WITH_WORK;
  return REACHABLE;
}

export function project(
  profile: CapabilityProfile,
  registry: Registry,
  registryKey = "",
): Record<string, CapabilityOutcome> {
  const claims = profile.claims(registryKey);
  const result: Record<string, CapabilityOutcome> = {};
  for (const [signal, required] of Object.entries(registry.requires)) {
    result[signal] = outcome(
      Object.values(statusesFor(claims, signal, required)),
    );
  }
  return result;
}

function blocking(statuses: Readonly<Record<string, string>>): string[] {
  return Object.entries(statuses)
    .filter(([, status]) => !PRESENT.has(status) && status !== "not_applicable")
    .map(([capability]) => capability);
}

function signalCells(
  registry: Registry,
  signal: string,
): Map<string, RegistryRow> {
  const cells = new Map<string, RegistryRow>();
  for (const row of registry.support) {
    if (row["signal"] === signal) {
      cells.set(String(row["harness"]), row);
    }
  }
  return cells;
}

function hiddenEntry(
  candidate: CapabilityProfile,
  registry: Registry,
  signal: RegistryRow,
): HiddenSignal | null {
  const signalId = String(signal["signal"]);
  const required = registry.requires[signalId] ?? [];
  const cells = signalCells(registry, signalId);
  const matchedSurfaces = candidate.registryKeys.filter((k) => cells.has(k));
  const surfaces = matchedSurfaces.length > 0 ? matchedSurfaces : [""];
  const outcomes: CapabilityOutcome[] = [];
  const missing = new Set<string>();
  const notes: string[] = [];
  for (const surface of surfaces) {
    const statuses = statusesFor(candidate.claims(surface), signalId, required);
    const cell = cells.get(surface);
    const result =
      cell !== undefined
        ? CELL_OUTCOMES[String(cell["alignment"])]!
        : outcome(Object.values(statuses));
    if (HIDING_SET.has(result)) {
      outcomes.push(result);
      for (const cap of blocking(statuses)) missing.add(cap);
      notes.push(cell !== undefined ? String(cell["note"]) : "");
    }
  }
  if (outcomes.length === 0) return null;
  const worst = HIDING.find((level) => outcomes.includes(level))!;
  const uniqueNotes = Array.from(new Set(notes.filter((n) => n !== "")));
  return {
    signal: signalId,
    title: String(signal["title"]),
    outcome: worst,
    missing: CAPABILITY_IDS.filter((cap) => missing.has(cap)),
    note: uniqueNotes.join("; "),
  };
}

export function impact(
  enabled: readonly string[] | null,
  candidate: CapabilityProfile,
  registry: Registry,
): Impact {
  const harnesses = enabledHarnesses(registry, enabled);
  const hiddenNow = new Set(
    hiddenSignals(registry, harnesses).map((row) => String(row["signal"])),
  );
  const visibleNow = registry.signals.filter(
    (signal) =>
      signal["scope"] === "harness" && !hiddenNow.has(String(signal["signal"])),
  );
  const hidden: HiddenSignal[] = [];
  for (const signal of visibleNow) {
    const entry = hiddenEntry(candidate, registry, signal);
    if (entry !== null) hidden.push(entry);
  }
  const newlyHidden = new Set(hidden.map((entry) => entry.signal));
  return {
    candidate: candidate.key,
    enabled: [...harnesses],
    visible_now: visibleNow.map((signal) => String(signal["signal"])),
    visible_after: visibleNow
      .map((signal) => String(signal["signal"]))
      .filter((id) => !newlyHidden.has(id)),
    hidden,
  };
}
