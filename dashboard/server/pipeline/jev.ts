import { HARNESS_FILTER, inWindow, probeExecError } from "../views/sql-base";
import { SELECTED, START, WINDOW } from "./coverage";

export const JEV_DECISIONS = `WITH
    decisions AS (
        SELECT
            count() AS calls,
            toUInt64(sum(pl.attempts)) AS attempts,
            countIf(pl.attempts > 1) AS retries,
            if(count() > 0, 100 * countIf(pl.attempts > 1) / count(), NULL) AS retry_rate,
            countIf(pl.status = 'labelled') AS labelled,
            countIf(pl.status != 'labelled' OR pl.reason != '') AS failed,
            round(sum(pl.cost_usd), 6) AS cost_usd,
            countIf(pl.latency_ms > 0) AS timed,
            if(countIf(pl.latency_ms > 0) > 0, quantileExactIf(0.5)(pl.latency_ms, pl.latency_ms > 0), NULL) AS p50_latency_ms,
            if(countIf(pl.latency_ms > 0) > 0, quantileExactIf(0.95)(pl.latency_ms, pl.latency_ms > 0), NULL) AS p95_latency_ms,
            countIf(pl.classifier_version >= 2) AS v2_rows,
            countIf(pl.classifier_version < 2) AS v1_rows,
            uniqExactIf(pl.question_version, pl.question_version != '') AS question_versions
        FROM introspection.prompt_labels AS pl FINAL
        WHERE ${WINDOW} AND ${HARNESS_FILTER} AND pl.status != 'relabel_failed' AND position(pl.prompt_key, '#attempt:') = 0
    ),
    prompts AS (
        SELECT
            count() AS prompt_logs,
            uniqExactIf(
                tuple(
                    harness,
                    coalesce(nullIf(attrs_string['session.id'], ''), nullIf(attrs_string['conversation.id'], ''), attrs_string['gen_ai.conversation.id']),
                    coalesce(nullIf(attrs_string['prompt.id'], ''), nullIf(attrs_string['prompt_id'], ''), nullIf(attrs_string['x.prompt_hash'], ''), log_id)
                ),
                attrs_string['x.prompt_redacted'] != '1'
                    AND upper(attrs_string['prompt_status']) != 'REDACTED'
                    AND (
                        event_name != 'agy.user_prompt'
                        OR attrs_number['agy.prompt_length'] > 0 OR attrs_number['prompt_length'] > 0
                        OR attrs_string['x.prompt_hash'] != ''
                    )
            ) AS eligible_prompts
        FROM introspection.logs FINAL
        WHERE ${WINDOW} AND ${HARNESS_FILTER}
            AND event_name IN ('user_prompt', 'codex.user_prompt', 'omp.user_prompt', 'agy.user_prompt')
    ),
    tasks AS (
        SELECT
            count() AS root_tasks,
            countIf(labelled = 1) AS labelled_tasks
        FROM introspection.task_diagnostics_snapshot
        WHERE ${inWindow("start_ts")} AND is_subagent = 0
    )
SELECT
    d.calls AS calls,
    d.attempts AS attempts,
    d.retries AS retries,
    d.retry_rate AS retry_rate,
    d.labelled AS labelled,
    d.failed AS failed,
    d.cost_usd AS cost_usd,
    d.timed AS timed,
    d.p50_latency_ms AS p50_latency_ms,
    d.p95_latency_ms AS p95_latency_ms,
    d.v2_rows AS v2_rows,
    d.v1_rows AS v1_rows,
    d.question_versions AS question_versions,
    p.prompt_logs AS prompt_logs,
    p.eligible_prompts AS eligible_prompts,
    d.labelled AS labelled_prompts,
    toUInt64(greatest(0, toInt64(p.eligible_prompts) - toInt64(d.labelled))) AS unlabelled_prompts,
    if(p.eligible_prompts > 0, round(least(100.0, 100.0 * toFloat64(d.labelled) / toFloat64(p.eligible_prompts)), 2), NULL) AS label_coverage_rate,
    if(p.eligible_prompts > 0, round(least(100.0, 100.0 * toFloat64(d.labelled) / toFloat64(p.eligible_prompts)), 2), NULL) AS coverage_pct,
    t.root_tasks AS root_tasks,
    t.labelled_tasks AS labelled_tasks,
    if(t.root_tasks > 0, round(100.0 * toFloat64(t.labelled_tasks) / toFloat64(t.root_tasks), 2), NULL) AS task_label_coverage_rate
FROM decisions AS d
CROSS JOIN prompts AS p
CROSS JOIN tasks AS t`;

