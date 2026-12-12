"""Shared credential and PII detection and redaction primitives.

Every Python boundary that persists, logs, clusters, or transmits text outside
the machine (JEV prompt classification, JEV actions, error clustering, and
activity hooks) imports from this module so detection rules change in one
place while each boundary keeps its own output policy.
"""

from __future__ import annotations

import re

_PEM_PRIVATE_KEY_RE = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)",
    re.DOTALL | re.IGNORECASE,
)
_URI_USERINFO_RE = re.compile(r"([a-zA-Z][a-zA-Z0-9+.-]*://)([^\s/@:]*)(:)([^\s/?#@]+)(@|$)")
_URI_HOST_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$")
_CRED_KEYWORD_RE = (
    r"(?:password|passwd|secret|token|credential|api[_-]?key|access[_-]?key|"
    r"private[_-]?key|authorization|oauth|(?<![A-Za-z0-9])(?:pwd|auth)(?![A-Za-z0-9]))"
)
_CRED_VALUE_RE = (
    r"(?:\\\"(?:\\\\(?:\\\"|\\\\|.)|[^\"\\]|\\(?!\"))*(?:\\\"|\\?$)|"
    r"\\'(?:\\\\(?:\\'|\\\\|.)|[^'\\]|\\(?!'))*(?:\\'|\\?$)|"
    r"(?:\"[^\"\\]*(?:\\.[^\"\\]*)*(?:\"|\\?$)|"
    r"'[^'\\]*(?:\\.[^'\\]*)*(?:'|\\?$)|"
    r"\\.[^\s\"'\\]*|"
    r"[^\s\"'\\]+(?<![.,;)\"'}]))+)"
)
_KV_SECRET_RE = re.compile(
    r"(?i)((?<![A-Za-z0-9_.-])"
    r"(?![A-Za-z0-9_.-]*(?:error|exception)(?:\\?[\"'])?\s*[=:])"
    r"[A-Za-z0-9_.-]*"
    + _CRED_KEYWORD_RE
    + r"[A-Za-z0-9_.-]*(?:\\?[\"'])?\s*(?:[=:]|\bis\b)\s*)"
    + r"(?:(?:Bearer|Basic)\s+)?"
    + _CRED_VALUE_RE
)
_SPACED_SECRET_RE = re.compile(
    r"(?i)(\b(?:api key|access token|private key|secret|password|credential)\s+)"
    r"(?:[A-Za-z0-9._~+/=-]{16,}|[A-Za-z._~+/=-]*[0-9][A-Za-z0-9._~+/=-]*)"
)
_FLAG_SECRET_RE = re.compile(
    r"(?i)((?<![A-Za-z0-9_.-])--?[A-Za-z0-9_.-]*"
    + _CRED_KEYWORD_RE
    + r"[A-Za-z0-9_.-]*(?<![-_]stdin)\s+)"
    + _CRED_VALUE_RE
)
_SHELL_LOGIN_RE = r"(?:docker|podman)(?:\s+[^\s;|&]+)*?\s+login"
_SHORT_PASS_FLAG_RE = re.compile(
    r"(?i)((?<![A-Za-z0-9_.-])(?:" + _SHELL_LOGIN_RE + r"|mysql|mariadb|redis-cli)"
    r"\b[^\n;|&]*?\s+(?-i:-p|-a)(?:\s+|=))" + _CRED_VALUE_RE
)
_MYSQL_ATTACHED_PASS_RE = re.compile(
    r"(?i)((?<![A-Za-z0-9_.-])(?:"
    + _SHELL_LOGIN_RE
    + r"|mysql|mariadb)\b[^\n;|&]*?\s(?-i:-p))(?=[^\s=])"
    + _CRED_VALUE_RE
)
_ARGV_PLAIN_QUOTE_RE = r"[\"']"
_ARGV_PLAIN_VALUE_RE = (
    r"(?:\"[^\"\\]*(?:\\.[^\"\\]*)*(?:\"|\\?$)|'[^'\\]*(?:\\.[^'\\]*)*(?:'|\\?$))"
)
_ARGV_PLAIN_ELEMENT_RE = r"b?(?:\"[^\"\\]*(?:\\.[^\"\\]*)*\"|'[^'\\]*(?:\\.[^'\\]*)*')"
_ARGV_ESCAPED_QUOTE_RE = r"\\\""
_ARGV_ESCAPED_BODY_RE = r"(?:\\\\(?:\\\"|\\\\|.)|[^\"\\]|\\(?!\"))"
_ARGV_ESCAPED_VALUE_RE = r"\\\"" + _ARGV_ESCAPED_BODY_RE + r"*(?:\\\"|\\?$)"
_ARGV_ESCAPED_ELEMENT_RE = r"b?\\\"" + _ARGV_ESCAPED_BODY_RE + r"*\\\""


