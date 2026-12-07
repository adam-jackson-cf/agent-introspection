-- Longitudinal daily anchor rollups (365d+ retention; never capped by SNAPSHOT_DAYS = 90
-- and never dropped on re-install).
CREATE TABLE IF NOT EXISTS introspection.daily_anchor_rollups
(
    date Date,
    project_bucket LowCardinality(String),
    bucket_class LowCardinality(String),
    harness LowCardinality(String),
    model LowCardinality(String),
    effort LowCardinality(String),
    service_tier LowCardinality(String),
    is_clean_interactive UInt8,
    tasks UInt64,
    sessions UInt64,
    structural_clean_tasks UInt64,
    edited_source_tasks UInt64,
    verified_tasks UInt64,
    abandoned_red_verify_tasks UInt64,
    ended_on_failed_tool_tasks UInt64,
    post_edit_vcs_diff_tasks UInt64,
    error_burst_tasks UInt64,
    edit_ping_pong_tasks UInt64,
    tool_calls UInt64,
    failed_tool_calls UInt64,
    verify_calls UInt64,
    zero_edit_verify_flakes UInt64,
    duplicate_exact_rereads UInt64,
    compaction_count UInt64,
    inferred_compaction_count UInt64,
    sidecar_judge_calls UInt64,
    sidecar_judge_seconds Float64,
    sidecar_judge_cost_usd Float64,
    cost_usd Float64,
    subagent_cost_usd Float64,
    failure_recovery_seconds Float64,
    failure_recovery_tokens Float64,
    cache_creation_5m_tokens Float64,
    cache_creation_1h_tokens Float64,
    labelled_tasks UInt64,
    corrected_next_tasks UInt64,
    corrected_next_den UInt64,
    assistant_friction_next_tasks UInt64,
    env_friction_next_tasks UInt64,
    proactive_gap_next_tasks UInt64,
    proactive_gap_next_den UInt64,
    refreshed_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(refreshed_at)
PARTITION BY toYYYYMM(date)
ORDER BY (
    date,
    project_bucket,
    bucket_class,
    harness,
    model,
    effort,
    service_tier,
    is_clean_interactive
);

-- AE-19 calendar trend view: recent 14 calendar days vs prior 42 calendar days
-- per (project_bucket, bucket_class) over clean interactive tasks only.
CREATE OR REPLACE VIEW introspection.daily_anchor_trends_calendar AS
WITH
    as_of AS (
        SELECT toDate(now(), 'UTC') AS ref_date
    ),
    daily AS (
        SELECT
            project_bucket,
            bucket_class,
            date,
            toUInt64(sum(tasks)) AS day_tasks,
            toUInt64(sum(tool_calls)) AS day_tool_calls,
            toUInt64(sum(failed_tool_calls)) AS day_failed_tool_calls,
            toUInt64(sum(edited_source_tasks)) AS day_edited_source_tasks,
            toUInt64(sum(verified_tasks)) AS day_verified_tasks,
            toUInt64(sum(corrected_next_tasks)) AS day_corrected_next_tasks,
            toUInt64(sum(corrected_next_den)) AS day_corrected_next_den,
            toFloat64(sum(cost_usd)) AS day_cost_usd,
            if(
                sum(tool_calls) > 0,
                toFloat64(sum(failed_tool_calls)) / toFloat64(sum(tool_calls)),
                0.0
            ) AS day_failure_rate
        FROM introspection.daily_anchor_rollups FINAL
        WHERE tasks > 0 AND is_clean_interactive = 1
        GROUP BY project_bucket, bucket_class, date
        HAVING sum(tasks) > 0
    ),
    windowed AS (
        SELECT
            d.*,
            multiIf(
                d.date >= a.ref_date - INTERVAL 13 DAY AND d.date <= a.ref_date, 'recent',
                d.date >= a.ref_date - INTERVAL 55 DAY AND d.date < a.ref_date - INTERVAL 13 DAY, 'prior',
                ''
            ) AS window_bucket
        FROM daily AS d
        CROSS JOIN as_of AS a
        WHERE d.date >= a.ref_date - INTERVAL 55 DAY AND d.date <= a.ref_date
    ),
    agg AS (
        SELECT
            project_bucket,
            bucket_class,
            toUInt64(count()) AS active_days,
            toUInt64(countIf(window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(day_tasks)) AS tasks,
            toUInt64(sumIf(day_tasks, window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(day_tasks, window_bucket = 'prior')) AS prior_tasks,
            toUInt64(sumIf(day_tool_calls, window_bucket = 'recent')) AS recent_tool_calls,
            toUInt64(sumIf(day_tool_calls, window_bucket = 'prior')) AS prior_tool_calls,
            toUInt64(sumIf(day_failed_tool_calls, window_bucket = 'recent')) AS recent_failed_tool_calls,
            toUInt64(sumIf(day_failed_tool_calls, window_bucket = 'prior')) AS prior_failed_tool_calls,
            toUInt64(sumIf(day_edited_source_tasks, window_bucket = 'recent')) AS recent_edited_source_tasks,
            toUInt64(sumIf(day_edited_source_tasks, window_bucket = 'prior')) AS prior_edited_source_tasks,
            toUInt64(sumIf(day_verified_tasks, window_bucket = 'recent')) AS recent_verified_tasks,
            toUInt64(sumIf(day_verified_tasks, window_bucket = 'prior')) AS prior_verified_tasks,
            toUInt64(sumIf(day_corrected_next_tasks, window_bucket = 'recent')) AS recent_corrected_next_tasks,
            toUInt64(sumIf(day_corrected_next_tasks, window_bucket = 'prior')) AS prior_corrected_next_tasks,
            toUInt64(sumIf(day_corrected_next_den, window_bucket = 'recent')) AS recent_corrected_next_den,
            toUInt64(sumIf(day_corrected_next_den, window_bucket = 'prior')) AS prior_corrected_next_den,
            toFloat64(sumIf(day_cost_usd, window_bucket = 'recent')) AS recent_cost_usd,
            toFloat64(sumIf(day_cost_usd, window_bucket = 'prior')) AS prior_cost_usd,
            toUInt64(maxIf(day_failed_tool_calls, window_bucket = 'recent')) AS recent_max_day_failed,
            groupArrayIf(day_failure_rate, window_bucket = 'recent' AND day_tool_calls > 0) AS recent_day_rates
        FROM windowed
        GROUP BY project_bucket, bucket_class
    ),
    scored AS (
        SELECT
            project_bucket,
            bucket_class,
            active_days,
            recent_active_days,
            prior_active_days,
            tasks,
            recent_tasks,
            prior_tasks,
            if(
                recent_tool_calls > 0,
                toNullable(toFloat64(recent_failed_tool_calls) / toFloat64(recent_tool_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_failure_rate,
            if(
                prior_tool_calls > 0,
                toNullable(toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_failure_rate,
            if(
                recent_edited_source_tasks > 0,
                toNullable(toFloat64(recent_verified_tasks) / toFloat64(recent_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_verify_rate,
            if(
                prior_edited_source_tasks > 0,
                toNullable(toFloat64(prior_verified_tasks) / toFloat64(prior_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_verify_rate,
            if(
                recent_corrected_next_den > 0,
                toNullable(toFloat64(recent_corrected_next_tasks) / toFloat64(recent_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_correction_rate,
            if(
                prior_corrected_next_den > 0,
                toNullable(toFloat64(prior_corrected_next_tasks) / toFloat64(prior_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_correction_rate,
            if(
                recent_tasks > 0,
                toNullable(recent_cost_usd / toFloat64(recent_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_cost_per_task,
            if(
                prior_tasks > 0,
                toNullable(prior_cost_usd / toFloat64(prior_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_cost_per_task,
            if(
                recent_tool_calls > 0 AND prior_tool_calls > 0 AND prior_failed_tool_calls > 0,
                toNullable(
                    (toFloat64(recent_failed_tool_calls) / toFloat64(recent_tool_calls))
                    / (toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls))
                ),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            toUInt64(
                arrayCount(
                    r -> r >= greatest(
                        if(
                            prior_tool_calls > 0,
                            toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls),
                            0.0
                        ) * 1.5,
                        if(
                            prior_tool_calls > 0,
                            toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls),
                            0.0
                        ) + 0.05
                    ),
                    recent_day_rates
                )
            ) AS recent_elevated_days,
            if(
                recent_failed_tool_calls > 0,
                toFloat64(recent_max_day_failed) / toFloat64(recent_failed_tool_calls),
                0.0
            ) AS recent_spike_day_share
        FROM agg
    )
SELECT
    project_bucket,
    bucket_class,
    toLowCardinality('calendar') AS window_mode,
    active_days,
    recent_active_days,
    prior_active_days,
    tasks,
    recent_tasks,
    prior_tasks,
    recent_failure_rate,
    prior_failure_rate,
    recent_verify_rate,
    prior_verify_rate,
    recent_correction_rate,
    prior_correction_rate,
    recent_cost_per_task,
    prior_cost_per_task,
    rate_ratio,
    toLowCardinality(
        multiIf(
            tasks < 20
                OR active_days < 14
                OR recent_tasks = 0
                OR prior_tasks = 0
                OR isNull(recent_failure_rate)
                OR isNull(prior_failure_rate), 'insufficient_history',
            (
                (coalesce(prior_failure_rate, 0.0) = 0.0 AND coalesce(recent_failure_rate, 0.0) >= 0.03)
                OR (
                    coalesce(prior_failure_rate, 0.0) > 0.0
                    AND coalesce(rate_ratio, 0.0) >= 1.25
                    AND (coalesce(recent_failure_rate, 0.0) - coalesce(prior_failure_rate, 0.0)) >= 0.02
                )
            )
                AND recent_active_days >= 4
                AND recent_elevated_days <= 2
                AND recent_spike_day_share >= 0.50, 'episodic_spike',
            (coalesce(prior_failure_rate, 0.0) = 0.0 AND coalesce(recent_failure_rate, 0.0) >= 0.03)
                OR (
                    coalesce(prior_failure_rate, 0.0) > 0.0
                    AND coalesce(rate_ratio, 0.0) >= 1.25
                    AND (coalesce(recent_failure_rate, 0.0) - coalesce(prior_failure_rate, 0.0)) >= 0.02
                ), 'worsening_emerging',
            coalesce(prior_failure_rate, 0.0) >= 0.03
                AND (
                    coalesce(recent_failure_rate, 0.0) <= 0.01
                    OR (coalesce(rate_ratio, 1.0) <= 0.40 AND coalesce(recent_failure_rate, 0.0) <= 0.02)
                ), 'improving_resolved',
            coalesce(prior_failure_rate, 0.0) > 0.0
                AND coalesce(rate_ratio, 1.0) <= 0.75
                AND (coalesce(prior_failure_rate, 0.0) - coalesce(recent_failure_rate, 0.0)) >= 0.02, 'improving_partial',
            'persistent_flat'
        )
    ) AS trend_state
FROM scored;

-- AE-19 active-day trend view: last 14 active days (clean interactive tasks > 0) vs prior 42
-- active days per (project_bucket, bucket_class), so idle days and weekends never hollow out baselines.
CREATE OR REPLACE VIEW introspection.daily_anchor_trends_active AS
WITH
    daily AS (
        SELECT
            project_bucket,
            bucket_class,
            date,
            toUInt64(sum(tasks)) AS day_tasks,
            toUInt64(sum(tool_calls)) AS day_tool_calls,
            toUInt64(sum(failed_tool_calls)) AS day_failed_tool_calls,
            toUInt64(sum(edited_source_tasks)) AS day_edited_source_tasks,
            toUInt64(sum(verified_tasks)) AS day_verified_tasks,
            toUInt64(sum(corrected_next_tasks)) AS day_corrected_next_tasks,
            toUInt64(sum(corrected_next_den)) AS day_corrected_next_den,
            toFloat64(sum(cost_usd)) AS day_cost_usd,
            if(
                sum(tool_calls) > 0,
                toFloat64(sum(failed_tool_calls)) / toFloat64(sum(tool_calls)),
                0.0
            ) AS day_failure_rate
        FROM introspection.daily_anchor_rollups FINAL
        WHERE tasks > 0 AND is_clean_interactive = 1
        GROUP BY project_bucket, bucket_class, date
        HAVING sum(tasks) > 0
    ),
    ranked AS (
        SELECT
            d.*,
            row_number() OVER (
                PARTITION BY d.project_bucket, d.bucket_class
                ORDER BY d.date DESC
            ) AS active_day_rank
        FROM daily AS d
    ),
    windowed AS (
        SELECT
            r.*,
            multiIf(
                r.active_day_rank <= 14, 'recent',
                r.active_day_rank <= 56, 'prior',
                ''
            ) AS window_bucket
        FROM ranked AS r
        WHERE r.active_day_rank <= 56
    ),
    agg AS (
        SELECT
            project_bucket,
            bucket_class,
            toUInt64(count()) AS active_days,
            toUInt64(countIf(window_bucket = 'recent')) AS recent_active_days,
            toUInt64(countIf(window_bucket = 'prior')) AS prior_active_days,
            toUInt64(sum(day_tasks)) AS tasks,
            toUInt64(sumIf(day_tasks, window_bucket = 'recent')) AS recent_tasks,
            toUInt64(sumIf(day_tasks, window_bucket = 'prior')) AS prior_tasks,
            toUInt64(sumIf(day_tool_calls, window_bucket = 'recent')) AS recent_tool_calls,
            toUInt64(sumIf(day_tool_calls, window_bucket = 'prior')) AS prior_tool_calls,
            toUInt64(sumIf(day_failed_tool_calls, window_bucket = 'recent')) AS recent_failed_tool_calls,
            toUInt64(sumIf(day_failed_tool_calls, window_bucket = 'prior')) AS prior_failed_tool_calls,
            toUInt64(sumIf(day_edited_source_tasks, window_bucket = 'recent')) AS recent_edited_source_tasks,
            toUInt64(sumIf(day_edited_source_tasks, window_bucket = 'prior')) AS prior_edited_source_tasks,
            toUInt64(sumIf(day_verified_tasks, window_bucket = 'recent')) AS recent_verified_tasks,
            toUInt64(sumIf(day_verified_tasks, window_bucket = 'prior')) AS prior_verified_tasks,
            toUInt64(sumIf(day_corrected_next_tasks, window_bucket = 'recent')) AS recent_corrected_next_tasks,
            toUInt64(sumIf(day_corrected_next_tasks, window_bucket = 'prior')) AS prior_corrected_next_tasks,
            toUInt64(sumIf(day_corrected_next_den, window_bucket = 'recent')) AS recent_corrected_next_den,
            toUInt64(sumIf(day_corrected_next_den, window_bucket = 'prior')) AS prior_corrected_next_den,
            toFloat64(sumIf(day_cost_usd, window_bucket = 'recent')) AS recent_cost_usd,
            toFloat64(sumIf(day_cost_usd, window_bucket = 'prior')) AS prior_cost_usd,
            toUInt64(maxIf(day_failed_tool_calls, window_bucket = 'recent')) AS recent_max_day_failed,
            groupArrayIf(day_failure_rate, window_bucket = 'recent' AND day_tool_calls > 0) AS recent_day_rates
        FROM windowed
        GROUP BY project_bucket, bucket_class
    ),
    scored AS (
        SELECT
            project_bucket,
            bucket_class,
            active_days,
            recent_active_days,
            prior_active_days,
            tasks,
            recent_tasks,
            prior_tasks,
            if(
                recent_tool_calls > 0,
                toNullable(toFloat64(recent_failed_tool_calls) / toFloat64(recent_tool_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_failure_rate,
            if(
                prior_tool_calls > 0,
                toNullable(toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_failure_rate,
            if(
                recent_edited_source_tasks > 0,
                toNullable(toFloat64(recent_verified_tasks) / toFloat64(recent_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_verify_rate,
            if(
                prior_edited_source_tasks > 0,
                toNullable(toFloat64(prior_verified_tasks) / toFloat64(prior_edited_source_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_verify_rate,
            if(
                recent_corrected_next_den > 0,
                toNullable(toFloat64(recent_corrected_next_tasks) / toFloat64(recent_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_correction_rate,
            if(
                prior_corrected_next_den > 0,
                toNullable(toFloat64(prior_corrected_next_tasks) / toFloat64(prior_corrected_next_den)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_correction_rate,
            if(
                recent_tasks > 0,
                toNullable(recent_cost_usd / toFloat64(recent_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS recent_cost_per_task,
            if(
                prior_tasks > 0,
                toNullable(prior_cost_usd / toFloat64(prior_tasks)),
                CAST(NULL, 'Nullable(Float64)')
            ) AS prior_cost_per_task,
            if(
                recent_tool_calls > 0 AND prior_tool_calls > 0 AND prior_failed_tool_calls > 0,
                toNullable(
                    (toFloat64(recent_failed_tool_calls) / toFloat64(recent_tool_calls))
                    / (toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls))
                ),
                CAST(NULL, 'Nullable(Float64)')
            ) AS rate_ratio,
            toUInt64(
                arrayCount(
                    r -> r >= greatest(
                        if(
                            prior_tool_calls > 0,
                            toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls),
                            0.0
                        ) * 1.5,
                        if(
                            prior_tool_calls > 0,
                            toFloat64(prior_failed_tool_calls) / toFloat64(prior_tool_calls),
                            0.0
                        ) + 0.05
                    ),
                    recent_day_rates
                )
            ) AS recent_elevated_days,
            if(
                recent_failed_tool_calls > 0,
                toFloat64(recent_max_day_failed) / toFloat64(recent_failed_tool_calls),
                0.0
            ) AS recent_spike_day_share
        FROM agg
    )
SELECT
    project_bucket,
    bucket_class,
    toLowCardinality('active_days') AS window_mode,
    active_days,
    recent_active_days,
    prior_active_days,
    tasks,
    recent_tasks,
    prior_tasks,
    recent_failure_rate,
    prior_failure_rate,
    recent_verify_rate,
    prior_verify_rate,
    recent_correction_rate,
    prior_correction_rate,
    recent_cost_per_task,
    prior_cost_per_task,
    rate_ratio,
    toLowCardinality(
        multiIf(
            tasks < 20
                OR active_days < 14
                OR recent_tasks = 0
                OR prior_tasks = 0
                OR isNull(recent_failure_rate)
                OR isNull(prior_failure_rate), 'insufficient_history',
            (
                (coalesce(prior_failure_rate, 0.0) = 0.0 AND coalesce(recent_failure_rate, 0.0) >= 0.03)
                OR (
                    coalesce(prior_failure_rate, 0.0) > 0.0
                    AND coalesce(rate_ratio, 0.0) >= 1.25
                    AND (coalesce(recent_failure_rate, 0.0) - coalesce(prior_failure_rate, 0.0)) >= 0.02
                )
            )
                AND recent_active_days >= 4
                AND recent_elevated_days <= 2
                AND recent_spike_day_share >= 0.50, 'episodic_spike',
            (coalesce(prior_failure_rate, 0.0) = 0.0 AND coalesce(recent_failure_rate, 0.0) >= 0.03)
                OR (
                    coalesce(prior_failure_rate, 0.0) > 0.0
                    AND coalesce(rate_ratio, 0.0) >= 1.25
                    AND (coalesce(recent_failure_rate, 0.0) - coalesce(prior_failure_rate, 0.0)) >= 0.02
                ), 'worsening_emerging',
            coalesce(prior_failure_rate, 0.0) >= 0.03
                AND (
                    coalesce(recent_failure_rate, 0.0) <= 0.01
                    OR (coalesce(rate_ratio, 1.0) <= 0.40 AND coalesce(recent_failure_rate, 0.0) <= 0.02)
                ), 'improving_resolved',
            coalesce(prior_failure_rate, 0.0) > 0.0
                AND coalesce(rate_ratio, 1.0) <= 0.75
                AND (coalesce(prior_failure_rate, 0.0) - coalesce(recent_failure_rate, 0.0)) >= 0.02, 'improving_partial',
            'persistent_flat'
        )
    ) AS trend_state
FROM scored;
