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
)
SELECT
    t.harness AS harness,
    t.session_id AS session_id,
    t.task_id AS task_id,
    t.start_ts AS start_ts,
    t.effort AS effort,
    t.clean_completion AS clean_completion,
    if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, o.task_type, '') AS task_type,
    if(
        o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND,
        o.task_type_confidence,
        toFloat32(0)
    ) AS task_type_confidence,
    if(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND, o.sentiment, '') AS sentiment,
    toUInt8(o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND) AS labelled,
    if(
        n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE,
        toNullable(toUInt8(n.correction >= 0.5)),
        CAST(NULL, 'Nullable(UInt8)')
    ) AS corrected_next,
    if(
        n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.correction >= 0.5,
        if(n.correction_kind IN ('', 'none'), 'unclassified_correction', n.correction_kind),
        ''
    ) AS correction_kind_next,
    if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.sentiment, '') AS sentiment_next,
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
    toUInt32(
        if(
            o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND,
            o.prompt_length,
            toUInt32(0)
        )
    ) AS prompt_length,
    if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.task_type, '') AS next_task_type,
    if(n.session_id != '', toNullable(dateDiff('second', t.end_ts, n.label_ts)), CAST(NULL, 'Nullable(Int64)')) AS next_seconds,
    if(
        t.harness = 'codex_exec' OR NOT (n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE),
        CAST(NULL, 'Nullable(UInt8)'),
        toNullable(toUInt8(n.task_type = 'continue' OR n.handoff_intent IN ('approve_continue', 'nudge_finish')))
    ) AS followed_by_continue,
    if(
        n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2,
        toNullable(toFloat32(n.proactive_gap)),
        CAST(NULL, 'Nullable(Float32)')
    ) AS proactive_gap_next,
    if(n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE, n.handoff_intent, '') AS handoff_intent_next,
    toUInt8(
        if(
            o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND,
            o.prompt_specificity,
            toUInt8(0)
        )
    ) AS prompt_specificity,
    toUInt8(
        if(
            o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND,
            o.complexity,
            toUInt8(0)
        )
    ) AS complexity,
    if(
        n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND coalesce(corrected_next, 0) = 1,
        toUInt8(n.rework_severity),
        toUInt8(0)
    ) AS rework_severity_next,
    if(
        o.session_id != '' AND o.label_ts >= t.start_ts - INTERVAL 5 SECOND,
        o.friction_target,
        ''
    ) AS friction_target,
    if(
        n.session_id != '' AND n.label_ts <= t.end_ts + INTERVAL 60 MINUTE AND n.classifier_version >= 2,
        n.friction_target,
        ''
    ) AS friction_target_next
FROM tasks AS t
ASOF LEFT JOIN labels AS o ON o.session_id = t.session_id AND t.label_before >= o.label_ts
ASOF LEFT JOIN labels AS n ON n.session_id = t.session_id AND n.label_ts > t.end_ts;
