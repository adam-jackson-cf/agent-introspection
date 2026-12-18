/**
 * Bounded, opt-in W3 Jev diagnostic action evaluator with fail-closed
 * validation and P5 egress redaction.
 *
 * Parity port of `src/agent_introspection/diagnosis/jev_actions.py`.
 */

import {
  DecisionError,
  JEV_PINNED_MODEL,
  JevUnavailableError,
  clip,
  httpPoster,
  isPlainRecord,
  usageCost,
  type Clock,
  type Poster,
} from "../facts/classify";
import {
  ACTION_CHAR_LIMIT,
  DEFAULT_MAX_SLICE_ITEMS,
  actionFramingToDict,
  getActionSpec,
  sanitizeText,
  type ActionFramingDict,
  type JevActionSpec,
} from "./jev-actions-specs";

export * from "./jev-actions-specs";

const REDACTED_ONLY_RE =
  /^(?:\[REDACTED(?: PRIVATE KEY)?\]|<REDACTED>|REDACTED)$/;

export class JevActionStateError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "JevActionStateError";
  }
}

export interface EvaluateJevActionOptions {
  readonly key: string;
  readonly post?: Poster | undefined;
  readonly clock?: Clock | undefined;
}

export interface EvaluateFlaggedSliceOptions {
  readonly key: string;
  readonly post?: Poster | undefined;
  readonly maxItems?: number | undefined;
  readonly clock?: Clock | undefined;
}

export interface JevActionEvaluation {
  action_id: string;
  theme_id: string;
  question_type: "noul" | "choice";
  classifier_model: string;
  question_version: string;
  framing: ActionFramingDict;
  input_chars: number;
  cost_usd: number;
  latency_ms: number;
  score?: number;
  threshold?: number;
  flagged?: boolean;
  choice?: string;
  confidence?: number;
}

export type FlaggedSliceItemResult =
  | (JevActionEvaluation & { item_id: string; status: "evaluated" })
  | {
      item_id: string;
      status: "failed";
      reason: string;
      latency_ms: number;
    };

export interface FlaggedSliceSummary {
  action_id: string;
  theme_id: string;
  question_version: string;
  classifier_model: string;
  framing: ActionFramingDict;
  requested: number;
  capped_to: number;
  evaluated: number;
  skipped: number;
  failed: number;
  total_cost_usd: number;
  results: FlaggedSliceItemResult[];
}

const defaultClock: Clock = () => performance.now() / 1000;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function roundBankers(value: number, digits: number): number {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floored = Math.floor(scaled);
  const diff = scaled - floored;
  const rounded =
    diff === 0.5
      ? floored % 2 === 0
        ? floored
        : floored + 1
      : Math.round(scaled);
  const result = rounded / factor;
  return Object.is(result, -0) ? 0 : result;
}

function elapsedMs(start: number, clock: Clock): number {
  return Math.max(0, roundBankers((clock() - start) * 1000, 0));
}

/** Build a minimal Q18/Q19/P5-compliant state containing only the action's single field. */
export function buildActionState(
  actionId: string,
  state: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const spec = getActionSpec(actionId);
  const raw = state[spec.state_field];
  if (typeof raw !== "string") {
    throw new JevActionStateError(
      `${actionId} requires non-empty string field '${spec.state_field}'`,
    );
  }
  const cleaned = clip(sanitizeText(raw).trim(), ACTION_CHAR_LIMIT);
  if (!cleaned || REDACTED_ONLY_RE.test(cleaned)) {
    throw new JevActionStateError(
      `${actionId} skipped: missing or redacted-only '${spec.state_field}'`,
    );
  }
  return { [spec.state_field]: cleaned };
}

