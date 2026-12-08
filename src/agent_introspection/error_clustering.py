from __future__ import annotations

import hashlib
import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

DEFAULT_MAX_EXEMPLAR_LEN = 80
DEFAULT_SIMILARITY_THRESHOLD = 0.55
DEFAULT_MIN_CLUSTER_COUNT = 2
DEFAULT_MAX_CLUSTERS = 25

MAX_TOP_TERMS = 5
MAX_SAMPLE_SIGNATURES = 5

MINHASH_NUM_HASHES = 64
MINHASH_NUM_BANDS = 16
MINHASH_ROWS_PER_BAND = 4
_MINHASH_PRIME = (1 << 61) - 1

_WORD_TF_WEIGHT = 2.0
_CHAR_NGRAM_MIN = 3
_CHAR_NGRAM_MAX = 5

_PLACEHOLDERS: tuple[str, ...] = (
    "<UUID>",
    "<HEX>",
    "<LINE>",
    "<TS>",
    "<PORT>",
    "<TMP>",
    "<NUM>",
    "<IP>",
    "[REDACTED]",
)
_PLACEHOLDER_LOWER_MAP: dict[str, str] = {token.lower(): token for token in _PLACEHOLDERS}

_STOP_WORDS: frozenset[str] = frozenset({
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "by",
    "for",
    "from",
    "in",
    "is",
    "it",
    "no",
    "not",
    "of",
    "on",
    "or",
    "that",
    "the",
    "to",
    "was",
    "with",
})

# Privacy redaction regexes (P5)
_WHITESPACE_RE = re.compile(r"\s+")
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
    + r"[A-Za-z0-9_.-]*(?:\\?[\"'])?\s*[=:]\s*)"
    + r"(?:(?:Bearer|Basic)\s+)?"
    + _CRED_VALUE_RE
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
_PREFIXED_SECRET_RE = re.compile(
    r"\b(?:sk-|pk_|rk_|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[a-z]-|"
    r"AKIA|ASIA|AIza|glpat-|npm_)[A-Za-z0-9_.-]{4,}"
)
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
    r"(?<![A-Za-z0-9_-])(?![0-9a-fA-F]+(?![A-Za-z0-9_-]))"
    r"(?=[A-Za-z0-9_-]*[A-Za-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])"
)
_HOME_POSIX_RE = re.compile(
    r"(?:/private)?/(?:Users|home)/(?:[^/\r\n;:\")]+(?=/)|[^/\s;:\")]+(?<![',]))"
)
_HOME_ROOT_RE = re.compile(r"/root(?=$|[/\s;:'\",)])")
_HOME_WINDOWS_RE = re.compile(
    r"(?i)[A-Za-z]:(?:\\{1,2}Users\\{1,2}(?:[^\\/\r\n;:\")]+(?=\\)|[^\\/\s;:\")]+(?<![',]))|"
    r"/Users/(?:[^\\/\r\n;:\")]+(?=/)|[^\\/\s;:\")]+(?<![',])))"
)

# Volatile error-field normalization regexes
_TEMP_PATH_RE = re.compile(r"(?:/private)?/(?:tmp|var/tmp|var/folders)/[^\s'\":;,)]+")
_UUID_RE = re.compile(
    r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
)
_ISO_TS_RE = re.compile(
    r"\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b"
)
_DATE_RE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
_TIME_RE = re.compile(r"\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b")
_IPV4_PORT_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}\b")
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_WILDCARD_PORT_RE = re.compile(r"(?:\[::\]|::):\d{1,5}\b")
_LOCALHOST_PORT_RE = re.compile(r"(?i)\blocalhost:\d{1,5}\b")
_PORT_WORD_RE = re.compile(r"(?i)\b(port\s*[=:]?\s*)\d{1,5}\b")
_LINE_WORD_RE = re.compile(r"(?i)\bline\s+\d+(?:(?:\s*,\s*|\s+)col(?:umn)?\s+\d+)?\b")
_LINE_COLON_RE = re.compile(r"(?<=\S):\d+(?::\d+)?(?=$|[\s,)\]'\":])")
_LINE_PAREN_RE = re.compile(r"\(\d+,\s*\d+\)")
_HEX_RE = re.compile(
    r"\b0x[0-9a-fA-F]{4,}\b|"
    r"\b(?=[0-9a-fA-F]*[a-fA-F])(?=[0-9a-fA-F]*\d)[0-9a-fA-F]{7,}\b|"
    r"\b[a-f]{8,}\b"
)
_UNIT_NUM_RE = re.compile(
    r"(?i)\b\d+(?:\.\d+)?(?:ns|us|\u00b5s|\u03bcs|ms|s|b|kb|mb|gb|kib|mib|gib)\b"
)
_PLAIN_NUM_RE = re.compile(r"\b\d+(?:\.\d+)?\b")
_PLACEHOLDER_STRIP_RE = re.compile(
    r"<(?:UUID|HEX|LINE|TS|PORT|TMP|NUM|IP)>|\[REDACTED\]", re.IGNORECASE
)
_WORD_TOKEN_RE = re.compile(r"[a-z0-9_]{2,}")


