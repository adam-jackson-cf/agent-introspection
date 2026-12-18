/**
 * ClickHouse-RE2 redaction and exposure SQL pattern constants.
 *
 * Byte-for-byte parity with `src/agent_introspection/foundation/redact.py`.
 */

const PREFIXED_FLEX =
  "sk-|pk_live_|github_pat_|xox[a-z]-|AIza|glpat-|lin_api_|whsec_|gsk_|tskey-|sntrys_|SG\\.|dop_v1_";
const PREFIXED_STRICT_REDACT =
  "(?:npm|hf|ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\\b|(?:AKIA|ASIA)[0-9A-Z]{16,}\\b|rk_(?:live|test)_[A-Za-z0-9]{12,}\\b|pplx-[A-Za-z0-9]{12,}\\b|pypi-(?:AgEI|AgEN)[A-Za-z0-9_-]{12,}\\b";
const PREFIXED_STRICT_EXPOSURE =
  "(?:npm|hf|ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\\b|(?:AKIA|ASIA)[0-9A-Z]{16,}\\b|rk_(?:live|test)_[A-Za-z0-9]{12,}\\b|pplx-[A-Za-z0-9]{16,}\\b|pypi-(?:AgEI|AgEN)[A-Za-z0-9_-]{16,}\\b";
const PREFIXED_REDACT_PAT = `\\b(?:(?:${PREFIXED_FLEX})[A-Za-z0-9_.-]{4,}|${PREFIXED_STRICT_REDACT})`;
const PREFIXED_EXPOSURE_PAT = `\\b(?:(?:${PREFIXED_FLEX})[A-Za-z0-9_.-]{8,}|${PREFIXED_STRICT_EXPOSURE})`;

export const SQL_CORE_SECRET_REDACTIONS: readonly (readonly [
  string,
  string,
])[] = [
  ["-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*", "[REDACTED]"],
  ["([a-zA-Z][a-zA-Z0-9+.-]*://[^\\s/@:]*:)[^\\s/?#@]+(@)", "\\1[REDACTED]\\2"],
  [
    '((?:^|[\\s&;|,\\[])(?:"?-[uU](?:[\\s=]+|"\\s*,\\s*)?|"?(?i:--(?:proxy-)?user)(?:[\\s=]+|"\\s*,\\s*))"[^\\s:"\\\\]*:)(?:\\\\.|[^"\\\\])*"?',
    '\\1[REDACTED]"',
  ],
  [
    '((?:^|[\\s&;|,\\[])"(?:-[uU]|(?i:--(?:proxy-)?user)=)[^\\s:"\\\\]*:)(?:\\\\.|[^"\\\\])*"?',
    '\\1[REDACTED]"',
  ],
  [
    "((?:^|[\\s&;|,\\[])(?:'?-[uU](?:[\\s=]+|'\\s*,\\s*)?|'?(?i:--(?:proxy-)?user)(?:[\\s=]+|'\\s*,\\s*))'[^\\s:'\\\\]*:)(?:\\\\.|[^'\\\\])*'?",
    "\\1[REDACTED]'",
  ],
  [
    "((?:^|[\\s&;|,\\[])'(?:-[uU]|(?i:--(?:proxy-)?user)=)[^\\s:'\\\\]*:)(?:\\\\.|[^'\\\\])*'?",
    "\\1[REDACTED]'",
  ],
  [
    "((?:^|[\\s\"'&;|])(?:-[uU](?:[\\s=]+[\"']?|[\"'])|(?i:--(?:proxy-)?user)[\\s=]+[\"']?)[^\\s:\"'&;|]*:)[^\\s\"'&;|]+",
    "\\1[REDACTED]",
  ],
  [
    "(?i)((?:token|password|passwd|secret|credential|auth|private[_-]?key|api[_-]?key|authorization)\\w*[\"']?\\s*[=:]\\s*)(?:(?:Bearer|Basic)\\s+)?(?:\"[^\"]*\"|'[^']*'|[^\\s,;\"']+)",
    "\\1[REDACTED]",
  ],
  ["(?i)(\\b(?:bearer|basic)\\s+)[A-Za-z0-9._~+/=-]{8,}", "\\1[REDACTED]"],
  [
    "(?i)(\\b(?:api key|access token|private key|secret|password|credential)\\s+)(?:[A-Za-z0-9._~+/=-]{16,}|[A-Za-z._~+/=-]*[0-9][A-Za-z0-9._~+/=-]*)",
    "\\1[REDACTED]",
  ],
  [PREFIXED_REDACT_PAT, "[REDACTED]"],
  [
    "\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}(?:\\.[A-Za-z0-9_-]{4,})?\\b",
    "[REDACTED]",
  ],
  ["\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b", "[REDACTED]"],
];

