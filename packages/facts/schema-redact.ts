/**
 * ClickHouse RE2 redaction, exposure scanning, and rule-id SQL builders.
 *
 * Byte-for-byte port of redaction/rule-id helpers in `src/agent_introspection/facts/schema.py`.
 */

import * as redact from "../core/redact";
import { RULE_ID_TOKEN_PATTERN } from "./schema-constants";

type PatternPair = readonly [string, string];

const RULE_ID_BRACKET_PATTERN = "\\[([A-Za-z0-9_.:/-]{1,64})\\]";
const RULE_ID_KEYED_PATTERN =
  "(?i)\\b(?:rule_id|rule|policy_id|policy|guard_rule)\\s*[:=]\\s*([A-Za-z0-9_.:/-]{1,64})";
const RULE_ID_SOURCE_PATTERN =
  "(?i)^(?:hook|config|policy|reviewer):([A-Za-z0-9_.:/-]{1,64})$";
const RULE_ID_REJECT_PREFIX_PATTERN = "^(?:sk-|gh[pousr]_|AKIA|ASIA|eyJ)";

const SQL_HOME_REDACTIONS: readonly PatternPair[] = [
  [redact.SQL_HOME_WINDOWS_PATTERN, "~"],
  [redact.SQL_HOME_POSIX_PATTERN, "~\\1"],
];

const SQL_ATTR_SECRET_REDACTIONS: readonly PatternPair[] = [
  ...redact.SQL_CORE_SECRET_REDACTIONS,
  [redact.SQL_HOME_WINDOWS_PATTERN, "~"],
  [
    "(?:/private)?/(?:Users|home)/[^/\\s;:,\\\"']+|/root($|[/\\s;:,\\\"'])",
    "~\\1",
  ],
];

