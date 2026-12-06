CREATE OR REPLACE VIEW introspection.task_labels AS
WITH labels AS (
    SELECT
        session_id,
        ts AS label_ts,
        prompt_length,
        task_type,
        task_type_confidence,
        correction,
        correction_kind,
        sentiment,
        classifier_version,
        proactive_gap,
        handoff_intent,
        handoff_any_fits,
        prompt_specificity,
        complexity,
        rework_severity,
        friction_target
    FROM introspection.prompt_labels FINAL
    WHERE status = 'labelled' AND session_id != ''
),
labelled_sessions AS (SELECT DISTINCT session_id FROM labels),
tasks AS (
    SELECT
        harness,
        session_id,
        task_id,
        start_ts,
        end_ts,
        provider,
        model,
        response_model,
        effort,
        duration_seconds,
        model_steps,
        delegations,
        output_tokens,
        reasoning_tokens,
        interrupted,
        steered,
        errored,
        quick_follow_up,
        clean_completion,
        least(start_ts + INTERVAL 5 SECOND, end_ts) AS label_before
    FROM introspection.task_outcomes
    WHERE session_id IN (SELECT session_id FROM labelled_sessions)
),
own AS (
    SELECT
        t.harness AS harness,
        t.task_id AS task_id,
        o.prompt_length AS prompt_length,
        o.task_type AS task_type,
        o.task_type_confidence AS task_type_confidence,
        o.sentiment AS sentiment,
        o.prompt_specificity AS prompt_specificity,
        o.complexity AS complexity,
        o.friction_target AS friction_target
    FROM tasks AS t
    ASOF INNER JOIN labels AS o ON o.session_id = t.session_id AND t.label_before >= o.label_ts
    WHERE o.label_ts >= t.start_ts - INTERVAL 5 SECOND
),
next AS (
    SELECT
        t.harness AS harness,
        t.task_id AS task_id,
        n.label_ts AS next_ts,
        n.task_type AS task_type,
        n.correction AS correction,
        n.correction_kind AS correction_kind,
        n.sentiment AS sentiment,
        n.classifier_version AS classifier_version,
        n.proactive_gap AS proactive_gap,
        n.handoff_intent AS handoff_intent,
        n.rework_severity AS rework_severity,
        n.friction_target AS friction_target,
        t.end_ts AS end_ts
    FROM tasks AS t
    ASOF INNER JOIN labels AS n ON n.session_id = t.session_id AND n.label_ts > t.end_ts
)
SELECT
    t.harness AS harness,
    t.session_id AS session_id,
    t.task_id AS task_id,
    t.start_ts AS start_ts,
    t.effort AS effort,
    t.clean_completion AS clean_completion,
    coalesce(o.task_type, '') AS task_type,
    o.task_type_confidence AS task_type_confidence,
    coalesce(o.sentiment, '') AS sentiment,
    toUInt8(o.task_id != '') AS labelled,
    if(
        n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE,
        toNullable(toUInt8(n.correction >= 0.5)),
        CAST(NULL, 'Nullable(UInt8)')
    ) AS corrected_next,
    if(
        n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.correction >= 0.5,
        if(n.correction_kind IN ('', 'none'), 'unclassified_correction', n.correction_kind),
        ''
    ) AS correction_kind_next,
    if(n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE, n.sentiment, '') AS sentiment_next,
    t.provider AS provider,
    t.model AS model,
    t.response_model AS response_model,
    t.duration_seconds AS duration_seconds,
    t.model_steps AS model_steps,
    t.delegations AS delegations,
    t.output_tokens AS output_tokens,
    t.reasoning_tokens AS reasoning_tokens,
    t.interrupted AS interrupted,
    t.steered AS steered,
    t.errored AS errored,
    t.quick_follow_up AS quick_follow_up,
    toUInt32(coalesce(o.prompt_length, 0)) AS prompt_length,
    if(n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE, n.task_type, '') AS next_task_type,
    if(n.task_id != '', toNullable(dateDiff('second', t.end_ts, n.next_ts)), CAST(NULL, 'Nullable(Int64)')) AS next_seconds,
    if(
        t.harness = 'codex_exec' OR NOT (n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE),
        CAST(NULL, 'Nullable(UInt8)'),
        toNullable(toUInt8(n.task_type = 'continue' OR n.handoff_intent IN ('approve_continue', 'nudge_finish')))
    ) AS followed_by_continue,
    if(
        n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2,
        toNullable(toFloat32(n.proactive_gap)),
        CAST(NULL, 'Nullable(Float32)')
    ) AS proactive_gap_next,
    if(n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE, n.handoff_intent, '') AS handoff_intent_next,
    toUInt8(coalesce(o.prompt_specificity, 0)) AS prompt_specificity,
    toUInt8(coalesce(o.complexity, 0)) AS complexity,
    if(
        n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE AND coalesce(corrected_next, 0) = 1,
        toUInt8(n.rework_severity),
        toUInt8(0)
    ) AS rework_severity_next,
    coalesce(o.friction_target, '') AS friction_target,
    if(
        n.task_id != '' AND n.next_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2,
        n.friction_target,
        ''
    ) AS friction_target_next
FROM tasks AS t
LEFT JOIN own AS o ON o.harness = t.harness AND o.task_id = t.task_id
LEFT JOIN next AS n ON n.harness = t.harness AND n.task_id = t.task_id;
