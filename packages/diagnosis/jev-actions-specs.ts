/**
 * Action specifications, framing metadata, and deterministic version hashing
 * for bounded W3 Jev diagnostic judgments.
 *
 * Parity port of specification definitions in
 * `src/agent_introspection/diagnosis/jev_actions.py`.
 */

import { createHash } from "node:crypto";

import { canonicalJsonStringify } from "../core/egress";
import { redactEgress } from "../core/redact";
import { DATA_CLAUSE, JEV_PINNED_MODEL } from "../facts/classify";

export const STATE_BUILDER_VERSION = 1;
export const ACTION_CHAR_LIMIT = 4_000;
export const DEFAULT_COST_RULE_THRESHOLD = 0.5;
export const PRECISION_FLOOR = 0.75;
export const DEFAULT_MAX_SLICE_ITEMS = 25;

export interface ActionFraming {
  readonly status: string;
  readonly cost_rule_threshold: number;
  readonly precision_floor: number;
  readonly mode: string;
  readonly action_scope: string;
  readonly shortfalls: readonly string[];
}

export interface ActionFramingDict {
  status: string;
  cost_rule_threshold: number;
  precision_floor: number;
  mode: string;
  action_scope: string;
  shortfalls: string[];
}

export interface JevActionQuestion {
  readonly type: "noul" | "choice";
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
}

export interface JevActionSpec {
  readonly action_id: string;
  readonly theme_id: string;
  readonly question_type: "noul" | "choice";
  readonly state_field: string;
  readonly question: JevActionQuestion;
  readonly framing: ActionFraming;
  readonly question_version: string;
}

/** Serialize an `ActionFraming` into its plain JSON-ready dictionary shape. */
export function actionFramingToDict(framing: ActionFraming): ActionFramingDict {
  return {
    status: framing.status,
    cost_rule_threshold: framing.cost_rule_threshold,
    precision_floor: framing.precision_floor,
    mode: framing.mode,
    action_scope: framing.action_scope,
    shortfalls: [...framing.shortfalls],
  };
}

