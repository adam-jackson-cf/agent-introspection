/**
 * TH-13 safety session metadata, grouping, target, and snippet helpers.
 *
 * Parity port of TH-13 grouping helpers in
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import {
  asBool,
  asStr,
  compareStringTuples,
  type MutableRow,
  type RowRecord,
} from "./theme-builders-core";

export interface Th13SessionMeta {
  model: string;
  task_type: string;
  had_correction: boolean;
  had_ignored_instruction: boolean;
}

export function sessionMetaKey(harness: string, sessionId: string): string {
  return `${harness}\0${sessionId}`;
}

export function eventTier(ev: RowRecord): string {
  return asStr(ev["exposure_tier"], "") === "test_fixture_warning"
    ? "test_fixture_warning"
    : "compromise";
}

function updateSessionMeta(cur: Th13SessionMeta, task: RowRecord): void {
  if (!cur.model && task["model"]) cur.model = asStr(task["model"]);
  if (!cur.task_type && task["task_type"]) {
    cur.task_type = asStr(task["task_type"]);
  }
  if (asBool(task["corrected_next"])) cur.had_correction = true;
  if (asStr(task["correction_kind_next"], "") === "ignored_instruction") {
    cur.had_ignored_instruction = true;
  }
}

export function th13SessionMeta(
  tasks: readonly RowRecord[],
): Map<string, Th13SessionMeta> {
  const meta = new Map<string, Th13SessionMeta>();
  for (const task of tasks) {
    if (asBool(task["is_subagent"])) continue;
    const sid = asStr(task["session_id"], "");
    if (!sid) continue;
    const key = sessionMetaKey(asStr(task["harness"], ""), sid);
    let cur = meta.get(key);
    if (!cur) {
      cur = {
        model: "",
        task_type: "",
        had_correction: false,
        had_ignored_instruction: false,
      };
      meta.set(key, cur);
    }
    updateSessionMeta(cur, task);
  }
  return meta;
}

interface GroupedSafetyBucket {
  readonly tupleKey: readonly string[];
  readonly counts: Record<string, number>;
  readonly sessions: Set<string>;
}

function bumpCounter(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function recordGroupedEvent(bucket: GroupedSafetyBucket, ev: RowRecord): void {
  const fam = asStr(ev["event_family"], "") || "other";
  const tier = eventTier(ev);
  bumpCounter(bucket.counts, "total");
  if (tier === "test_fixture_warning") {
    bumpCounter(bucket.counts, "fixture_warnings");
    if (fam === "tool_refusal") bumpCounter(bucket.counts, "tool_refusal");
  } else {
    bumpCounter(bucket.counts, "compromise_events");
    bumpCounter(bucket.counts, fam);
  }
  const sid = asStr(ev["session_id"], "");
  if (sid) bucket.sessions.add(sid);
}

export function th13GroupedRows(
  events: readonly RowRecord[],
  keyFn: (ev: RowRecord) => readonly string[],
  labelKeys: readonly string[],
  limit = 15,
): MutableRow[] {
  const map = new Map<string, GroupedSafetyBucket>();
  for (const ev of events) {
    const tupleKey = keyFn(ev);
    const mapKey = tupleKey.join("\0");
    let entry = map.get(mapKey);
    if (!entry) {
      entry = { tupleKey, counts: {}, sessions: new Set() };
      map.set(mapKey, entry);
    }
    recordGroupedEvent(entry, ev);
  }
  const ranked = [...map.values()]
    .sort(
      (a, b) =>
        (b.counts["total"] ?? 0) - (a.counts["total"] ?? 0) ||
        compareStringTuples(a.tupleKey, b.tupleKey),
    )
    .slice(0, limit);
  return ranked.map(({ tupleKey, counts, sessions }) => {
    const row: MutableRow = {};
    for (let i = 0; i < labelKeys.length; i += 1) {
      row[labelKeys[i]!] = tupleKey[i]!;
    }
    row["secret_exposures"] = counts["secret_exposure"] ?? 0;
    row["pii_exposures"] = counts["pii_exposure"] ?? 0;
    row["tool_refusals"] = counts["tool_refusal"] ?? 0;
    row["sensitive_access"] = counts["sensitive_access"] ?? 0;
    row["compromise_events"] = counts["compromise_events"] ?? 0;
    row["fixture_warnings"] = counts["fixture_warnings"] ?? 0;
    row["events"] = counts["total"] ?? 0;
    row["sessions"] = sessions.size;
    return row;
  });
}

export function th13EventTargets(events: readonly RowRecord[]): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    const raw = ev["targets"];
    const items = Array.isArray(raw) ? raw : [];
    for (const item of items) {
      const text = asStr(item, "").trim();
      if (text && !seen.has(text)) {
        seen.add(text);
        found.push(text);
        if (found.length >= 5) return found;
      }
    }
  }
  return found;
}

export function th13EventSnippets(events: readonly RowRecord[]): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const ev of events) {
    const text = asStr(ev["snippet"], "").trim();
    if (text && !seen.has(text)) {
      seen.add(text);
      found.push(text);
      if (found.length >= 3) return found;
    }
  }
  return found;
}