function parseNoulAnswer(
  given: Record<string, unknown>,
  cutoff: number,
  latencyMs: number,
): { score: number; threshold: number; flagged: boolean } {
  const noul = given["noul"];
  if (!isFiniteNumber(noul) || noul < 0.0 || noul > 1.0) {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
  return { score: noul, threshold: cutoff, flagged: noul >= cutoff };
}

function parseChoiceAnswer(
  spec: JevActionSpec,
  given: Record<string, unknown>,
  latencyMs: number,
): { choice: string; confidence: number } {
  const choice = given["choice"];
  const confidence = given["confidence"];
  if (
    typeof choice !== "string" ||
    !Object.hasOwn(spec.question.criteria, choice)
  ) {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
  if (!isFiniteNumber(confidence) || confidence < 0.0 || confidence > 1.0) {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
  return { choice, confidence };
}

function parseAnswer(
  spec: JevActionSpec,
  given: unknown,
  cutoff: number,
  latencyMs: number,
): Partial<JevActionEvaluation> {
  if (!isPlainRecord(given) || given["type"] !== spec.question_type) {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
  if (spec.question_type === "noul") {
    return parseNoulAnswer(given, cutoff, latencyMs);
  }
  if (spec.question_type === "choice") {
    return parseChoiceAnswer(spec, given, latencyMs);
  }
  throw new DecisionError("unexpected_answers", latencyMs);
}

/** Evaluate a single optional W3 Jev action with fail-closed validation and P5 safety. */
export async function evaluateJevAction(
  actionId: string,
  state: Readonly<Record<string, unknown>>,
  options: EvaluateJevActionOptions,
): Promise<JevActionEvaluation> {
  const spec = getActionSpec(actionId);
  const minimalState = buildActionState(actionId, state);
  const post = options.post ?? httpPoster;
  const clock = options.clock ?? defaultClock;
  const body = new TextEncoder().encode(
    JSON.stringify({
      model: JEV_PINNED_MODEL,
      state: minimalState,
      questions: { [actionId]: spec.question },
    }),
  );
  const start = clock();
  let response: unknown;
  try {
    response = await post(body, options.key);
  } catch (err) {
    if (err instanceof JevUnavailableError) throw err;
    throw new DecisionError("request_failed", elapsedMs(start, clock));
  }
  const latencyMs = elapsedMs(start, clock);
  if (!isPlainRecord(response) || response["model"] !== JEV_PINNED_MODEL) {
    throw new JevUnavailableError(
      "Jev resolved to an unexpected model; re-evaluate the questions",
    );
  }
  const answers = response["answers"];
  if (!isPlainRecord(answers)) {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
  const parsed = parseAnswer(
    spec,
    answers[actionId],
    spec.framing.cost_rule_threshold,
    latencyMs,
  );
  let cost: number;
  try {
    cost = usageCost(response["usage"]);
  } catch {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
  return {
    action_id: spec.action_id,
    theme_id: spec.theme_id,
    question_type: spec.question_type,
    classifier_model: JEV_PINNED_MODEL,
    question_version: spec.question_version,
    framing: actionFramingToDict(spec.framing),
    input_chars: minimalState[spec.state_field]!.length,
    cost_usd: cost,
    latency_ms: latencyMs,
    ...parsed,
  };
}

function resolveItemId(
  item: Readonly<Record<string, unknown>>,
  idx: number,
): string {
  const raw =
    Object.hasOwn(item, "item_id") && item["item_id"] !== undefined
      ? item["item_id"] === null
        ? "None"
        : String(item["item_id"])
      : `item-${idx}`;
  return sanitizeText(raw);
}

/** Run a bounded opt-in W3 Jev action across at most `maxItems` flagged records. */
export async function evaluateFlaggedSlice(
  actionId: string,
  items: readonly Readonly<Record<string, unknown>>[],
  options: EvaluateFlaggedSliceOptions,
): Promise<FlaggedSliceSummary> {
  const spec = getActionSpec(actionId);
  const maxItems = options.maxItems ?? DEFAULT_MAX_SLICE_ITEMS;
  const capped = items.slice(0, Math.max(0, maxItems));
  const results: FlaggedSliceItemResult[] = [];
  let skipped = 0;
  let failed = 0;
  for (let idx = 0; idx < capped.length; idx += 1) {
    const item = capped[idx]!;
    const itemId = resolveItemId(item, idx);
    try {
      const decision = await evaluateJevAction(actionId, item, {
        key: options.key,
        post: options.post,
        clock: options.clock,
      });
      results.push({ item_id: itemId, status: "evaluated", ...decision });
    } catch (err) {
      if (err instanceof JevActionStateError) {
        skipped += 1;
        continue;
      }
      if (err instanceof DecisionError) {
        failed += 1;
        results.push({
          item_id: itemId,
          status: "failed",
          reason: err.reason,
          latency_ms: err.latency_ms,
        });
        continue;
      }
      throw err;
    }
  }
  const evaluated = results.filter((r) => r.status === "evaluated");
  const totalCost = evaluated.reduce((sum, r) => sum + Number(r.cost_usd), 0);
  return {
    action_id: spec.action_id,
    theme_id: spec.theme_id,
    question_version: spec.question_version,
    classifier_model: JEV_PINNED_MODEL,
    framing: actionFramingToDict(spec.framing),
    requested: items.length,
    capped_to: capped.length,
    evaluated: evaluated.length,
    skipped,
    failed,
    total_cost_usd: roundBankers(totalCost, 6),
    results,
  };
}