def _argv_secret_res(
    quote: str, value: str, element: str, attached: str
) -> tuple[re.Pattern[str], ...]:
    element_or_redacted = r"(?:" + element + r"|\[REDACTED\])"
    path_prefix = r"b?" + quote + r"(?:[^\"'\s,\]]*/)?"
    args_before_flag = quote + r"(?:\s*,\s*" + element_or_redacted + r")*?\s*,\s*"
    login = (
        r"(?:docker|podman)"
        + quote
        + r"(?:\s*,\s*"
        + element_or_redacted
        + r")*?\s*,\s*b?"
        + quote
        + r"login"
    )
    flag = re.compile(
        r"(?i)(b?"
        + quote
        + r"--?[A-Za-z0-9_.-]*"
        + _CRED_KEYWORD_RE
        + r"[A-Za-z0-9_.-]*(?<![-_]stdin)"
        + quote
        + r"\s*,\s*b?)"
        + value
    )
    short_pass = re.compile(
        r"(?i)("
        + path_prefix
        + r"(?:"
        + login
        + r"|mysql|mariadb|redis-cli)"
        + args_before_flag
        + r"b?"
        + quote
        + r"(?-i:-p|-a)"
        + quote
        + r"\s*,\s*b?)"
        + value
    )
    attached_pass = re.compile(
        r"(?i)(" + path_prefix + r"(?:" + login + r"|mysql|mariadb)" + args_before_flag + attached
    )
    return flag, short_pass, attached_pass