export const JEV_RUBRIC_VERSIONS = `SELECT
    if(pl.question_version != '', pl.question_version, concat('v', toString(pl.classifier_version))) AS question_version,
    if(pl.classifier_model != '', pl.classifier_model, 'unknown') AS judge_model,
    toString(min(pl.ts)) AS first_seen,
    toString(max(pl.ts)) AS last_seen,
    countIf(pl.status = 'labelled') AS prompts,
    count() AS decisions
FROM introspection.prompt_labels AS pl FINAL
WHERE ${WINDOW} AND ${HARNESS_FILTER} AND pl.status != 'relabel_failed' AND position(pl.prompt_key, '#attempt:') = 0
GROUP BY question_version, judge_model
ORDER BY last_seen DESC, question_version, judge_model`;

type JevJudgmentSpec = {
  judgment: string;
  primitive: "choice" | "noul" | "score";
  evalCond: string;
  trigCond: string;
  avgCol?: string;
  avgCond?: string;
  failScope: string;
};

const JEV_JUDGMENT_SPECS: readonly JevJudgmentSpec[] = [
  {
    judgment: "task_type",
    primitive: "choice",
    evalCond: "status = 'labelled'",
    trigCond: "task_type != ''",
    avgCol: "task_type_confidence",
    avgCond: "status = 'labelled' AND task_type != ''",
    failScope: "1",
  },
  {
    judgment: "sentiment",
    primitive: "score",
    evalCond: "status = 'labelled'",
    trigCond: "sentiment != ''",
    avgCol: "sentiment_confidence",
    avgCond: "status = 'labelled' AND sentiment != ''",
    failScope: "1",
  },
  {
    judgment: "correction",
    primitive: "noul",
    evalCond: "status = 'labelled'",
    trigCond: "correction >= 0.5",
    avgCol: "correction",
    avgCond: "status = 'labelled'",
    failScope: "1",
  },
  {
    judgment: "correction_kind",
    primitive: "choice",
    evalCond: "status = 'labelled' AND correction >= 0.5",
    trigCond: "correction_kind NOT IN ('', 'none')",
    failScope: "status != 'labelled' OR correction >= 0.5",
  },
  {
    judgment: "proactive_gap",
    primitive: "noul",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "proactive_gap >= 0.5",
    avgCol: "proactive_gap",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "handoff_any_fits",
    primitive: "noul",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "handoff_any_fits >= 0.5",
    avgCol: "handoff_any_fits",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "handoff_intent",
    primitive: "choice",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "handoff_intent != ''",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "prompt_specificity",
    primitive: "score",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "prompt_specificity > 0",
    avgCol: "prompt_specificity_score",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "complexity",
    primitive: "score",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "complexity > 0",
    avgCol: "complexity_score",
    avgCond: "status = 'labelled' AND classifier_version >= 2",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "rework_severity",
    primitive: "score",
    evalCond:
      "status = 'labelled' AND classifier_version >= 2 AND correction >= 0.5",
    trigCond: "rework_severity > 0",
    avgCol: "rework_severity_score",
    avgCond:
      "status = 'labelled' AND classifier_version >= 2 AND correction >= 0.5",
    failScope: "classifier_version >= 2",
  },
  {
    judgment: "friction_target",
    primitive: "choice",
    evalCond: "status = 'labelled' AND classifier_version >= 2",
    trigCond: "friction_target NOT IN ('', 'none')",
    avgCol: "friction_target_confidence",
    avgCond:
      "status = 'labelled' AND classifier_version >= 2 AND friction_target != ''",
    failScope: "classifier_version >= 2",
  },
];

