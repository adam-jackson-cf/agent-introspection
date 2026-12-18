CREATE DATABASE IF NOT EXISTS introspection;

CREATE TABLE IF NOT EXISTS introspection.spans
(
    harness LowCardinality(String),
    ts DateTime64(9, 'UTC'),
    trace_id String,
    span_id String,
    parent_span_id String,
    name LowCardinality(String),
    duration_ns UInt64,
    has_error Bool,
    status_code LowCardinality(String),
    status_message String,
    attrs_string Map(LowCardinality(String), String),
    attrs_number Map(LowCardinality(String), Float64),
    attrs_bool Map(LowCardinality(String), Bool),
    loaded_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(loaded_at)
PARTITION BY toYYYYMM(ts)
ORDER BY (harness, trace_id, span_id);

CREATE TABLE IF NOT EXISTS introspection.logs
(
    harness LowCardinality(String),
    ts DateTime64(9, 'UTC'),
    log_id String,
    trace_id String,
    span_id String,
    event_name LowCardinality(String),
    severity LowCardinality(String),
    attrs_string Map(LowCardinality(String), String),
    attrs_number Map(LowCardinality(String), Float64),
    attrs_bool Map(LowCardinality(String), Bool),
    loaded_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(loaded_at)
PARTITION BY toYYYYMM(ts)
ORDER BY (harness, log_id);


CREATE TABLE IF NOT EXISTS introspection.hook_events
(
    event_id String,
    producer LowCardinality(String),
    session_id String,
    event_type LowCardinality(String),
    occurred_at DateTime64(6, 'UTC'),
    attrs_string Map(LowCardinality(String), String),
    attrs_number Map(LowCardinality(String), Float64),
    loaded_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(loaded_at)
ORDER BY (session_id, event_id);
ALTER TABLE introspection.hook_events ADD COLUMN IF NOT EXISTS host LowCardinality(String) DEFAULT '';

CREATE TABLE IF NOT EXISTS introspection.prompt_labels
(
    harness LowCardinality(String),
    session_id String,
    prompt_key String,
    prompt_id String,
    ts DateTime64(9, 'UTC'),
    prompt_length UInt32,
    attempts UInt8,
    status LowCardinality(String),
    reason LowCardinality(String),
    task_type LowCardinality(String) DEFAULT '',
    task_type_confidence Float32 DEFAULT 0,
    correction Float32 DEFAULT 0,
    correction_kind LowCardinality(String) DEFAULT '',
    sentiment LowCardinality(String) DEFAULT '',
    sentiment_confidence Float32 DEFAULT 0,
    classifier_model LowCardinality(String) DEFAULT '',
    classifier_version UInt16 DEFAULT 0,
    cost_usd Float64 DEFAULT 0,
    latency_ms UInt32 DEFAULT 0,
    classified_at DateTime64(3, 'UTC'),
    loaded_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(classified_at)
ORDER BY (harness, session_id, prompt_key);
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS latency_ms UInt32 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS proactive_gap Float32 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS handoff_intent LowCardinality(String) DEFAULT '';
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS handoff_any_fits Float32 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS prompt_specificity UInt8 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS prompt_specificity_score Float32 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS complexity UInt8 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS complexity_score Float32 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS rework_severity UInt8 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS rework_severity_score Float32 DEFAULT 0;
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS question_version String DEFAULT '';
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS friction_target LowCardinality(String) DEFAULT '';
ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS friction_target_confidence Float32 DEFAULT 0;

CREATE TABLE IF NOT EXISTS introspection.probe_runs
(
    run_id String,
    ts DateTime64(3, 'UTC'),
    suite_version LowCardinality(String),
    probe_id LowCardinality(String),
    harness LowCardinality(String),
    harness_version LowCardinality(String),
    model LowCardinality(String),
    response_model LowCardinality(String),
    effort LowCardinality(String),
    passed UInt8,
    proactive_passed UInt8,
    read_before_edit UInt8,
    verified_after_edit UInt8,
    score Float32,
    duration_seconds Float64,
    ttft_seconds Nullable(Float64),
    output_rate Nullable(Float64),
    reasoning_tokens Nullable(Float64),
    output_tokens Nullable(Float64),
    model_steps UInt32,
    read_edit_ratio Nullable(Float64),
    details_json String,
    loaded_at DateTime64(3, 'UTC') DEFAULT now64(3),
    execution_status LowCardinality(String) DEFAULT ''
)
ENGINE = ReplacingMergeTree(loaded_at)
PARTITION BY toYYYYMM(ts)
ORDER BY (suite_version, probe_id, harness, model, run_id);
ALTER TABLE introspection.probe_runs ADD COLUMN IF NOT EXISTS execution_status LowCardinality(String) DEFAULT '';

CREATE TABLE IF NOT EXISTS introspection.canonical_events
(
    event_id String,
    schema LowCardinality(String),
    event_type LowCardinality(String),
    ts DateTime64(6, 'UTC'),
    harness LowCardinality(String),
    harness_version LowCardinality(String),
    host_id LowCardinality(String),
    session_id String,
    root_session_id String,
    turn_id String,
    workdir String,
    source_mode LowCardinality(String),
    payload_json String,
    loaded_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(loaded_at)
PARTITION BY toYYYYMM(ts)
ORDER BY (harness, event_type, session_id, event_id);
