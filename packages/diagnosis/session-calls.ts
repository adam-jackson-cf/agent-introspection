/**
 * Phase compression, tool-error formatting, and timestamp call-to-task attribution.
 *
 * Parity port of the phase and call-attribution helpers in `src/agent_introspection/diagnosis/session.py`.
 */

import { roundOpt } from "./filters";
import { type SqlRow, asInt, asOptFloat } from "./sql";

export const PHASE_ALIAS: Readonly<Record<string, string>> = {
  explore_read: "explore",
  explore_search: "explore",
  mutate_edit: "edit",
};

const FALLBACK_GRACE_SECONDS = 60.0;
const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|z|[+-]\d{2}:?\d{2})?)?$/;

export interface PhaseRun {
  phase: string;
  count: number;
}

export interface ToolErrorEntry {
  readonly tool: string;
  readonly action_kind: string;
  readonly command_head: string;
  readonly command_sub: string;
  readonly error_category: string;
  readonly failure_class: string;
  readonly exit_code: number | null;
  readonly duration_ms: number | null;
}

export type UnassignedCallEntry = ToolErrorEntry & {
  readonly ts: string;
  readonly task_id: string;
  readonly outcome: string;
};

export interface TaskWindow {
  readonly taskId: string;
  readonly startS: number;
  readonly endS: number | null;
  readonly nextStartS: number | null;
}

function rawStr(row: SqlRow, key: string): string {
  const val = row[key];
  return val === undefined || val === null ? "" : String(val);
}

export function phaseToken(call: SqlRow): string {
  const raw = String(
    call["action_kind"] || call["tool_family"] || call["tool"] || "other",
  );
  const kind = Object.hasOwn(PHASE_ALIAS, raw) ? PHASE_ALIAS[raw]! : raw;
  const outcome = rawStr(call, "outcome");
  if (kind === "verify") {
    if (outcome === "succeeded") return "verify:ok";
    if (outcome === "failed") return "verify:fail";
    return "verify";
  }
  if (outcome === "failed") return `${kind}:fail`;
  if (outcome === "policy_blocked") return `${kind}:blocked`;
  return kind;
}

export function compressPhases(
  calls: readonly SqlRow[],
): readonly [string, PhaseRun[]] {
  const runs: PhaseRun[] = [];
  for (const call of calls) {
    const token = phaseToken(call);
    const last = runs[runs.length - 1];
    if (last !== undefined && last.phase === token) {
      last.count += 1;
    } else {
      runs.push({ phase: token, count: 1 });
    }
  }
  const summaryText = runs.map((r) => `${r.phase}(${r.count})`).join(" -> ");
  return [summaryText, runs];
}

export function toolErrorEntry(call: SqlRow): ToolErrorEntry {
  const exitRaw = call["exit_code"];
  return {
    tool: rawStr(call, "tool"),
    action_kind: rawStr(call, "action_kind"),
    command_head: rawStr(call, "command_head"),
    command_sub: rawStr(call, "command_sub"),
    error_category: rawStr(call, "error_category"),
    failure_class: rawStr(call, "failure_class"),
    exit_code:
      exitRaw !== null && exitRaw !== undefined ? asInt(exitRaw) : null,
    duration_ms: roundOpt(asOptFloat(call["duration_ms"])),
  };
}

export function unassignedCallEntry(call: SqlRow): UnassignedCallEntry {
  return {
    ts: rawStr(call, "ts"),
    task_id: rawStr(call, "task_id"),
    outcome: rawStr(call, "outcome"),
    ...toolErrorEntry(call),
  };
}

function parseTzOffsetSeconds(tz: string | undefined): number {
  if (!tz || tz === "Z" || tz === "z") return 0;
  const sign = tz[0] === "-" ? -1 : 1;
  const digits = tz.slice(1).replace(":", "");
  const hours = Number.parseInt(digits.slice(0, 2), 10);
  const mins = Number.parseInt(digits.slice(2, 4), 10);
  return sign * (hours * 3600 + mins * 60);
}

interface IsoParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly min: number;
  readonly sec: number;
  readonly frac: number;
  readonly tz: string | undefined;
}