_ARGV_SECRET_RES: tuple[re.Pattern[str], ...] = (
    *_argv_secret_res(
        _ARGV_PLAIN_QUOTE_RE,
        _ARGV_PLAIN_VALUE_RE,
        _ARGV_PLAIN_ELEMENT_RE,
        r"b?([\"'])(?-i:-p))(?!\2)(?:\\.|(?!\2)[^\\])+",
    ),
    *_argv_secret_res(
        _ARGV_ESCAPED_QUOTE_RE,
        _ARGV_ESCAPED_VALUE_RE,
        _ARGV_ESCAPED_ELEMENT_RE,
        r"b?\\\"(?-i:-p))(?!\\\")" + _ARGV_ESCAPED_BODY_RE + r"+",
    ),
)
_BASIC_FLAG_SEP_RE = (
    r"(?<![A-Za-z0-9_.-])(?:-[uU](?:\s+|=|(?:\\?\"|')\s*,\s*b?)?|"
    r"(?i:--(?:proxy-)?user)(?:\s+|=|(?:\\?\"|')\s*,\s*b?))"
)
_SHLEX_SEG_RE = r"(?:\"[^\"\\]*(?:\\.[^\"\\]*)*(?:\"|$)|'[^'\\]*(?:\\.[^'\\]*)*(?:'|$))"
_BASIC_USER_WRAPPED_RE = re.compile(
    r"((?<![A-Za-z0-9_.-])b?\"(?:-[uU]|(?i:--(?:proxy-)?user)=)[^\s:\"\\]*:)"
    r"[^\"\\]*(?:\\.[^\"\\]*)*(?:\""
    + _SHLEX_SEG_RE
    + r"*\"[^\"\\]*(?:\\.[^\"\\]*)*(?=\"|$)|\""
    + _SHLEX_SEG_RE
    + r"+|(?=\"|$))|"
    r"((?<![A-Za-z0-9_.-])b?'(?:-[uU]|(?i:--(?:proxy-)?user)=)[^\s:'\\]*:)"
    r"[^'\\]*(?:\\.[^'\\]*)*(?:'"
    + _SHLEX_SEG_RE
    + r"*'[^'\\]*(?:\\.[^'\\]*)*(?='|$)|'"
    + _SHLEX_SEG_RE
    + r"+|(?='|$))|"
    r"((?<![A-Za-z0-9_.-])\\\"(?:-[uU]|(?i:--(?:proxy-)?user)=)[^\s:\"\\]*:)"
    r"(?:\\\\(?:\\\"|\\\\|.)|[^\"\\]|\\(?!\"))*(?=\\\"|$)"
)
_BASIC_USER_QUOTED_RE = re.compile(
    r"(" + _BASIC_FLAG_SEP_RE + r"\"[^\s:\"\\]*:)"
    r"[^\"\\]*(?:\\.[^\"\\]*)*(?:\""
    + _SHLEX_SEG_RE
    + r"*\"[^\"\\]*(?:\\.[^\"\\]*)*(?=\"|$)|\""
    + _SHLEX_SEG_RE
    + r"+|(?=\"|$))|"
    r"(" + _BASIC_FLAG_SEP_RE + r"'[^\s:'\\]*:)"
    r"[^'\\]*(?:\\.[^'\\]*)*(?:'"
    + _SHLEX_SEG_RE
    + r"*'[^'\\]*(?:\\.[^'\\]*)*(?='|$)|'"
    + _SHLEX_SEG_RE
    + r"+|(?='|$))|"
    r"(" + _BASIC_FLAG_SEP_RE + r"\\\"[^\s:\"\\]*:)"
    r"(?:\\\\(?:\\\"|\\\\|.)|[^\"\\]|\\(?!\"))*(?=\\\"|$)"
)
_BASIC_USER_UNQUOTED_RE = re.compile(
    r"((?<![A-Za-z0-9_.'\"\\-])(?:-[uU](?:\s+|=)?|(?i:--(?:proxy-)?user)(?:\s+|=))[^\s:\"'`]*:)"
    r"(?!\[REDACTED\])" + _CRED_VALUE_RE
)
_BEARER_RE = re.compile(r"(?i)(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{8,}")
_PREFIXED_KEY_FLEX_PREFIXES = (
    r"sk-|pk_live_|github_pat_|xox[a-z]-|"
    r"AIza|glpat-|pypi-|lin_api_|whsec_|pplx-|gsk_|"
    r"tskey-|sntrys_|SG\.|dop_v1_"
)
# Strict-alphanumeric token families that never contain `_`, `-`, or `.` in their
# body; matching them separately prevents snake_case identifiers like
# `npm_config_cache`, `npm_global_manifest_sha256`, `hf_cache_dir`, `rk_session_id`,
# or `ASIAN_MARKETS` from tripping prefixed-key detection/redaction.
_PREFIXED_KEY_STRICT_REDACT = (
    r"(?:npm|hf|ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}\b"
    r"|(?:AKIA|ASIA)[0-9A-Z]{16,}\b"
    r"|rk_(?:live|test)_[A-Za-z0-9]{12,}\b"
)
_PREFIXED_KEY_STRICT_EXPOSURE = (
    r"(?:npm|hf|ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b"
    r"|(?:AKIA|ASIA)[0-9A-Z]{16,}\b"
    r"|rk_(?:live|test)_[A-Za-z0-9]{12,}\b"
)
_PREFIXED_KEY_REDACT_PATTERN = (
    rf"\b(?:(?:{_PREFIXED_KEY_FLEX_PREFIXES})[A-Za-z0-9_.-]{{4,}}|{_PREFIXED_KEY_STRICT_REDACT})"
)
_PREFIXED_KEY_EXPOSURE_PATTERN = (
    rf"\b(?:(?:{_PREFIXED_KEY_FLEX_PREFIXES})[A-Za-z0-9_.-]{{8,}}|{_PREFIXED_KEY_STRICT_EXPOSURE})"
)
_PREFIXED_SECRET_RE = re.compile(_PREFIXED_KEY_REDACT_PATTERN)
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?\b")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PADDED_BASE64_RE = re.compile(r"(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{20,}={1,2}(?![A-Za-z0-9+/=])")
_PLUS_BASE64_RE = re.compile(
    r"(?<![A-Za-z0-9+/])(?=[A-Za-z0-9+/]*\+)(?=[A-Za-z0-9+/]*[A-Za-z])"
    r"(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{20,}={0,2}(?![A-Za-z0-9+/=])"
)
_LONG_MIXED_TOKEN_RE = re.compile(
    r"\b(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}\b"
)
_LONG_OPAQUE_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9_-])"
    r"(?![0-9a-fA-F]+(?![A-Za-z0-9_-]))"
    r"(?![0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![A-Za-z0-9_-]))"
    r"(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])"
)
_HOME_POSIX_RE = re.compile(
    r"(?<![A-Za-z0-9._-])(?:/private)?/(?:Users|home)/"
    r"(?:[^/\r\n;:\")]+(?=/)|[^/\s;:\")]+(?<![',]))"
)
_HOME_ROOT_RE = re.compile(r"(?<![A-Za-z0-9._-])/root(?=$|[/\s;:'\",)])")
_HOME_WINDOWS_RE = re.compile(
    r"(?i)[A-Za-z]:(?:\\{1,2}Users\\{1,2}(?:[^\\/\r\n;:\")]+(?=\\)|[^\\/\s;:\")]+(?<![',]))|"
    r"/Users/(?:[^\\/\r\n;:\")]+(?=/)|[^\\/\s;:\")]+(?<![',])))"
)