export const SQL_OPAQUE_TOKEN_REDACTIONS: readonly (readonly [
  string,
  string,
])[] = [
  ["\\b([A-Za-z0-9_-]{20,})\\b", "⟦\\1⟧"],
  ["⟦([A-Za-z_-]*)⟧", "\\1"],
  ["⟦([0-9_-]*)⟧", "\\1"],
  ["⟦[^⟧]*⟧", "[REDACTED]"],
];

export const SQL_DIAGNOSTIC_REDACTIONS: readonly (readonly [string, string])[] =
  [...SQL_CORE_SECRET_REDACTIONS, ...SQL_OPAQUE_TOKEN_REDACTIONS];

export const SQL_HOME_WINDOWS_PATTERN =
  '(?i)[A-Za-z]:(?:\\\\\\\\|\\\\|/)Users(?:\\\\\\\\|\\\\|/)[^\\\\/\\s;:,"' +
  "']+";
export const SQL_HOME_POSIX_PATTERN =
  "(?:/private)?/(?:Users|home)/[^/ ]+|/root($|[/ ])";

const CLI_CRED_BODY =
  "(?:-[uU](?:[\\s=]+[\"']?|[\"']?)|(?i:--(?:proxy-)?user)[\\s=]+[\"']?)" +
  "(?:[^\\s:\"'&;|]*[A-Za-z][^\\s:\"'&;|]*:[^\\s\"'&;|\\[][^\\s\"'&;|]{3,}" +
  "|[^\\s:\"'&;|]+:[^\\s\"'&;|\\[](?:[^\\s\"'&;|]*[A-Za-z._~+/=-][^\\s\"'&;|]{2,}" +
  "|[^\\s\"'&;|]{2,}[A-Za-z._~+/=-][^\\s\"'&;|]*))";

export const CLI_BASIC_AUTH_CRED_PATTERN = `(?:^|[\\s"'])${CLI_CRED_BODY}`;