function parseIsoParts(match: RegExpExecArray): IsoParts {
  const fracStr = match[7] ?? "";
  return {
    year: Number.parseInt(match[1]!, 10),
    month: Number.parseInt(match[2]!, 10),
    day: Number.parseInt(match[3]!, 10),
    hour: match[4] ? Number.parseInt(match[4], 10) : 0,
    min: match[5] ? Number.parseInt(match[5], 10) : 0,
    sec: match[6] ? Number.parseInt(match[6], 10) : 0,
    frac: fracStr ? Number.parseFloat(`0.${fracStr}`) : 0,
    tz: match[8],
  };
}

function isValidUtcParts(parts: IsoParts, utcMs: number): boolean {
  const check = new Date(utcMs);
  return (
    check.getUTCFullYear() === parts.year &&
    check.getUTCMonth() === parts.month - 1 &&
    check.getUTCDate() === parts.day &&
    check.getUTCHours() === parts.hour &&
    check.getUTCMinutes() === parts.min &&
    check.getUTCSeconds() === parts.sec
  );
}

export function parseTsSeconds(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (!text) return null;
  const match = ISO_TS_RE.exec(text);
  if (match === null) return null;
  const parts = parseIsoParts(match);
  const utcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.min,
    parts.sec,
  );
  if (!isValidUtcParts(parts, utcMs)) return null;
  return utcMs / 1000 + parts.frac - parseTzOffsetSeconds(parts.tz);
}

function nextKnownStart(
  starts: readonly (number | null)[],
  afterIdx: number,
): number | null {
  for (let j = afterIdx + 1; j < starts.length; j += 1) {
    const candidate = starts[j];
    if (candidate !== null && candidate !== undefined) return candidate;
  }
  return null;
}

export function buildTaskWindows(taskRows: readonly SqlRow[]): TaskWindow[] {
  const starts = taskRows.map((task) => parseTsSeconds(task["start_ts"]));
  const windows: TaskWindow[] = [];
  for (let idx = 0; idx < taskRows.length; idx += 1) {
    const task = taskRows[idx]!;
    const startS = starts[idx] ?? null;
    const tid = task["task_id"] ? String(task["task_id"]) : "";
    if (!tid || startS === null) continue;
    let endS = parseTsSeconds(task["end_ts"]);
    if (endS === null) {
      const dur = asOptFloat(task["duration_seconds"]);
      if (dur !== null && dur >= 0.0) endS = startS + dur;
    }
    windows.push({
      taskId: tid,
      startS,
      endS,
      nextStartS: nextKnownStart(starts, idx),
    });
  }
  return windows;
}

function findEnclosedWindow(
  callS: number,
  windows: readonly TaskWindow[],
): string | null {
  let enclosedLast: string | null = null;
  for (const win of windows) {
    if (win.endS !== null && win.startS <= callS && callS <= win.endS) {
      enclosedLast = win.taskId;
    }
  }
  return enclosedLast;
}

export function matchCallWindow(
  callS: number,
  windows: readonly TaskWindow[],
): string | null {
  const enclosed = findEnclosedWindow(callS, windows);
  if (enclosed !== null) return enclosed;
  for (const win of windows) {
    if (callS < win.startS) continue;
    if (win.nextStartS !== null && callS >= win.nextStartS) continue;
    const boundS = win.endS ?? win.startS;
    if (callS <= boundS + FALLBACK_GRACE_SECONDS) return win.taskId;
  }
  return null;
}

export function attributeSessionCalls(
  taskRows: readonly SqlRow[],
  callRows: readonly SqlRow[],
): readonly [Map<string, SqlRow[]>, SqlRow[]] {
  const knownIds = new Set<string>();
  for (const task of taskRows) {
    if (task["task_id"]) knownIds.add(String(task["task_id"]));
  }
  const windows = buildTaskWindows(taskRows);
  const callsByTask = new Map<string, SqlRow[]>();
  const unassigned: SqlRow[] = [];
  for (const call of callRows) {
    const tid = call["task_id"] ? String(call["task_id"]) : "";
    const target = knownIds.has(tid)
      ? tid
      : !tid
        ? (() => {
            const callS = parseTsSeconds(call["ts"]);
            return callS !== null ? matchCallWindow(callS, windows) : null;
          })()
        : null;
    if (target !== null) {
      const list = callsByTask.get(target) ?? [];
      list.push(call);
      callsByTask.set(target, list);
    } else {
      unassigned.push(call);
    }
  }
  return [callsByTask, unassigned];
}
