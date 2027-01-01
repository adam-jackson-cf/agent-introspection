CREATE OR REPLACE VIEW introspection.session_buckets AS
WITH
    raw_direct_paths AS (
        SELECT
            p.1 AS session_id,
            p.2 AS raw_path,
            p.3 AS w
        FROM (
            SELECT
                argMax(arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['thread.id'],
                    attrs_string['conversation.id'],
                    attrs_string['session.id'],
                    attrs_string['gen_ai.conversation.id']
                ])), loaded_at) AS sids,
                argMax(if(attrs_string['cwd'] != '', attrs_string['cwd'], attrs_string['agy.tool.workdir']), loaded_at) AS span_path,
                argMax(attrs_string['gen_ai.conversation.id'], loaded_at) AS agy_sid,
                argMax(if(
                    attrs_string['gen_ai.conversation.id'] != ''
                        AND attrs_string['agy.tool.targets'] NOT IN ('', '[]'),
                    JSONExtract(attrs_string['agy.tool.targets'], 'Array(String)'),
                    CAST([], 'Array(String)')
                ), loaded_at) AS agy_targets
            FROM introspection.spans
            WHERE attrs_string['cwd'] != ''
                OR attrs_string['agy.tool.workdir'] != ''
                OR (
                    attrs_string['gen_ai.conversation.id'] != ''
                    AND attrs_string['agy.tool.targets'] NOT IN ('', '[]')
                )
            GROUP BY harness, trace_id, span_id
        )
        ARRAY JOIN arrayConcat(
            if(
                span_path != '',
                arrayMap(s -> (s, span_path, toUInt64(5)), sids),
                CAST([], 'Array(Tuple(String, String, UInt64))')
            ),
            arrayMap(t -> (agy_sid, t, toUInt64(1)), arrayFilter(t -> t != '', agy_targets))
        ) AS p
        UNION ALL
        SELECT
            p.1 AS session_id,
            p.2 AS raw_path,
            p.3 AS w
        FROM (
            SELECT
                argMax(arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['conversation.id'],
                    attrs_string['session.id']
                ])), loaded_at) AS sids,
                argMax(if(attrs_string['x.workdir'] != '', attrs_string['x.workdir'], attrs_string['cwd']), loaded_at) AS log_path,
                argMax(if(
                    attrs_string['x.targets'] NOT IN ('', '[]'),
                    JSONExtract(attrs_string['x.targets'], 'Array(String)'),
                    CAST([], 'Array(String)')
                ), loaded_at) AS log_targets
            FROM introspection.logs
            WHERE event_name NOT IN (
                    'hook_execution_start', 'hook_execution_complete', 'hook_registered',
                    'codex.sse_event', 'codex.tool_decision', 'codex.api_request',
                    'codex.websocket_request', 'codex.startup_phase',
                    'codex.guardian_probe_comparison', 'codex.turn_ttft', 'codex.user_prompt',
                    'tool_decision', 'api_request', 'api_error', 'api_retries_exhausted',
                    'api_request_body', 'api_response_body', 'assistant_response',
                    'user_prompt', 'omp.user_prompt', 'agy.user_prompt',
                    'plugin_loaded', 'skill_activated', 'compaction', 'mcp_server_connection'
                )
                AND (attrs_string['conversation.id'] != '' OR attrs_string['session.id'] != '')
                AND (
                    attrs_string['x.workdir'] != ''
                    OR attrs_string['cwd'] != ''
                    OR attrs_string['x.targets'] NOT IN ('', '[]')
                )
            GROUP BY harness, log_id
        )
        ARRAY JOIN arrayFlatten(arrayMap(
            s -> arrayConcat(
                if(
                    log_path != '',
                    [(s, log_path, toUInt64(5))],
                    CAST([], 'Array(Tuple(String, String, UInt64))')
                ),
                arrayMap(t -> (s, t, toUInt64(1)), arrayFilter(t -> t != '', log_targets))
            ),
            sids
        )) AS p
        UNION ALL
        SELECT
            session_id,
            p.1 AS raw_path,
            p.2 AS w
        FROM (
            SELECT
                raw_h.session_id AS session_id,
                argMax(raw_h.attrs_string['workdir'], raw_h.loaded_at) AS workdir,
                argMax(
                    if(
                        raw_h.attrs_string['targets'] NOT IN ('', '[]'),
                        JSONExtract(raw_h.attrs_string['targets'], 'Array(String)'),
                        CAST([], 'Array(String)')
                    ),
                    raw_h.loaded_at
                ) AS targets
            FROM introspection.hook_events AS raw_h
            WHERE raw_h.session_id != ''
                AND (
                    raw_h.attrs_string['workdir'] != ''
                    OR raw_h.attrs_string['targets'] NOT IN ('', '[]')
                )
            GROUP BY raw_h.session_id, raw_h.event_id
        )
        ARRAY JOIN arrayConcat(
            if(workdir != '', [(workdir, toUInt64(4))], CAST([], 'Array(Tuple(String, UInt64))')),
            arrayMap(t -> (t, toUInt64(1)), arrayFilter(t -> t != '', targets))
        ) AS p
    ),
    span_trace_sids AS (
        SELECT DISTINCT
            trace_id,
            sid AS session_id
        FROM (
            SELECT
                trace_id,
                arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['thread.id'],
                    attrs_string['conversation.id'],
                    attrs_string['session.id'],
                    attrs_string['gen_ai.conversation.id']
                ])) AS sids
            FROM introspection.spans
            WHERE trace_id != ''
                AND (
                    attrs_string['thread.id'] != ''
                    OR attrs_string['conversation.id'] != ''
                    OR attrs_string['session.id'] != ''
                    OR attrs_string['gen_ai.conversation.id'] != ''
                )
        )
        ARRAY JOIN sids AS sid
    ),
    tid_cwd AS (
        SELECT
            harness,
            trace_id,
            raw_path,
            toUInt64(count()) AS n
        FROM (
            SELECT
                harness,
                trace_id,
                span_id,
                argMax(attrs_string['cwd'], loaded_at) AS raw_path
            FROM introspection.spans
            WHERE trace_id != '' AND attrs_string['cwd'] != ''
            GROUP BY harness, trace_id, span_id
        )
        GROUP BY harness, trace_id, raw_path
    ),
    log_trace_sids AS (
        SELECT DISTINCT
            trace_id,
            sid AS session_id
        FROM (
            SELECT
                trace_id,
                arrayDistinct(arrayFilter(x -> x != '', [
                    attrs_string['conversation.id'],
                    attrs_string['session.id']
                ])) AS sids
            FROM introspection.logs
            WHERE harness IN (SELECT DISTINCT harness FROM tid_cwd)
                AND trace_id != ''
                AND trace_id IN (SELECT trace_id FROM tid_cwd)
                AND (attrs_string['conversation.id'] != '' OR attrs_string['session.id'] != '')
        )
        ARRAY JOIN sids AS sid
    ),
    all_trace_sids AS (
        SELECT DISTINCT trace_id, session_id
        FROM (
            SELECT trace_id, session_id FROM span_trace_sids
            UNION ALL
            SELECT trace_id, session_id FROM log_trace_sids
        )
    ),
    all_raw_paths AS (
        SELECT session_id, raw_path, w FROM raw_direct_paths
        UNION ALL
        SELECT
            s.session_id AS session_id,
            c.raw_path AS raw_path,
            toUInt64(c.n * 6) AS w
        FROM all_trace_sids AS s
        INNER JOIN tid_cwd AS c ON c.trace_id = s.trace_id
    ),
    direct_votes AS (
        SELECT
            session_id,
            {pb_raw_path} AS bucket,
            toUInt64(sum(w)) AS weight
        FROM (
            SELECT session_id, raw_path, toUInt64(sum(w)) AS w
            FROM all_raw_paths
            GROUP BY session_id, raw_path
        )
        GROUP BY session_id, bucket
        HAVING bucket != ''
    ),
    sid_peers AS (
        SELECT
            src_sid AS session_id,
            groupArray((peer_sid, shared_traces)) AS peers
        FROM (
            SELECT
                src_sid,
                peer_sid,
                toUInt64(count()) AS shared_traces
            FROM (
                SELECT
                    trace_id,
                    groupUniqArray(session_id) AS peer_sids
                FROM span_trace_sids
                GROUP BY trace_id
                HAVING length(peer_sids) > 1
            )
            ARRAY JOIN peer_sids AS src_sid
            ARRAY JOIN peer_sids AS peer_sid
            WHERE src_sid != peer_sid
            GROUP BY src_sid, peer_sid
        )
        GROUP BY src_sid
    ),
    combined_votes AS (
        SELECT
            v.1 AS session_id,
            dv.bucket AS bucket,
            toUInt8(NOT startsWith(bucket, 'scratch:')) AS is_non_scratch,
            toUInt64(sumIf(v.2, v.3 = 1)) AS direct_w,
            toUInt64(sumIf(v.2, v.3 = 0)) AS prop_w
        FROM direct_votes AS dv
        LEFT JOIN sid_peers AS sp ON sp.session_id = dv.session_id
        ARRAY JOIN arrayConcat(
            [(dv.session_id, dv.weight, toUInt8(1))],
            arrayMap(p -> (p.1, dv.weight * p.2, toUInt8(0)), sp.peers)
        ) AS v
        GROUP BY session_id, bucket
    )
SELECT
    session_id,
    toLowCardinality(project_bucket) AS project_bucket,
    {pb_bucket_class_sb} AS bucket_class
FROM (
    SELECT
        session_id,
        argMax(
            bucket,
            tuple(
                is_non_scratch,
                toUInt8(direct_w > 0),
                if(direct_w > 0, direct_w, prop_w),
                bucket
            )
        ) AS project_bucket
    FROM combined_votes
    GROUP BY session_id
);