export const EXPOSURE_KIND_PATTERNS: readonly (readonly [string, string])[] = [
  ["prefixed_key", PREFIXED_EXPOSURE_PAT],
  ["pem_key", "-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"],
  [
    "uri_password",
    "[a-zA-Z][a-zA-Z0-9+.-]*://[^\\s/@:<>{}$]+:[^\\s/?#@\\[<>{}$][^\\s/?#@<>{}]{3,}@",
  ],
  [
    "auth_header",
    "(?i:\\bauthorization\\s*[:=]\\s*[\\\"']?(?:bearer|basic)\\s+)[A-Za-z0-9._~+/=-]{12,}" +
      "|(?i:\\bbearer\\s+)(?:[A-Za-z0-9._~+/=-]{0,4}[0-9+/=][A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{4,}[0-9+/=][A-Za-z0-9._~+/=-]{4,}|[A-Za-z0-9._~+/=-]{8,}[0-9+/=][A-Za-z0-9._~+/=-]*|[A-Za-z0-9._~+/=-]{1,}[a-z][A-Z][A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{8,}[a-z][A-Z][A-Za-z0-9._~+/=-]{1,})" +
      "|(?:\\bBasic\\s+)(?:[A-Za-z0-9+/]{0,4}[0-9+/=][A-Za-z0-9+/]{11,}={0,2}|[A-Za-z0-9+/]{4,}[0-9+/=][A-Za-z0-9+/]{7,}={0,2}|[A-Za-z0-9+/]{11,}[0-9+/=][A-Za-z0-9+/]*={0,2}|[A-Za-z0-9+/]{1,}[a-z][A-Z][A-Za-z0-9+/]{10,}={0,2}|[A-Za-z0-9+/]{10,}[a-z][A-Z][A-Za-z0-9+/]{1,}={0,2})(?:[\\s\\\"';,)}\\]]|$)",
  ],
  [
    "cli_basic_auth",
    `(?:^|(?:[;&|\\n]|["'(])\\s*)(?:curl|wget|aria2c|http)(?:\\s+|\\s[^;&|\\n]*?[\\s"'])${CLI_CRED_BODY}`,
  ],
  [
    "jwt",
    "\\beyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{8,}\\b",
  ],
  [
    "kv_secret",
    "(?:^|[^A-Za-z0-9_-])(?i:(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)[\"']?\\s*[=:]\\s*)(?:\"[^\"\\s]{8,}\"|'[^'\\s]{8,}'|[A-Za-z0-9](?:[A-Za-z0-9_~+/=-]{0,3}[0-9+/=][A-Za-z0-9_~+/=-]{4,}|[A-Za-z0-9_~+/=-]{4,}[0-9+/=][A-Za-z0-9_~+/=-]{3,}|[A-Za-z0-9_~+/=-]{7,}[0-9+/=][A-Za-z0-9_~+/=-]*)(?:[\\s,;}\\)]|$))",
  ],
  ["email", "\\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}\\b"],
];

export const PREFIXED_KEY_EXCLUDE_PATTERN =
  "(?i)(?:example|dummy|fake|xxxx|placeholder|redacted)";
export const EMAIL_NOREPLY_EXCLUDE_PATTERN =
  "(?i)(?:@(?:[A-Za-z0-9.-]+\\.)?users\\.noreply\\.github\\.com$|^noreply@anthropic\\.com$|^git@(?:github\\.com|gitlab\\.com|bitbucket\\.org)$|@github\\.com$|@[A-Za-z0-9.-]+\\.(?:ts\\.net|local|lan|home\\.arpa)$|@[^@\\s]+\\.(?:jpg|jpeg|png|gif|webp|avif|svg|ico|mjpg|mp4|mov|wav|mp3|pdf|md|txt|json|jsonl|ya?ml|toml|ts|tsx|js|mjs|cjs|py|go|rs|sh|css|html|sql|log|lock)$)";
export const EMAIL_GIT_HEADER_LINE_PATTERN =
  "(?i)^[ \\t]*[+-]?[ \\t]*(?:author|commit|committer|from|co-authored-by|signed-off-by|reviewed-by|acked-by):[ \\t]*";
export const EMAIL_LINE_SPLIT_PATTERN = "(?:\\r?\\n|\\\\r\\\\n|\\\\n)";
export const EXPOSURE_FIXTURE_MARKER_PATTERN =
  "(?i)(?:canary|synthetic|dummy|fake_|mock_|placeholder|test_fixture|test-user:)";
export const KV_SECRET_EXCLUDE_PATTERN =
  "(?i)[=:]\\s*[\"']?(?:\\[?redacted\\]?|[A-Za-z0-9_.-]*(?:redacted|placeholder|example|dummy|fake|changeme|xxxx)[A-Za-z0-9_.-]*|(?:your[_-]|sample)[A-Za-z0-9_.-]*|(?:new|current)[_-]password|one[_-]time[_-]code|var\\(--|(?:local|not)[_-](?:mlx|needed|applicable|set)|no[_-](?:key|auth|secret)|lm[_-]studio|ollama|(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|private[_-]?key|none|null|empty|todo)(?:[\"']|$)|(?:os\\.environ|process\\.env|settings\\.|config\\.|optional\\b|getenv|environ\\.get|env\\.)|(?:~?/|\\.\\.?/))";