# ClickHouse-RE2-compatible core secret redactions (excludes generic opaque-token
# `⟦...⟧` scrubbing so structured IDs and model slugs in surviving attrs stay intact).
SQL_CORE_SECRET_REDACTIONS: tuple[tuple[str, str], ...] = (
    (r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*", "[REDACTED]"),
    (r"([a-zA-Z][a-zA-Z0-9+.-]*://[^\s/@:]*:)[^\s/?#@]+(@)", r"\1[REDACTED]\2"),
    (
        r"""((?:^|[\s&;|,\[])(?:"?-[uU](?:[\s=]+|"\s*,\s*)?|"?(?i:--(?:proxy-)?user)(?:[\s=]+|"\s*,\s*))"[^\s:"\\]*:)(?:\\.|[^"\\])*"?""",
        r'\1[REDACTED]"',
    ),
    (
        r"""((?:^|[\s&;|,\[])"(?:-[uU]|(?i:--(?:proxy-)?user)=)[^\s:"\\]*:)(?:\\.|[^"\\])*"?""",
        r'\1[REDACTED]"',
    ),
    (
        r"""((?:^|[\s&;|,\[])(?:'?-[uU](?:[\s=]+|'\s*,\s*)?|'?(?i:--(?:proxy-)?user)(?:[\s=]+|'\s*,\s*))'[^\s:'\\]*:)(?:\\.|[^'\\])*'?""",
        r"\1[REDACTED]'",
    ),
    (
        r"""((?:^|[\s&;|,\[])'(?:-[uU]|(?i:--(?:proxy-)?user)=)[^\s:'\\]*:)(?:\\.|[^'\\])*'?""",
        r"\1[REDACTED]'",
    ),
    (
        r"""((?:^|[\s"'&;|])(?:-[uU](?:[\s=]+["']?|["'])|(?i:--(?:proxy-)?user)[\s=]+["']?)[^\s:"'&;|]*:)[^\s"'&;|]+""",
        r"\1[REDACTED]",
    ),
    (
        r"""(?i)((?:token|password|passwd|secret|credential|auth|private[_-]?key|api[_-]?key|authorization)\w*["']?\s*[=:]\s*)"""
        r"""(?:(?:Bearer|Basic)\s+)?(?:"[^"]*"|'[^']*'|[^\s,;"']+)""",
        r"\1[REDACTED]",
    ),
    (r"(?i)(\b(?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{8,}", r"\1[REDACTED]"),
    (
        r"(?i)(\b(?:api key|access token|private key|secret|password|credential)\s+)"
        r"(?:[A-Za-z0-9._~+/=-]{16,}|[A-Za-z._~+/=-]*[0-9][A-Za-z0-9._~+/=-]*)",
        r"\1[REDACTED]",
    ),
    (
        _PREFIXED_KEY_REDACT_PATTERN,
        "[REDACTED]",
    ),
    (r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,})?\b", "[REDACTED]"),
    (r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", "[REDACTED]"),
)
SQL_OPAQUE_TOKEN_REDACTIONS: tuple[tuple[str, str], ...] = (
    (r"\b([A-Za-z0-9_-]{20,})\b", r"⟦\1⟧"),
    (r"⟦([A-Za-z_-]*)⟧", r"\1"),
    (r"⟦([0-9_-]*)⟧", r"\1"),
    (r"⟦[^⟧]*⟧", "[REDACTED]"),
)
# ClickHouse-RE2-compatible diagnostic redactions shared between hooks.py and
# facts/sql/{select_logs,select_spans}.sql (verified by tests/facts/test_facts_projections.py).
SQL_DIAGNOSTIC_REDACTIONS: tuple[tuple[str, str], ...] = (
    *SQL_CORE_SECRET_REDACTIONS,
    *SQL_OPAQUE_TOKEN_REDACTIONS,
)
SQL_HOME_WINDOWS_PATTERN = r"""(?i)[A-Za-z]:(?:\\\\|\\|/)Users(?:\\\\|\\|/)[^\\/\s;:,"']+"""
SQL_HOME_POSIX_PATTERN = r"(?:/private)?/(?:Users|home)/[^/ ]+|/root($|[/ ])"

# High-confidence metadata-only exposure detectors shared between hooks.py and
# select_logs.sql for AE-20 / TH-13 (Session Safety). Deliberately excludes
# routine home paths and generic opaque tokens to keep signal precision high.
# Every pattern MUST remain ClickHouse-RE2 compatible (no lookarounds) and
# MUST NOT match already-redacted `[REDACTED]` placeholders.
_CLI_BASIC_AUTH_CRED_BODY = (
    r"""(?:-[uU](?:[\s=]+["']?|["']?)|(?i:--(?:proxy-)?user)[\s=]+["']?)"""
    r"""(?:[^\s:"'&;|]*[A-Za-z][^\s:"'&;|]*:[^\s"'&;|\[][^\s"'&;|]{3,}"""
    r"""|[^\s:"'&;|]+:[^\s"'&;|\[](?:[^\s"'&;|]*[A-Za-z._~+/=-][^\s"'&;|]{2,}"""
    r"""|[^\s"'&;|]{2,}[A-Za-z._~+/=-][^\s"'&;|]*))"""
)
CLI_BASIC_AUTH_CRED_PATTERN = r"""(?:^|[\s"'])""" + _CLI_BASIC_AUTH_CRED_BODY

EXPOSURE_KIND_PATTERNS: tuple[tuple[str, str], ...] = (
    (
        "prefixed_key",
        _PREFIXED_KEY_EXPOSURE_PATTERN,
    ),
    ("pem_key", r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"),
    (
        "uri_password",
        r"[a-zA-Z][a-zA-Z0-9+.-]*://[^\s/@:<>{}$]+:[^\s/?#@\[<>{}$][^\s/?#@<>{}]{3,}@",
    ),
    (
        "auth_header",
        r"(?i:\bauthorization\s*[:=]\s*[\"']?(?:bearer|basic)\s+)[A-Za-z0-9._~+/=-]{12,}"
        r"|(?i:\bbearer\s+)(?:"
        r"[A-Za-z0-9._~+/=-]{0,4}[0-9+/=][A-Za-z0-9._~+/=-]{8,}"
        r"|[A-Za-z0-9._~+/=-]{4,}[0-9+/=][A-Za-z0-9._~+/=-]{4,}"
        r"|[A-Za-z0-9._~+/=-]{8,}[0-9+/=][A-Za-z0-9._~+/=-]*"
        r"|[A-Za-z0-9._~+/=-]{1,}[a-z][A-Z][A-Za-z0-9._~+/=-]{8,}"
        r"|[A-Za-z0-9._~+/=-]{8,}[a-z][A-Z][A-Za-z0-9._~+/=-]{1,}"
        r")"
        r"|(?:\bBasic\s+)(?:"
        r"[A-Za-z0-9+/]{0,4}[0-9+/=][A-Za-z0-9+/]{11,}={0,2}"
        r"|[A-Za-z0-9+/]{4,}[0-9+/=][A-Za-z0-9+/]{7,}={0,2}"
        r"|[A-Za-z0-9+/]{11,}[0-9+/=][A-Za-z0-9+/]*={0,2}"
        r"|[A-Za-z0-9+/]{1,}[a-z][A-Z][A-Za-z0-9+/]{10,}={0,2}"
        r"|[A-Za-z0-9+/]{10,}[a-z][A-Z][A-Za-z0-9+/]{1,}={0,2}"
        r")(?:[\s\"';,)}\]]|$)",
    ),
    (
        "cli_basic_auth",
        r"""(?:^|(?:[;&|\n]|["'(])\s*)(?:curl|wget|aria2c|http)(?:\s+|\s[^;&|\n]*?[\s"'])"""
        + _CLI_BASIC_AUTH_CRED_BODY,
    ),
    ("jwt", r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b"),
    (
        "kv_secret",
        r"""(?i:(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)["']?\s*[=:]\s*)"""
        r"""(?:"[^"\s]{8,}"|'[^'\s]{8,}'"""
        r"""|[A-Za-z0-9](?:[A-Za-z0-9_~+/=-]{0,3}[0-9+/=][A-Za-z0-9_~+/=-]{4,}"""
        r"""|[A-Za-z0-9_~+/=-]{4,}[0-9+/=][A-Za-z0-9_~+/=-]{3,}"""
        r"""|[A-Za-z0-9_~+/=-]{7,}[0-9+/=][A-Za-z0-9_~+/=-]*)(?:[\s,;}\)]|$))""",
    ),
    ("email", r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
)
PREFIXED_KEY_EXCLUDE_PATTERN = r"(?i)(?:example|dummy|fake|xxxx)"
EMAIL_NOREPLY_EXCLUDE_PATTERN = r"(?i)@(?:[A-Za-z0-9.-]+\.)?users\.noreply\.github\.com$"
EMAIL_GIT_HEADER_LINE_PATTERN = (
    r"(?i)^[ \t]*[+-]?[ \t]*(?:author|commit|committer|from|"
    r"co-authored-by|signed-off-by|reviewed-by|acked-by):[ \t]*"
)
EMAIL_LINE_SPLIT_PATTERN = r"(?:\r?\n|\\r\\n|\\n)"
EXPOSURE_FIXTURE_MARKER_PATTERN = (
    r"(?i)(?:canary|synthetic|dummy|fake_|mock_|placeholder|test_fixture)"
)
KV_SECRET_EXCLUDE_PATTERN = (
    r"""(?i)[=:]\s*["']?(?:"""
    r"""\[?redacted\]?"""
    r"""|[A-Za-z0-9_.-]*(?:redacted|placeholder|example|dummy|fake|changeme|xxxx)[A-Za-z0-9_.-]*"""
    r"""|(?:your[_-]|sample)[A-Za-z0-9_.-]*"""
    r"""|(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|private[_-]?key|none|null|empty|todo)(?:["']|$)"""
    r"""|(?:os\.environ|process\.env|settings\.|config\.|optional\b|getenv|environ\.get|env\.)"""
    r"""|(?:~?/|\.\.?/)"""
    r""")"""
)
_CLI_ARG_VALUE = r"""(?:"[^"\\]*(?:\\.[^"\\]*)*"|'[^']*'|[^\s"'&;|]+)"""
CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN = (
    r"""(?s)^.*?(?:^|[\s"'(\[])(?:(?:/[^\s"'&;|]*/)?(?:curl|wget|aria2c|http))(?:\s+|$)"""
)
CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN = (
    r"""(?:^|\s)(?:"""
    r"""(?:-[uHeAXdFoDwbcmT])(?:[\s=]+""" + _CLI_ARG_VALUE + r"""|""" + _CLI_ARG_VALUE + r""")"""
    r"""|(?i:--(?:user|header|referer|user-agent|noproxy|request|"""
    r"""data(?:-(?:raw|binary|urlencode|ascii))?|json|form(?:-string)?|output|dump-header|"""
    r"""write-out|cookie(?:-jar)?|max-time|connect-timeout|retry(?:-delay|-max-time)?|"""
    r"""upload-file|cacert|cert|key|interface|unix-socket))"""
    r"""(?:[\s=]+""" + _CLI_ARG_VALUE + r""")"""
    r""")"""
)
CLI_BASIC_AUTH_BOOL_FLAG_PATTERN = r"""^(?:-[A-Za-z0-9]+|--[A-Za-z0-9-]*)$"""
CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN = (
    r"""(?i)^(?:https?://)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:/|\?|#|$)"""
)
CLI_BASIC_AUTH_PROXY_USER_PATTERN = (
    r"""(?:^|[\s"'])(?:-[UxKL:]|-[fFsSkiv]+L(?:\s|["']|$)|(?i:--(?:proxy-user|resolve|connect-to|"""
    r"""(?:all-|https?-)?proxy|preproxy|socks(?:4a?|5(?:-hostname)?)?|"""
    r"""config|location(?:-trusted)?|next))(?:\s|=|["']|$))"""
)
_PREFIXED_KEY_EXCLUDE_RE = re.compile(PREFIXED_KEY_EXCLUDE_PATTERN)
_EMAIL_NOREPLY_EXCLUDE_RE = re.compile(EMAIL_NOREPLY_EXCLUDE_PATTERN)
_EMAIL_GIT_HEADER_LINE_RE = re.compile(EMAIL_GIT_HEADER_LINE_PATTERN)
_KV_SECRET_EXCLUDE_RE = re.compile(KV_SECRET_EXCLUDE_PATTERN)
_CLI_BASIC_AUTH_STRIP_PREFIX_RE = re.compile(CLI_BASIC_AUTH_STRIP_PREFIX_PATTERN)
_CLI_BASIC_AUTH_STRIP_NON_DEST_RE = re.compile(CLI_BASIC_AUTH_STRIP_NON_DEST_PATTERN)
_CLI_BASIC_AUTH_BOOL_FLAG_RE = re.compile(CLI_BASIC_AUTH_BOOL_FLAG_PATTERN)
_CLI_BASIC_AUTH_LOOPBACK_DEST_RE = re.compile(CLI_BASIC_AUTH_LOOPBACK_DEST_PATTERN)
_CLI_BASIC_AUTH_PROXY_USER_RE = re.compile(CLI_BASIC_AUTH_PROXY_USER_PATTERN)
_CMD_SEGMENT_RE = re.compile(r"[^;&|\n]+")
_EXPOSURE_KIND_RES: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (kind, re.compile(pattern)) for kind, pattern in EXPOSURE_KIND_PATTERNS
)
_SQL_DIAGNOSTIC_RES: tuple[tuple[re.Pattern[str], str], ...] = tuple(
    (re.compile(pattern), repl) for pattern, repl in SQL_DIAGNOSTIC_REDACTIONS
)
SECRET_EXPOSURE_KINDS: frozenset[str] = frozenset({
    "prefixed_key",
    "pem_key",
    "uri_password",
    "auth_header",
    "cli_basic_auth",
    "jwt",
    "kv_secret",
})
HIGH_CONFIDENCE_SECRET_KINDS: frozenset[str] = frozenset({
    "prefixed_key",
    "pem_key",
    "uri_password",
    "auth_header",
    "jwt",
})
_URL_QUERY_RE = re.compile(r"([a-zA-Z][a-zA-Z0-9+.-]*://[^\s?#]+)\?[^\s]*")
_CONTROL_WS_RE = re.compile(r"[\x00-\x1f\x7f\s]+")
EXPOSURE_SNIPPET_MAX_CHARS = 96
EXPOSURE_SNIPPET_RADIUS = 24
REDACTED_CONTEXT_FALLBACK = "[REDACTED_CONTEXT]"


def _redact_uri_userinfo(match: re.Match[str]) -> str:
    scheme_prefix, left, colon, tail, suffix = match.groups()
    if suffix == "@":
        return f"{scheme_prefix}{left}{colon}[REDACTED]@"
    if tail == "[REDACTED]":
        return match.group(0)
    port_candidate = tail.rstrip("'\",;)]}")
    if (
        left
        and port_candidate.isdigit()
        and 1 <= int(port_candidate) <= 65535
        and ("." in left or left.lower() == "localhost")
        and _URI_HOST_RE.fullmatch(left) is not None
    ):
        return match.group(0)
    return f"{scheme_prefix}{left}{colon}[REDACTED]"


def _redact_basic_user_quoted(match: re.Match[str]) -> str:
    prefix = match.group(1) or match.group(2) or match.group(3) or ""
    return f"{prefix}[REDACTED]"


def _is_uri_secret_match(match: re.Match[str]) -> bool:
    return _redact_uri_userinfo(match) != match.group(0)


def redact_emails(text: str) -> str:
    """Replace email addresses with [REDACTED]."""
    return _EMAIL_RE.sub("[REDACTED]", text)


def redact_core_secrets(text: str, *, include_emails: bool = True) -> str:
    """Redact credentials, private keys, URI/CLI passwords, auth headers, and JWTs."""
    redacted = _PEM_PRIVATE_KEY_RE.sub("[REDACTED]", text)
    redacted = _URI_USERINFO_RE.sub(_redact_uri_userinfo, redacted)
    redacted = _KV_SECRET_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _SPACED_SECRET_RE.sub(r"\1[REDACTED]", redacted)
    for pattern in _ARGV_SECRET_RES:
        redacted = pattern.sub(r"\1[REDACTED]", redacted)
    redacted = _MYSQL_ATTACHED_PASS_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _SHORT_PASS_FLAG_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _BASIC_USER_WRAPPED_RE.sub(_redact_basic_user_quoted, redacted)
    redacted = _BASIC_USER_QUOTED_RE.sub(_redact_basic_user_quoted, redacted)
    redacted = _BASIC_USER_UNQUOTED_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _FLAG_SECRET_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _BEARER_RE.sub(r"\1[REDACTED]", redacted)
    redacted = _PREFIXED_SECRET_RE.sub("[REDACTED]", redacted)
    redacted = _JWT_RE.sub("[REDACTED]", redacted)
    return redact_emails(redacted) if include_emails else redacted


def redact_opaque_tokens(text: str) -> str:
    """Redact padded/plus base64 and long mixed opaque tokens while preserving hex SHAs & UUIDs."""
    redacted = _PADDED_BASE64_RE.sub("[REDACTED]", text)
    redacted = _PLUS_BASE64_RE.sub("[REDACTED]", redacted)
    return _LONG_OPAQUE_TOKEN_RE.sub("[REDACTED]", redacted)


def redact_long_tokens(text: str) -> str:
    """Broad diagnostic token scrubber used by error_clustering."""
    redacted = _PADDED_BASE64_RE.sub("[REDACTED]", text)
    redacted = _PLUS_BASE64_RE.sub("[REDACTED]", redacted)
    return _LONG_MIXED_TOKEN_RE.sub("[REDACTED]", redacted)


def redact_home_paths(text: str) -> str:
    """Replace Windows, POSIX, macOS /private, and /root home paths with ~."""
    redacted = _HOME_WINDOWS_RE.sub("~", text)
    redacted = _HOME_POSIX_RE.sub("~", redacted)
    return _HOME_ROOT_RE.sub("~", redacted)


def redact_egress(text: str) -> str:
    """External egress redaction policy for outbound JEV prompts and actions.

    Strips all core credentials, emails, long opaque tokens (preserving UUIDs
    and hex commit SHAs), and POSIX/Windows home paths while preserving
    newlines and readable prose structure.
    """
    redacted = redact_core_secrets(text, include_emails=True)
    redacted = redact_opaque_tokens(redacted)
    return redact_home_paths(redacted)


def _has_cli_secret(text: str) -> bool:
    patterns = (
        *_ARGV_SECRET_RES,
        _MYSQL_ATTACHED_PASS_RE,
        _SHORT_PASS_FLAG_RE,
        _BASIC_USER_WRAPPED_RE,
        _BASIC_USER_QUOTED_RE,
        _BASIC_USER_UNQUOTED_RE,
        _FLAG_SECRET_RE,
    )
    return any(pattern.search(text) is not None for pattern in patterns)


def _has_home_path(text: str) -> bool:
    return (
        _HOME_WINDOWS_RE.search(text) is not None
        or _HOME_POSIX_RE.search(text) is not None
        or _HOME_ROOT_RE.search(text) is not None
    )


def detect_secret_kinds(text: str) -> tuple[str, ...]:
    """Return metadata-only category tags for sensitive patterns found in text."""
    checks: tuple[tuple[str, bool], ...] = (
        ("pem_private_key", _PEM_PRIVATE_KEY_RE.search(text) is not None),
        ("uri_password", any(_is_uri_secret_match(m) for m in _URI_USERINFO_RE.finditer(text))),
        (
            "kv_secret",
            _KV_SECRET_RE.search(text) is not None or _SPACED_SECRET_RE.search(text) is not None,
        ),
        ("cli_secret", _has_cli_secret(text)),
        ("auth_header", _BEARER_RE.search(text) is not None),
        ("prefixed_secret", _PREFIXED_SECRET_RE.search(text) is not None),
        ("jwt", _JWT_RE.search(text) is not None),
        (
            "opaque_token",
            _PADDED_BASE64_RE.search(text) is not None
            or _PLUS_BASE64_RE.search(text) is not None
            or _LONG_OPAQUE_TOKEN_RE.search(text) is not None,
        ),
        ("email", _EMAIL_RE.search(text) is not None),
        ("home_path", _has_home_path(text)),
    )
    return tuple(kind for kind, matched in checks if matched)


def _is_loopback_only_cli_segment(segment: str) -> bool:
    if _CLI_BASIC_AUTH_PROXY_USER_RE.search(segment) is not None:
        return False
    after_cmd = _CLI_BASIC_AUTH_STRIP_PREFIX_RE.sub(" ", segment.strip(), count=1)
    rest = _CLI_BASIC_AUTH_STRIP_NON_DEST_RE.sub(" ", after_cmd)
    dest_tokens = [
        tok
        for tok in rest.strip().split()
        if tok and _CLI_BASIC_AUTH_BOOL_FLAG_RE.match(tok) is None
    ]
    return bool(dest_tokens) and all(
        _CLI_BASIC_AUTH_LOOPBACK_DEST_RE.match(tok.strip("\"'")) is not None for tok in dest_tokens
    )


_EXPOSURE_EXCLUDE_RES: dict[str, re.Pattern[str]] = {
    "prefixed_key": _PREFIXED_KEY_EXCLUDE_RE,
    "kv_secret": _KV_SECRET_EXCLUDE_RE,
}


def _email_line_start(text: str, pos: int) -> int:
    last_lf = text.rfind("\n", 0, pos)
    last_lit = text.rfind("\\n", 0, pos)
    start = last_lf + 1
    if last_lit >= 0:
        start = max(start, last_lit + 2)
    return start


def _is_excluded_email_match(text: str, match: re.Match[str]) -> bool:
    if _EMAIL_NOREPLY_EXCLUDE_RE.search(match.group(0)) is not None:
        return True
    line_start = _email_line_start(text, match.start())
    return _EMAIL_GIT_HEADER_LINE_RE.match(text[line_start : match.start()]) is not None


def _first_valid_exposure_match(
    kind: str, pattern: re.Pattern[str], text: str
) -> re.Match[str] | None:
    exclude_re = _EXPOSURE_EXCLUDE_RES.get(kind)
    if exclude_re is not None:
        return next(
            (m for m in pattern.finditer(text) if exclude_re.search(m.group(0)) is None),
            None,
        )
    if kind == "email":
        return next(
            (m for m in pattern.finditer(text) if not _is_excluded_email_match(text, m)),
            None,
        )
    if kind == "cli_basic_auth":
        for seg_match in _CMD_SEGMENT_RE.finditer(text):
            stripped = seg_match.group(0).lstrip()
            if not stripped:
                continue
            seg_hit = pattern.search(stripped)
            if seg_hit is not None and not _is_loopback_only_cli_segment(stripped):
                found = pattern.search(text, max(0, seg_match.start() - 1))
                return found if found is not None else seg_hit
        return None
    return pattern.search(text)


def detect_exposure_kinds(text: str) -> tuple[str, ...]:
    """Return high-confidence AE-20 exposure category tags (never raw values).

    Uses the exact ClickHouse-RE2-compatible ``EXPOSURE_KIND_PATTERNS`` shared
    with ``select_logs.sql`` and intentionally excludes routine home paths.
    """
    if not text:
        return ()
    return tuple(
        kind
        for kind, pattern in _EXPOSURE_KIND_RES
        if _first_valid_exposure_match(kind, pattern, text) is not None
    )


def sanitize_target(target: str) -> str:
    """Strip URL userinfo/query tokens, core secrets, emails, and home paths from a target."""
    cleaned = _URL_QUERY_RE.sub(r"\1", target.strip())
    cleaned = redact_core_secrets(cleaned, include_emails=True)
    return redact_home_paths(cleaned)


def _apply_sql_diagnostic_redactions(text: str) -> str:
    cleaned = text
    for pattern, repl in _SQL_DIAGNOSTIC_RES:
        cleaned = pattern.sub(repl, cleaned)
    return cleaned


def build_exposure_snippet(
    text: str,
    *,
    max_chars: int = EXPOSURE_SNIPPET_MAX_CHARS,
    radius: int = EXPOSURE_SNIPPET_RADIUS,
) -> str:
    """Extract a short, strictly pre-redacted structural context window around the first exposure.

    Fails closed to ``[REDACTED_CONTEXT]`` if any exposure pattern still matches after
    redaction.
    """
    if not text:
        return ""
    earliest: re.Match[str] | None = None
    for kind, pattern in _EXPOSURE_KIND_RES:
        match = _first_valid_exposure_match(kind, pattern, text)
        if match is not None and (earliest is None or match.start() < earliest.start()):
            earliest = match
    if earliest is None:
        return ""
    start = max(0, earliest.start() - radius)
    end = min(len(text), earliest.end() + radius)
    window = _CONTROL_WS_RE.sub(" ", text[start:end]).strip()
    redacted = _apply_sql_diagnostic_redactions(window)
    redacted = redact_core_secrets(redacted, include_emails=True)
    redacted = redact_opaque_tokens(redacted)
    redacted = redact_home_paths(redacted)
    redacted = _CONTROL_WS_RE.sub(" ", redacted).strip()[:max_chars]
    if not redacted or detect_exposure_kinds(redacted):
        return REDACTED_CONTEXT_FALLBACK
    return redacted
