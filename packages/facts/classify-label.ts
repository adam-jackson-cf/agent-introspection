/**
 * Jev answer validation, threshold gating, usage cost accounting, and
 * prompt redaction/clipping helpers.
 *
 * Parity port of labeling helpers from `src/agent_introspection/facts/classify.py`.
 */

import { redactEgress } from "../core/redact";
import {
  CLASSIFIER_VERSION,
  CORRECTION_THRESHOLD,
  HANDOFF_FIT_THRESHOLD,
  HAS_FRICTION_THRESHOLD,
  JEV_INPUT_USD_PER_MTOK,
  JEV_PINNED_MODEL,
  PROMPT_CHAR_LIMIT,
  QUESTIONS,
  QUESTION_VERSION,
  SENTIMENTS,
  type QuestionMap,
  type QuestionSpec,
} from "./classify-rubric";

export interface PromptLabel {
  readonly task_type: string;
  readonly task_type_confidence: number;
  readonly correction: number;
  readonly correction_kind: string;
  readonly proactive_gap: number;
  readonly rework_severity: number;
  readonly rework_severity_score: number;
  readonly sentiment: string;
  readonly sentiment_confidence: number;
  readonly handoff_intent: string;
  readonly handoff_any_fits: number;
  readonly prompt_specificity: number;
  readonly prompt_specificity_score: number;
  readonly complexity: number;
  readonly complexity_score: number;
  readonly friction_target: string;
  readonly friction_target_confidence: number;
  readonly classifier_model: string;
  readonly classifier_version: number;
  readonly question_version: string;
  readonly cost_usd: number;
  readonly latency_ms: number;
}

export const UNLABELLED: PromptLabel = {
  task_type: "",
  task_type_confidence: 0.0,
  correction: 0.0,
  correction_kind: "",
  sentiment: "",
  sentiment_confidence: 0.0,
  proactive_gap: 0.0,
  handoff_intent: "",
  handoff_any_fits: 0.0,
  prompt_specificity: 0,
  prompt_specificity_score: 0.0,
  complexity: 0,
  complexity_score: 0.0,
  rework_severity: 0,
  rework_severity_score: 0.0,
  friction_target: "",
  friction_target_confidence: 0.0,
  classifier_model: JEV_PINNED_MODEL,
  classifier_version: CLASSIFIER_VERSION,
  question_version: QUESTION_VERSION,
  cost_usd: 0.0,
  latency_ms: 0,
};

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function requireRecord(
  obj: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = obj[key];
  if (!isPlainRecord(value)) throw new TypeError(`missing object field ${key}`);
  return value;
}

function requireNumber(obj: Record<string, unknown>, key: string): number {
  const value = obj[key];
  if (!isFiniteNumber(value))
    throw new TypeError(`invalid numeric field ${key}`);
  return value;
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string") {
    throw new TypeError(`invalid string field ${key}`);
  }
  return value;
}

/** Scrub secrets and PII from prompt text prior to external Jev classification. */
export function redact(text: string): string {
  return redactEgress(text);
}

/** Clip long prompt text while retaining head and tail context. */
export function clip(text: string, limit = PROMPT_CHAR_LIMIT): string {
  if (text.length <= limit) return text;
  const tail = Math.min(Math.floor(limit / 5), 2_000);
  const head = limit - tail;
  const tailSlice = tail > 0 ? text.slice(-tail) : "";
  return `${text.slice(0, head)}\n…[${text.length - head - tail} characters omitted]…\n${tailSlice}`;
}

/** Return USD cost from a Jev response usage block. */
export function usageCost(usage: unknown): number {
  if (usage === null || usage === undefined) return 0.0;
  if (!isPlainRecord(usage)) {
    throw new Error("usage must be a mapping");
  }
  if (Object.hasOwn(usage, "cost")) {
    const rawCost = usage["cost"];
    if (!isFiniteNumber(rawCost) || rawCost < 0) {
      throw new Error("usage.cost must be a finite non-negative number");
    }
    return rawCost;
  }
  if (Object.hasOwn(usage, "input_tokens")) {
    const rawTokens = usage["input_tokens"];
    if (!isFiniteNumber(rawTokens) || rawTokens < 0) {
      throw new Error(
        "usage.input_tokens must be a finite non-negative number",
      );
    }
    return (rawTokens * JEV_INPUT_USD_PER_MTOK) / 1_000_000;
  }
  return 0.0;
}

function scoreLevel(answer: Record<string, unknown>, levels: number): number {
  const probs = requireRecord(answer, "probabilities");
  let bestLevel = 0;
  let bestProb = -Infinity;
  for (let i = 0; i < levels; i += 1) {
    const p = requireNumber(probs, String(i));
    if (p > bestProb) {
      bestProb = p;
      bestLevel = i;
    }
  }
  return bestLevel;
}

