/**
 * Fail-closed read-time egress sanitization gate for the Dashboard HTTP API.
 *
 * Mirrors `src/agent_introspection/redact.py` and `src/agent_introspection/egress.py`
 * so zero raw secrets can leave any `/api/*` endpoint or error notice.
 */

export const REDACTED_EGRESS = "[REDACTED_EGRESS]";

export class EgressSanitizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EgressSanitizationError";
  }
}

export const SAFE_EXACT_KEYS: ReadonlySet<string> = new Set([
  "session_id",
  "root_session_id",
  "task_id",
  "trace_id",
  "span_id",
  "log_id",
  "turn_id",
  "source_id",
  "arguments_hash",
  "failure_signature_hash",
  "status_hash",
  "ts",
  "start_ts",
  "end_ts",
  "day",
  "date",
  "harness",
  "project_bucket",
  "bucket_class",
  "model",
  "theme_id",
  "command_head",
  "command_sub",
]);

const FREE_TEXT_EMAIL_KEYS: ReadonlySet<string> = new Set([
  "detail",
  "failure_signature",
  "reason",
  "targets",
  "snippet",
  "sample_snippets",
  "message",
  "error",
  "status_message",
  "representative",
  "exemplar",
]);

const PREFIXED_KEY_PREFIXES =
  "sk-|pk_live_|rk_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[a-z]-|" +
  "AKIA|ASIA|AIza|glpat-|npm_|pypi-|hf_|lin_api_|whsec_|pplx-|gsk_|" +
  "tskey-|sntrys_|SG\\.|dop_v1_";

export const SECRET_EXPOSURE_KINDS: ReadonlySet<string> = new Set([
  "prefixed_key",
  "pem_key",
  "uri_password",
  "auth_header",
  "cli_basic_auth",
  "jwt",
  "kv_secret",
]);

const HIGH_CONFIDENCE_SECRET_KINDS: ReadonlySet<string> = new Set([
  "prefixed_key",
  "pem_key",
  "uri_password",
  "auth_header",
  "jwt",
]);

export type ExposureDetector = {
  kind: string;
  patterns: readonly RegExp[];
};

