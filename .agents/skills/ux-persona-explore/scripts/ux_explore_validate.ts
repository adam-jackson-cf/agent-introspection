import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const UTILITIES: ReadonlySet<string> = new Set([
  "anchor",
  "helpful",
  "neutral",
  "confusing",
  "dead_end",
]);
export const OUTCOMES: ReadonlySet<string> = new Set([
  "completed",
  "partial",
  "blocked",
]);
export const PERSONA_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const RUN_ITER_RE = /-iter-(\d{3,})$/;
export const TRIAL_FILE_RE =
  /^(?<persona>[a-z0-9][a-z0-9_-]*)-r(?<trial>\d+)\.jsonl$/;
export const RUBRIC_KEYS = [
  "r1_comprehension",
  "r2_signal_vs_confusion",
  "r3_task_fit",
] as const;

export type RubricKey = (typeof RUBRIC_KEYS)[number];
export type JsonObject = Record<string, unknown>;

export interface StepRecord {
  record_type: "step";
  ts: string;
  step: number;
  url: string;
  page: string;
  area: string;
  action: string;
  intent: string;
  observation: string;
  r1_comprehension: number;
  r2_signal_vs_confusion: number;
  r3_task_fit: number;
  utility: string;
  missing: string;
  visible_nav: string[];
  visible_tabs: string[];
  screenshot: string;
}

export interface VerdictRecord {
  record_type: "verdict";
  ts: string;
  persona_id: string;
  task_outcome: string;
  summary: string;
  top_anchors: string[];
  unused_or_skipped: string[];
  top_missing: string[];
}

export interface PersonasValidationResult {
  valid: true;
  persona_count: number;
  ids: string[];
}