export function sqlLit(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

export function sqlReplaceChain(
  expr: string,
  pairs: readonly PatternPair[],
): string {
  let out = expr;
  for (const [pattern, repl] of pairs) {
    out = `replaceRegexpAll(${out}, ${sqlLit(pattern)}, ${sqlLit(repl)})`;
  }
  return out;
}

export function sqlKindScan(
  textExpr: string,
  patternLit: string,
  excludeLit: string | null = null,
): string {
  const fixtureLit = sqlLit(redact.EXPOSURE_FIXTURE_MARKER_PATTERN);
  const guard = excludeLit ? `NOT match(pair.1[i], ${excludeLit})` : "1";
  return (
    "arrayMap(\n" +
    "    pair -> arrayMap(\n" +
    "        valid -> tuple(\n" +
    "            toUInt8(notEmpty(valid)),\n" +
    "            toUInt8(notEmpty(valid) AND arrayAll(m -> m.3 = 1, valid)),\n" +
    "            arrayFirst(m -> m.3 = 0, valid).1,\n" +
    "            arrayFirst(m -> m.3 = 0, valid).2,\n" +
    "            if(notEmpty(valid), valid[1].1, ''),\n" +
    "            if(notEmpty(valid), valid[1].2, '')\n" +
    "        ),\n" +
    "        [\n" +
    "            arrayFilter(\n" +
    "                m -> m.1 != '',\n" +
    "                arrayMap(\n" +
    "                    i -> if(\n" +
    `                        ${guard},\n` +
    "                        tuple(\n" +
    "                            pair.1[i],\n" +
    "                            trimBoth(replaceRegexpAll(\n" +
    "                                concat(rightUTF8(pair.2[i], 40), pair.1[i]," +
    " leftUTF8(pair.2[i + 1], 32)),\n" +
    "                                '[\\\\x00-\\\\x1f\\\\x7f\\\\s]+',\n" +
    "                                ' '\n" +
    "                            )),\n" +
    "                            toUInt8(match(\n" +
    "                                concat(rightUTF8(pair.2[i], 24), pair.1[i]," +
    " leftUTF8(pair.2[i + 1], 24)),\n" +
    `                                ${fixtureLit}\n` +
    "                            ))\n" +
    "                        ),\n" +
    "                        tuple('', '', toUInt8(0))\n" +
    "                    ),\n" +
    "                    arrayEnumerate(pair.1)\n" +
    "                )\n" +
    "            )\n" +
    "        ]\n" +
    "    )[1],\n" +
    `    [tuple(extractAll(${textExpr}, ${patternLit}),` +
    ` splitByRegexp(${patternLit}, ${textExpr}))]\n` +
    ")[1]"
  );
}

export function sqlCliBasicAuthScan(textExpr: string): string {
  const cliEntry = redact.EXPOSURE_KIND_PATTERNS.find(
    ([kind]) => kind === "cli_basic_auth",
  );
  const pat = sqlLit(cliEntry ? cliEntry[1] : "");
  const credPat = sqlLit(redact.CLI_BASIC_AUTH_CRED_PATTERN);
  const fixtureLit = sqlLit(redact.EXPOSURE_FIXTURE_MARKER_PATTERN);
  const proxyLit = sqlLit(redact.CLI_BASIC_AUTH_PROXY_USER_PATTERN);
  const loopbackLit = sqlLit(redact.CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN);
  const boolFlagLit = sqlLit(redact.CLI_BASIC_AUTH_BOOL_FLAG_PATTERN);
  const stripPrefixLit = sqlLit(redact.CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN);
  const stripNonDestLit = sqlLit(redact.CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN);
  return (
    "arrayMap(\n" +
    "    valid -> tuple(\n" +
    "        toUInt8(notEmpty(valid)),\n" +
    "        toUInt8(notEmpty(valid) AND arrayAll(m -> m.3 = 1, valid)),\n" +
    "        arrayFirst(m -> m.3 = 0, valid).1,\n" +
    "        arrayFirst(m -> m.3 = 0, valid).2,\n" +
    "        if(notEmpty(valid), valid[1].1, ''),\n" +
    "        if(notEmpty(valid), valid[1].2, '')\n" +
    "    ),\n" +
    "    [\n" +
    "        arrayFilter(\n" +
    "            m -> m.1 != '',\n" +
    "            arrayFlatten(\n" +
    "                arrayMap(\n" +
    "                    pair -> if(\n" +
    `                        match(trimBoth(pair.1), ${pat})\n` +
    "                        AND NOT (\n" +
    `                            NOT match(pair.1, ${proxyLit})\n` +
    "                            AND notEmpty(pair.2)\n" +
    "                            AND arrayAll(\n" +
    `                                tok -> match(trimBoth(tok, '"'''), ${loopbackLit}),\n` +
    "                                pair.2\n" +
    "                            )\n" +
    "                        ),\n" +
    "                        arrayMap(\n" +
    "                            cp -> arrayMap(\n" +
    "                                i -> tuple(\n" +
    "                                    trimBoth(cp.1[i]),\n" +
    "                                    trimBoth(replaceRegexpAll(\n" +
    "                                        concat(rightUTF8(cp.2[i], 40), cp.1[i]," +
    " leftUTF8(cp.2[i + 1], 32)),\n" +
    "                                        '[\\\\x00-\\\\x1f\\\\x7f\\\\s]+',\n" +
    "                                        ' '\n" +
    "                                    )),\n" +
    "                                    toUInt8(match(\n" +
    "                                        concat(rightUTF8(cp.2[i], 24), cp.1[i]," +
    " leftUTF8(cp.2[i + 1], 24)),\n" +
    `                                        ${fixtureLit}\n` +
    "                                    ))\n" +
    "                                ),\n" +
    "                                arrayEnumerate(cp.1)\n" +
    "                            ),\n" +
    `                            [tuple(extractAll(trimBoth(pair.1), ${credPat}),` +
    ` splitByRegexp(${credPat}, trimBoth(pair.1)))]\n` +
    "                        )[1],\n" +
    "                        CAST([], 'Array(Tuple(String, String, UInt8))')\n" +
    "                    ),\n" +
    "                    arrayMap(\n" +
    "                        seg -> tuple(\n" +
    "                            seg,\n" +
    "                            arrayFilter(\n" +
    `                                tok -> tok != '' AND NOT match(tok, ${boolFlagLit}),\n` +
    "                                splitByRegexp(\n" +
    "                                    '\\\\s+',\n" +
    "                                    trimBoth(\n" +
    "                                        replaceRegexpAll(\n" +
    `                                            replaceRegexpOne(trimBoth(seg),` +
    ` ${stripPrefixLit}, ' '),\n` +
    `                                            ${stripNonDestLit},\n` +
    "                                            ' '\n" +
    "                                        )\n" +
    "                                    )\n" +
    "                                )\n" +
    "                            )\n" +
    "                        ),\n" +
    `                        splitByRegexp('[;&|\\\\n]', ${textExpr})\n` +
    "                    )\n" +
    "                )\n" +
    "            )\n" +
    "        )\n" +
    "    ]\n" +
    ")[1]"
  );
}

export function sqlEmailScan(textExpr: string, patternLit: string): string {
  const lineSplitLit = sqlLit(redact.EMAIL_LINE_SPLIT_PATTERN);
  const gitHeaderLit = sqlLit(redact.EMAIL_GIT_HEADER_LINE_PATTERN);
  const noreplyLit = sqlLit(redact.EMAIL_NOREPLY_EXCLUDE_PATTERN);
  const filteredText =
    "arrayStringConcat(\n" +
    "    arrayMap(\n" +
    `        line -> if(match(line, ${gitHeaderLit}), '', line),\n` +
    `        splitByRegexp(${lineSplitLit}, ${textExpr})\n` +
    "    ),\n" +
    "    '\\n'\n" +
    ")";
  return (
    "arrayMap(\n" +
    `    email_text -> ${sqlKindScan("email_text", patternLit, noreplyLit)},\n` +
    `    [${filteredText}]\n` +
    ")[1]"
  );
}

export function redactSqlParts(): Record<string, string> {
  const combinedExposure = redact.EXPOSURE_KIND_PATTERNS.map(
    ([, pattern]) => pattern,
  ).join("|");
  const excludeByKind: Readonly<Record<string, string>> = {
    prefixed_key: sqlLit(redact.PREFIXED_KEY_EXCLUDE_PATTERN),
    kv_secret: sqlLit(redact.KV_SECRET_EXCLUDE_PATTERN),
  };
  const diagChain: readonly PatternPair[] = [
    ...redact.SQL_DIAGNOSTIC_REDACTIONS,
    ...SQL_HOME_REDACTIONS,
  ];
  const parts: Record<string, string> = {
    exposure_combined_pattern: sqlLit(combinedExposure),
    exposure_fixture_marker_pattern: sqlLit(
      redact.EXPOSURE_FIXTURE_MARKER_PATTERN,
    ),
    exposure_exclude_prefixed_key: sqlLit(redact.PREFIXED_KEY_EXCLUDE_PATTERN),
    exposure_exclude_kv_secret: sqlLit(redact.KV_SECRET_EXCLUDE_PATTERN),
    exposure_exclude_email_noreply: sqlLit(
      redact.EMAIL_NOREPLY_EXCLUDE_PATTERN,
    ),
    exposure_exclude_email_git_header: sqlLit(
      redact.EMAIL_GIT_HEADER_LINE_PATTERN,
    ),
    exposure_cli_strip_prefix_pattern: sqlLit(
      redact.CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN,
    ),
    exposure_cli_strip_non_dest_pattern: sqlLit(
      redact.CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN,
    ),
    exposure_cli_bool_flag_pattern: sqlLit(
      redact.CLI_BASIC_AUTH_BOOL_FLAG_PATTERN,
    ),
    exposure_cli_loopback_dest_pattern: sqlLit(
      redact.CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN,
    ),
    exposure_cli_proxy_user_pattern: sqlLit(
      redact.CLI_BASIC_AUTH_PROXY_USER_PATTERN,
    ),
    exposure_scan_cli_basic_auth_logs: sqlCliBasicAuthScan("cli_exposure_text"),
    exposure_scan_cli_basic_auth_spans:
      sqlCliBasicAuthScan("raw_exposure_text"),
    error_diagnostic_redact: sqlReplaceChain("error_window", diagChain),
    status_diagnostic_redact: sqlReplaceChain("status_window", diagChain),
    snippet_diagnostic_redact: sqlReplaceChain("exposure_window", diagChain),
    attr_secret_redact_v: sqlReplaceChain("v", SQL_ATTR_SECRET_REDACTIONS),
  };
  for (const [kind, pattern] of redact.EXPOSURE_KIND_PATTERNS) {
    const patternLit = sqlLit(pattern);
    parts[`exposure_pattern_${kind}`] = patternLit;
    if (kind === "email") {
      parts["exposure_scan_email"] = sqlEmailScan(
        "raw_exposure_text",
        patternLit,
      );
    } else if (kind !== "cli_basic_auth") {
      parts[`exposure_scan_${kind}`] = sqlKindScan(
        "raw_exposure_text",
        patternLit,
        excludeByKind[kind] ?? null,
      );
    }
  }
  return parts;
}

export interface RuleIdExprOptions {
  readonly extraKeys?: readonly string[];
  readonly reasonExpr?: string;
  readonly sourceExpr?: string;
}

export function sqlRuleIdExpr(
  attrsCol: string,
  options: RuleIdExprOptions = {},
): string {
  const keys = [
    "rule_id",
    "rule.id",
    "policy_id",
    "policy.id",
    "guard_rule",
    "guard_rule_id",
    "hook_name",
    "hook.name",
    ...(options.extraKeys ?? []),
  ];
  const direct = keys.map((key) => `${attrsCol}[${sqlLit(key)}]`);
  if (options.sourceExpr) {
    direct.push(
      `extract(${options.sourceExpr}, ${sqlLit(RULE_ID_SOURCE_PATTERN)})`,
    );
  }
  const directArray =
    "arrayMap(x -> trimBoth(x), [\n" +
    direct.map((item) => `        ${item}`).join(",\n") +
    "\n    ])";
  const candidatesExpr = options.reasonExpr
    ? "arrayConcat(\n" +
      `        ${directArray},\n` +
      `        extractAll(${options.reasonExpr}, ${sqlLit(RULE_ID_BRACKET_PATTERN)}),\n` +
      `        extractAll(${options.reasonExpr}, ${sqlLit(RULE_ID_KEYED_PATTERN)})\n` +
      "    )"
    : directArray;
  return (
    "arrayFirst(\n" +
    `    c -> match(c, ${sqlLit(RULE_ID_TOKEN_PATTERN)})\n` +
    "        AND NOT match(lowerUTF8(c), '^redacted')\n" +
    `        AND NOT match(c, ${sqlLit(RULE_ID_REJECT_PREFIX_PATTERN)}),\n` +
    `    ${candidatesExpr}\n` +
    ")"
  );
}