export const EXPOSURE_DETECTORS: readonly ExposureDetector[] = [
  {
    kind: "prefixed_key",
    patterns: [new RegExp(`\\b(?:${PREFIXED_KEY_PREFIXES})[A-Za-z0-9_.-]{8,}`)],
  },
  {
    kind: "pem_key",
    patterns: [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i],
  },
  {
    kind: "uri_password",
    patterns: [
      /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s/@:]+:[^\s/?#@[][^\s/?#@]{3,}@/,
    ],
  },
  {
    kind: "auth_header",
    patterns: [
      /\bauthorization\s*[:=]\s*["']?(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/i,
      /\b(?:bearer|basic)\s+(?:[A-Za-z0-9._~+/=-]{0,4}[0-9+/=][A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{4,}[0-9+/=][A-Za-z0-9._~+/=-]{4,}|[A-Za-z0-9._~+/=-]{8,}[0-9+/=][A-Za-z0-9._~+/=-]*)/i,
      /\b(?:[bB][eE][aA][rR][eE][rR]|[bB][aA][sS][iI][cC])\s+(?:[A-Za-z0-9._~+/=-]+[a-z][A-Z][A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{8,}[a-z][A-Z][A-Za-z0-9._~+/=-]+)/,
    ],
  },
  {
    kind: "cli_basic_auth",
    patterns: [
      /(?:^|(?:[;&|\n]|["'(])\s*)(?:curl|wget|aria2c|http)(?:\s+|\s[^;&|\n]*?[\s"'])(?:-[uU](?:[\s=]+["']?|["']?)|--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR][\s=]+["']?)(?:[^\s:"'&;|]*[A-Za-z][^\s:"'&;|]*:[^\s"'&;|[][^\s"'&;|]{3,}|[^\s:"'&;|]+:[^\s"'&;|[](?:[^\s"'&;|]*[A-Za-z._~+/=-][^\s"'&;|]{2,}|[^\s"'&;|]{2,}[A-Za-z._~+/=-][^\s"'&;|]*))/,
    ],
  },
  {
    kind: "jwt",
    patterns: [
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/,
    ],
  },
  {
    kind: "kv_secret",
    patterns: [
      /(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)["']?\s*[=:]\s*(?:"[^"\s]{8,}"|'[^'\s]{8,}'|[A-Za-z0-9](?:[A-Za-z0-9_~+/=-]{0,3}[0-9+/=][A-Za-z0-9_~+/=-]{4,}|[A-Za-z0-9_~+/=-]{4,}[0-9+/=][A-Za-z0-9_~+/=-]{3,}|[A-Za-z0-9_~+/=-]{7,}[0-9+/=][A-Za-z0-9_~+/=-]*)(?:[\s,;})]|$))/i,
    ],
  },
  {
    kind: "email",
    patterns: [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  },
];

const PREFIXED_KEY_EXCLUDE_RE = /(?:example|dummy|fake|xxxx)/i;
const KV_SECRET_EXCLUDE_RE =
  /[=:]\s*["']?(?:\[?redacted\]?|[A-Za-z0-9_.-]*(?:redacted|placeholder|example|dummy|fake|changeme|xxxx)[A-Za-z0-9_.-]*|(?:your[_-]|sample)[A-Za-z0-9_.-]*|(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|private[_-]?key|none|null|empty|todo)(?:["']|$)|(?:os\.environ|process\.env|settings\.|config\.|optional\b|getenv|environ\.get|env\.)|(?:~?\/|\.\.?\/))/i;
const ciPattern = (word: string): string =>
  word.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const CLI_ARG_VALUE = `(?:"[^"\\\\]*(?:\\\\.[^"\\\\]*)*"|'[^']*'|[^\\s"'&;|]+)`;
const CLI_LONG_NON_DEST_FLAGS = [
  "user",
  "header",
  "referer",
  "user-agent",
  "noproxy",
  "request",
  "data-raw",
  "data-binary",
  "data-urlencode",
  "data-ascii",
  "data",
  "json",
  "form-string",
  "form",
  "output",
  "dump-header",
  "write-out",
  "cookie-jar",
  "cookie",
  "max-time",
  "connect-timeout",
  "retry-delay",
  "retry-max-time",
  "retry",
  "upload-file",
  "cacert",
  "cert",
  "key",
  "interface",
  "unix-socket",
]
  .map(ciPattern)
  .join("|");
const CLI_FAIL_CLOSED_LONG_FLAGS = [
  "proxy-user",
  "resolve",
  "connect-to",
  "all-proxy",
  "https-proxy",
  "http-proxy",
  "proxy",
  "preproxy",
  "socks5-hostname",
  "socks5",
  "socks4a",
  "socks4",
  "socks",
  "config",
  "location-trusted",
  "location",
  "next",
]
  .map(ciPattern)
  .join("|");
const CLI_BASIC_AUTH_STRIP_PREFIX_RE =
  /^.*?(?:^|[\s"'([])(?:(?:\/[^\s"'&;|]*\/)?(?:curl|wget|aria2c|http))(?:\s+|$)/s;
const CLI_BASIC_AUTH_STRIP_NON_DEST_RE = new RegExp(
  `(?:^|\\s)(?:(?:-[uHeAXdFoDwbcmT])(?:[\\s=]+${CLI_ARG_VALUE}|${CLI_ARG_VALUE})|--(?:${CLI_LONG_NON_DEST_FLAGS})(?:[\\s=]+${CLI_ARG_VALUE}))`,
  "g",
);
const CLI_BASIC_AUTH_BOOL_FLAG_RE = /^(?:-[A-Za-z0-9]+|--[A-Za-z0-9-]*)$/;
const CLI_BASIC_AUTH_LOOPBACK_DEST_RE =
  /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|\?|#|$)/i;
const CLI_BASIC_AUTH_PROXY_USER_RE = new RegExp(
  `(?:^|[\\s"'])(?:-[UxKL:]|-[fFsSkiv]+L(?:\\s|["']|$)|--(?:${CLI_FAIL_CLOSED_LONG_FLAGS})(?:\\s|=|["']|$))`,
);
const CMD_SEGMENT_SPLIT_RE = /\s*(?:&&|\|\||[;&|\n])\s*/;

const PEM_REDACT_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi;
const URI_PASSWORD_REDACT_RE =
  /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s/@:]*:)[^\s/?#@]+(@)/g;
const CLI_BASIC_QUOTED_REDACT_RES: readonly { re: RegExp; rep: string }[] = [
  {
    re: /((?:^|[\s&;|,[])(?:"?-[uU](?:[\s=]+|"\s*,\s*)?|"?--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR](?:[\s=]+|"\s*,\s*))"[^\s:"\\]*:)(?:\\.|[^"\\])*"?/g,
    rep: '$1[REDACTED]"',
  },
  {
    re: /((?:^|[\s&;|,[])"(?:-[uU]|--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR]=)[^\s:"\\]*:)(?:\\.|[^"\\])*"?/g,
    rep: '$1[REDACTED]"',
  },
  {
    re: /((?:^|[\s&;|,[])(?:'?-[uU](?:[\s=]+|'\s*,\s*)?|'?--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR](?:[\s=]+|'\s*,\s*))'[^\s:'\\]*:)(?:\\.|[^'\\])*'?/g,
    rep: "$1[REDACTED]'",
  },
  {
    re: /((?:^|[\s&;|,[])'(?:-[uU]|--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR]=)[^\s:'\\]*:)(?:\\.|[^'\\])*'?/g,
    rep: "$1[REDACTED]'",
  },
  {
    re: /((?:^|[\s&;|,[])(?:(?:\\")?-[uU](?:[\s=]+|\\"\s*,\s*)?|(?:\\")?--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR](?:[\s=]+|\\"\s*,\s*))\\"[^\s:"\\]*:)(?:\\\\(?:\\"|\\\\|.)|[^"\\]|\\(?!"))*(?:\\")?/g,
    rep: '$1[REDACTED]\\"',
  },
  {
    re: /((?:^|[\s&;|,[])\\"(?:-[uU]|--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR]=)[^\s:"\\]*:)(?:\\\\(?:\\"|\\\\|.)|[^"\\]|\\(?!"))*(?:\\")?/g,
    rep: '$1[REDACTED]\\"',
  },
];
const CLI_BASIC_REDACT_RE =
  /((?:^|[\s"'&;|])(?:-[uU](?:[\s=]+["']?|["'])|--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR][\s=]+["']?)[^\s:"'&;|]*:)[^\s"'&;|]+/g;
const CRED_KEYWORD =
  "(?:password|passwd|secret|token|credential|api[_-]?key|access[_-]?key|" +
  "private[_-]?key|authorization|oauth|(?<![A-Za-z0-9])(?:pwd|auth)(?![A-Za-z0-9]))";
const CRED_VALUE =
  '(?:\\\\"(?:\\\\\\\\(?:\\\\"|\\\\\\\\|.)|[^"\\\\]|\\\\(?!"))*(?:\\\\"|\\\\?$)|' +
  "\\\\'(?:\\\\\\\\(?:\\\\'|\\\\\\\\|.)|[^'\\\\]|\\\\(?!'))*(?:\\\\'|\\\\?$)|" +
  '(?:"[^"\\\\]*(?:\\\\.[^"\\\\]*)*(?:"|\\\\?$)|' +
  "'[^'\\\\]*(?:\\\\.[^'\\\\]*)*(?:'|\\\\?$)|" +
  "\\\\.[^\\s\"'\\\\]*|" +
  "[^\\s\"'\\\\]+(?<![.,;)\"'}]))+)";
const FLAG_SECRET_REDACT_RE = new RegExp(
  `((?<![A-Za-z0-9_.-])--?[A-Za-z0-9_.-]*${CRED_KEYWORD}[A-Za-z0-9_.-]*(?<![-_]stdin)\\s+)${CRED_VALUE}`,
  "gi",
);
const SHELL_LOGIN_CI =
  "(?:[dD][oO][cC][kK][eE][rR]|[pP][oO][dD][mM][aA][nN])(?:\\s+[^\\s;|&]+)*?\\s+[lL][oO][gG][iI][nN]";
const SHORT_PASS_FLAG_REDACT_RE = new RegExp(
  `((?<![A-Za-z0-9_.-])(?:${SHELL_LOGIN_CI}|[mM][yY][sS][qQ][lL]|[mM][aA][rR][iI][aA][dD][bB]|[rR][eE][dD][iI][sS]-[cC][lL][iI])\\b[^\\n;|&]*?\\s+(?:-p|-a)(?:\\s+|=))${CRED_VALUE}`,
  "g",
);
const ATTACHED_PASS_REDACT_RE = new RegExp(
  `((?<![A-Za-z0-9_.-])(?:${SHELL_LOGIN_CI}|[mM][yY][sS][qQ][lL]|[mM][aA][rR][iI][aA][dD][bB])\\b[^\\n;|&]*?\\s-p)(?=[^\\s=])${CRED_VALUE}`,
  "g",
);
const ARGV_PLAIN_VALUE =
  "(?:\"[^\"\\\\]*(?:\\\\.[^\"\\\\]*)*(?:\"|\\\\?$)|'[^'\\\\]*(?:\\\\.[^'\\\\]*)*(?:'|\\\\?$))";
const ARGV_PLAIN_ELEMENT =
  "b?(?:\"[^\"\\\\]*(?:\\\\.[^\"\\\\]*)*\"|'[^'\\\\]*(?:\\\\.[^'\\\\]*)*')";
const ARGV_ESCAPED_BODY = '(?:\\\\\\\\(?:\\\\"|\\\\\\\\|.)|[^"\\\\]|\\\\(?!"))';
const ARGV_ESCAPED_VALUE = `\\\\"${ARGV_ESCAPED_BODY}*(?:\\\\"|\\\\?$)`;
const ARGV_ESCAPED_ELEMENT = `b?\\\\"${ARGV_ESCAPED_BODY}*\\\\"`;

function buildArgvSecretRes(
  quote: string,
  value: string,
  element: string,
  attached: string,
): RegExp[] {
  const elemOrRedacted = `(?:${element}|\\[REDACTED\\])`;
  const pathPrefix = `b?${quote}(?:[^"'\\s,\\]]*/)?`;
  const argsBeforeFlag = `${quote}(?:\\s*,\\s*${elemOrRedacted})*?\\s*,\\s*`;
  const login =
    `(?:[dD][oO][cC][kK][eE][rR]|[pP][oO][dD][mM][aA][nN])${quote}` +
    `(?:\\s*,\\s*${elemOrRedacted})*?\\s*,\\s*b?${quote}[lL][oO][gG][iI][nN]`;
  return [
    new RegExp(
      `(b?${quote}--?[A-Za-z0-9_.-]*${CRED_KEYWORD}[A-Za-z0-9_.-]*(?<![-_]stdin)${quote}\\s*,\\s*b?)${value}`,
      "gi",
    ),
    new RegExp(
      `(${pathPrefix}(?:${login}|[mM][yY][sS][qQ][lL]|[mM][aA][rR][iI][aA][dD][bB]|[rR][eE][dD][iI][sS]-[cC][lL][iI])${argsBeforeFlag}b?${quote}(?:-p|-a)${quote}\\s*,\\s*b?)${value}`,
      "g",
    ),
    new RegExp(
      `(${pathPrefix}(?:${login}|[mM][yY][sS][qQ][lL]|[mM][aA][rR][iI][aA][dD][bB])${argsBeforeFlag}${attached}`,
      "g",
    ),
  ];
}

const ARGV_SECRET_REDACT_RES: readonly RegExp[] = [
  ...buildArgvSecretRes(
    "[\"']",
    ARGV_PLAIN_VALUE,
    ARGV_PLAIN_ELEMENT,
    "b?([\"'])-p)(?!\\2)(?:\\\\.|(?!\\2)[^\\\\])+",
  ),
  ...buildArgvSecretRes(
    '\\\\"',
    ARGV_ESCAPED_VALUE,
    ARGV_ESCAPED_ELEMENT,
    `b?\\\\"-p)(?!\\\\")${ARGV_ESCAPED_BODY}+`,
  ),
];

const UNREDACTED_PREFIX = "(?!\\\\?[\"']?\\[REDACTED(?:_EGRESS)?\\])";
const CREDENTIAL_FLAG_DETECT_RES: readonly RegExp[] = [
  new RegExp(
    `(?<![A-Za-z0-9_.-])--?[A-Za-z0-9_.-]*${CRED_KEYWORD}[A-Za-z0-9_.-]*(?<![-_]stdin)\\s+${UNREDACTED_PREFIX}${CRED_VALUE}`,
    "i",
  ),
  new RegExp(
    `(?<![A-Za-z0-9_.-])(?:${SHELL_LOGIN_CI}|[mM][yY][sS][qQ][lL]|[mM][aA][rR][iI][aA][dD][bB]|[rR][eE][dD][iI][sS]-[cC][lL][iI])\\b[^\\n;|&]*?\\s+(?:-p|-a)(?:\\s+|=)${UNREDACTED_PREFIX}${CRED_VALUE}`,
  ),
  new RegExp(
    `(?<![A-Za-z0-9_.-])(?:${SHELL_LOGIN_CI}|[mM][yY][sS][qQ][lL]|[mM][aA][rR][iI][aA][dD][bB])\\b[^\\n;|&]*?\\s-p(?!\\[REDACTED)${CRED_VALUE}`,
  ),
  new RegExp(
    `b?(?:["']|\\\\")--?[A-Za-z0-9_.-]*${CRED_KEYWORD}[A-Za-z0-9_.-]*(?<![-_]stdin)(?:["']|\\\\")\\s*,\\s*b?${UNREDACTED_PREFIX}(?:${ARGV_PLAIN_VALUE}|${ARGV_ESCAPED_VALUE})`,
    "i",
  ),
  new RegExp(
    `(?:["']|\\\\")(?:${SHELL_LOGIN_CI}|[mM][yY][sS][qQ][lL]|[mM][aA][rR][iI][aA][dD][bB]|[rR][eE][dD][iI][sS]-[cC][lL][iI])(?:["']|\\\\")[^\\]]*,\\s*(?:["']|\\\\")(?:-p|-a)(?:["']|\\\\")\\s*,\\s*${UNREDACTED_PREFIX}(?:${ARGV_PLAIN_VALUE}|${ARGV_ESCAPED_VALUE})`,
  ),
  new RegExp(
    `(?<![A-Za-z0-9_.-])(?![A-Za-z0-9_.-]*(?:error|exception)(?:\\\\?["'])?\\s*(?:[=:]|\\bis\\b))[A-Za-z0-9_.-]*${CRED_KEYWORD}[A-Za-z0-9_.-]*(?:\\\\?["'])?\\s+is\\s+${UNREDACTED_PREFIX}${CRED_VALUE}`,
    "i",
  ),
];
const CREDENTIAL_FLAG_ARG_RE = new RegExp(
  `^--?[A-Za-z0-9_.-]*${CRED_KEYWORD}[A-Za-z0-9_.-]*(?<![-_]stdin)$`,
  "i",
);

const KV_SECRET_REDACT_RE = new RegExp(
  `((?<![A-Za-z0-9_.-])(?![A-Za-z0-9_.-]*(?:error|exception)(?:\\\\?["'])?\\s*[=:])[A-Za-z0-9_.-]*${CRED_KEYWORD}[A-Za-z0-9_.-]*(?:\\\\?["'])?\\s*(?:[=:]|\\bis\\b)\\s*)(?:(?:Bearer|Basic)\\s+)?${CRED_VALUE}`,
  "gi",
);
const BEARER_REDACT_RE = /(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const SPACED_SECRET_REDACT_RE =
  /(\b(?:api key|access token|private key|secret|password|credential)\s+)(?:[A-Za-z0-9._~+/=-]{16,}|[A-Za-z._~+/=-]*[0-9][A-Za-z0-9._~+/=-]*)/gi;
const PREFIXED_REDACT_RE = new RegExp(
  `\\b(?:${PREFIXED_KEY_PREFIXES})[A-Za-z0-9_.-]{4,}`,
  "g",
);
const JWT_REDACT_RE =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?\b/g;
const EMAIL_REDACT_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const HOME_WINDOWS_RE =
  /[A-Za-z]:(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)[^\\/\s;:,"']+/gi;
const HOME_POSIX_RE =
  /(?:\/private)?\/(?:Users|home)\/[^/\s;:,"']+|\/root(?=$|[/\s;:,"'])/g;

let scrubCounter = 0;

export function egressScrubCount(): number {
  return scrubCounter;
}

export function resetEgressScrubCount(): void {
  scrubCounter = 0;
}

function isLoopbackOnlyCliSegment(segment: string): boolean {
  if (CLI_BASIC_AUTH_PROXY_USER_RE.test(segment)) return false;
  const afterCmd = segment.trim().replace(CLI_BASIC_AUTH_STRIP_PREFIX_RE, " ");
  const rest = afterCmd.replace(CLI_BASIC_AUTH_STRIP_NON_DEST_RE, " ").trim();
  const destTokens = rest
    ? rest
        .split(/\s+/)
        .filter((tok) => tok !== "" && !CLI_BASIC_AUTH_BOOL_FLAG_RE.test(tok))
    : [];
  return (
    destTokens.length > 0 &&
    destTokens.every((tok) =>
      CLI_BASIC_AUTH_LOOPBACK_DEST_RE.test(tok.replace(/^["']+|["']+$/g, "")),
    )
  );
}

function matchesDetector(detector: ExposureDetector, text: string): boolean {
  if (detector.kind === "prefixed_key") {
    return detector.patterns.some((pattern) => {
      const globalRe = new RegExp(pattern.source, `${pattern.flags}g`);
      for (const match of text.matchAll(globalRe)) {
        if (!PREFIXED_KEY_EXCLUDE_RE.test(match[0])) return true;
      }
      return false;
    });
  }
  if (detector.kind === "kv_secret") {
    return detector.patterns.some((pattern) => {
      const globalRe = new RegExp(pattern.source, `${pattern.flags}g`);
      for (const match of text.matchAll(globalRe)) {
        if (!KV_SECRET_EXCLUDE_RE.test(match[0])) return true;
      }
      return false;
    });
  }
  if (detector.kind === "cli_basic_auth") {
    const segments = text.split(CMD_SEGMENT_SPLIT_RE);
    return segments.some(
      (seg) =>
        detector.patterns.some((pattern) => pattern.test(seg)) &&
        !isLoopbackOnlyCliSegment(seg),
    );
  }
  return detector.patterns.some((pattern) => pattern.test(text));
}

export function detectExposureKinds(text: string): string[] {
  if (!text) return [];
  const matched: string[] = [];
  for (const detector of EXPOSURE_DETECTORS) {
    if (matchesDetector(detector, text)) {
      matched.push(detector.kind);
    }
  }
  return matched;
}

function secretKinds(text: string, includeEmails: boolean): string[] {
  const kinds = detectExposureKinds(text);
  const filtered = includeEmails
    ? kinds
    : kinds.filter((kind) => SECRET_EXPOSURE_KINDS.has(kind));
  if (CREDENTIAL_FLAG_DETECT_RES.some((pattern) => pattern.test(text))) {
    if (!filtered.includes("cli_credential_flag")) {
      filtered.push("cli_credential_flag");
    }
  }
  return filtered;
}

export function redactCoreSecrets(text: string, includeEmails = false): string {
  let out = text.replace(PEM_REDACT_RE, "[REDACTED]");
  out = out.replace(URI_PASSWORD_REDACT_RE, "$1[REDACTED]$2");
  for (const rule of CLI_BASIC_QUOTED_REDACT_RES) {
    out = out.replace(rule.re, rule.rep);
  }
  out = out.replace(CLI_BASIC_REDACT_RE, "$1[REDACTED]");
  out = out.replace(KV_SECRET_REDACT_RE, "$1[REDACTED]");
  out = out.replace(FLAG_SECRET_REDACT_RE, "$1[REDACTED]");
  out = out.replace(SHORT_PASS_FLAG_REDACT_RE, "$1[REDACTED]");
  out = out.replace(ATTACHED_PASS_REDACT_RE, "$1[REDACTED]");
  for (const argvRe of ARGV_SECRET_REDACT_RES) {
    out = out.replace(argvRe, "$1[REDACTED]");
  }
  out = out.replace(BEARER_REDACT_RE, "$1[REDACTED]");
  out = out.replace(SPACED_SECRET_REDACT_RE, "$1[REDACTED]");
  out = out.replace(PREFIXED_REDACT_RE, "[REDACTED]");
  out = out.replace(JWT_REDACT_RE, "[REDACTED]");
  if (includeEmails) out = out.replace(EMAIL_REDACT_RE, "[REDACTED]");
  return out;
}

export function redactErrorText(message: string): string {
  let out = redactCoreSecrets(message, true);
  out = out.replace(HOME_WINDOWS_RE, "~").replace(HOME_POSIX_RE, "~");
  if (secretKinds(out, true).length > 0) {
    scrubCounter += 1;
    return REDACTED_EGRESS;
  }
  if (out !== message) scrubCounter += 1;
  return out;
}

function sanitizeLeaf(
  key: string | null,
  text: string,
  includeEmails: boolean,
): { value: string; scrubbed: boolean } {
  if (!text) return { value: text, scrubbed: false };
  if (key !== null && SAFE_EXACT_KEYS.has(key)) {
    const hasHigh = detectExposureKinds(text).some((kind) =>
      HIGH_CONFIDENCE_SECRET_KINDS.has(kind),
    );
    if (!hasHigh) return { value: text, scrubbed: false };
    return { value: redactCoreSecrets(text, includeEmails), scrubbed: true };
  }
  const scrubEmails =
    includeEmails || (key !== null && FREE_TEXT_EMAIL_KEYS.has(key));
  const cleaned = redactCoreSecrets(text, scrubEmails);
  return { value: cleaned, scrubbed: cleaned !== text };
}

function walkSanitize(
  value: unknown,
  key: string | null,
  includeEmails: boolean,
  counter: { count: number },
): unknown {
  if (typeof value === "string") {
    const result = sanitizeLeaf(key, value, includeEmails);
    if (result.scrubbed) counter.count += 1;
    return result.value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => walkSanitize(item, key, includeEmails, counter));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const cleanKey = sanitizeLeaf(null, k, includeEmails);
      if (cleanKey.scrubbed) counter.count += 1;
      out[cleanKey.value] = walkSanitize(v, k, includeEmails, counter);
    }
    return out;
  }
  return value;
}

function aggressiveScrub(
  value: unknown,
  key: string | null,
  includeEmails: boolean,
  counter: { count: number },
): unknown {
  if (typeof value === "string") {
    const direct = secretKinds(value, includeEmails);
    const paired =
      direct.length === 0 && key !== null
        ? secretKinds(`"${key}":"${value}"`, includeEmails)
        : [];
    if (direct.length > 0 || paired.length > 0) {
      counter.count += 1;
      return REDACTED_EGRESS;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item, idx) => {
      const prev = idx > 0 ? value[idx - 1] : null;
      if (
        typeof item === "string" &&
        typeof prev === "string" &&
        (CREDENTIAL_FLAG_ARG_RE.test(prev) || prev === "-p" || prev === "-a")
      ) {
        counter.count += 1;
        return REDACTED_EGRESS;
      }
      return aggressiveScrub(item, key, includeEmails, counter);
    });
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = aggressiveScrub(v, k, includeEmails, counter);
    }
    return out;
  }
  return value;
}

export type SanitizeOptions = {
  includeEmails?: boolean;
  serialize?: (value: unknown) => string;
};

export function sanitizeResponsePayload(
  body: unknown,
  options: SanitizeOptions = {},
): unknown {
  const includeEmails = options.includeEmails ?? false;
  const serialize =
    options.serialize ?? ((val: unknown) => JSON.stringify(val));
  const counter = { count: 0 };
  let sanitized = walkSanitize(body, null, includeEmails, counter);
  const firstJson = serialize(sanitized) ?? "";
  const remaining = secretKinds(firstJson, includeEmails);
  if (remaining.length > 0) {
    sanitized = aggressiveScrub(sanitized, null, includeEmails, counter);
    const secondJson = serialize(sanitized) ?? "";
    const stillRemaining = secretKinds(secondJson, includeEmails);
    if (stillRemaining.length > 0) {
      scrubCounter += Math.max(1, counter.count);
      throw new EgressSanitizationError(
        `Response payload failed fail-closed egress verification (${stillRemaining.join(", ")})`,
      );
    }
  }
  if (counter.count > 0) scrubCounter += counter.count;
  return sanitized;
}