function validScore(given: Record<string, unknown>, levels: number): boolean {
  const score = given["score"];
  const probs = given["probabilities"];
  if (!isFiniteNumber(score) || score < 0 || score > levels - 1) return false;
  if (!isPlainRecord(probs)) return false;
  if (Object.keys(probs).length !== levels) return false;
  for (let i = 0; i < levels; i += 1) {
    if (!isFiniteNumber(probs[String(i)])) return false;
  }
  return true;
}

function validAnswer(question: QuestionSpec, given: unknown): boolean {
  if (!isPlainRecord(given) || given["type"] !== question.type) return false;
  if (question.type === "choice") {
    const choice = given["choice"];
    return (
      typeof choice === "string" && Object.hasOwn(question.criteria, choice)
    );
  }
  if (question.type === "noul") {
    const noul = given["noul"];
    return isFiniteNumber(noul) && noul >= 0 && noul <= 1;
  }
  return validScore(given, question.criteria.length);
}

/** Validate that every expected rubric question has a well-formed Jev answer. */
export function answersMatch(
  answers: Record<string, unknown>,
  questions: QuestionMap = QUESTIONS,
): boolean {
  for (const [questionId, question] of Object.entries(questions)) {
    if (!validAnswer(question, answers[questionId])) return false;
  }
  return true;
}

function followupFields(
  answers: Record<string, unknown>,
  isFirstTurn: boolean,
): Pick<
  PromptLabel,
  | "correction"
  | "correction_kind"
  | "proactive_gap"
  | "rework_severity"
  | "rework_severity_score"
> {
  if (isFirstTurn) {
    return {
      correction: 0.0,
      correction_kind: "",
      proactive_gap: 0.0,
      rework_severity: 0,
      rework_severity_score: 0.0,
    };
  }
  const correction = requireNumber(
    requireRecord(answers, "correction"),
    "noul",
  );
  const isCorrection = correction >= CORRECTION_THRESHOLD;
  const rework = requireRecord(answers, "rework_severity");
  return {
    correction,
    correction_kind: isCorrection
      ? requireString(requireRecord(answers, "correction_kind"), "choice")
      : "",
    proactive_gap: requireNumber(
      requireRecord(answers, "proactive_gap"),
      "noul",
    ),
    rework_severity: isCorrection ? scoreLevel(rework, 3) : 0,
    rework_severity_score: isCorrection ? requireNumber(rework, "score") : 0.0,
  };
}

/** Convert validated Jev question answers into a normalized prompt label payload. */
export function label(
  answers: Record<string, unknown>,
  cost: number,
  latencyMs = 0,
  options?: { readonly isFirstTurn?: boolean | undefined },
): PromptLabel {
  const taskType = requireRecord(answers, "task_type");
  const sentiment = requireRecord(answers, "sentiment");
  const handoffAnyFits = requireNumber(
    requireRecord(answers, "handoff_any_fits"),
    "noul",
  );
  const handoffIntent =
    handoffAnyFits >= HANDOFF_FIT_THRESHOLD
      ? requireString(requireRecord(answers, "handoff_intent"), "choice")
      : "";
  const specificity = requireRecord(answers, "prompt_specificity");
  const complexity = requireRecord(answers, "complexity");
  const hasFriction = requireNumber(
    requireRecord(answers, "has_friction"),
    "noul",
  );
  const frictionRaw = requireRecord(answers, "friction_target");
  const frictionConfRaw = requireNumber(frictionRaw, "confidence");
  const frictionGated = hasFriction >= HAS_FRICTION_THRESHOLD;
  const sentimentName =
    SENTIMENTS[scoreLevel(sentiment, SENTIMENTS.length)] ?? "neutral";
  return {
    task_type: requireString(taskType, "choice"),
    task_type_confidence: requireNumber(taskType, "confidence"),
    ...followupFields(answers, Boolean(options?.isFirstTurn)),
    sentiment: sentimentName,
    sentiment_confidence: requireNumber(sentiment, "confidence"),
    handoff_intent: handoffIntent,
    handoff_any_fits: handoffAnyFits,
    prompt_specificity: scoreLevel(specificity, 3),
    prompt_specificity_score: requireNumber(specificity, "score"),
    complexity: scoreLevel(complexity, 3),
    complexity_score: requireNumber(complexity, "score"),
    friction_target: frictionGated
      ? requireString(frictionRaw, "choice")
      : "none",
    friction_target_confidence: frictionGated
      ? frictionConfRaw
      : Math.max(0.0, Math.min(1.0, 1.0 - hasFriction)),
    classifier_model: JEV_PINNED_MODEL,
    classifier_version: CLASSIFIER_VERSION,
    question_version: QUESTION_VERSION,
    cost_usd: cost,
    latency_ms: latencyMs,
  };
}