const CLI_ARG_VAL =
  '(?:"[^"\\\\]*(?:\\\\.[^"\\\\]*)*"|\'[^\']*\'|[^\\s"\'&;|]+)';
export const CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN =
  "(?s)^.*?(?:^|[\\s\"'(\\[])(?:(?:/[^\\s\"'&;|]*/)?(?:curl|wget|aria2c|http))(?:\\s+|$)";
export const CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN = `(?:^|\\s)(?:(?:-[uHeAXdFoDwbcmT])(?:[\\s=]+${CLI_ARG_VAL}|${CLI_ARG_VAL})|(?i:--(?:user|header|referer|user-agent|noproxy|request|data(?:-(?:raw|binary|urlencode|ascii))?|json|form(?:-string)?|output|dump-header|write-out|cookie(?:-jar)?|max-time|connect-timeout|retry(?:-delay|-max-time)?|upload-file|cacert|cert|key|interface|unix-socket))(?:[\\s=]+${CLI_ARG_VAL}))`;
export const CLI_BASIC_AUTH_BOOL_FLAG_PATTERN =
  "^(?:-[A-Za-z0-9]+|--[A-Za-z0-9-]*)$";
export const CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN =
  "(?i)^(?:https?://)?(?:localhost|127\\.0\\.0\\.1|\\[::1\\])(?::\\d+)?(?:/|\\?|#|$)";
export const CLI_BASIC_AUTH_PROXY_USER_PATTERN =
  "(?:^|[\\s\"'])(?:-[UxKL:]|-[fFsSkiv]+L(?:\\s|[\"']|$)|(?i:--(?:proxy-user|resolve|connect-to|(?:all-|https?-)?proxy|preproxy|socks(?:4a?|5(?:-hostname)?)?|config|location(?:-trusted)?|next))(?:\\s|=|[\"']|$))";

function sqlLit(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

/** SQL-escaped pattern literals for ClickHouse schema templates. */
export function sqlParts(): Record<string, string> {
  const combined = EXPOSURE_KIND_PATTERNS.map(([, p]) => p).join("|");
  const parts: Record<string, string> = {
    exposure_combined_pattern: sqlLit(combined),
    exposure_fixture_marker_pattern: sqlLit(EXPOSURE_FIXTURE_MARKER_PATTERN),
    exposure_exclude_prefixed_key: sqlLit(PREFIXED_KEY_EXCLUDE_PATTERN),
    exposure_exclude_kv_secret: sqlLit(KV_SECRET_EXCLUDE_PATTERN),
    exposure_exclude_email_noreply: sqlLit(EMAIL_NOREPLY_EXCLUDE_PATTERN),
    exposure_exclude_email_git_header: sqlLit(EMAIL_GIT_HEADER_LINE_PATTERN),
    exposure_cli_strip_prefix_pattern: sqlLit(
      CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN,
    ),
    exposure_cli_strip_non_dest_pattern: sqlLit(
      CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN,
    ),
    exposure_cli_bool_flag_pattern: sqlLit(CLI_BASIC_AUTH_BOOL_FLAG_PATTERN),
    exposure_cli_loopback_dest_pattern: sqlLit(
      CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN,
    ),
    exposure_cli_proxy_user_pattern: sqlLit(CLI_BASIC_AUTH_PROXY_USER_PATTERN),
  };
  for (const [kind, pattern] of EXPOSURE_KIND_PATTERNS) {
    parts[`exposure_pattern_${kind}`] = sqlLit(pattern);
  }
  return parts;
}