const jevJudgmentMetrics = (spec: JevJudgmentSpec): string => {
  const k = spec.judgment;
  const avgExpr =
    spec.avgCol && spec.avgCond
      ? `if(countIf(${spec.avgCond}) > 0, toNullable(round(avgIf(${spec.avgCol}, ${spec.avgCond}), 4)), CAST(NULL, 'Nullable(Float64)'))`
      : `CAST(NULL, 'Nullable(Float64)')`;
  return `    toUInt64(countIf(${spec.evalCond})) AS ${k}_cases,
    toUInt64(sumIf(attempts, ${spec.evalCond})) AS ${k}_attempts,
    toUInt64(countIf(${spec.evalCond} AND (${spec.trigCond}))) AS ${k}_triggered,
    ${avgExpr} AS ${k}_avg,
    toUInt64(countIf(${spec.evalCond} AND classifier_version >= 2)) AS ${k}_v2,
    toUInt64(countIf((status != 'labelled' OR reason != '') AND (${spec.failScope}))) AS ${k}_failed`;
};

const jevJudgmentProjection = (spec: JevJudgmentSpec): string => {
  const k = spec.judgment;
  return `SELECT
    '${k}' AS judgment,
    '${spec.primitive}' AS primitive,
    ${k}_cases AS cases,
    ${k}_attempts AS attempts,
    ${k}_triggered AS triggered_or_populated,
    if(${k}_cases > 0, 100 * ${k}_triggered / ${k}_cases, NULL) AS trigger_rate,
    ${k}_avg AS avg_confidence_or_score,
    ${k}_v2 AS v2_cases,
    ${k}_failed AS failed_cases
FROM stats`;
};

export const JEV_JUDGMENTS = `WITH stats AS (
SELECT
${JEV_JUDGMENT_SPECS.map(jevJudgmentMetrics).join(",\n")}
FROM introspection.prompt_labels FINAL
WHERE ${WINDOW} AND ${HARNESS_FILTER} AND status != 'relabel_failed' AND position(prompt_key, '#attempt:') = 0
)
SELECT * FROM (
${JEV_JUDGMENT_SPECS.map(jevJudgmentProjection).join("\nUNION ALL\n")}
)
ORDER BY indexOf([${JEV_JUDGMENT_SPECS.map((s) => `'${s.judgment}'`).join(", ")}], judgment)`;

export const JEV_FAILURES = `SELECT
    if(pl.reason != '', pl.reason, pl.status) AS reason,
    pl.status AS status,
    count() AS failures,
    toUInt64(sum(pl.attempts)) AS attempts,
    toString(max(pl.classified_at)) AS last_seen
FROM introspection.prompt_labels AS pl FINAL
WHERE pl.ts >= ${START} AND pl.ts < {end:DateTime64(3, 'UTC')} AND ${HARNESS_FILTER} AND (pl.status != 'labelled' OR pl.reason != '')
GROUP BY reason, status
ORDER BY failures DESC, reason, status`;

export const SIDECAR_JUDGES = `SELECT
    judge_kind,
    count() AS calls,
    toUInt64(sum(non_noop_fired)) AS fired,
    if(calls > 0, 100 * fired / calls, NULL) AS fire_rate,
    round(sum(duration_seconds), 2) AS total_seconds,
    round(sum(cost_usd), 4) AS cost_usd
FROM introspection.sidecar_judges_snapshot
WHERE ${WINDOW} AND ${SELECTED}
GROUP BY judge_kind
ORDER BY calls DESC, judge_kind`;

export const PROBE_RUNS = `SELECT
    p.harness AS harness,
    if(p.model != '', p.model, p.response_model) AS model,
    count() AS runs,
    toUInt64(countIf(NOT ${probeExecError("p")})) AS completed_runs,
    toUInt64(countIf(${probeExecError("p")})) AS exec_errors,
    toUInt64(countIf(NOT ${probeExecError("p")} AND p.passed = 1)) AS passed,
    if(completed_runs > 0, 100 * passed / completed_runs, NULL) AS pass_rate,
    if(completed_runs > 0, round(avgIf(p.score, NOT ${probeExecError("p")}), 4), NULL) AS avg_score,
    toString(max(p.ts)) AS last_run_at
FROM introspection.probe_runs AS p FINAL
WHERE ${inWindow("p.ts")} AND ({harness:String} = '' OR p.harness = {harness:String})
GROUP BY p.harness, model
ORDER BY last_run_at DESC, harness, model`;
