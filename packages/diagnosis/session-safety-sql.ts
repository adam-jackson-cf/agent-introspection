/**
 * Safety-event pagination spec and ClickHouse SQL queries for `diagnose session`.
 *
 * Parity port of `SafetyPage` and safety SQL queries in `src/agent_introspection/diagnosis/session.py`.
 */

import { type SqlRunner, sqlString } from "../core/clickhouse";
import { redactEgress } from "../core/redact";
import { type SqlRow, queryRows } from "./sql";

const VALID_SAFETY_TIERS = new Set([
  "",
  "all",
  "compromise",
  "test_fixture_warning",
]);

export interface SafetyPageOptions {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly family?: string | undefined;
  readonly tier?: string | undefined;
}

function validateSafetyPageFields(
  limit: number,
  offset: number,
  tier: string,
): void {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("safety_limit must be >= 1");
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new RangeError("safety_offset must be >= 0");
  }
  if (!VALID_SAFETY_TIERS.has(tier)) {
    throw new RangeError(`unknown safety_tier: '${tier}'`);
  }
}

/** Pagination and optional family/tier filters for session safety events. */
export class SafetyPage {
  readonly limit: number;
  readonly offset: number;
  readonly family: string;
  readonly tier: string;

  constructor(options: SafetyPageOptions = {}) {
    this.limit = options.limit ?? 100;
    this.offset = options.offset ?? 0;
    this.family = options.family ?? "";
    this.tier = options.tier ?? "";
    validateSafetyPageFields(this.limit, this.offset, this.tier);
  }
}

export function sessionSafetySummarySql(
  db: string,
  hLit: string,
  sLit: string,
): string {
  return `
SELECT
    toString(s.event_family) AS event_family,
    toString(s.kind) AS kind,
    if(toString(s.exposure_tier) != '', toString(s.exposure_tier), 'compromise') AS exposure_tier,
    toUInt64(count()) AS n,
    anyIf(
        toString(s.project_bucket),
        s.project_bucket != '' AND s.project_bucket != 'unattributed'
    ) AS project_bucket,
    anyIf(
        toString(s.bucket_class),
        s.project_bucket != '' AND s.project_bucket != 'unattributed'
    ) AS bucket_class
FROM ${db}.safety_events_snapshot AS s
WHERE s.harness = ${hLit} AND s.session_id = ${sLit}
GROUP BY s.event_family, s.kind, s.exposure_tier
ORDER BY event_family ASC, kind ASC, exposure_tier ASC
FORMAT JSONEachRow
`;
}

export async function sessionSafetySummary(
  run: SqlRunner,
  db: string,
  hLit: string,
  sLit: string,
): Promise<readonly [SqlRow[], string | null]> {
  try {
    const rows = await queryRows(run, sessionSafetySummarySql(db, hLit, sLit));
    return [rows, null];
  } catch (err) {
    if (err instanceof Error) {
      return [[], redactEgress(`Safety summary query failed: ${err.message}`)];
    }
    throw err;
  }
}

export function sessionSafetyEventsSql(
  db: string,
  hLit: string,
  sLit: string,
  page: SafetyPage,
): string {
  const family = page.family.trim();
  const tier = page.tier.trim();
  const familyClause = family ? ` AND event_family = ${sqlString(family)}` : "";
  const tierClause =
    tier === "compromise" || tier === "test_fixture_warning"
      ? ` AND exposure_tier = ${sqlString(tier)}`
      : "";
  return `
SELECT
    toString(ts) AS ts,
    toString(event_family) AS event_family,
    toString(kind) AS kind,
    toString(surface) AS surface,
    toString(tool_name) AS tool_name,
    if(
        command_head != ''
        AND NOT startsWith(toString(command_head), '-')
        AND toString(command_head) != '_'
        AND NOT endsWith(toString(command_head), ')'),
        toString(command_head),
        ''
    ) AS command_head,
    toString(detail) AS detail,
    toString(snippet) AS snippet,
    targets,
    toString(project_bucket) AS project_bucket,
    toString(bucket_class) AS bucket_class,
    if(toString(exposure_tier) != '', toString(exposure_tier), 'compromise') AS exposure_tier,
    toString(rule_id) AS rule_id
FROM ${db}.safety_events_snapshot
WHERE harness = ${hLit} AND session_id = ${sLit}${familyClause}${tierClause}
ORDER BY ts ASC, event_family ASC, kind ASC
LIMIT ${Math.trunc(page.limit)}
OFFSET ${Math.trunc(page.offset)}
FORMAT JSONEachRow
`;
}

export async function sessionSafetyEvents(
  run: SqlRunner,
  db: string,
  hLit: string,
  sLit: string,
  page: SafetyPage,
): Promise<readonly [SqlRow[], string | null]> {
  try {
    const rows = await queryRows(
      run,
      sessionSafetyEventsSql(db, hLit, sLit, page),
    );
    return [rows, null];
  } catch (err) {
    if (err instanceof Error) {
      return [[], redactEgress(`Safety events query failed: ${err.message}`)];
    }
    throw err;
  }
}
