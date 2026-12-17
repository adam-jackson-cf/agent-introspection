/**
 * Jev prompt classifier orchestration and ClickHouse batch runner.
 *
 * Parity port of `src/agent_introspection/facts/classify.py`.
 */

import type { SqlRunner } from "../core/clickhouse";
import {
  DecisionError,
  JevUnavailableError,
  MAX_ATTEMPTS,
  WORKERS,
  httpPoster,
  type Clock,
  type KeySource,
  type Poster,
} from "./classify-http";
import {
  UNLABELLED,
  answersMatch,
  clip,
  isPlainRecord,
  label,
  redact,
  usageCost,
  type PromptLabel,
} from "./classify-label";
import {
  COMMON_QUESTIONS,
  JEV_PINNED_MODEL,
  QUESTIONS,
  stripHarnessPreambles,
} from "./classify-rubric";
import {
  attemptPromptKey,
  buildPendingQuery,
  canonicalServiceName,
  insertPromptLabelsSql,
} from "./classify-sql";

export * from "./classify-http";
export * from "./classify-label";
export * from "./classify-rubric";
export * from "./classify-sql";

export interface PendingPromptRow {
  readonly harness: string;
  readonly prompt_key: string;
  readonly session_id: string;
  readonly prompt_id: string;
  readonly ts: string;
  readonly prompt: string;
  readonly attempts: number;
  readonly turn_index?: number | null | undefined;
}

export interface PromptLabelRow extends PromptLabel {
  readonly harness: string;
  readonly session_id: string;
  readonly prompt_key: string;
  readonly prompt_id: string;
  readonly ts: string;
  readonly prompt_length: number;
  readonly attempts: number;
  readonly classified_at: string;
  readonly status: string;
  readonly reason: string;
}

export interface ClassifyRunOptions {
  readonly days?: number | undefined;
  readonly limit?: number | undefined;
  readonly key: KeySource;
  readonly post?: Poster | undefined;
  readonly relabelBelowVersion?: number | null | undefined;
  readonly relabel?: boolean | undefined;
  readonly retryFailed?: boolean | undefined;
  readonly clock?: Clock | undefined;
}

export interface ClassifyRunSummary {
  readonly pending: number;
  readonly labelled: number;
  readonly failed: number;
  readonly cost_usd: number;
}

export interface DecideOptions {
  readonly clock?: Clock | undefined;
  readonly turnIndex?: number | null | undefined;
}

export interface ClassifyRowOptions {
  readonly clock?: Clock | undefined;
  readonly isRelabel?: boolean | undefined;
  readonly retryFailed?: boolean | undefined;
}

const defaultClock: Clock = () => performance.now() / 1000;

function elapsedMs(start: number, clock: Clock): number {
  return Math.max(0, Math.round((clock() - start) * 1000));
}

