"""Hypothesis property-based tests for first/second-order egress redaction and command shape."""

from __future__ import annotations

import json
import string
from typing import Any

from hypothesis import Phase, assume, given, settings, strategies as st

from agent_introspection.facts import trace_import_sanitize
from agent_introspection.foundation import command_shape, egress, redact

_T1_PHASES = tuple(phase for phase in Phase if phase is not Phase.explain)
_SETTINGS = settings(
    max_examples=80,
    deadline=None,
    derandomize=True,
    database=None,
    phases=_T1_PHASES,
)

_ALNUM = string.ascii_letters + string.digits
_TOKEN_CHARS = _ALNUM + "_-"
_BASE64_CHARS = _ALNUM + "+/"
_SAFE_AMBIENT = st.text(
    alphabet=string.ascii_letters + string.digits + " \t\n.,;:!?()[]{}<>/-_",
    min_size=0,
    max_size=24,
)
_USERNAMES = st.text(
    alphabet=string.ascii_lowercase + string.digits + "_-",
    min_size=3,
    max_size=12,
)
_PATH_SEG = st.text(
    alphabet=string.ascii_lowercase + string.digits + "_-.",
    min_size=2,
    max_size=10,
)


def _secret_strategy() -> st.SearchStrategy[tuple[str, str]]:
    """Generate `(embedded_text, sensitive_needle)` pairs across every secret family."""
    anthropic_key = st.text(alphabet=_TOKEN_CHARS, min_size=20, max_size=32).map(
        lambda body: (f"sk-ant-api03-{body}", f"sk-ant-api03-{body}")
    )
    openai_key = st.text(alphabet=_TOKEN_CHARS, min_size=20, max_size=32).map(
        lambda body: (f"sk-proj-{body}", f"sk-proj-{body}")
    )
    ghp_key = st.text(alphabet=_ALNUM, min_size=20, max_size=36).map(
        lambda body: (f"ghp_{body}", f"ghp_{body}")
    )
    github_pat = st.text(alphabet=_TOKEN_CHARS, min_size=20, max_size=36).map(
        lambda body: (f"github_pat_{body}", f"github_pat_{body}")
    )
    aws_key = st.text(
        alphabet=string.ascii_uppercase + string.digits, min_size=16, max_size=20
    ).map(lambda body: (f"AKIA{body}", f"AKIA{body}"))
    jwt_token = st.tuples(
        st.text(alphabet=_TOKEN_CHARS, min_size=12, max_size=20),
        st.text(alphabet=_TOKEN_CHARS, min_size=12, max_size=20),
        st.text(alphabet=_TOKEN_CHARS, min_size=10, max_size=18),
    ).map(lambda parts: (f"eyJ{parts[0]}.eyJ{parts[1]}.{parts[2]}", f"eyJ{parts[0]}"))
    bearer_hdr = st.tuples(
        st.text(alphabet=string.ascii_letters, min_size=6, max_size=12),
        st.text(alphabet=string.digits, min_size=4, max_size=8),
        st.text(alphabet=string.ascii_letters, min_size=6, max_size=12),
    ).map(lambda p: (f"Authorization: Bearer {p[0]}{p[1]}{p[2]}", f"{p[0]}{p[1]}{p[2]}"))
    basic_url = st.tuples(
        _USERNAMES,
        st.text(alphabet=_ALNUM, min_size=8, max_size=16),
    ).map(lambda p: (f"https://{p[0]}:{p[1]}@db.internal.example/app", p[1]))
    pem_block = st.text(alphabet=_BASE64_CHARS, min_size=24, max_size=48).map(
        lambda body: (
            f"-----BEGIN RSA PRIVATE KEY-----\n{body}\n-----END RSA PRIVATE KEY-----",
            body,
        )
    )
    kv_secret = st.tuples(
        st.sampled_from(["password", "token", "api_key"]),
        st.sampled_from(["=", ": "]),
        st.text(alphabet=string.ascii_letters, min_size=5, max_size=10),
        st.text(alphabet=string.digits, min_size=4, max_size=8),
    ).map(lambda p: (f"{p[0]}{p[1]}{p[2]}{p[3]}", f"{p[2]}{p[3]}"))
    return st.one_of(
        anthropic_key,
        openai_key,
        ghp_key,
        github_pat,
        aws_key,
        jwt_token,
        bearer_hdr,
        basic_url,
        pem_block,
        kv_secret,
    )


def _home_path_strategy() -> st.SearchStrategy[tuple[str, str]]:
    """Generate `(full_path, sensitive_prefix)` pairs for POSIX/macOS/root home paths."""
    users_path = st.tuples(_USERNAMES, _PATH_SEG).map(
        lambda p: (f"/Users/{p[0]}/projects/{p[1]}", f"/Users/{p[0]}")
    )
    home_path = st.tuples(_USERNAMES, _PATH_SEG).map(
        lambda p: (f"/home/{p[0]}/work/{p[1]}", f"/home/{p[0]}")
    )
    root_path = _PATH_SEG.map(lambda seg: (f"/root/.config/{seg}", "/root/"))
    return st.one_of(users_path, home_path, root_path)


