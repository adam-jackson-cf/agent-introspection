CREATE TABLE IF NOT EXISTS introspection.daily_route_counts
(
    date Date,
    source LowCardinality(String),
    route LowCardinality(String),
    harness LowCardinality(String),
    total_rows UInt64,
    unexplained_rows UInt64,
    refreshed_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(refreshed_at)
PARTITION BY toYYYYMM(date)
ORDER BY (date, source, route, harness);

CREATE TABLE IF NOT EXISTS introspection.daily_ingest_counts
(
    date Date,
    source LowCardinality(String),
    harness LowCardinality(String),
    rows UInt64,
    refreshed_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(refreshed_at)
PARTITION BY toYYYYMM(date)
ORDER BY (date, source, harness);

CREATE TABLE IF NOT EXISTS introspection.daily_unrouted_counts
(
    date Date,
    source LowCardinality(String),
    harness LowCardinality(String),
    name String,
    rows UInt64,
    last_seen DateTime64(3, 'UTC'),
    refreshed_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(refreshed_at)
PARTITION BY toYYYYMM(date)
ORDER BY (date, source, harness, name);

CREATE TABLE IF NOT EXISTS introspection.daily_pipeline_sanitization
(
    date Date,
    source LowCardinality(String),
    harness LowCardinality(String),
    rows UInt64,
    clean_rows UInt64,
    forbidden_keys UInt64,
    long_status UInt64,
    home_paths UInt64,
    refreshed_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(refreshed_at)
PARTITION BY toYYYYMM(date)
ORDER BY (date, source, harness);
