/**
 * Deterministic Stage 2 theme builder for TH-09 (Cost, Spend & Billing Optimization).
 *
 * Parity port of `_build_th09` and helpers from
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import {
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asStr,
  compareStrings,
  fmean,
  giniCoefficient,
  median,
  num,
  percentile,
  rate,
  roundTo,
  subagentSpendUsd,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

const LONG_TAIL_TOKENS = 5_000_000;
const LONG_TAIL_SECONDS = 1800.0;

export function normalizeServiceTier(raw: unknown): string {
  const text = asStr(raw, "").trim().toLowerCase();
  if (text === "") return "unreported";
  if (text === "normal" || text === "default") return "standard";
  return text;
}

interface SessionTailEntry {
  harness: string;
  sessionId: string;
  tokens: number;
  durationSeconds: number;
  tasks: number;
}

function th09LongTailSessions(tasks: readonly RowRecord[]): MutableRow {
  const bySess = new Map<string, SessionTailEntry>();
  for (const task of tasks) {
    const sid = asStr(task["session_id"], "");
    if (!sid) continue;
    const harness = asStr(task["harness"], "");
    const key = `${harness}\0${sid}`;
    let acc = bySess.get(key);
    if (!acc) {
      acc = {
        harness,
        sessionId: sid,
        tokens: 0.0,
        durationSeconds: 0.0,
        tasks: 0.0,
      };
      bySess.set(key, acc);
    }
    acc.tokens +=
      Math.max(0.0, num(task["input_tokens"])) +
      Math.max(0.0, num(task["output_tokens"]));
    if (!asBool(task["is_subagent"])) {
      acc.durationSeconds += Math.max(0.0, num(task["duration_seconds"]));
      acc.tasks += 1.0;
    }
  }
  let totalTok = 0.0;
  const tail: SessionTailEntry[] = [];
  for (const entry of bySess.values()) {
    totalTok += entry.tokens;
    if (
      entry.tokens >= LONG_TAIL_TOKENS ||
      entry.durationSeconds >= LONG_TAIL_SECONDS
    ) {
      tail.push(entry);
    }
  }
  tail.sort(
    (a, b) =>
      b.tokens - a.tokens ||
      b.durationSeconds - a.durationSeconds ||
      compareStrings(a.sessionId, b.sessionId),
  );
  const tailTok = tail.reduce((s, item) => s + item.tokens, 0);
  return {
    sessions: bySess.size,
    tail_sessions: tail.length,
    tail_tokens: roundTo(tailTok, 0),
    tail_token_share: rate(tailTok, totalTok),
    token_threshold: LONG_TAIL_TOKENS,
    duration_threshold_seconds: LONG_TAIL_SECONDS,
    top_sessions: tail.slice(0, 10).map((item) => ({
      harness: item.harness,
      session_id: item.sessionId,
      tasks: roundTo(item.tasks, 0),
      total_tokens: roundTo(item.tokens, 0),
      duration_seconds: roundTo(item.durationSeconds, 1),
    })),
  };
}

function th09TokenMetrics(
  tasks: readonly RowRecord[],
  roots: readonly RowRecord[],
): MutableRow {
  let inputTokens = 0.0;
  let outputTokens = 0.0;
  let cachedTokens = 0.0;
  let subagentTokens = 0.0;
  let erroredTokens = 0.0;
  for (const t of tasks) {
    const inT = Math.max(0.0, num(t["input_tokens"]));
    const outT = Math.max(0.0, num(t["output_tokens"]));
    inputTokens += inT;
    outputTokens += outT;
    cachedTokens += Math.max(0.0, num(t["cached_input"]));
    subagentTokens += asBool(t["is_subagent"])
      ? inT + outT
      : Math.max(0.0, num(t["subagent_tokens"]));
    if (asBool(t["errored"])) erroredTokens += inT + outT;
  }
  const totalTokens = inputTokens + outputTokens;
  const cleanTasks = roots.filter((t) =>
    asBool(t["is_structural_clean"]),
  ).length;
  const verifiedEdits = roots.filter(
    (t) =>
      asBool(t["edited_source_code"]) && asBool(t["verified_after_last_edit"]),
  ).length;
  return {
    input_tokens: roundTo(inputTokens, 0),
    output_tokens: roundTo(outputTokens, 0),
    cached_input: roundTo(cachedTokens, 0),
    subagent_tokens: roundTo(subagentTokens, 0),
    root_tokens: roundTo(Math.max(0.0, totalTokens - subagentTokens), 0),
    total_tokens: roundTo(totalTokens, 0),
    tokens_per_task:
      roots.length > 0 ? roundTo(totalTokens / roots.length, 1) : null,
    tokens_per_clean_task:
      cleanTasks > 0 ? roundTo(totalTokens / cleanTasks, 1) : null,
    tokens_per_verified_edit:
      verifiedEdits > 0 ? roundTo(totalTokens / verifiedEdits, 1) : null,
    errored_tokens: roundTo(erroredTokens, 0),
    errored_token_share: rate(erroredTokens, totalTokens),
    subagent_token_share: rate(subagentTokens, totalTokens),
  };
}

function buildTierBreakdown(
  roots: readonly RowRecord[],
  totalUsd: number,
): MutableRow[] {
  const byTier = new Map<string, number[]>();
  for (const task of roots) {
    const tier = normalizeServiceTier(task["service_tier"]);
    const cost = Math.max(0.0, num(task["cost_usd"]));
    const list = byTier.get(tier);
    if (list) list.push(cost);
    else byTier.set(tier, [cost]);
  }
  return [...byTier.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([tier, vals]) => {
      const sum = vals.reduce((s, v) => s + v, 0);
      return {
        service_tier: tier,
        tasks: vals.length,
        total_cost_usd: roundTo(sum, 4),
        cost_share: rate(sum, totalUsd),
      };
    });
}

export function buildTh09(bucket: BucketData): ThemeBuilderResult {
  const roots = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const costs = roots.map((t) => Math.max(0.0, num(t["cost_usd"])));
  const totalUsd = bucket.tasks.reduce(
    (s, t) => s + Math.max(0.0, num(t["cost_usd"])),
    0,
  );
  const subUsd = bucket.tasks.reduce((s, t) => s + subagentSpendUsd(t), 0);
  const erroredUsd = bucket.tasks.reduce(
    (s, t) =>
      s + (asBool(t["errored"]) ? Math.max(0.0, num(t["cost_usd"])) : 0),
    0,
  );
  const tok = th09TokenMetrics(bucket.tasks, roots);
  const topK =
    costs.length > 0 ? Math.max(1, Math.ceil(costs.length * 0.1)) : 0;
  const topSum = [...costs]
    .sort((a, b) => b - a)
    .slice(0, topK)
    .reduce((s, v) => s + v, 0);
  const topShare = topK > 0 ? rate(topSum, totalUsd) : null;
  const tok5m = bucket.tasks.reduce(
    (s, t) => s + num(t["cache_creation_5m_tokens"]),
    0,
  );
  const tok1h = bucket.tasks.reduce(
    (s, t) => s + num(t["cache_creation_1h_tokens"]),
    0,
  );
  const { subagent_token_share: subTokenShare, ...spendTokFields } = tok;
  const tables: MutableRow = {
    spend_concentration: {
      tasks: roots.length,
      total_cost_usd: roundTo(totalUsd, 4),
      ...spendTokFields,
      mean_cost_usd: costs.length > 0 ? roundTo(fmean(costs), 4) : null,
      median_cost_usd: median(costs),
      p95_cost_usd: percentile(costs, 95.0),
      gini_coefficient: giniCoefficient(costs),
      top_10pct_spend_share: topShare,
      errored_spend_usd: roundTo(erroredUsd, 4),
      errored_spend_share: rate(erroredUsd, totalUsd),
    },
    subagent_share: {
      subagent_cost_usd: roundTo(subUsd, 4),
      root_cost_usd: roundTo(Math.max(0.0, totalUsd - subUsd), 4),
      subagent_cost_share: rate(subUsd, totalUsd),
      subagent_tokens: tok["subagent_tokens"],
      subagent_token_share: subTokenShare,
    },
    service_tier_breakdown: buildTierBreakdown(roots, totalUsd),
    ttl_spend: {
      cache_creation_5m_tokens: roundTo(tok5m, 2),
      cache_creation_1h_tokens: roundTo(tok1h, 2),
      ttl_1h_share: rate(tok1h, tok5m + tok1h),
    },
    long_tail_sessions: th09LongTailSessions(bucket.tasks),
  };
  const flagged = [...roots]
    .sort((a, b) => num(b["cost_usd"]) - num(a["cost_usd"]))
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .filter((t) => num(t["cost_usd"]) > 0)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      harness: asStr(t["harness"], ""),
      model: asStr(t["model"], ""),
      service_tier: normalizeServiceTier(t["service_tier"]),
      cost_usd: roundTo(num(t["cost_usd"]), 4),
      errored: asBool(t["errored"]),
    }));
  return [tables, flagged, []];
}
