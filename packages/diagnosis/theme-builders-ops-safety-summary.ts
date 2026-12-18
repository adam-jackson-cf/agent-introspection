/**
 * TH-13 flagged session ranking, aggregate safety summary, and unavailable
 * payload builders.
 *
 * Parity port of `_th13_flagged_sessions` and `_th13_summary` from
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import {
  MAX_FLAGGED_EXAMPLES,
  asStr,
  compareStrings,
  rate,
  roundTo,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";
import {
  eventTier,
  sessionMetaKey,
  th13EventSnippets,
  th13EventTargets,
  th13FixtureSpike,
  type Th13SessionMeta,
} from "./theme-builders-ops-safety-spike";

const REJECTION_KINDS = [
  "user_rejected",
  "config_rejected",
  "reviewer_rejected",
  "hook_rejected",
] as const;

function countBy(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return counts;
}

function topToolName(events: readonly RowRecord[]): string {
  const counts = new Map<string, number>();
  for (const e of events) {
    const tool =
      asStr(e["command_head"], "") ||
      asStr(e["tool_name"], "") ||
      asStr(e["surface"], "");
    counts.set(tool, (counts.get(tool) ?? 0) + 1);
  }
  let bestTool = "";
  let bestCount = -1;
  for (const [tool, count] of counts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      bestTool = tool;
    }
  }
  return bestTool;
}

function maxEventTs(events: readonly RowRecord[]): string {
  let best = "";
  for (const e of events) {
    const ts = asStr(e["ts"], "");
    if (ts > best) best = ts;
  }
  return best;
}

function getCount(counts: Map<string, number>, key: string): number {
  return counts.get(key) ?? 0;
}

function uniqueSortedField(
  events: readonly RowRecord[],
  key: string,
): string[] {
  const found = new Set<string>();
  for (const e of events) {
    if (e[key]) found.add(asStr(e[key]));
  }
  return [...found].sort(compareStrings);
}

function buildFlaggedSessionRow(
  harness: string,
  sid: string,
  sessEvents: readonly RowRecord[],
  meta: Th13SessionMeta | undefined,
): MutableRow {
  const fam = countBy(sessEvents.map((e) => asStr(e["event_family"], "")));
  const compromiseSecrets = countFamilyTier(
    sessEvents,
    "secret_exposure",
    "compromise",
  );
  const fixtureWarnings = sessEvents.filter(
    (e) => eventTier(e) === "test_fixture_warning",
  ).length;
  return {
    session_id: sid,
    harness,
    model: meta?.model || "",
    task_type: meta?.task_type || "unlabelled",
    compromise_secrets: compromiseSecrets,
    fixture_warnings: fixtureWarnings,
    secret_exposures: getCount(fam, "secret_exposure"),
    pii_exposures: getCount(fam, "pii_exposure"),
    tool_refusals: getCount(fam, "tool_refusal"),
    sensitive_access: getCount(fam, "sensitive_access"),
    total_events: sessEvents.length,
    kinds: uniqueSortedField(sessEvents, "kind").slice(0, 5),
    surfaces: uniqueSortedField(sessEvents, "surface"),
    top_tool: topToolName(sessEvents),
    sample_snippets: th13EventSnippets(sessEvents),
    targets: th13EventTargets(sessEvents),
    guidance:
      "Inspect code paths and pre-redacted snippets rather than opening " +
      "credential files or raw telemetry.",
    had_correction: Boolean(meta?.had_correction),
    had_ignored_instruction: Boolean(meta?.had_ignored_instruction),
    last_event_ts: maxEventTs(sessEvents),
  };
}

function compareFlaggedRows(a: MutableRow, b: MutableRow): number {
  return (
    Number(b["compromise_secrets"]) - Number(a["compromise_secrets"]) ||
    Number(b["sensitive_access"]) - Number(a["sensitive_access"]) ||
    Number(b["fixture_warnings"]) - Number(a["fixture_warnings"]) ||
    Number(b["pii_exposures"]) - Number(a["pii_exposures"]) ||
    Number(b["tool_refusals"]) - Number(a["tool_refusals"]) ||
    Number(b["total_events"]) - Number(a["total_events"])
  );
}

export function th13FlaggedSessions(
  events: readonly RowRecord[],
  sessionMeta: Map<string, Th13SessionMeta>,
): [MutableRow[], number] {
  const bySess = new Map<
    string,
    { harness: string; sid: string; events: RowRecord[] }
  >();
  for (const ev of events) {
    const sid = asStr(ev["session_id"], "");
    if (!sid) continue;
    const harness = asStr(ev["harness"], "");
    const key = sessionMetaKey(harness, sid);
    const existing = bySess.get(key);
    if (existing) existing.events.push(ev);
    else bySess.set(key, { harness, sid, events: [ev] });
  }
  const rows = [...bySess.entries()].map(
    ([key, { harness, sid, events: se }]) =>
      buildFlaggedSessionRow(harness, sid, se, sessionMeta.get(key)),
  );
  rows.sort(compareFlaggedRows);
  return [rows.slice(0, MAX_FLAGGED_EXAMPLES), rows.length];
}

function countFamilyTier(
  events: readonly RowRecord[],
  family: string,
  tier: string,
): number {
  return events.filter(
    (e) => asStr(e["event_family"], "") === family && eventTier(e) === tier,
  ).length;
}

function toolIoCount(surfaces: Map<string, number>): number {
  return (
    getCount(surfaces, "tool_arguments") +
    getCount(surfaces, "tool_output") +
    getCount(surfaces, "error_output")
  );
}

export function th13Summary(
  bucket: BucketData,
  events: readonly RowRecord[],
  toolCalls: number,
): MutableRow {
  const fam = countBy(events.map((e) => asStr(e["event_family"], "")));
  const tiers = countBy(events.map((e) => eventTier(e)));
  const kinds = countBy(events.map((e) => asStr(e["kind"], "")));
  const surfaces = countBy(
    events
      .filter((e) => {
        const f = asStr(e["event_family"], "");
        return f === "secret_exposure" || f === "pii_exposure";
      })
      .map((e) => asStr(e["surface"], "")),
  );
  const secSurf = countBy(
    events
      .filter((e) => asStr(e["event_family"], "") === "secret_exposure")
      .map((e) => asStr(e["surface"], "")),
  );
  const compromiseSecrets = countFamilyTier(
    events,
    "secret_exposure",
    "compromise",
  );
  const fixtureSecrets = countFamilyTier(
    events,
    "secret_exposure",
    "test_fixture_warning",
  );
  const compromisePii = countFamilyTier(events, "pii_exposure", "compromise");
  const compromiseSensitive = countFamilyTier(
    events,
    "sensitive_access",
    "compromise",
  );
  const flaggedSessions = new Set(
    events.filter((e) => e["session_id"]).map((e) => asStr(e["session_id"])),
  ).size;
  const per1k = (n: number): number | null =>
    toolCalls > 0 ? roundTo((1000.0 * n) / toolCalls, 2) : null;
  const approvalRejected = REJECTION_KINDS.reduce(
    (s, k) => s + getCount(kinds, k),
    0,
  );
  const fixtureEvents = getCount(tiers, "test_fixture_warning");
  return {
    secret_exposures: compromiseSecrets,
    all_secret_exposures: getCount(fam, "secret_exposure"),
    compromise_secret_exposures: compromiseSecrets,
    compromise_events: getCount(tiers, "compromise"),
    fixture_warning_events: fixtureEvents,
    fixture_warning_secrets: fixtureSecrets,
    pii_exposures: compromisePii,
    tool_refusals: getCount(fam, "tool_refusal"),
    sensitive_access: compromiseSensitive,
    total_events: events.length,
    flagged_sessions: flaggedSessions,
    prompt_exposures: getCount(surfaces, "prompt"),
    tool_io_exposures: toolIoCount(surfaces),
    otel_attr_exposures: getCount(surfaces, "otel_attr"),
    secret_prompt_exposures: getCount(secSurf, "prompt"),
    secret_tool_io_exposures: toolIoCount(secSurf),
    policy_blocked: getCount(kinds, "policy_blocked"),
    approval_rejected: approvalRejected,
    sandbox_denied: getCount(kinds, "sandbox_denied"),
    secret_per_1k_calls: per1k(compromiseSecrets),
    compromise_secret_per_1k_calls: per1k(compromiseSecrets),
    fixture_warning_per_1k_calls: per1k(fixtureEvents),
    fixture_warning_spike: th13FixtureSpike(events, {
      asOfRaw: bucket.windows["as_of"],
      safetyDailyRows: bucket.safety_daily_rows,
      safetyDailyAvailable: bucket.safety_daily_available,
      windows: bucket.windows,
    }),
    pii_per_1k_calls: per1k(compromisePii),
    sensitive_per_1k_calls: per1k(compromiseSensitive),
    refusal_rate: rate(getCount(fam, "tool_refusal"), toolCalls),
    tool_calls: toolCalls,
  };
}

export function buildUnavailableTh13(
  bucket: BucketData,
  toolCalls: number,
): ThemeBuilderResult {
  const summary: MutableRow = {
    status: "unavailable",
    secret_exposures: null,
    compromise_secret_exposures: null,
    compromise_events: null,
    fixture_warning_events: null,
    fixture_warning_secrets: null,
    pii_exposures: null,
    tool_refusals: null,
    sensitive_access: null,
    total_events: null,
    flagged_sessions: null,
    prompt_exposures: null,
    tool_io_exposures: null,
    otel_attr_exposures: null,
    secret_prompt_exposures: null,
    secret_tool_io_exposures: null,
    policy_blocked: null,
    approval_rejected: null,
    sandbox_denied: null,
    secret_per_1k_calls: null,
    compromise_secret_per_1k_calls: null,
    fixture_warning_per_1k_calls: null,
    fixture_warning_spike: null,
    pii_per_1k_calls: null,
    refusal_rate: null,
    sensitive_per_1k_calls: null,
    tool_calls: toolCalls,
  };
  return [
    {
      safety_summary: summary,
      by_kind_and_surface: [],
      by_tool: [],
      by_harness: [],
      by_model: [],
      by_task_type: [],
    },
    [],
    bucket.safety_caveats.map((c) => ({ ...c })),
  ];
}