@dataclass(frozen=True)
class ErrorRecord:
    signature: str
    count: int = 1
    command_head: str = ""
    error_category: str = "other_error"
    harness: str = ""
    project_bucket: str = ""


@dataclass(frozen=True)
class ErrorCluster:
    cluster_id: str
    exemplar: str
    normalized_pattern: str
    total_count: int
    unique_signatures: int
    harnesses: tuple[str, ...]
    project_buckets: tuple[str, ...]
    top_terms: tuple[str, ...]
    sample_signatures: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        return {
            "cluster_id": self.cluster_id,
            "exemplar": self.exemplar,
            "normalized_pattern": self.normalized_pattern,
            "total_count": self.total_count,
            "unique_signatures": self.unique_signatures,
            "harnesses": list(self.harnesses),
            "project_buckets": list(self.project_buckets),
            "top_terms": list(self.top_terms),
            "sample_signatures": list(self.sample_signatures),
        }


@dataclass(frozen=True)
class _UniqueSignature:
    normalized_pattern: str
    total_count: int
    harnesses: frozenset[str]
    project_buckets: frozenset[str]
    distinct_signature_hashes: frozenset[str]
    exemplar_counts: tuple[tuple[str, int], ...]
    word_tokens: tuple[str, ...]
    char_ngrams: tuple[str, ...]


def _build_minhash_params(num_hashes: int) -> tuple[tuple[int, int], ...]:
    params: list[tuple[int, int]] = []
    for index in range(num_hashes):
        digest = hashlib.sha256(f"agent-introspection:minhash:v1:{index}".encode()).digest()
        raw_a = int.from_bytes(digest[:8], "big")
        raw_b = int.from_bytes(digest[8:16], "big")
        a = (raw_a % (_MINHASH_PRIME - 1)) + 1
        b = raw_b % _MINHASH_PRIME
        params.append((a, b))
    return tuple(params)


_MINHASH_PARAMS: tuple[tuple[int, int], ...] = _build_minhash_params(MINHASH_NUM_HASHES)


def _collapse_whitespace(text: str) -> str:
    return _WHITESPACE_RE.sub(" ", text).strip()


def _redact_uri_userinfo(match: re.Match[str]) -> str:
    scheme_prefix, left, colon, tail, suffix = match.groups()
    if suffix == "@":
        return f"{scheme_prefix}{left}{colon}[REDACTED]@"
    if tail == "[REDACTED]":
        return match.group(0)
    if (
        left
        and tail.isdigit()
        and 1 <= int(tail) <= 65535
        and ("." in left or left.lower() == "localhost")
        and _URI_HOST_RE.fullmatch(left) is not None
    ):
        return match.group(0)
    return f"{scheme_prefix}{left}{colon}[REDACTED]"


def _redact_basic_user_quoted(match: re.Match[str]) -> str:
    prefix = match.group(1) or match.group(2) or match.group(3) or ""
    return f"{prefix}[REDACTED]"


