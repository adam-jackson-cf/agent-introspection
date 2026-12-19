export interface ExposureDetector {
  kind: string;
  patterns: readonly RegExp[];
}

export interface ExposureMatchSpan {
  readonly start: number;
  readonly end: number;
}

export const CANONICAL_EXPOSURE_KINDS: readonly string[] = [
  "prefixed_key",
  "pem_key",
  "uri_password",
  "auth_header",
  "cli_basic_auth",
  "jwt",
  "kv_secret",
  "email",
];

export const TELEMETRY_SUPPLEMENT_DETECTORS: readonly ExposureDetector[] = [
  {
    kind: "uri_password",
    patterns: [
      /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s/@:<>{}$]+:[^\s/?#@[<>{}$][^\s/?#@<>{}]{3,}@/,
    ],
  },
  {
    kind: "auth_header",
    patterns: [
      /\bauthorization\s*[:=]\s*["']?(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/i,
      /\bbearer\s+(?:[A-Za-z0-9._~+/=-]{0,4}[0-9+/=][A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{4,}[0-9+/=][A-Za-z0-9._~+/=-]{4,}|[A-Za-z0-9._~+/=-]{8,}[0-9+/=][A-Za-z0-9._~+/=-]*)/i,
      /\b[bB][eE][aA][rR][eE][rR]\s+(?:[A-Za-z0-9._~+/=-]+[a-z][A-Z][A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{8,}[a-z][A-Z][A-Za-z0-9._~+/=-]+)/,
      /\bBasic\s+(?:[A-Za-z0-9+/]{0,4}[0-9+/=][A-Za-z0-9+/]{11,}={0,2}|[A-Za-z0-9+/]{4,}[0-9+/=][A-Za-z0-9+/]{7,}={0,2}|[A-Za-z0-9+/]{11,}[0-9+/=][A-Za-z0-9+/]*={0,2}|[A-Za-z0-9+/]{1,}[a-z][A-Z][A-Za-z0-9+/]{10,}={0,2}|[A-Za-z0-9+/]{10,}[a-z][A-Z][A-Za-z0-9+/]{1,}={0,2})(?:[\s"';,)}\]]|$)/,
    ],
  },
  {
    kind: "cli_basic_auth",
    patterns: [
      /(?:^|(?:[;&|\n]|["'(])\s*)(?:curl|wget|aria2c|http)(?:\s+|\s[^;&|\n]*?[\s"'])(?:-[uU](?:[\s=]+["']?|["']?)|--(?:[pP][rR][oO][xX][yY]-)?[uU][sS][eE][rR][\s=]+["']?)(?:[^\s:"'&;|]*[A-Za-z][^\s:"'&;|]*:[^\s"'&;|[][^\s"'&;|]{3,}|[^\s:"'&;|]+:[^\s"'&;|[](?:[^\s"'&;|]*[A-Za-z._~+/=-][^\s"'&;|]{2,}|[^\s"'&;|]{2,}[A-Za-z._~+/=-][^\s"'&;|]*))/,
    ],
  },
  {
    kind: "email",
    patterns: [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  },
];

const EMAIL_NOREPLY_EXCLUDE_RE =
  /(?:@(?:[A-Za-z0-9.-]+\.)?users\.noreply\.github\.com$|^noreply@anthropic\.com$|^git@(?:github\.com|gitlab\.com|bitbucket\.org)$|@github\.com$|@[A-Za-z0-9.-]+\.(?:ts\.net|local|lan|home\.arpa)$|@[^@\s]+\.(?:jpg|jpeg|png|gif|webp|avif|svg|ico|mjpg|mp4|mov|wav|mp3|pdf|md|txt|json|jsonl|ya?ml|toml|ts|tsx|js|mjs|cjs|py|go|rs|sh|css|html|sql|log|lock)$)/i;
const EMAIL_GIT_HEADER_LINE_RE =
  /^[ \t]*[+-]?[ \t]*(?:author|commit|committer|from|co-authored-by|signed-off-by|reviewed-by|acked-by):[ \t]*/i;
const EMAIL_SSH_PREFIX_RE = /(?:git\+ssh|ssh):\/\/$/i;
const EMAIL_SSH_DEST_SUFFIX_RE = /^:(?:~?\/|\.\.?\/)/;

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

/** Shannon entropy in bits per character (Gitleaks-style randomness gate). */
export function shannonEntropy(value: string): number {
  if (!value) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  const len = value.length;
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

export function isSshOrRemoteEmailContext(
  text: string,
  start: number,
  end: number,
): boolean {
  return (
    EMAIL_SSH_PREFIX_RE.test(text.slice(0, start)) ||
    EMAIL_SSH_DEST_SUFFIX_RE.test(text.slice(end, end + 4))
  );
}

function isExcludedEmailMatch(
  text: string,
  value: string,
  start: number,
  end: number,
): boolean {
  if (EMAIL_NOREPLY_EXCLUDE_RE.test(value)) return true;
  if (isSshOrRemoteEmailContext(text, start, end)) return true;
  const prefix = text.slice(0, start);
  const lastLit = prefix.lastIndexOf("\\n");
  const lineStart = Math.max(
    prefix.lastIndexOf("\n") + 1,
    lastLit >= 0 ? lastLit + 2 : 0,
  );
  return EMAIL_GIT_HEADER_LINE_RE.test(text.slice(lineStart, start));
}

export function isLoopbackOnlyCliSegment(segment: string): boolean {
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

function findFilteredPatternMatch(
  patterns: readonly RegExp[],
  text: string,
  reject: (value: string, start: number, end: number) => boolean,
): ExposureMatchSpan | null {
  for (const pattern of patterns) {
    const globalRe = new RegExp(pattern.source, `${pattern.flags}g`);
    for (const match of text.matchAll(globalRe)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (!reject(match[0], start, end)) return { start, end };
    }
  }
  return null;
}

function findCliBasicAuthMatch(
  patterns: readonly RegExp[],
  text: string,
): ExposureMatchSpan | null {
  const segRe = /[^;&|\n]+/g;
  for (const segMatch of text.matchAll(segRe)) {
    const seg = segMatch[0].trimStart();
    if (!seg || isLoopbackOnlyCliSegment(seg)) continue;
    for (const pattern of patterns) {
      const hit = pattern.exec(seg);
      if (hit !== null) {
        const offset =
          (segMatch.index ?? 0) + (segMatch[0].length - seg.length);
        const start = offset + hit.index;
        return { start, end: start + hit[0].length };
      }
    }
  }
  return null;
}

export function findFirstSupplementMatch(
  detector: ExposureDetector,
  text: string,
): ExposureMatchSpan | null {
  if (detector.kind === "email") {
    return findFilteredPatternMatch(
      detector.patterns,
      text,
      (val, start, end) => isExcludedEmailMatch(text, val, start, end),
    );
  }
  if (detector.kind === "cli_basic_auth") {
    return findCliBasicAuthMatch(detector.patterns, text);
  }
  for (const pattern of detector.patterns) {
    const match = pattern.exec(text);
    if (match && match.index !== undefined) {
      return { start: match.index, end: match.index + match[0].length };
    }
  }
  return null;
}

export function findEarliestSupplementExposure(
  text: string,
): ExposureMatchSpan | null {
  let earliest: ExposureMatchSpan | null = null;
  for (const detector of TELEMETRY_SUPPLEMENT_DETECTORS) {
    const match = findFirstSupplementMatch(detector, text);
    if (match !== null && (earliest === null || match.start < earliest.start)) {
      earliest = match;
    }
  }
  return earliest;
}
