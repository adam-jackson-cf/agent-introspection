/**
 * Producer discovery, profiling, candidate drafting, fingerprinting, and
 * baseline drift detection.
 *
 * Parity port of `src/agent_introspection/host/producers.py`.
 */

import type { SqlRunner } from "../core/clickhouse";
import { redactHomePaths } from "../core/redact";
import {
  impact as capabilitiesImpact,
  project as capabilitiesProject,
  type CapabilityOutcome,
  type Impact,
} from "../facts/capabilities";
import {
  canonicalServiceName,
  enabledHarnesses,
  loadRegistry,
  type Registry,
} from "../facts/registry";
import { driftEntry, type DriftEntry } from "./producers-fingerprint";
import {
  checkDraft,
  contentKeys,
  draftCandidate,
  draftProfile,
  guessCapabilities,
  type CapabilityGuess,
  type ContentKeysReport,
  type DraftCheckResult,
} from "./producers-guess";
import {
  CLASSES,
  DEFAULT_DAYS,
  EMPTY_SERVICE,
  EMPTY_SERVICE_NOTE,
  GUESS_NOTE,
  INTERNAL_SERVICES,
  NAME_LIMIT,
  SOURCES,
  checkDays,
  checkService,
  collect,
  queryActivity,
  type ActivityEntry,
  type NameList,
  type ProducerClass,
} from "./producers-sql";
import {
  ProfileError,
  loadProfiles,
  resolveProfile,
  type Profile,
} from "./profiles";
import { compareCodePoints } from "./profiles-paths";

export * from "./producers-draft";
export * from "./producers-fingerprint";
export * from "./producers-guess";
export * from "./producers-sql";

export interface DiscoveredService {
  readonly service: string;
  readonly span_rows: number;
  readonly log_rows: number;
  readonly first_seen: string;
  readonly last_seen: string;
  readonly class: ProducerClass;
  readonly enabled: boolean | null;
  readonly profile: string | null;
  readonly canonical_service?: string;
  readonly note?: string;
}

export interface DiscoverResult {
  readonly days: number;
  readonly services: DiscoveredService[];
  readonly enabled_not_seen: string[];
}

export interface ProfileResult {
  readonly service: string;
  readonly days: number;
  readonly class: ProducerClass;
  readonly profile: string | null;
  readonly span_rows: number;
  readonly log_rows: number;
  readonly first_seen: string | null;
  readonly last_seen: string | null;
  readonly span_names: NameList;
  readonly event_names: NameList;
  readonly resource_keys: Record<string, NameList>;
  readonly attribute_keys: Record<string, NameList>;
  readonly content_keys: ContentKeysReport;
  readonly capabilities: {
    readonly note: string;
    readonly guesses: CapabilityGuess[];
  };
  readonly draft: Record<string, unknown>;
  readonly draft_check: DraftCheckResult;
  readonly projection: Record<string, CapabilityOutcome>;
  readonly impact: Impact;
}

export interface DriftReport {
  readonly services: DriftEntry[];
  readonly unregistered: string[];
  readonly unnamed_rows: number;
  readonly drifted: boolean;
}

export function serviceClass(
  service: string,
  registry: Registry,
): ProducerClass {
  const canonical = canonicalServiceName(service);
  if (Object.hasOwn(registry.harnesses, canonical)) return "registered";
  if (Object.hasOwn(registry.producers, canonical)) return "known_producer";
  if (INTERNAL_SERVICES.has(canonical)) return "internal";
  return "unregistered";
}

function profileKey(service: string, known: readonly Profile[]): string | null {
  for (const candidate of [service, canonicalServiceName(service)]) {
    try {
      return resolveProfile(candidate, known).key;
    } catch (error) {
      if (error instanceof ProfileError) continue;
      throw error;
    }
  }
  return null;
}

function emptyServiceEntry(
  entries: readonly ActivityEntry[],
): DiscoveredService {
  let spanRows = 0;
  let logRows = 0;
  let firstSeen = entries[0]!.first_seen;
  let lastSeen = entries[0]!.last_seen;
  for (const entry of entries) {
    spanRows += entry.span_rows;
    logRows += entry.log_rows;
    if (entry.first_seen < firstSeen) firstSeen = entry.first_seen;
    if (entry.last_seen > lastSeen) lastSeen = entry.last_seen;
  }
  return {
    service: EMPTY_SERVICE,
    span_rows: spanRows,
    log_rows: logRows,
    first_seen: firstSeen,
    last_seen: lastSeen,
    class: "unregistered",
    enabled: null,
    profile: null,
    note: EMPTY_SERVICE_NOTE,
  };
}

