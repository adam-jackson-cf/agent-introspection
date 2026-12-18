/**
 * Shared secret and PII detection + redaction core used by:
 * - `edge/` (zero-dependency laptop edge scrubber & OTLP proxy)
 * - `ingest/` (Central Ingest Service defense-in-depth scrubber)
 * - `dashboard/server/egress-redact.ts` (Dashboard HTTP API egress gate)
 *
 * Parity-tested against `src/agent_introspection/foundation/redact.py`.
 */

import {
  detectGitleaksExposureKinds,
  findEarliestGitleaksSpan,
  redactGitleaksSecrets,
} from "./gitleaks-adapter";
import {
  EXPOSURE_DETECTORS,
  PREFIXED_KEY_PREFIXES,
  PREFIXED_STRICT_REDACT_PART,
  findEarliestExposure,
  findFirstExposureMatch,
  isLowEntropyPrefixedBody,
  isSshOrRemoteEmailContext,
  shannonEntropy,
  type ExposureDetector,
} from "./redact-match";

export {
  EXPOSURE_DETECTORS,
  PREFIXED_KEY_PREFIXES,
  isLowEntropyPrefixedBody,
  isSshOrRemoteEmailContext,
  shannonEntropy,
  type ExposureDetector,
};

export const REDACTED_CONTEXT_FALLBACK = "[REDACTED_CONTEXT]";
export const EXPOSURE_SNIPPET_MAX_CHARS = 96;
export const EXPOSURE_SNIPPET_RADIUS = 24;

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
  `\\b(?:(?:${PREFIXED_KEY_PREFIXES})[A-Za-z0-9_.-]{4,}|${PREFIXED_STRICT_REDACT_PART})`,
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

export function detectExposureKinds(text: string): string[] {
  if (!text) return [];
  const matched: string[] = [];
  for (const detector of EXPOSURE_DETECTORS) {
    if (findFirstExposureMatch(detector, text) !== null) {
      matched.push(detector.kind);
    }
  }
  for (const kind of detectGitleaksExposureKinds(text)) {
    if (!matched.includes(kind)) matched.push(kind);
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
  out = redactGitleaksSecrets(out);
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

const scrubSnippetPart = (s: string): string =>
  redactOpaqueTokens(redactCoreSecrets(s, true));

export function buildExposureSnippet(
  text: string,
  maxChars = EXPOSURE_SNIPPET_MAX_CHARS,
  radius = EXPOSURE_SNIPPET_RADIUS,
): string {
  if (!text) return "";
  const safe = redactHomePaths(text);
  const coreEarliest = findEarliestExposure(safe);
  const glEarliest = findEarliestGitleaksSpan(safe);
  const earliest =
    coreEarliest === null
      ? glEarliest
      : glEarliest === null || coreEarliest.start <= glEarliest.start
        ? coreEarliest
        : glEarliest;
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