export function cmpCodepoint(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

export function nowUtcIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function nowStamp(): string {
  return nowUtcIso().replaceAll(":", "");
}

export function isPlainObject(val: unknown): val is JsonObject {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function loadJsonArg(raw: string): JsonObject {
  const text = raw === "-" ? readFileSync(0, "utf8") : raw;
  const parsed: unknown = JSON.parse(text);
  if (!isPlainObject(parsed)) {
    throw new Error("payload must be a JSON object");
  }
  return parsed;
}

function requireStr(doc: JsonObject, key: string, allowEmpty = false): string {
  const val = doc[key];
  if (typeof val !== "string") {
    throw new Error(`field '${key}' must be a string`);
  }
  if (!allowEmpty && val.trim().length === 0) {
    throw new Error(`field '${key}' must be non-empty`);
  }
  return val;
}

function optionalStr(doc: JsonObject, key: string): string {
  if (!(key in doc)) {
    return "";
  }
  return requireStr(doc, key, true);
}

function requireScore(doc: JsonObject, key: string): number {
  const val = doc[key];
  if (typeof val !== "number" || !Number.isInteger(val) || val < 0 || val > 3) {
    throw new Error(`field '${key}' must be an integer 0..3`);
  }
  return val;
}

function requireStrList(doc: JsonObject, key: string): string[] {
  const val = doc[key];
  if (!Array.isArray(val) || !val.every((x) => typeof x === "string")) {
    throw new Error(`field '${key}' must be a list of strings`);
  }
  return [...val];
}

function optionalStrList(doc: JsonObject, key: string): string[] {
  if (!(key in doc)) {
    return [];
  }
  return requireStrList(doc, key);
}

function validateTask(task: unknown, pid: string): void {
  if (!isPlainObject(task)) {
    throw new Error(`persona '${pid}': each task must be an object`);
  }
  for (const field of ["id", "question", "done_when"]) {
    requireStr(task, field);
  }
}

function validatePersonaEntry(item: unknown, seen: Set<string>): void {
  if (!isPlainObject(item)) {
    throw new Error("each persona must be an object");
  }
  const pid = requireStr(item, "id");
  if (!PERSONA_ID_RE.test(pid)) {
    throw new Error(`invalid persona id '${pid}'`);
  }
  if (seen.has(pid)) {
    throw new Error(`duplicate persona id '${pid}'`);
  }
  seen.add(pid);
  for (const field of ["name", "role", "knowledge_level", "start_url"]) {
    requireStr(item, field);
  }
  const spots = requireStrList(item, "blind_spots");
  if (spots.length === 0 || spots.some((s) => s.trim().length === 0)) {
    throw new Error(
      `persona '${pid}': 'blind_spots' must contain non-empty strings`,
    );
  }
  const tasks = item["tasks"];
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error(`persona '${pid}': 'tasks' must be a non-empty list`);
  }
  for (const task of tasks) {
    validateTask(task, pid);
  }
}

export function validatePersonasDoc(doc: JsonObject): PersonasValidationResult {
  requireStr(doc, "app_name");
  if ("base_url" in doc) {
    requireStr(doc, "base_url");
  }
  const personas = doc["personas"];
  if (!Array.isArray(personas) || personas.length === 0) {
    throw new Error("'personas' must be a non-empty list");
  }
  const seen = new Set<string>();
  for (const item of personas) {
    validatePersonaEntry(item, seen);
  }
  return {
    valid: true,
    persona_count: personas.length,
    ids: [...seen].toSorted(cmpCodepoint),
  };
}

export function validateStep(doc: JsonObject): StepRecord {
  const step = doc["step"];
  if (typeof step !== "number" || !Number.isInteger(step) || step < 1) {
    throw new Error("field 'step' must be an integer >= 1");
  }
  const utility = requireStr(doc, "utility");
  if (!UTILITIES.has(utility)) {
    const allowed = [...UTILITIES].toSorted(cmpCodepoint).join(", ");
    throw new Error(`field 'utility' must be one of [${allowed}]`);
  }
  return {
    record_type: "step",
    ts: nowUtcIso(),
    step,
    url: requireStr(doc, "url"),
    page: requireStr(doc, "page"),
    area: optionalStr(doc, "area"),
    action: requireStr(doc, "action"),
    intent: optionalStr(doc, "intent"),
    observation: requireStr(doc, "observation"),
    r1_comprehension: requireScore(doc, "r1_comprehension"),
    r2_signal_vs_confusion: requireScore(doc, "r2_signal_vs_confusion"),
    r3_task_fit: requireScore(doc, "r3_task_fit"),
    utility,
    missing: optionalStr(doc, "missing"),
    visible_nav: optionalStrList(doc, "visible_nav"),
    visible_tabs: optionalStrList(doc, "visible_tabs"),
    screenshot: optionalStr(doc, "screenshot"),
  };
}

export function validateVerdict(doc: JsonObject): VerdictRecord {
  const outcome = requireStr(doc, "task_outcome");
  if (!OUTCOMES.has(outcome)) {
    const allowed = [...OUTCOMES].toSorted(cmpCodepoint).join(", ");
    throw new Error(`field 'task_outcome' must be one of [${allowed}]`);
  }
  return {
    record_type: "verdict",
    ts: nowUtcIso(),
    persona_id: requireStr(doc, "persona_id"),
    task_outcome: outcome,
    summary: requireStr(doc, "summary"),
    top_anchors: optionalStrList(doc, "top_anchors"),
    unused_or_skipped: optionalStrList(doc, "unused_or_skipped"),
    top_missing: optionalStrList(doc, "top_missing"),
  };
}

export function appendJsonl(logPath: string, record: object): void {
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, `${JSON.stringify(record)}\n`, "utf8");
}

function nextIteration(runsDir: string): number {
  if (!existsSync(runsDir)) {
    return 1;
  }
  let highest = 0;
  for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const match = RUN_ITER_RE.exec(entry.name);
    if (match?.[1]) {
      highest = Math.max(highest, Number.parseInt(match[1], 10));
    }
  }
  return highest + 1;
}

export function initRun(
  root: string,
  timestamp?: string,
): { run_id: string; run_dir: string } {
  const runsDir = join(root, "runs");
  mkdirSync(runsDir, { recursive: true });
  const stamp = timestamp ?? nowStamp();
  const iteration = nextIteration(runsDir);
  const runId = `${stamp}-iter-${String(iteration).padStart(3, "0")}`;
  const runDir = join(runsDir, runId);
  mkdirSync(runDir);
  return { run_id: runId, run_dir: runDir };
}
