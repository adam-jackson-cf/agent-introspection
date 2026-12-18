/**
 * TH-13 safety event and safety daily series attribution helpers for AE-19
 * daily series derivation.
 *
 * Parity port of TH-13 daily-series helpers in
 * `src/agent_introspection/diagnosis/themes.py`.
 */

import {
  asBool,
  asStr,
  compareStrings,
  num,
  type RowRecord,
} from "./theme-builders-core";

export type DaySlotMap = Map<string, [number, number, number]>;
type TaskWindow = readonly [string, string, string];

export function ensureDaySlot(
  byDay: DaySlotMap,
  day: string,
): [number, number, number] {
  let slot = byDay.get(day);
  if (!slot) {
    slot = [0.0, 0.0, 0.0];
    byDay.set(day, slot);
  }
  return slot;
}

export function normTs(raw: unknown): string {
  return asStr(raw, "")
    .trim()
    .replaceAll("T", " ")
    .replace(/Z+$/, "")
    .slice(0, 19);
}

function buildTaskWindowsBySession(
  tasks: readonly RowRecord[],
  taskDayFn: (row: RowRecord) => string,
): Map<string, TaskWindow[]> {
  const windows = new Map<string, TaskWindow[]>();
  for (const task of tasks) {
    if (asBool(task["is_subagent"])) continue;
    const harness = asStr(task["harness"], "");
    const sessionId = asStr(task["session_id"], "");
    const startTs = normTs(task["start_ts"]);
    const endTs = normTs(task["end_ts"]);
    const day = taskDayFn(task);
    if (sessionId && startTs && day !== "unknown") {
      const key = `${harness}\0${sessionId}`;
      const list = windows.get(key);
      const entry: TaskWindow = [startTs, endTs || startTs, day];
      if (list) list.push(entry);
      else windows.set(key, [entry]);
    }
  }
  for (const spans of windows.values()) {
    spans.sort((a, b) => compareStrings(a[0], b[0]));
  }
  return windows;
}

function resolveSafetyEventDay(
  ev: RowRecord,
  windows: Map<string, TaskWindow[]>,
): string {
  const evTs = normTs(ev["ts"]);
  const key = `${asStr(ev["harness"], "")}\0${asStr(ev["session_id"], "")}`;
  let matchedDay = "";
  for (const [startTs, endTs, tDay] of windows.get(key) ?? []) {
    if (startTs <= evTs) {
      if (evTs <= endTs) matchedDay = tDay;
    } else {
      break;
    }
  }
  if (matchedDay) return matchedDay;
  const day = evTs.slice(0, 10);
  return day.length === 10 ? day : "";
}

function isTh13GuardrailEvent(ev: RowRecord): boolean {
  const fam = asStr(ev["event_family"], "");
  const kind = asStr(ev["kind"], "");
  return (
    (fam === "tool_refusal" && kind === "policy_blocked") ||
    (fam === "sensitive_access" && kind === "gate_bypass")
  );
}

function isTh13CompromiseEvent(ev: RowRecord): boolean {
  if ((asStr(ev["exposure_tier"], "") || "compromise") !== "compromise") {
    return false;
  }
  const fam = asStr(ev["event_family"], "");
  const kind = asStr(ev["kind"], "");
  return (
    fam === "secret_exposure" ||
    (fam === "sensitive_access" && kind !== "gate_bypass")
  );
}

function buildSafetyCallKey(ev: RowRecord): string {
  const rawCallId = asStr(ev["call_id"], "").trim();
  const eventIdentity = rawCallId
    ? `call:${rawCallId}`
    : `ev:${normTs(ev["ts"])}:${asStr(ev["tool_name"], "")}:${asStr(ev["command_head"], "")}`;
  return `${asStr(ev["harness"], "")}\0${asStr(ev["session_id"], "")}\0${eventIdentity}`;
}

function shouldIncludeSafetyEvent(ev: RowRecord, unified: boolean): boolean {
  if (isTh13CompromiseEvent(ev)) return true;
  return unified && isTh13GuardrailEvent(ev);
}

export function addTh13SafetyEventsToByDay(
  byDay: DaySlotMap,
  safetyEvents: readonly RowRecord[],
  tasks: readonly RowRecord[],
  taskDayFn: (row: RowRecord) => string,
): void {
  const windows = buildTaskWindowsBySession(tasks, taskDayFn);
  const unified = safetyEvents.some((ev) => isTh13GuardrailEvent(ev));
  if (unified) {
    for (const vals of byDay.values()) vals[0] = 0.0;
  }
  const seenByDay = new Map<string, Set<string>>();
  for (const ev of safetyEvents) {
    if (!shouldIncludeSafetyEvent(ev, unified)) continue;
    const day = resolveSafetyEventDay(ev, windows);
    if (day.length !== 10) continue;
    const callKey = buildSafetyCallKey(ev);
    let seen = seenByDay.get(day);
    if (!seen) {
      seen = new Set();
      seenByDay.set(day, seen);
    }
    seen.add(callKey);
  }
  for (const [day, callKeys] of seenByDay.entries()) {
    const vals = ensureDaySlot(byDay, day);
    vals[0] += callKeys.size;
    if (vals[1] < vals[0]) vals[1] = vals[0];
  }
}

function dailyRowAddedCalls(row: RowRecord, unified: boolean): number {
  if (unified) {
    return Math.max(0.0, num(row["th13_affected_calls"]));
  }
  if (
    row["compromise_affected_calls"] !== null &&
    row["compromise_affected_calls"] !== undefined
  ) {
    return Math.max(0.0, num(row["compromise_affected_calls"]));
  }
  return (
    Math.max(0.0, num(row["compromise_secret_exposures"])) +
    Math.max(0.0, num(row["compromise_sensitive_access"]))
  );
}

export function addTh13SafetyDailyToByDay(
  byDay: DaySlotMap,
  safetyDailyRows: readonly RowRecord[],
): void {
  const unified = safetyDailyRows.some(
    (row) =>
      row["th13_affected_calls"] !== null &&
      row["th13_affected_calls"] !== undefined,
  );
  if (unified) {
    for (const vals of byDay.values()) vals[0] = 0.0;
  }
  const touchedDays = new Set<string>();
  for (const row of safetyDailyRows) {
    const day = asStr(row["date"] || row["day"], "").slice(0, 10);
    if (day.length !== 10) continue;
    const added = dailyRowAddedCalls(row, unified);
    if (added <= 0.0) continue;
    ensureDaySlot(byDay, day)[0] += added;
    touchedDays.add(day);
  }
  for (const day of touchedDays) {
    const vals = ensureDaySlot(byDay, day);
    if (vals[1] < vals[0]) vals[1] = vals[0];
  }
}