function compareDiscovered(a: DiscoveredService, b: DiscoveredService): number {
  const classDiff = CLASSES.indexOf(a.class) - CLASSES.indexOf(b.class);
  if (classDiff !== 0) return classDiff;
  const rowsDiff = b.span_rows + b.log_rows - (a.span_rows + a.log_rows);
  if (rowsDiff !== 0) return rowsDiff;
  return compareCodePoints(a.service, b.service);
}

export async function discover(
  run: SqlRunner,
  registry: Registry,
  enabled: readonly string[] | null,
  days: number,
): Promise<DiscoverResult> {
  const checkedDays = checkDays(days);
  const harnesses = enabledHarnesses(registry, enabled);
  const harnessSet = new Set(harnesses);
  const known = loadProfiles(registry);
  const services: DiscoveredService[] = [];
  const blank: ActivityEntry[] = [];
  const seenCanonical = new Set<string>();
  for (const entry of await queryActivity(run, checkedDays)) {
    if (!entry.service.trim()) {
      blank.push(entry);
      continue;
    }
    const canonical = canonicalServiceName(entry.service);
    seenCanonical.add(canonical);
    const kind = serviceClass(entry.service, registry);
    services.push({
      ...entry,
      service: redactHomePaths(entry.service),
      class: kind,
      enabled: kind === "registered" ? harnessSet.has(canonical) : null,
      profile: profileKey(entry.service, known),
      ...(canonical !== entry.service ? { canonical_service: canonical } : {}),
    });
  }
  if (blank.length > 0) services.push(emptyServiceEntry(blank));
  services.sort(compareDiscovered);
  return {
    days: checkedDays,
    services,
    enabled_not_seen: harnesses.filter((h) => !seenCanonical.has(h)),
  };
}

export async function profile(
  run: SqlRunner,
  service: string,
  days: number,
  registry: Registry,
  options: { readonly enabled?: readonly string[] | null } = {},
): Promise<ProfileResult> {
  const checkedDays = checkDays(days);
  const validService = checkService(service);
  const telemetry = await collect(run, validService, checkedDays, NAME_LIMIT);
  const guesses = guessCapabilities(telemetry);
  const draft = draftProfile(validService, guesses, checkedDays);
  const candidate = draftCandidate(draft);
  const activity = await queryActivity(run, checkedDays, validService);
  const first = activity[0];
  const resourceKeys: Record<string, NameList> = {};
  for (const source of SOURCES) {
    resourceKeys[source] = telemetry.keys[`${source}.resource`]!;
  }
  const attributeKeys: Record<string, NameList> = {};
  for (const [family, names] of Object.entries(telemetry.keys)) {
    if (!family.endsWith(".resource")) attributeKeys[family] = names;
  }
  return {
    service: redactHomePaths(validService),
    days: checkedDays,
    class: serviceClass(validService, registry),
    profile: profileKey(validService, loadProfiles(registry)),
    span_rows: first ? first.span_rows : 0,
    log_rows: first ? first.log_rows : 0,
    first_seen: first ? first.first_seen : null,
    last_seen: first ? first.last_seen : null,
    span_names: telemetry.span_names,
    event_names: telemetry.event_names,
    resource_keys: resourceKeys,
    attribute_keys: attributeKeys,
    content_keys: contentKeys(telemetry),
    capabilities: { note: GUESS_NOTE, guesses },
    draft,
    draft_check: checkDraft(draft, registry),
    projection: capabilitiesProject(candidate, registry),
    impact: capabilitiesImpact(options.enabled ?? null, candidate, registry),
  };
}

export async function driftReport(
  run: SqlRunner,
  savedDir: string,
  services: readonly string[],
  registry?: Registry,
): Promise<DriftReport> {
  const entries: DriftEntry[] = [];
  for (const service of services) {
    entries.push(await driftEntry(run, savedDir, service));
  }
  const reg = registry ?? loadRegistry();
  const found = (await discover(run, reg, null, DEFAULT_DAYS)).services;
  const unregistered = found.filter((entry) => entry.class === "unregistered");
  const unnamedRows = unregistered
    .filter((entry) => entry.service === EMPTY_SERVICE)
    .reduce((sum, entry) => sum + entry.span_rows + entry.log_rows, 0);
  return {
    services: entries,
    unregistered: unregistered
      .filter((entry) => entry.service !== EMPTY_SERVICE)
      .map((entry) => entry.service),
    unnamed_rows: unnamedRows,
    drifted: entries.some((entry) => entry.status === "drifted"),
  };
}