@_SETTINGS
@given(
    prefix=_SAFE_AMBIENT,
    secret=_secret_strategy(),
    middle=_SAFE_AMBIENT,
    home=_home_path_strategy(),
    suffix=_SAFE_AMBIENT,
)
def test_first_and_second_order_egress_redaction(
    prefix: str,
    secret: tuple[str, str],
    middle: str,
    home: tuple[str, str],
    suffix: str,
) -> None:
    secret_text, secret_needle = secret
    home_text, home_needle = home
    ambient = f"{prefix} {middle} {home_text} {suffix}"
    assume(secret_needle not in ambient)
    assume(home_needle not in f"{prefix} {secret_text} {middle} {suffix}")
    combined = f"{prefix} {secret_text} {middle} {home_text} {suffix}"

    # First-order: redact_egress & redact_error_text scrub raw secret and home path.
    redacted = redact.redact_egress(combined)
    assert secret_needle not in redacted
    assert home_needle not in redacted

    err_clean = egress.redact_error_text(combined)
    assert secret_needle not in err_clean
    assert home_needle not in err_clean

    # Second-order: exposure snippets and serialized JSON payloads leak zero raw bytes.
    snippet = redact.build_exposure_snippet(combined)
    assert secret_needle not in snippet
    assert home_needle not in snippet
    assert redact.detect_exposure_kinds(snippet) == ()

    warnings: list[str] = []
    payload: dict[str, Any] = {
        "message": combined,
        "detail": f"failed at {home_text} with {secret_text}",
        "snippet": snippet,
    }
    serialized, _audit = egress.sanitize_json(payload, include_emails=True, warn=warnings.append)
    assert secret_needle not in serialized
    assert home_needle not in serialized
    parsed = json.loads(serialized)
    assert isinstance(parsed, dict)


@_SETTINGS
@given(
    prefix=_SAFE_AMBIENT,
    secret=_secret_strategy(),
    home=_home_path_strategy(),
    suffix=_SAFE_AMBIENT,
)
def test_redaction_idempotence(
    prefix: str,
    secret: tuple[str, str],
    home: tuple[str, str],
    suffix: str,
) -> None:
    sample = f"{prefix} {secret[0]} {home[0]} {suffix}"

    once_egress = redact.redact_egress(sample)
    assert redact.redact_egress(once_egress) == once_egress

    once_core = redact.redact_core_secrets(sample, include_emails=True)
    assert redact.redact_core_secrets(once_core, include_emails=True) == once_core

    once_home = redact.redact_home_paths(sample)
    assert redact.redact_home_paths(once_home) == once_home

    once_err = egress.redact_error_text(sample)
    assert egress.redact_error_text(once_err) == once_err


@_SETTINGS
@given(raw=st.text(min_size=0, max_size=200))
def test_redaction_idempotence_arbitrary_unicode(raw: str) -> None:
    once = redact.redact_egress(raw)
    assert redact.redact_egress(once) == once


@_SETTINGS
@given(cmd=st.text(min_size=0, max_size=200))
def test_command_shape_and_gate_bypass_never_crash_and_deterministic(cmd: str) -> None:
    shape1 = command_shape.command_shape(cmd)
    shape2 = command_shape.command_shape(cmd)
    assert shape1 == shape2
    assert shape1.segments >= 0
    assert shape1.gate_run in (0, 1)
    assert list(shape1.verification_kinds) == sorted(set(shape1.verification_kinds))

    bypass1 = trace_import_sanitize.detect_gate_bypass(cmd, shape1.head)
    bypass2 = trace_import_sanitize.detect_gate_bypass(cmd, shape1.head)
    assert bypass1 == bypass2
    assert bypass1 in (0, 1)


_ENV_ASSIGN = st.tuples(
    st.text(alphabet=string.ascii_uppercase, min_size=1, max_size=6).filter(
        lambda k: k not in ("HUSKY", "SKIP")
    ),
    st.text(alphabet=_ALNUM + "_-./", min_size=1, max_size=8),
).map(lambda p: f"{p[0]}={p[1]}")

_WRAPPERS = st.sampled_from([
    "env",
    "env -u TEMP_VAR",
    "command",
    "nice -n 5",
    "time",
    "timeout 30",
])

_BYPASS_GIT_CMDS = st.sampled_from([
    "git commit --no-verify -m 'wip'",
    "git commit --no-gpg-sign -m 'wip'",
    "git push --no-verify origin main",
    "git -C /repo commit --no-verify -m 'fix'",
])


@_SETTINGS
@given(
    envs=st.lists(_ENV_ASSIGN, min_size=0, max_size=3),
    wrappers=st.lists(_WRAPPERS, min_size=0, max_size=2),
    git_cmd=_BYPASS_GIT_CMDS,
)
def test_gate_bypass_preserved_across_env_and_wrapper_prefixes(
    envs: list[str],
    wrappers: list[str],
    git_cmd: str,
) -> None:
    prefixed = " ".join([*envs, *wrappers, git_cmd])
    shape = command_shape.command_shape(prefixed)
    assert shape.head == "git"
    assert shape.sub in ("commit", "push")
    assert trace_import_sanitize.detect_gate_bypass(prefixed, shape.head) == 1
