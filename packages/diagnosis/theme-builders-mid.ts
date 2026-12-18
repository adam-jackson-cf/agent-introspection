/**
 * Deterministic Stage 2 theme builders for TH-04 (Model, Effort & Harness)
 * and TH-05 (Context, Caching & Compaction Dynamics).
 *
 * Parity port of `_build_th04` and `_build_th05` from
 * `src/agent_introspection/diagnosis/theme_builders.py`.
 */

import {
  MAX_FLAGGED_EXAMPLES,
  asBool,
  asInt,
  asStr,
  caveat,
  compareStringTuples,
  compareStrings,
  correctionRate,
  median,
  num,
  rate,
  roundTo,
  sanitizeValue,
  type BucketData,
  type CaveatRecord,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";

const CACHE_WRITE_UNEMITTED_HARNESSES: ReadonlySet<string> = new Set([
  "antigravity-cli",
  "codex-app-server",
  "codex_cli_rs",
  "codex_exec",
]);

function th04ExplicitCalls(row: RowRecord): number {
  return row["explicit_outcome_calls"] !== null &&
    row["explicit_outcome_calls"] !== undefined
    ? Math.max(0, asInt(row["explicit_outcome_calls"]))
    : Math.max(0, asInt(row["tool_calls"]));
}

function groupTh04Strata(
  rootTasks: readonly RowRecord[],
): Map<
  string,
  { key: readonly [string, string, string, string]; rows: RowRecord[] }
> {
  const grouped = new Map<
    string,
    { key: readonly [string, string, string, string]; rows: RowRecord[] }
  >();
  for (const task of rootTasks) {
    const key: readonly [string, string, string, string] = [
      asStr(task["harness"], "") || "unknown",
      asStr(task["model"], "") || "unknown",
      asStr(task["effort"], "") || "default",
      asStr(task["task_type"], "") || "unlabelled",
    ];
    const mapKey = key.join("\0");
    const existing = grouped.get(mapKey);
    if (existing) existing.rows.push(task);
    else grouped.set(mapKey, { key, rows: [task] });
  }
  return grouped;
}

function compactionDistribution(
  rootTasks: readonly RowRecord[],
): Record<string, number> {
  let bin0 = 0;
  let bin1 = 0;
  let bin2Plus = 0;
  for (const t of rootTasks) {
    const c = asInt(t["compaction_count"]);
    if (c === 0) bin0 += 1;
    else if (c === 1) bin1 += 1;
    else bin2Plus += 1;
  }
  return { "0": bin0, "1": bin1, "2+": bin2Plus };
}

export function buildTh04(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const excludedSubagents = bucket.tasks.length - rootTasks.length;
  const grouped = groupTh04Strata(rootTasks);
  const strata = [...grouped.values()]
    .sort((a, b) => compareStringTuples(a.key, b.key))
    .map(({ key: [harness, model, effort, taskType], rows }) => ({
      harness,
      model,
      effort,
      task_type: taskType,
      tasks: rows.length,
      errored_rate: rate(
        rows.filter((r) => asBool(r["errored"])).length,
        rows.length,
      ),
      tool_failure_rate: rate(
        rows.reduce((s, r) => s + asInt(r["failed_tool_calls"]), 0),
        rows.reduce((s, r) => s + th04ExplicitCalls(r), 0),
      ),
      correction_rate: correctionRate(rows),
      median_duration_s: median(rows.map((r) => num(r["duration_seconds"]))),
      total_cost_usd: roundTo(
        rows.reduce((s, r) => s + num(r["cost_usd"]), 0),
        4,
      ),
    }));
  const caveats: Record<string, unknown>[] = [];
  const hasDrift = Object.keys(bucket.drift_status).length > 0;
  if (!hasDrift) {
    caveats.push(
      caveat(
        "missing_drift_status",
        "PCA Q + MEWMA drift summary not supplied.",
      ),
    );
  }
  const tables: MutableRow = {
    root_only_filter: {
      root_tasks: rootTasks.length,
      excluded_subagent_rows: excludedSubagents,
    },
    stratum_breakdown: strata,
    compaction_drops: {
      total_compactions: rootTasks.reduce(
        (s, t) => s + asInt(t["compaction_count"]),
        0,
      ),
      inferred_compactions: rootTasks.reduce(
        (s, t) => s + asInt(t["inferred_compaction_count"]),
        0,
      ),
      distribution: compactionDistribution(rootTasks),
    },
    drift_status: hasDrift
      ? sanitizeValue({ ...bucket.drift_status })
      : { status: "not_evaluated", strata: [] },
  };
  const flagged = [...strata]
    .sort((a, b) => num(b["errored_rate"]) - num(a["errored_rate"]))
    .filter((row) => num(row["errored_rate"]) >= 0.25)
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((row) => ({
      harness: row.harness,
      model: row.model,
      effort: row.effort,
      task_type: row.task_type,
      errored_rate: row.errored_rate,
      tasks: row.tasks,
    }));
  return [tables, flagged, caveats];
}

function th05HarnessCacheRow(
  harness: string,
  rows: readonly RowRecord[],
): MutableRow {
  const inTok = rows.reduce((s, r) => s + asInt(r["input_tokens"]), 0);
  const cachedTok = rows.reduce((s, r) => s + asInt(r["cached_input"]), 0);
  const writeTok = rows.reduce(
    (s, r) => s + asInt(r["cache_creation_input"]),
    0,
  );
  const writeObs = rows.filter(
    (r) =>
      asInt(r["cache_creation_input"]) > 0 || asBool(r["cache_write_observed"]),
  ).length;
  return {
    harness,
    tasks: rows.length,
    input_tokens: inTok,
    cached_input: cachedTok,
    uncached_input: Math.max(0, inTok - cachedTok),
    cache_hit_rate: rate(cachedTok, inTok),
    cache_creation_input: writeTok,
    cache_write_observed_tasks: writeObs,
    cache_creation_5m_tokens: roundTo(
      rows.reduce((s, r) => s + num(r["cache_creation_5m_tokens"]), 0),
      2,
    ),
    cache_creation_1h_tokens: roundTo(
      rows.reduce((s, r) => s + num(r["cache_creation_1h_tokens"]), 0),
      2,
    ),
    cache_cliff_rate: rate(
      rows.filter((r) => asBool(r["cache_cliff"])).length,
      rows.length,
    ),
  };
}

function th05CacheCaveats(byHarness: Map<string, RowRecord[]>): CaveatRecord[] {
  const caveats: CaveatRecord[] = [];
  const unemitted = [...byHarness.keys()]
    .filter((h) => CACHE_WRITE_UNEMITTED_HARNESSES.has(h))
    .sort(compareStrings);
  if (unemitted.length > 0) {
    caveats.push(
      caveat(
        "cache_write_unmeasured_harnesses",
        `Cache-creation token counts are not emitted by ${unemitted.join(", ")}; ` +
          "zeros for those harnesses indicate unmeasured writes rather than zero writes.",
      ),
    );
  }
  if (byHarness.has("oh-my-pi")) {
    caveats.push(
      caveat(
        "cache_ttl_unsplit_omp",
        "oh-my-pi reports aggregate cache_creation_input without a 5m/1h TTL split.",
      ),
    );
  }
  return caveats;
}

export function buildTh05(bucket: BucketData): ThemeBuilderResult {
  const rootTasks = bucket.tasks.filter((t) => !asBool(t["is_subagent"]));
  const inTok = bucket.tasks.reduce((s, t) => s + asInt(t["input_tokens"]), 0);
  const cachedTok = bucket.tasks.reduce(
    (s, t) => s + asInt(t["cached_input"]),
    0,
  );
  const writeTok = bucket.tasks.reduce(
    (s, t) => s + asInt(t["cache_creation_input"]),
    0,
  );
  const writeObs = rootTasks.filter(
    (t) =>
      asInt(t["cache_creation_input"]) > 0 || asBool(t["cache_write_observed"]),
  ).length;
  const tok5m = rootTasks.reduce(
    (s, t) => s + num(t["cache_creation_5m_tokens"]),
    0,
  );
  const tok1h = rootTasks.reduce(
    (s, t) => s + num(t["cache_creation_1h_tokens"]),
    0,
  );
  const cliffs = rootTasks.filter((t) => asBool(t["cache_cliff"])).length;
  const minRates = rootTasks
    .filter(
      (t) => t["min_cache_rate"] !== null && t["min_cache_rate"] !== undefined,
    )
    .map((t) => num(t["min_cache_rate"]));
  const peaks = rootTasks
    .filter(
      (t) =>
        t["peak_input_tokens"] !== null && t["peak_input_tokens"] !== undefined,
    )
    .map((t) => num(t["peak_input_tokens"]));
  const byHarness = new Map<string, RowRecord[]>();
  for (const task of rootTasks) {
    const h = asStr(task["harness"], "") || "unknown";
    const list = byHarness.get(h);
    if (list) list.push(task);
    else byHarness.set(h, [task]);
  }
  const harnessTtl = [...byHarness.entries()]
    .sort((a, b) => compareStrings(a[0], b[0]))
    .map(([h, rows]) => th05HarnessCacheRow(h, rows));
  const tables: MutableRow = {
    cache_ttl_volume: {
      input_tokens: inTok,
      cached_input: cachedTok,
      uncached_input: Math.max(0, inTok - cachedTok),
      cache_hit_rate: rate(cachedTok, inTok),
      cache_creation_input: writeTok,
      cache_write_observed_tasks: writeObs,
      cache_creation_5m_tokens: roundTo(tok5m, 2),
      cache_creation_1h_tokens: roundTo(tok1h, 2),
      ttl_1h_share: rate(tok1h, tok5m + tok1h),
      by_harness: harnessTtl,
    },
    cache_cliffs: {
      tasks: rootTasks.length,
      cache_cliff_count: cliffs,
      cache_cliff_rate: rate(cliffs, rootTasks.length),
      median_min_cache_rate: median(minRates),
      median_peak_input_tokens: median(peaks),
    },
    compaction_counts: {
      total_compactions: rootTasks.reduce(
        (s, t) => s + asInt(t["compaction_count"]),
        0,
      ),
      inferred_compactions: rootTasks.reduce(
        (s, t) => s + asInt(t["inferred_compaction_count"]),
        0,
      ),
      tasks_with_compaction: rootTasks.filter(
        (t) => asInt(t["compaction_count"]) > 0,
      ).length,
      duplicate_exact_rereads: rootTasks.reduce(
        (s, t) => s + asInt(t["duplicate_exact_rereads"]),
        0,
      ),
    },
  };
  const flagged = rootTasks
    .filter(
      (t) => asBool(t["cache_cliff"]) || asInt(t["compaction_count"]) >= 2,
    )
    .slice(0, MAX_FLAGGED_EXAMPLES)
    .map((t) => ({
      task_id: asStr(t["task_id"], ""),
      harness: asStr(t["harness"], ""),
      cache_cliff: asInt(t["cache_cliff"]),
      compaction_count: asInt(t["compaction_count"]),
      min_cache_rate: t["min_cache_rate"] ?? null,
    }));
  return [tables, flagged, th05CacheCaveats(byHarness)];
}
