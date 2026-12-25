export interface SqlPatternRule {
  readonly regex: RegExp;
  readonly allowKey: string;
  readonly message: (match: RegExpMatchArray) => string;
}

export const COMMON_SQL_PATTERNS: readonly SqlPatternRule[] = [
  {
    regex:
      /\b(?:r\.)?compaction_count\s*\+\s*(?:r\.)?inferred_compaction_count\b/g,
    allowKey: "no-compaction-double-count",
    message: () =>
      "compaction_count already includes inferred_compaction_count (no-compaction-double-count)",
  },
  {
    regex:
      /failed_tool_calls\s*\)\s*\/\s*(?:nullIf\s*\(\s*)?sum\s*\(\s*(?:r\.)?tool_calls\b/gi,
    allowKey: "explicit-outcome-den",
    message: () =>
      "divide failed_tool_calls by explicit_outcome_calls/EXPLICIT_OUTCOME_DEN, not tool_calls",
  },
  {
    regex:
      /\bREFRESH\s+EVERY\s+(?:\d+|\$\{[^}]+\})\s+(?:SECOND|MINUTE|HOUR|DAY)\s+OFFSET\s+0\s+(?:SECOND|MINUTE|HOUR|DAY)\b/gi,
    allowKey: "no-zero-refresh-offset",
    message: () =>
      "omit OFFSET 0 in REFRESH schedules (ClickHouse 25.5 serializes zero offsets as invalid metadata on restart)",
  },
  {
    regex: /\bI?LIKE\s+'%[^']*'/gi,
    allowKey: "leading-wildcard-like",
    message: (m) =>
      `avoid leading-wildcard LIKE/ILIKE (${m[0]}); use position()/positionCaseInsensitive() (leading-wildcard-like)`,
  },
  {
    regex: /\bNOT\s+IN\s*\(\s*SELECT\b/gi,
    allowKey: "not-in-subquery",
    message: () =>
      "avoid NOT IN (SELECT ...) subquery; use LEFT ANTI JOIN (not-in-subquery)",
  },
  {
    regex: /\b1000(?:\.0)?\s*\*[^\n;]{0,160}\bAS\s+([a-z0-9_]*_rate)\b/gi,
    allowKey: "rate-scale",
    message: (m) =>
      `1000x multiplier aliased as percentage '${m[1]}'; use 100.0 for *_rate or rename alias to *_per_1k* (rate-scale)`,
  },
];