def _redact_core_secrets(text: str) -> str:
    redacted = _PEM_PRIVATE_KEY_RE.sub("[REDACTED]", text)
    redacted = _URI_USERINFO_RE.sub(_redact_uri_userinfo, redacted)
    redacted = _KV_SECRET_RE.sub(r"\1[REDACTED]", redacted)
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
    return _EMAIL_RE.sub("[REDACTED]", redacted)


def _redact_opaque_tokens(text: str) -> str:
    redacted = _PADDED_BASE64_RE.sub("[REDACTED]", text)
    redacted = _PLUS_BASE64_RE.sub("[REDACTED]", redacted)
    return _LONG_OPAQUE_TOKEN_RE.sub("[REDACTED]", redacted)


def _redact_long_tokens(text: str) -> str:
    redacted = _PADDED_BASE64_RE.sub("[REDACTED]", text)
    redacted = _PLUS_BASE64_RE.sub("[REDACTED]", redacted)
    return _LONG_MIXED_TOKEN_RE.sub("[REDACTED]", redacted)


def _redact_home_paths(text: str) -> str:
    redacted = _HOME_WINDOWS_RE.sub("~", text)
    redacted = _HOME_POSIX_RE.sub("~", redacted)
    return _HOME_ROOT_RE.sub("~", redacted)


def _sanitize_untruncated(signature: str) -> str:
    cleaned = _collapse_whitespace(signature)
    if not cleaned:
        return ""
    cleaned = _redact_core_secrets(cleaned)
    cleaned = _redact_long_tokens(cleaned)
    cleaned = _redact_home_paths(cleaned)
    return _collapse_whitespace(cleaned)


def _truncate_text(text: str, max_length: int) -> str:
    if len(text) <= max_length:
        return text
    if max_length <= 3:
        return text[:max_length]
    return f"{text[: max_length - 3].rstrip()}..."


def _lowercase_preserving_placeholders(text: str) -> str:
    lowered = text.lower()
    for lower_token, canonical_token in _PLACEHOLDER_LOWER_MAP.items():
        if lower_token in lowered:
            lowered = lowered.replace(lower_token, canonical_token)
    return lowered


def normalize_signature(signature: str) -> str:
    """Redact sensitive data and canonicalize volatile error fields."""
    cleaned = _collapse_whitespace(signature)
    if not cleaned:
        return ""
    cleaned = _redact_core_secrets(cleaned)
    cleaned = _redact_home_paths(cleaned)
    cleaned = _TEMP_PATH_RE.sub("<TMP>", cleaned)
    cleaned = _UUID_RE.sub("<UUID>", cleaned)
    cleaned = _redact_opaque_tokens(cleaned)
    cleaned = _ISO_TS_RE.sub("<TS>", cleaned)
    cleaned = _DATE_RE.sub("<TS>", cleaned)
    cleaned = _TIME_RE.sub("<TS>", cleaned)
    cleaned = _IPV4_PORT_RE.sub("<IP>:<PORT>", cleaned)
    cleaned = _IPV4_RE.sub("<IP>", cleaned)
    cleaned = _WILDCARD_PORT_RE.sub("<IP>:<PORT>", cleaned)
    cleaned = _LOCALHOST_PORT_RE.sub("localhost:<PORT>", cleaned)
    cleaned = _PORT_WORD_RE.sub(r"\1<PORT>", cleaned)
    cleaned = _LINE_WORD_RE.sub("line <LINE>", cleaned)
    cleaned = _LINE_COLON_RE.sub(":<LINE>", cleaned)
    cleaned = _LINE_PAREN_RE.sub("(<LINE>)", cleaned)
    cleaned = _HEX_RE.sub("<HEX>", cleaned)
    cleaned = _redact_long_tokens(cleaned)
    cleaned = _UNIT_NUM_RE.sub("<NUM>", cleaned)
    cleaned = _PLAIN_NUM_RE.sub("<NUM>", cleaned)
    cleaned = _collapse_whitespace(cleaned)
    return _lowercase_preserving_placeholders(cleaned)


def _char_ngrams(word: str) -> list[str]:
    word_len = len(word)
    return [
        word[pos : pos + n]
        for n in range(_CHAR_NGRAM_MIN, min(_CHAR_NGRAM_MAX, word_len) + 1)
        for pos in range(word_len - n + 1)
    ]


