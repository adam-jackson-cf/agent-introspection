/**
 * Content-key flagging, capability hint guessing, and candidate draft
 * construction for producer profiling.
 */

import { redactHomePaths } from "../core/redact";
import {
  loadCapabilities,
  type Capability,
  type CapabilityClaim,
} from "../facts/capabilities";
import type { Registry } from "../facts/registry";
import {
  CONTENT_NOTE,
  DRAFT_TO_COMPLETE,
  EVIDENCE_LIMIT,
  ProducerError,
  SOURCES,
  countsOf,
  type NameList,
  type Telemetry,
} from "./producers-sql";
import { parseProfile } from "./profiles-parse";
import {
  ProfileError,
  compareCodePoints,
  isRecord,
  type Profile,
} from "./profiles-paths";
import { SCHEMA, makeProfile } from "./profiles-validate";

const CONTENT_WORDS = new Set<string>([
  "arg",
  "args",
  "argument",
  "arguments",
  "body",
  "cmd",
  "command",
  "completion",
  "content",
  "contents",
  "diff",
  "input",
  "inputs",
  "message",
  "messages",
  "output",
  "outputs",
  "patch",
  "prompt",
  "prompts",
  "query",
  "statement",
  "stderr",
  "stdout",
  "text",
]);

const CAMEL_BOUNDARY_RE = /(?<=[a-z0-9])(?=[A-Z])/g;
const KEY_SEPARATORS_RE = /[^a-z0-9]+/g;
const DIGITS_RE = /^\d+$/;
const HINT_LABELS: Readonly<Record<string, string>> = {
  span_names: "span",
  event_names: "event",
  attribute_keys: "key",
};

export interface ContentKeyHit {
  readonly family: string;
  readonly key: string;
  readonly rows: number;
}

export interface ContentKeysReport {
  readonly note: string;
  readonly keys: ContentKeyHit[];
}

export interface CapabilityGuessEvidence {
  readonly kind: string;
  readonly name: string;
  readonly rows: number;
}

export interface CapabilityGuess {
  readonly id: string;
  readonly title: string;
  readonly guess: "native" | "unverified";
  readonly evidence: CapabilityGuessEvidence[];
  readonly more_evidence: number;
}

export interface DraftCheckResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly to_complete: Record<string, string>;
}

export function isContentKey(key: string): boolean {
  const words = key
    .replace(CAMEL_BOUNDARY_RE, "_")
    .toLowerCase()
    .split(KEY_SEPARATORS_RE)
    .filter((word) => word.length > 0);
  while (words.length > 0 && DIGITS_RE.test(words[words.length - 1]!)) {
    words.pop();
  }
  const last = words[words.length - 1];
  return last !== undefined && CONTENT_WORDS.has(last);
}

export function contentKeys(telemetry: Telemetry): ContentKeysReport {
  const flagged: ContentKeyHit[] = [];
  for (const source of SOURCES) {
    const family = `${source}.string`;
    const list = telemetry.keys[family];
    if (!list) continue;
    for (const entry of list.names) {
      if (isContentKey(entry.name)) {
        flagged.push({ family, key: entry.name, rows: entry.rows });
      }
    }
  }
  return { note: CONTENT_NOTE, keys: flagged };
}

function hintNames(
  telemetry: Telemetry,
): Readonly<Record<string, Readonly<Record<string, number>>>> {
  const attributeKeys: Record<string, number> = {};
  for (const names of Object.values(telemetry.keys)) {
    for (const entry of names.names) {
      attributeKeys[entry.name] = (attributeKeys[entry.name] ?? 0) + entry.rows;
    }
  }
  return {
    span_names: countsOf(telemetry.span_names),
    event_names: countsOf(telemetry.event_names),
    attribute_keys: attributeKeys,
  };
}

function guessOne(
  capability: Capability,
  names: Readonly<Record<string, Readonly<Record<string, number>>>>,
): CapabilityGuess {
  const matches: { rows: number; kind: string; name: string }[] = [];
  for (const [kind, found] of Object.entries(names)) {
    for (const [name, rows] of Object.entries(found)) {
      if (capability.matches(kind, name)) {
        matches.push({ rows, kind, name });
      }
    }
  }
  matches.sort(
    (a, b) =>
      b.rows - a.rows ||
      compareCodePoints(a.kind, b.kind) ||
      compareCodePoints(a.name, b.name),
  );
  return {
    id: capability.id,
    title: capability.title,
    guess: matches.length > 0 ? "native" : "unverified",
    evidence: matches.slice(0, EVIDENCE_LIMIT),
    more_evidence: Math.max(matches.length - EVIDENCE_LIMIT, 0),
  };
}