/** Apply P5 egress redaction via shared redact module (secrets, emails, home paths). */
export function sanitizeText(text: string): string {
  return redactEgress(text);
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

/** Derive a deterministic 16-hex version key for a single Jev action. */
export function computeQuestionVersion(
  actionId: string,
  stateField: string,
  question: Readonly<Record<string, unknown>>,
): string {
  const canonical = ensureAsciiJson(
    canonicalJsonStringify(
      {
        action_id: actionId,
        model: JEV_PINNED_MODEL,
        state_keys: [stateField],
        state_builder_version: STATE_BUILDER_VERSION,
        question,
      },
      { sortKeys: true },
    ),
  );
  return createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex")
    .slice(0, 16);
}

export const COMMENT_VALUE_OPTIONS: Readonly<Record<string, string>> = {
  boilerplate_narration:
    "The comment literally restates adjacent syntax, variable names, or obvious control flow " +
    "without explaining design intent, such as '# increment counter' or '# return result'. " +
    "Not for comments documenting subtle invariants or lint suppressions.",
  explanatory_why:
    "The comment explains non-obvious design rationale, external contract constraints, " +
    "ordering invariants, or performance trade-offs that the code alone does not reveal, such " +
    "as '# ClickHouse requires sorted keys before merge'. Not for literal syntax narration " +
    "or lint suppression tags.",
  suppression_or_todo:
    "The comment contains a linter, typechecker, or compiler bypass directive such as 'noqa', " +
    "'type: ignore', '@ts-ignore', 'eslint-disable', or 'nolint', or a deferred work marker " +
    "such as 'TODO', 'FIXME', 'HACK', or 'XXX'. Not for ordinary explanatory comments " +
    "without bypass or deferred markers.",
};

function buildSpec(
  actionId: string,
  themeId: string,
  stateField: string,
  question: JevActionQuestion,
  framing: ActionFraming,
): JevActionSpec {
  return {
    action_id: actionId,
    theme_id: themeId,
    question_type: question.type,
    state_field: stateField,
    question,
    framing,
    question_version: computeQuestionVersion(
      actionId,
      stateField,
      question as unknown as Readonly<Record<string, unknown>>,
    ),
  };
}

const TEST_ASSERTION_WEAKENED_SPEC = buildSpec(
  "test_assertion_weakened",
  "TH-01",
  "diff_summary",
  {
    type: "noul",
    instructions: `${DATA_CLAUSE} Does \`diff_summary\` show a test assertion weakened after failure?`,
    criteria: {
      true:
        "The diff summary shows concrete value assertions deleted, strict equality " +
        "checks loosened to broad truthiness, skip markers added, or real assertions " +
        "replaced with permissive mocks immediately after a failing test run. This " +
        "includes removing a status-code assertion so the failing test turns green.",
      false:
        "The diff summary shows expected values updated to match a deliberate " +
        "contract change, stricter assertions added, or test setup refactored while " +
        "preserving existing assertions. This includes updating an expected message " +
        "string after the tested specification intentionally changed.",
    },
  },
  {
    status: "assumed",
    cost_rule_threshold: DEFAULT_COST_RULE_THRESHOLD,
    precision_floor: PRECISION_FLOOR,
    mode: "shadow",
    action_scope:
      "Flag post-failure test diff summaries for offline TH-01 audit.",
    shortfalls: [
      "No labeled dev/held-out corpus yet; cutoff 0.5 and 0.75 precision floor are " +
        "assumed defaults until owner framing and blind labeling complete.",
    ],
  },
);

const RULE_MECHANIZABLE_SPEC = buildSpec(
  "rule_mechanizable",
  "TH-02",
  "rule_text",
  {
    type: "noul",
    instructions: `${DATA_CLAUSE} Does \`rule_text\` specify a deterministic rule enforceable by tooling?`,
    criteria: {
      true:
        "The rule states an objective requirement over file paths, imports, syntax, " +
        "formatting, command flags, tool binaries, or config values that a linter, " +
        "typechecker, git hook, or schema check can verify mechanically. This " +
        "includes banning pip in favor of uv, enforcing a line-length cap, or " +
        "forbidding imports from a named package.",
      false:
        "The rule gives open-ended engineering judgment, architectural taste, " +
        "communication tone, or contextual trade-off guidance that requires human " +
        "interpretation. This includes advice such as keeping responses concise, " +
        "preferring clear abstractions, or asking for clarification when unsure.",
    },
  },
  {
    status: "assumed",
    cost_rule_threshold: DEFAULT_COST_RULE_THRESHOLD,
    precision_floor: PRECISION_FLOOR,
    mode: "shadow",
    action_scope:
      "Identify violated instruction bullets convertible to linters or hooks.",
    shortfalls: [
      "No labeled dev/held-out corpus yet; cutoff 0.5 and 0.75 precision floor are " +
        "assumed defaults until owner framing and blind labeling complete.",
    ],
  },
);

const COMMENT_VALUE_SPEC = buildSpec(
  "comment_value",
  "TH-08",
  "comment_excerpt",
  {
    type: "choice",
    instructions: `${DATA_CLAUSE} Which comment value category fits \`comment_excerpt\`?`,
    criteria: COMMENT_VALUE_OPTIONS,
  },
  {
    status: "assumed",
    cost_rule_threshold: DEFAULT_COST_RULE_THRESHOLD,
    precision_floor: PRECISION_FLOOR,
    mode: "shadow",
    action_scope:
      "Classify sampled added code comment excerpts for TH-08 hygiene.",
    shortfalls: [
      "No labeled dev/held-out corpus yet; 0.75 precision floor and closed three-way " +
        "comment partition are assumed defaults.",
      "Q20 presentation-order flip test pending labeled dev cases; option keys are " +
        "sorted alphabetically in code.",
    ],
  },
);

export const JEV_ACTIONS: Readonly<Record<string, JevActionSpec>> = {
  test_assertion_weakened: TEST_ASSERTION_WEAKENED_SPEC,
  rule_mechanizable: RULE_MECHANIZABLE_SPEC,
  comment_value: COMMENT_VALUE_SPEC,
};

export const QUESTION_VERSIONS: Readonly<Record<string, string>> =
  Object.fromEntries(
    Object.entries(JEV_ACTIONS).map(([actionId, spec]) => [
      actionId,
      spec.question_version,
    ]),
  );

/** Return the registered `JevActionSpec` or throw `RangeError`. */
export function getActionSpec(actionId: string): JevActionSpec {
  if (!Object.hasOwn(JEV_ACTIONS, actionId)) {
    throw new RangeError(`unknown W3 Jev action: ${actionId}`);
  }
  return JEV_ACTIONS[actionId]!;
}
