/**
 * Rubric versioning, threshold loading, and harness preamble stripping for
 * Jev prompt classification.
 *
 * Parity port of `src/agent_introspection/facts/classify_rubric.py`.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalJsonStringify } from "../core/egress";
import {
  JEV_PINNED_MODEL,
  QUESTIONS,
  STATE_KEYS,
  type QuestionMap,
} from "./classify-rubric-questions";
import { getSqlAssetOverride, resolveSqlAssetDir } from "./sql-assets";

export * from "./classify-rubric-questions";

export interface ThresholdDecision {
  readonly threshold: number;
}

export interface ThresholdQuestionEntry {
  readonly mode: string;
  readonly decision: ThresholdDecision;
  readonly [key: string]: unknown;
}

export interface ThresholdsTable {
  readonly schema_version: number;
  readonly model: string;
  readonly classifier_version: number;
  readonly question_version: string;
  readonly score_space: string;
  readonly questions: Readonly<Record<string, ThresholdQuestionEntry>>;
  readonly [key: string]: unknown;
}

function ensureAsciiJson(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out +=
      code > 0x7f ? `\\u${code.toString(16).padStart(4, "0")}` : (raw[i] ?? "");
  }
  return out;
}

/** Deterministic 16-hex-char SHA-256 hash of the active model, state keys, and questions. */
export function questionVersion(questions: QuestionMap): string {
  const canonical = ensureAsciiJson(
    canonicalJsonStringify(
      {
        model: JEV_PINNED_MODEL,
        state_keys: [...STATE_KEYS],
        questions,
      },
      { sortKeys: true },
    ),
  );
  return createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex")
    .slice(0, 16);
}

export const QUESTION_VERSION: string = questionVersion(QUESTIONS);

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const THRESHOLDS_PATH: string = resolve(
  MODULE_DIR,
  "../../src/agent_introspection/facts/prompt_label_thresholds.json",
);

/** Load the enforced Jev threshold configuration table from overrides or disk. */
export function loadThresholds(path?: string): ThresholdsTable {
  if (path !== undefined) {
    return JSON.parse(readFileSync(path, "utf8")) as ThresholdsTable;
  }
  const override = getSqlAssetOverride("prompt_label_thresholds.json");
  if (override !== undefined) {
    return JSON.parse(override) as ThresholdsTable;
  }
  const resolved = resolve(
    resolveSqlAssetDir(),
    "..",
    "prompt_label_thresholds.json",
  );
  return JSON.parse(readFileSync(resolved, "utf8")) as ThresholdsTable;
}

function thresholdFor(table: ThresholdsTable, questionId: string): number {
  const entry = table.questions[questionId];
  if (!entry) {
    throw new Error(`missing threshold entry for question '${questionId}'`);
  }
  return Number(entry.decision.threshold);
}

const THRESHOLDS = loadThresholds();
export const CORRECTION_THRESHOLD: number = thresholdFor(
  THRESHOLDS,
  "correction",
);
export const HANDOFF_FIT_THRESHOLD: number = thresholdFor(
  THRESHOLDS,
  "handoff_any_fits",
);
export const HAS_FRICTION_THRESHOLD: number = thresholdFor(
  THRESHOLDS,
  "has_friction",
);
export const PROACTIVE_GAP_THRESHOLD: number = thresholdFor(
  THRESHOLDS,
  "proactive_gap",
);

const XML_SYSTEM_BLOCK_RE =
  /^\s*<(?:system-reminder|system_instruction|context_metadata)[^>]*>[\s\S]*?<\/(?:system-reminder|system_instruction|context_metadata)>\s*/i;
const SOUL_PREAMBLE_RE =
  /^\s*\[Your SOUL\.md was updated;[\s\S]*?(?=\n\[(?:Your MEMORY\.md|Orca:)|$)\s*/;
const BRACKET_HEADER_RE = /^\[[^\]]+\]\s*\n?/;
const FENCED_BLOCK_RE = /^(?:(?:Changed|Added):[^\n]*\n)*<<<[\s\S]*?\n>>>\s*/;
const NEEDS_YOU_TRAILER_RE = /^If your owner's message[\s\S]*?(?:\n\n|$)/;
const TASK_MARKER = "\n=== TASK ===\n";

function stripBracketPreamble(cleaned: string): string {
  if (!cleaned.startsWith("[Your ") && !cleaned.startsWith("[Orca:")) {
    return cleaned;
  }
  const match = BRACKET_HEADER_RE.exec(cleaned);
  if (!match) return cleaned;
  let rest = cleaned.slice(match[0].length);
  const fenced = FENCED_BLOCK_RE.exec(rest);
  if (fenced) rest = rest.slice(fenced[0].length);
  if (cleaned.startsWith("[Orca: your items in Needs you")) {
    const trailer = NEEDS_YOU_TRAILER_RE.exec(rest);
    if (trailer) rest = rest.slice(trailer[0].length);
  }
  return rest.trim().length > 0 ? rest.trimStart() : cleaned;
}

/** Strip leading harness/orchestrator metadata wrappers before Jev classification. */
export function stripHarnessPreambles(text: string): string {
  let cleaned = text.trim();
  for (let i = 0; i < 12; i += 1) {
    const prev = cleaned;
    cleaned = cleaned.replace(XML_SYSTEM_BLOCK_RE, "").trimStart();
    cleaned = cleaned.replace(SOUL_PREAMBLE_RE, "").trimStart();
    cleaned = stripBracketPreamble(cleaned);
    if (cleaned === prev) break;
  }
  if (cleaned.startsWith("You are working inside Orca, a multi-agent IDE.")) {
    const idx = cleaned.indexOf(TASK_MARKER);
    if (idx >= 0) {
      cleaned = cleaned.slice(idx + TASK_MARKER.length).trim();
    }
  }
  return cleaned.length > 0 ? cleaned : text.trim();
}