export function guessCapabilities(
  telemetry: Telemetry,
  known?: readonly Capability[],
): CapabilityGuess[] {
  const names = hintNames(telemetry);
  const caps = known ?? loadCapabilities();
  return caps.map((capability) => guessOne(capability, names));
}

export function draftKey(service: string): string {
  const key = service
    .toLowerCase()
    .replace(KEY_SEPARATORS_RE, "-")
    .replace(/^-+|-+$/g, "");
  if (!key) {
    throw new ProducerError(
      `cannot derive a profile key from service '${service}'`,
    );
  }
  return key;
}

function claimEvidence(guess: CapabilityGuess, days: number): string {
  const shown = guess.evidence
    .slice(0, 3)
    .map(
      (item) =>
        `${HINT_LABELS[item.kind] ?? item.kind} \`${item.name}\` (${item.rows} rows)`,
    );
  if (shown.length === 0) {
    return `Unverified: no hint matched this service's names over ${days} days.`;
  }
  return `Guessed from names over ${days} days, not verified: ${shown.join(", ")}.`;
}

export function draftProfile(
  service: string,
  guesses: readonly CapabilityGuess[],
  days: number,
): Record<string, unknown> {
  const claims: Record<string, { status: string; evidence: string }> = {};
  for (const guess of guesses) {
    claims[guess.id] = {
      status: guess.guess,
      evidence: claimEvidence(guess, days),
    };
  }
  return {
    schema: SCHEMA,
    key: draftKey(service),
    title: redactHomePaths(service),
    status: "candidate",
    registry_keys: [],
    service_names: [service],
    binary: "",
    version_args: [],
    verified_versions: [],
    hook_adapter: "",
    capabilities: claims,
  };
}

export function checkDraft(
  draft: Readonly<Record<string, unknown>>,
  registry: Registry,
): DraftCheckResult {
  try {
    parseProfile(draft, registry, "draft");
  } catch (error) {
    if (error instanceof ProfileError) {
      return {
        valid: false,
        error: error.message,
        to_complete: { ...DRAFT_TO_COMPLETE },
      };
    }
    throw error;
  }
  return { valid: true, error: null, to_complete: {} };
}

const str = (value: unknown): string => String(value ?? "");
const strList = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : [];

function readDraftClaims(raw: unknown): Record<string, CapabilityClaim> {
  const rawCaps = isRecord(raw) ? raw : {};
  const claims: Record<string, CapabilityClaim> = {};
  for (const [capability, item] of Object.entries(rawCaps)) {
    const entry = isRecord(item) ? item : {};
    claims[capability] = Object.freeze({
      status: String(entry["status"] ?? "unverified"),
      evidence: str(entry["evidence"]),
      route: "",
      lacks: [],
      not_applicable: [],
    });
  }
  return claims;
}

export function draftCandidate(
  draft: Readonly<Record<string, unknown>>,
): Profile {
  return makeProfile({
    key: str(draft["key"]),
    title: str(draft["title"]),
    status: "candidate",
    registryKeys: [],
    serviceNames: strList(draft["service_names"]),
    binary: str(draft["binary"]),
    versionArgs: strList(draft["version_args"]),
    verifiedVersions: strList(draft["verified_versions"]),
    hookAdapter: str(draft["hook_adapter"]),
    exporter: "",
    sources: [],
    configFiles: [],
    settings: [],
    capabilities: readDraftClaims(draft["capabilities"]),
    capabilityOverrides: {},
  });
}

export function truncationNotes(
  result: Readonly<{
    span_names: NameList;
    event_names: NameList;
    attribute_keys: Readonly<Record<string, NameList>>;
    resource_keys: Readonly<Record<string, NameList>>;
  }>,
): string[] {
  const lists: (readonly [string, NameList])[] = [
    ["span names", result.span_names],
    ["event names", result.event_names],
    ...Object.entries(result.attribute_keys).map(
      ([family, names]): readonly [string, NameList] => [
        `${family} keys`,
        names,
      ],
    ),
    ...Object.entries(result.resource_keys).map(
      ([source, names]): readonly [string, NameList] => [
        `${source}.resource keys`,
        names,
      ],
    ),
  ];
  return lists
    .filter(([, names]) => names.dropped > 0)
    .map(
      ([label, names]) =>
        `${label}: kept the top ${names.names.length} of ${names.distinct} by rows; ` +
        `${names.dropped} dropped`,
    );
}