function extractLabelFromResponse(
  response: Record<string, unknown>,
  activeQuestions: typeof QUESTIONS,
  latencyMs: number,
  isFirstTurn: boolean,
): PromptLabel {
  if (response["model"] !== JEV_PINNED_MODEL) {
    throw new JevUnavailableError(
      "Jev resolved to an unexpected model; re-evaluate the questions",
    );
  }
  const answers = response["answers"];
  if (!isPlainRecord(answers) || !answersMatch(answers, activeQuestions)) {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
  try {
    return label(answers, usageCost(response["usage"]), latencyMs, {
      isFirstTurn,
    });
  } catch {
    throw new DecisionError("unexpected_answers", latencyMs);
  }
}

/** Classify a single prompt via the provided Jev poster with turn-1 gating. */
export async function decide(
  prompt: string,
  key: string,
  post: Poster,
  options?: DecideOptions,
): Promise<PromptLabel> {
  const clock = options?.clock ?? defaultClock;
  const isFirstTurn = options?.turnIndex === 1;
  const activeQuestions = isFirstTurn ? COMMON_QUESTIONS : QUESTIONS;
  const body = new TextEncoder().encode(
    JSON.stringify({
      model: JEV_PINNED_MODEL,
      state: { message: clip(stripHarnessPreambles(redact(prompt))) },
      questions: activeQuestions,
    }),
  );
  const start = clock();
  let response: Record<string, unknown>;
  try {
    response = await post(body, key);
  } catch (err) {
    if (err instanceof JevUnavailableError) throw err;
    throw new DecisionError("request_failed", elapsedMs(start, clock));
  }
  return extractLabelFromResponse(
    response,
    activeQuestions,
    elapsedMs(start, clock),
    isFirstTurn,
  );
}

function nextAttemptCount(priorAttempts: number, retryFailed: boolean): number {
  if (retryFailed && priorAttempts >= MAX_ATTEMPTS) return 1;
  return Math.min(255, priorAttempts + 1);
}

function buildFailedRow(
  base: Omit<PromptLabelRow, keyof PromptLabel | "status" | "reason">,
  promptKey: string,
  isRelabel: boolean,
  err: DecisionError,
): PromptLabelRow {
  return {
    ...base,
    prompt_key: isRelabel ? attemptPromptKey(promptKey) : promptKey,
    status: isRelabel ? "relabel_failed" : "failed",
    reason: err.reason,
    ...UNLABELLED,
    latency_ms: err.latency_ms,
  };
}

/** Classify one pending prompt row into a ClickHouse `prompt_labels` record. */
export async function classifyRow(
  prompt: PendingPromptRow,
  key: string,
  post: Poster,
  options?: ClassifyRowOptions,
): Promise<PromptLabelRow> {
  const attempts = nextAttemptCount(
    Math.trunc(Number(prompt.attempts)),
    Boolean(options?.retryFailed),
  );
  const turnIndex =
    prompt.turn_index != null ? Math.trunc(Number(prompt.turn_index)) : null;
  const base = {
    harness: canonicalServiceName(String(prompt.harness)),
    session_id: prompt.session_id,
    prompt_key: prompt.prompt_key,
    prompt_id: prompt.prompt_id,
    ts: prompt.ts,
    prompt_length: prompt.prompt.length,
    attempts,
    classified_at: new Date().toISOString(),
  };
  try {
    const labels = await decide(prompt.prompt, key, post, {
      clock: options?.clock,
      turnIndex,
    });
    return { ...base, status: "labelled", reason: "", ...labels };
  } catch (err) {
    if (!(err instanceof DecisionError)) throw err;
    return buildFailedRow(
      base,
      prompt.prompt_key,
      Boolean(options?.isRelabel),
      err,
    );
  }
}

async function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let nextIndex = 0;
  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      const item = items[idx];
      if (item !== undefined) {
        results[idx] = await worker(item);
      }
    }
  }
  const count = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: count }, () => runWorker()));
  return results;
}

/** Query pending prompts from ClickHouse, classify them via Jev, and store labels. */
export async function run(
  runSql: SqlRunner,
  options: ClassifyRunOptions,
): Promise<ClassifyRunSummary> {
  const days = options.days ?? 2;
  const limit = options.limit ?? 60;
  const isRelabel =
    Boolean(options.relabel) || options.relabelBelowVersion != null;
  const query = buildPendingQuery({
    days,
    limit,
    relabelBelowVersion: options.relabelBelowVersion,
    relabel: options.relabel,
    retryFailed: options.retryFailed,
  });
  const rawOutput = await runSql(query);
  const prompts = rawOutput
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as PendingPromptRow);
  if (prompts.length === 0) {
    return { pending: 0, labelled: 0, failed: 0, cost_usd: 0.0 };
  }
  const secret = await options.key();
  const post = options.post ?? httpPoster;
  const rows = await mapPool(prompts, WORKERS, (prompt) =>
    classifyRow(prompt, secret, post, {
      clock: options.clock,
      isRelabel,
      retryFailed: options.retryFailed,
    }),
  );
  const labelled = rows.filter((row) => row.status === "labelled");
  if (rows.length > 0) {
    const insertRows = rows.map(
      (row) => row as unknown as Record<string, unknown>,
    );
    await runSql(insertPromptLabelsSql(insertRows).join(";\n"));
  }
  const totalCost = labelled.reduce((sum, row) => sum + row.cost_usd, 0);
  return {
    pending: prompts.length,
    labelled: labelled.length,
    failed: rows.length - labelled.length,
    cost_usd: Math.round(totalCost * 1_000_000) / 1_000_000,
  };
}

export const classifyPrompts = run;
