import { describe, expect, test } from "bun:test";
import { type Row } from "../src/contracts";
import { execClickhouse } from "./reconciliation-seed";
import { safetyByKindQuery, safetySummaryQuery } from "./views";

describe("retained active-mode safety queries with floor against ClickHouse", () => {
  test("safetySummaryQuery and safetyByKindQuery prune retained events older than floor while preserving event-only days within floor", async () => {
    const safetyEvents = `(
      SELECT
        toDateTime64('2026-06-01 12:00:00.000', 3, 'UTC') AS ts,
        'claude-code' AS harness,
        's-old' AS session_id,
        'repo-a' AS project_bucket,
        'code_repo' AS bucket_class,
        'secret_exposure' AS event_family,
        'prefixed_key' AS kind,
        'prompt' AS surface,
        'compromise' AS exposure_tier
      UNION ALL
      SELECT
        toDateTime64('2026-10-15 12:00:00.000', 3, 'UTC'),
        'claude-code',
        's-event-only',
        'repo-a',
        'code_repo',
        'secret_exposure',
        'prefixed_key',
        'prompt',
        'compromise'
      UNION ALL
      SELECT
        toDateTime64('2026-12-05 12:00:00.000', 3, 'UTC'),
        'claude-code',
        's-recent',
        'repo-a',
        'code_repo',
        'secret_exposure',
        'prefixed_key',
        'prompt',
        'compromise'
    )`;
    const rollups = `(
      SELECT
        toDate('2026-12-05') AS date,
        'claude-code' AS harness,
        'repo-a' AS project_bucket,
        'code_repo' AS bucket_class,
        toUInt8(1) AS is_clean_interactive,
        toUInt64(5) AS tasks,
        toUInt64(20) AS tool_calls,
        ['s-recent'] AS session_ids
    )`;
    const harnesses = `(SELECT 'claude-code' AS harness, toUInt8(1) AS enabled)`;
    const bind = {
      start: "2026-12-01 00:00:00.000",
      end: "2026-12-10 00:00:00.000",
      harness: "",
      project_bucket: "",
      bucket_class: "all",
      include_unattributed: "1",
    };
    const rewrite = (sql: string) =>
      sql
        .replaceAll("introspection.safety_events_snapshot", safetyEvents)
        .replaceAll(
          "introspection.daily_anchor_rollups AS r FINAL",
          `${rollups} AS r`,
        )
        .replaceAll("introspection.harnesses", harnesses) +
      " FORMAT JSONEachRow";

    const sumOut = await execClickhouse(
      rewrite(safetySummaryQuery("active", "all", "2026-10-01")),
      bind,
    );
    const sumRows = sumOut
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Row);
    expect(sumRows).toHaveLength(1);
    expect(Number(sumRows[0]!["recent_14d_secrets"])).toBe(2);
    expect(Number(sumRows[0]!["prior_42d_secrets"])).toBe(0);

    const kindOut = await execClickhouse(
      rewrite(safetyByKindQuery("active", "all", "2026-10-01")),
      bind,
    );
    const kindRows = kindOut
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Row);
    expect(kindRows).toHaveLength(1);
    expect(Number(kindRows[0]!["recent_14d"])).toBe(2);
    expect(Number(kindRows[0]!["prior_42d"])).toBe(0);
  }, 120000);
});
