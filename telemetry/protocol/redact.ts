/**
 * Shared secret and PII detection + redaction core used by:
 * - `edge/` (zero-dependency laptop edge scrubber & OTLP proxy)
 * - `ingest/` (Central Ingest Service defense-in-depth scrubber)
 * - `dashboard/server/egress-redact.ts` (Dashboard HTTP API egress gate)
 *
 * Parity-tested against `src/agent_introspection/foundation/redact.py`.
 */

export const REDACTED_CONTEXT_FALLBACK = "[REDACTED_CONTEXT]";
export const EXPOSURE_SNIPPET_MAX_CHARS = 96;
export const EXPOSURE_SNIPPET_RADIUS = 24;

export const PREFIXED_KEY_PREFIXES =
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

export const HIGH_CONFIDENCE_SECRET_KINDS: ReadonlySet<string> = new Set([
  "prefixed_key",
  "pem_key",
  "uri_password",
  "auth_header",
  "jwt",
]);

export interface ExposureDetector {
  kind: string;
  patterns: readonly RegExp[];
}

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

export const CREDENTIAL_FLAG_DETECT_RES: readonly RegExp[] = [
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

export const CREDENTIAL_FLAG_ARG_RE = new RegExp(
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

const PADDED_BASE64_RE =
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{20,}={1,2}(?![A-Za-z0-9+/=])/g;
const PLUS_BASE64_RE =
  /(?<![A-Za-z0-9+/])(?=[A-Za-z0-9+/]*\+)(?=[A-Za-z0-9+/]*[A-Za-z])(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{20,}={0,2}(?![A-Za-z0-9+/=])/g;
const LONG_OPAQUE_TOKEN_RE =
  /(?<![A-Za-z0-9_-])(?![0-9a-fA-F]+(?![A-Za-z0-9_-]))(?![0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![A-Za-z0-9_-]))(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])/g;

const HOME_WINDOWS_RE =
  /[A-Za-z]:(?:\\{1,2}Users\\{1,2}(?:[^\\/\r\n;:")]+(?=\\)|[^\\/\s;:")]+(?<![',]))|\/Users\/(?:[^\\/\r\n;:")]+(?=\/)|[^\\/\s;:")]+(?<![',])))/gi;
const HOME_POSIX_RE =
  /(?:\/private)?\/(?:Users|home)\/(?:[^/\r\n;:")]+(?=\/)|[^/\s;:")]+(?<![',]))/g;
const HOME_ROOT_RE = /\/root(?=$|[/\s;:'",)])/g;
const URL_QUERY_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s?#]+)\?[^\s]*/g;
// oxlint-disable-next-line eslint/no-control-regex -- intentionally normalizes ASCII control chars before snippet slicing
const CONTROL_WS_RE = /[\x00-\x1f\x7f\s]+/g;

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

export function detectSecretKinds(
  text: string,
  includeEmails = false,
): string[] {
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

export function redactEmails(text: string): string {
  return text.replace(EMAIL_REDACT_RE, "[REDACTED]");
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

export function redactOpaqueTokens(text: string): string {
  return text
    .replace(PADDED_BASE64_RE, "[REDACTED]")
    .replace(PLUS_BASE64_RE, "[REDACTED]")
    .replace(LONG_OPAQUE_TOKEN_RE, "[REDACTED]");
}

export function redactHomePaths(text: string): string {
  return text
    .replace(HOME_WINDOWS_RE, "~")
    .replace(HOME_POSIX_RE, "~")
    .replace(HOME_ROOT_RE, "~");
}

export function sanitizeTarget(target: string): string {
  const withoutQuery = target.trim().replace(URL_QUERY_RE, "$1");
  const withoutSecrets = redactCoreSecrets(withoutQuery, true);
  return redactHomePaths(withoutSecrets);
}

function findEarliestExposure(
  text: string,
): { start: number; end: number } | null {
  let earliest: { start: number; end: number } | null = null;
  for (const detector of EXPOSURE_DETECTORS) {
    for (const pattern of detector.patterns) {
      const match = pattern.exec(text);
      if (match && match.index !== undefined) {
        const start = match.index;
        const end = start + match[0].length;
        if (earliest === null || start < earliest.start) {
          earliest = { start, end };
        }
      }
    }
  }
  return earliest;
}

const scrubSnippetPart = (s: string): string =>
  redactOpaqueTokens(redactCoreSecrets(s, true));

export function buildExposureSnippet(
  text: string,
  maxChars = EXPOSURE_SNIPPET_MAX_CHARS,
  radius = EXPOSURE_SNIPPET_RADIUS,
): string {
  if (!text) return "";
  const safe = redactHomePaths(text);
  const earliest = findEarliestExposure(safe);
  if (earliest === null) return "";
  const s = earliest.start;
  const pre = scrubSnippetPart(safe.slice(0, s));
  const hit = scrubSnippetPart(safe.slice(s, earliest.end)).length;
  const tail = scrubSnippetPart(safe.slice(s));
  const win =
    pre.slice(Math.max(0, pre.length - radius)) + tail.slice(0, hit + radius);
  const out = win.replace(CONTROL_WS_RE, " ").trim().slice(0, maxChars);
  return !out || detectExposureKinds(out).length > 0
    ? REDACTED_CONTEXT_FALLBACK
    : out;
}