def _extract_features(normalized: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    stripped = _PLACEHOLDER_STRIP_RE.sub(" ", normalized).lower()
    words = [tok for tok in _WORD_TOKEN_RE.findall(stripped) if not tok.isdigit()]
    if not words:
        words = [tok.lower() for tok in _PLACEHOLDER_STRIP_RE.findall(normalized)]
    char_ngrams = [gram for word in words for gram in _char_ngrams(word)]
    return (tuple(words), tuple(char_ngrams))


def _feature_counts(entry: _UniqueSignature) -> dict[str, float]:
    counts: dict[str, float] = {}
    for word, freq in Counter(entry.word_tokens).items():
        counts[f"w:{word}"] = _WORD_TF_WEIGHT * (1.0 + math.log(freq))
    for gram, freq in Counter(entry.char_ngrams).items():
        counts[f"c:{gram}"] = 1.0 + math.log(freq)
    return counts


def _build_tfidf_vectors(signatures: Sequence[_UniqueSignature]) -> list[dict[str, float]]:
    num_docs = len(signatures)
    if num_docs == 0:
        return []
    tf_maps = [_feature_counts(sig) for sig in signatures]
    doc_freq: Counter[str] = Counter()
    for tf_map in tf_maps:
        doc_freq.update(tf_map.keys())
    idf = {term: math.log((num_docs + 1.0) / (df + 1.0)) + 1.0 for term, df in doc_freq.items()}
    vectors: list[dict[str, float]] = []
    for tf_map in tf_maps:
        weighted = {term: tf * idf[term] for term, tf in tf_map.items()}
        norm = math.sqrt(sum(val * val for val in weighted.values()))
        if norm > 0.0:
            vectors.append({term: val / norm for term, val in weighted.items()})
        else:
            vectors.append({})
    return vectors


def _cosine_similarity(vec_a: dict[str, float], vec_b: dict[str, float]) -> float:
    if not vec_a or not vec_b:
        return 0.0
    small, large = (vec_a, vec_b) if len(vec_a) <= len(vec_b) else (vec_b, vec_a)
    score = sum(val * large[term] for term, val in small.items() if term in large)
    return min(1.0, max(0.0, score))


def _stable_hash64(text: str) -> int:
    digest = hashlib.sha256(text.encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big") % _MINHASH_PRIME


def _minhash_signature(features: Iterable[str], hash_cache: dict[str, int]) -> tuple[int, ...]:
    hashed: list[int] = []
    for feature in features:
        cached = hash_cache.get(feature)
        if cached is None:
            cached = _stable_hash64(feature)
            hash_cache[feature] = cached
        hashed.append(cached)
    if not hashed:
        return (0,) * MINHASH_NUM_HASHES
    prime = _MINHASH_PRIME
    return tuple(min((a * x + b) % prime for x in hashed) for a, b in _MINHASH_PARAMS)


def _validate_clustering_params(similarity_threshold: float, min_cluster_count: int) -> None:
    if (
        not math.isfinite(similarity_threshold)
        or similarity_threshold <= 0.0
        or similarity_threshold > 1.0
    ):
        raise ValueError("similarity_threshold must be a finite float in (0.0, 1.0]")
    if min_cluster_count < 1:
        raise ValueError("min_cluster_count must be >= 1")


def _aggregate_unique_signatures(
    records: Sequence[ErrorRecord],
) -> tuple[list[_UniqueSignature], int]:
    counts: Counter[str] = Counter()
    harnesses: dict[str, set[str]] = defaultdict(set)
    buckets: dict[str, set[str]] = defaultdict(set)
    sig_hashes: dict[str, set[str]] = defaultdict(set)
    exemplars: dict[str, Counter[str]] = defaultdict(Counter)
    total_events = 0

    for record in records:
        if record.count < 0:
            raise ValueError("ErrorRecord.count must be >= 0")
        if record.count == 0:
            continue
        normalized = normalize_signature(record.signature)
        if not normalized:
            continue
        total_events += record.count
        counts[normalized] += record.count
        if record.harness.strip():
            harnesses[normalized].add(record.harness.strip())
        if record.project_bucket.strip():
            buckets[normalized].add(record.project_bucket.strip())
        sanitized_full = _sanitize_untruncated(record.signature)
        if sanitized_full:
            sig_hashes[normalized].add(
                hashlib.sha256(sanitized_full.encode("utf-8")).hexdigest()[:16]
            )
            exemplars[normalized][_truncate_text(sanitized_full, DEFAULT_MAX_EXEMPLAR_LEN)] += (
                record.count
            )

    ordered_patterns = sorted(counts.keys(), key=lambda pat: (-counts[pat], pat))
    entries: list[_UniqueSignature] = []
    for pat in ordered_patterns:
        word_tokens, char_ngrams = _extract_features(pat)
        ordered_exemplars = tuple(
            sorted(exemplars[pat].items(), key=lambda item: (-item[1], item[0]))
        )
        entries.append(
            _UniqueSignature(
                normalized_pattern=pat,
                total_count=counts[pat],
                harnesses=frozenset(harnesses[pat]),
                project_buckets=frozenset(buckets[pat]),
                distinct_signature_hashes=frozenset(sig_hashes[pat]),
                exemplar_counts=ordered_exemplars,
                word_tokens=word_tokens,
                char_ngrams=char_ngrams,
            )
        )
    return (entries, total_events)


def _minhash_bands(signature: tuple[int, ...]) -> list[tuple[int, ...]]:
    return [
        signature[band * MINHASH_ROWS_PER_BAND : (band + 1) * MINHASH_ROWS_PER_BAND]
        for band in range(MINHASH_NUM_BANDS)
    ]


def _assign_clusters(
    vectors: Sequence[dict[str, float]],
    minhashes: Sequence[tuple[int, ...]],
    similarity_threshold: float,
) -> list[list[int]]:
    clusters: list[list[int]] = []
    medoids: list[int] = []
    band_buckets: list[dict[tuple[int, ...], set[int]]] = [
        defaultdict(set) for _ in range(MINHASH_NUM_BANDS)
    ]

    for idx, vector in enumerate(vectors):
        bands = _minhash_bands(minhashes[idx])
        candidate_cids: set[int] = set()
        for band_idx, key in enumerate(bands):
            candidate_cids.update(band_buckets[band_idx].get(key, ()))

        best_cid = -1
        best_sim = -1.0
        for cid in sorted(candidate_cids):
            sim = _cosine_similarity(vector, vectors[medoids[cid]])
            if sim >= similarity_threshold and sim > best_sim:
                best_sim = sim
                best_cid = cid

        if best_cid < 0:
            best_cid = len(clusters)
            clusters.append([idx])
            medoids.append(idx)
        else:
            clusters[best_cid].append(idx)

        for band_idx, key in enumerate(bands):
            band_buckets[band_idx][key].add(best_cid)

    return clusters


def _top_cluster_terms(
    member_indices: Sequence[int],
    signatures: Sequence[_UniqueSignature],
    vectors: Sequence[dict[str, float]],
) -> tuple[str, ...]:
    term_weights: defaultdict[str, float] = defaultdict(float)
    total_weight = 0
    for idx in member_indices:
        weight = signatures[idx].total_count
        total_weight += weight
        for feature, value in vectors[idx].items():
            if feature.startswith("w:"):
                term_weights[feature[2:]] += weight * value

    if total_weight <= 0 or not term_weights:
        return ()

    non_stop = {term: score for term, score in term_weights.items() if term not in _STOP_WORDS}
    ranked_source = non_stop if non_stop else term_weights
    ranked = sorted(ranked_source.items(), key=lambda item: (-item[1], item[0]))
    return tuple(term for term, _ in ranked[:MAX_TOP_TERMS])


def _build_error_cluster(
    member_indices: Sequence[int],
    signatures: Sequence[_UniqueSignature],
    vectors: Sequence[dict[str, float]],
) -> ErrorCluster:
    medoid = signatures[member_indices[0]]
    normalized_pattern = medoid.normalized_pattern
    digest = hashlib.sha256(normalized_pattern.encode("utf-8")).hexdigest()[:12]

    total_count = 0
    harnesses: set[str] = set()
    project_buckets: set[str] = set()
    distinct_hashes: set[str] = set()
    merged_exemplars: Counter[str] = Counter()

    for idx in member_indices:
        member = signatures[idx]
        total_count += member.total_count
        harnesses.update(member.harnesses)
        project_buckets.update(member.project_buckets)
        distinct_hashes.update(member.distinct_signature_hashes)
        for sample, sample_count in member.exemplar_counts:
            merged_exemplars[sample] += sample_count

    ordered_samples = sorted(merged_exemplars.items(), key=lambda item: (-item[1], item[0]))
    exemplar = ordered_samples[0][0] if ordered_samples else ""
    sample_signatures = tuple(sample for sample, _ in ordered_samples[:MAX_SAMPLE_SIGNATURES])

    return ErrorCluster(
        cluster_id=f"err_{digest}",
        exemplar=exemplar,
        normalized_pattern=normalized_pattern,
        total_count=total_count,
        unique_signatures=len(distinct_hashes),
        harnesses=tuple(sorted(harnesses)),
        project_buckets=tuple(sorted(project_buckets)),
        top_terms=_top_cluster_terms(member_indices, signatures, vectors),
        sample_signatures=sample_signatures,
    )


def _cluster_with_totals(
    records: Sequence[ErrorRecord],
    *,
    similarity_threshold: float,
    min_cluster_count: int,
) -> tuple[list[ErrorCluster], int, int, int, int]:
    _validate_clustering_params(similarity_threshold, min_cluster_count)
    signatures, total_events = _aggregate_unique_signatures(records)
    if not signatures:
        return ([], 0, 0, 0, 0)

    vectors = _build_tfidf_vectors(signatures)
    hash_cache: dict[str, int] = {}
    minhashes = [_minhash_signature(vec.keys(), hash_cache) for vec in vectors]
    raw_clusters = _assign_clusters(vectors, minhashes, similarity_threshold)

    built = [
        _build_error_cluster(member_indices, signatures, vectors) for member_indices in raw_clusters
    ]
    singleton_events = sum(cluster.total_count for cluster in built if cluster.total_count == 1)
    below_threshold = [cluster for cluster in built if 1 < cluster.total_count < min_cluster_count]
    below_threshold_events = sum(cluster.total_count for cluster in below_threshold)
    below_threshold_clusters = len(below_threshold)
    filtered = [cluster for cluster in built if cluster.total_count >= min_cluster_count]
    filtered.sort(
        key=lambda cluster: (
            -cluster.total_count,
            -cluster.unique_signatures,
            cluster.normalized_pattern,
            cluster.cluster_id,
        )
    )
    return (
        filtered,
        total_events,
        singleton_events,
        below_threshold_events,
        below_threshold_clusters,
    )


def summarize_error_clusters(
    records: Sequence[ErrorRecord],
    *,
    similarity_threshold: float = DEFAULT_SIMILARITY_THRESHOLD,
    min_cluster_count: int = DEFAULT_MIN_CLUSTER_COUNT,
    max_clusters: int = DEFAULT_MAX_CLUSTERS,
) -> dict[str, Any]:
    """Build a JSON-serializable summary of recurring error clusters and coverage."""
    if max_clusters < 1:
        raise ValueError("max_clusters must be >= 1")
    (
        clusters,
        total_events,
        singleton_events,
        below_threshold_events,
        below_threshold_clusters,
    ) = _cluster_with_totals(
        records,
        similarity_threshold=similarity_threshold,
        min_cluster_count=min_cluster_count,
    )
    clustered_events = sum(cluster.total_count for cluster in clusters)
    coverage_ratio = round(clustered_events / total_events, 4) if total_events > 0 else 0.0
    return {
        "total_events": total_events,
        "clustered_events": clustered_events,
        "singleton_events": singleton_events,
        "below_threshold_events": below_threshold_events,
        "below_threshold_clusters": below_threshold_clusters,
        "coverage_ratio": coverage_ratio,
        "clusters": [cluster.to_dict() for cluster in clusters[:max_clusters]],
    }
