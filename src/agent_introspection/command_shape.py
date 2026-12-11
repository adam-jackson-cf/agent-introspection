from __future__ import annotations

import re
from dataclasses import dataclass

_ENV_ASSIGNMENT = r"^[A-Za-z_][A-Za-z0-9_]*="
_SUBCOMMAND = r"^[a-z][a-z0-9:_.-]*$"
_VALID_HEAD = r"^(?:[A-Za-z0-9]|_[A-Za-z0-9])[A-Za-z0-9_.+-]*$"
_SEPARATOR = r"\s*(?:&&|\|\||;|\||\n)\s*"
_WHITESPACE = r"\s+"
_WRAPPER_PREFIX_TOKENS = (
    r"(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|\"(?:[^\"\\]|\\.)*\"|\$\([^()]*\)|\S*)|"
    r"(?:\S*/)?(?:env|timeout|nice|nohup|time|sudo|caffeinate|command|builtin|exec)|"
    r"(?:-[uCsSkngafo]|--(?:unset|chdir|signal|kill-after|user|group|adjustment|format|output))\s+\S+|"
    r"-[A-Za-z0-9_.-]+|[0-9.]+[smhd]?)"
)
_SHELL_C_PREFIX = (
    rf"((?:^|&&|\|\||;|\||\n)\s*)(?:{_WRAPPER_PREFIX_TOKENS}\s+)*"
    r"(?:\S*/)?(?:bash|sh|zsh)\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c\s+"
)
_SHELL_C_DBL = rf'(?s){_SHELL_C_PREFIX}"((?:[^"\\]|\\.)*)"'
_SHELL_C_SGL = rf"(?s){_SHELL_C_PREFIX}'([^']*)'"
_SHELL_C = (
    rf"(?s)^\s*(?:{_WRAPPER_PREFIX_TOKENS}\s+)*"
    r"(?:\S*/)?(?:bash|sh|zsh)\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c\s+(.*?)\s*$"
)
_QUOTES = r"^[\"']|[\"']$"
_HEREDOC_TAGS = (
    r"EOF|END|EOT|PY|PYTHON|SH|SQL|JSON|MD|TXT|YAML|TOML|HEREDOC|SCRIPT|CODE|MARKER|BODY|MSG"
    r"|COMMIT|PATCH|DIFF"
)
_HEREDOC_NAMED = (
    rf"<<-?\s*['\"]?(?:{_HEREDOC_TAGS})['\"]?[^\n]*\n[\s\S]*?"
    rf"(?:\n[ \t]*(?:{_HEREDOC_TAGS})(?:\r?\n|$)|$)"
)
_HEREDOC_TAIL = r"<<-?\s*['\"]?[A-Za-z_][A-Za-z0-9_-]*['\"]?[^\n]*\n[\s\S]*$"
_QUOTED_HEAD = (
    r"""((?:^|&&|\|\||;|\||\n)\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*)"""
    r"""["']([^"'\s;&|\n()]+)["'](\s|$)"""
)
_QUOTED_TEXT = r"'(?:[^']*)'|\"(?:[^\"\\]|\\.)*\""
_ARITH_SUB = r"\$\(\([^()]*\)\)"
_CMD_SUB = r"\$\([^()]*\)"
_CMD_SUB_UNCLOSED = r"\$\([^)]*$"
_BACKTICK_SUB = r"`[^`]*`"
_ARRAY_ASSIGN = r"([A-Za-z_][A-Za-z0-9_]*=)\([^()]*\)"
_GROUP_OPEN = r"^[({\s]+"
_GROUP_CLOSE = r"[)}\s]+$"
_COMMAND_LOOKUP_FLAG = r"^-[a-zA-Z]*[vV][a-zA-Z]*$"
_PYTHON = r"^python[0-9.]*$"
_DURATION = r"^[0-9.]+[smhd]?$"

MAX_UNWRAPS = 3
MAX_ENV_FLAG_SKIPS = 8
MAX_GIT_FLAG_SKIPS = 8
ENV_VALUE_FLAGS = ("-u", "--unset", "-C", "--chdir", "-S", "--split-string")
TIMEOUT_VALUE_FLAGS = ("-k", "--kill-after", "-s", "--signal")
NICE_VALUE_FLAGS = ("-n", "--adjustment")
EXEC_VALUE_FLAGS = ("-a",)
SUDO_VALUE_FLAGS = (
    "-u",
    "--user",
    "-g",
    "--group",
    "-C",
    "--close-from",
    "-h",
    "--host",
    "-p",
    "--prompt",
)
TIME_VALUE_FLAGS = ("-f", "--format", "-o", "--output")
SKIPPED_HEADS = ("cd", "pushd", "popd", "export", "set", "source")
SKIPPED_GIT_SUBS = ("add", "stage")
GIT_VALUE_FLAGS = ("-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env")
GIT_PRECEDING_SUBS = ("add", "stage", "status", "diff", "fetch")
GIT_MUTATING_SUBS = (
    "commit",
    "push",
    "merge",
    "rebase",
    "cherry-pick",
    "revert",
    "reset",
    "pull",
    "tag",
    "stash",
    "checkout",
    "switch",
    "am",
    "apply",
)
GIT_CHAIN_SUBS = GIT_PRECEDING_SUBS + GIT_MUTATING_SUBS
SHELLS = ("bash", "sh", "zsh")
SCRIPT_RUNNERS = ("npm", "pnpm", "yarn", "bun")
SIMPLE_WRAPPERS = (
    "uvx",
    "npx",
    "bunx",
    "time",
    "nohup",
    "sudo",
    "caffeinate",
    "nice",
    "builtin",
    "exec",
)
PAIR_WRAPPERS = (
    "uv run",
    "pnpm exec",
    "pnpm dlx",
    "npm exec",
    "yarn dlx",
    "poetry run",
    "pipx run",
)

SUBCOMMAND_HEADS = frozenset((
    "aws",
    "brew",
    "bun",
    "bunx",
    "cargo",
    "claude",
    "clawpatch",
    "codegraph",
    "codex",
    "defaults",
    "deno",
    "docker",
    "gcloud",
    "gh",
    "git",
    "go",
    "hdiutil",
    "helm",
    "infisical",
    "just",
    "kubectl",
    "launchctl",
    "make",
    "npm",
    "npx",
    "omp",
    "orca",
    "pip",
    "pipx",
    "pnpm",
    "poetry",
    "security",
    "systemctl",
    "terraform",
    "uv",
    "volta",
    "yarn",
))

_RUNNERS = r"^(?:npm|pnpm|yarn|bun|make|just)(?: run)? "


def _alias(names: str) -> str:
    return rf"{_RUNNERS}(?:{names})(?: |$)"


_PYTEST_INTEGRATION = (
    r"^(?:pytest|py\.test)(?: |.* )"
    r"(?:-m (?:integration|t2)(?: |$)|\S*tests?/(?:integration|component)(?:$|/| ))"
)
_PYTEST_E2E = r"^(?:pytest|py\.test)(?: |.* )(?:-m (?:e2e|t3)(?: |$)|\S*tests?/e2e(?:$|/| ))"
_TEST_PROGRAMS = r"pytest|py\.test|unittest|vitest|jest|mocha|ava|tap|rspec|phpunit"
_SMOKE_FLAG = rf"^(?:{_TEST_PROGRAMS})(?: |.* )--smoke(?: |$)"

_GATE_NAMES = r"(?:run-)?(?:ci|gates?|quality-gates?|check-all)(?:\.\w+)?"
GATE_PATTERNS = (
    rf"^{_GATE_NAMES}(?: |$)",
    r"^run\.sh (?:--[a-z0-9-]+ )*(?:--tier[ =](?:ci|commit)|hook)(?: |$)",
    r"^(?:pre-commit|lefthook|husky)(?: |$)",
    rf"^python[0-9.]* (?:\S*/)?{_GATE_NAMES}(?: |$)",
    r"^(?:(?:npm|bun|pnpm) run|yarn(?: run)?) "
    r"(?:check|ci|verify|validate|qa|all|gate|gates|precommit|pre-commit)(?: |$)",
    r"^(?:make|just) (?:check|ci|all|verify)(?: |$)",
)

type Rule = tuple[str, tuple[str, ...], str]
KIND_RULES: tuple[Rule, ...] = (
    (
        "unit_test",
        (
            rf"^(?:{_TEST_PROGRAMS})(?: |$)",
            r"^(?:bun|cargo|go|dotnet|swift|mix) test(?: |$)",
            _alias(r"test|tests|unit|test:unit|test:\S*unit\S*"),
            r"^run\.sh t1(?: |$)",
        ),
        rf"{_PYTEST_INTEGRATION}|{_PYTEST_E2E}|{_SMOKE_FLAG}",
    ),
    (
        "integration_test",
        (
            _PYTEST_INTEGRATION,
            _alias(r"integration|component|test:integration|test:component|itest|t2"),
            r"^run\.sh t2(?: |$)",
        ),
        "",
    ),
    (
        "e2e_test",
        (
            r"^(?:playwright|cypress|detox|k6|newman)(?: |$)",
            _PYTEST_E2E,
            _alias(r"e2e|test:e2e|t3"),
            r"^run\.sh t3(?: |$)",
        ),
        "",
    ),
    ("smoke", (_SMOKE_FLAG, _alias(r"smoke|test:smoke")), ""),
    ("full_gate_suite", GATE_PATTERNS, ""),
    (
        "build",
        (
            r"^(?:cargo|go|dotnet|swift|bazel|blaze|docker) build(?: |$)",
            r"^(?:vite|webpack|esbuild|rollup|tsup|parcel) build(?: |$)",
            r"^tsc(?: |.* )(?:-b|--build)(?: |$)",
            r"^(?:mvn|mvnw) (?:compile|test-compile|package)(?: |$)",
            r"^(?:gradle|gradlew) (?:build|assemble|compile\S*)(?: |$)",
            _alias(r"build|build:\S+|compile"),
        ),
        "",
    ),
    (
        "lint_format",
        (
            r"^(?:ruff|eslint|oxlint|prettier|black|isort|flake8|pylint|shellcheck|stylelint"
            r"|gofmt|dprint)(?: |$)",
            r"^biome (?:check|lint|format)(?: |$)",
            r"^cargo (?:clippy|fmt)(?: |$)",
            r"^go vet(?: |$)",
            _alias(r"lint|format|fmt|lint:\S+|format:\S+|style"),
            r"^run\.sh static(?: |$)",
        ),
        "",
    ),
    (
        "typecheck",
        (
            r"^(?:tsc|mypy|pyright|basedpyright|flow)(?: |$)",
            r"^cargo check(?: |$)",
            _alias(r"typecheck|types|check-types|tsc"),
            r"^run\.sh static(?: |$)",
        ),
        "",
    ),
    (
        "ci_remote",
        (
            r"^(?:act|circleci|gitlab-runner)(?: |$)",
            r"^gh (?:run|workflow) (?:view|watch|list)(?: |$)",
            r"^gh pr checks(?: |$)",
        ),
        "",
    ),
)

SUBSTANTIVE_VERIFICATION_KINDS = frozenset((
    "unit_test",
    "integration_test",
    "e2e_test",
    "integration_e2e",
    "smoke",
    "full_gate_suite",
    "typecheck",
    "build",
))
NON_SUBSTANTIVE_VERIFICATION_KINDS = frozenset(("lint_format", "ci_remote"))

_COMPILED_RULES = tuple(
    (
        kind,
        tuple(re.compile(p, re.ASCII) for p in include),
        re.compile(exclude, re.ASCII) if exclude else None,
    )
    for kind, include, exclude in KIND_RULES
)
_COMPILED_GATES = tuple(re.compile(p, re.ASCII) for p in GATE_PATTERNS)


@dataclass(frozen=True)
class CommandShape:
    head: str
    sub: str
    segments: int
    verification_kinds: tuple[str, ...]
    gate_run: int


def _re(pattern: str) -> re.Pattern[str]:
    return re.compile(pattern, re.ASCII)


def _basename(token: str) -> str:
    return token.split("/")[-1]


def _at(tokens: list[str], index: int) -> str:
    return tokens[index] if index < len(tokens) else ""


def command_tokens(command: str) -> list[str]:
    env = _re(_ENV_ASSIGNMENT)
    return [token for token in _re(_WHITESPACE).split(command) if token and not env.match(token)]


def _strip_flags(tokens: list[str]) -> list[str]:
    for index, token in enumerate(tokens):
        if not token.startswith("-"):
            return tokens[index:]
    return []


def _strip_wrapper_flags(tokens: list[str], value_flags: tuple[str, ...] = ()) -> list[str]:
    rest = tokens
    for _ in range(MAX_ENV_FLAG_SKIPS):
        if not rest or not rest[0].startswith("-"):
            break
        rest = rest[2:] if rest[0] in value_flags else rest[1:]
    return rest


def _script_skip(tokens: list[str]) -> int:
    for index, token in enumerate(tokens[1:], start=1):
        if not token.startswith("-"):
            return index if token.endswith(".sh") else 0
    return 0


_WRAPPER_VALUE_FLAGS: dict[str, tuple[str, ...]] = {
    "nice": NICE_VALUE_FLAGS,
    "exec": EXEC_VALUE_FLAGS,
    "sudo": SUDO_VALUE_FLAGS,
    "time": TIME_VALUE_FLAGS,
}


def _unwrap_once(tokens: list[str]) -> list[str]:
    head, second = _basename(tokens[0]), _at(tokens, 1)
    rest: list[str] = []
    if head == "env":
        rest = _unwrap_env_rest(tokens[1:])
    elif head == "timeout":
        after = _strip_wrapper_flags(tokens[1:], TIMEOUT_VALUE_FLAGS)
        rest = _strip_flags(after[1:]) if after and _re(_DURATION).match(after[0]) else after
    elif head in SIMPLE_WRAPPERS or (
        head == "command" and not _re(_COMMAND_LOOKUP_FLAG).match(second)
    ):
        rest = _strip_wrapper_flags(tokens[1:], _WRAPPER_VALUE_FLAGS.get(head, ()))
    elif f"{head} {second}" in PAIR_WRAPPERS or (
        _re(_PYTHON).match(head) and second == "-m" and len(tokens) > 2
    ):
        rest = _strip_flags(tokens[2:])
    elif head in SHELLS:
        skip = _script_skip(tokens)
        rest = _strip_flags(tokens[skip:]) if skip else []
    return rest if rest else tokens


def _unwrap(tokens: list[str]) -> list[str]:
    for _ in range(MAX_UNWRAPS):
        next_tokens = _unwrap_once(tokens)
        if next_tokens == tokens:
            break
        tokens = next_tokens
    return tokens


def _strip_git_flags(tokens: list[str]) -> list[str]:
    if not tokens or _basename(tokens[0]) != "git":
        return tokens
    head, rest = tokens[0], tokens[1:]
    for _ in range(MAX_GIT_FLAG_SKIPS):
        if not rest or not rest[0].startswith("-") or rest[0] == "--":
            break
        rest = rest[2:] if rest[0] in GIT_VALUE_FLAGS else rest[1:]
    return [head, *rest]


def _strip_heredocs_and_quotes(text: str) -> str:
    text = _re(_HEREDOC_NAMED).sub("\n", text)
    text = _re(_HEREDOC_TAIL).sub(" ", text)
    text = _re(_QUOTED_HEAD).sub(r"\1\2\3", text)
    text = _re(_QUOTED_TEXT).sub("_", text)
    text = _re(_ARITH_SUB).sub("_", text)
    text = _re(_CMD_SUB).sub("_", text)
    text = _re(_CMD_SUB).sub("_", text)
    text = _re(_CMD_SUB_UNCLOSED).sub("_", text)
    text = _re(_BACKTICK_SUB).sub("_", text)
    return _re(_ARRAY_ASSIGN).sub(r"\1_", text)


def _unwrap_env_rest(rest: list[str]) -> list[str]:
    env_re = _re(_ENV_ASSIGNMENT)
    for _ in range(MAX_ENV_FLAG_SKIPS):
        if not rest:
            break
        first = rest[0]
        if env_re.match(first) or first.startswith("-"):
            rest = rest[2:] if first in ENV_VALUE_FLAGS else rest[1:]
        else:
            break
    return rest


def _unwrap_env(tokens: list[str]) -> list[str]:
    if not tokens or _basename(tokens[0]) != "env":
        return tokens
    rest = _unwrap_env_rest(tokens[1:])
    return rest if rest else [tokens[0]]


def _segments(command: str) -> list[list[str]]:
    text = _re(_SHELL_C_DBL).sub(r"\1\2", command)
    text = _re(_SHELL_C_SGL).sub(r"\1\2", text)
    shell = _re(_SHELL_C).match(text)
    text = _re(_QUOTES).sub("", shell[1]) if shell else text
    text = _strip_heredocs_and_quotes(text)
    has_group = "(" in text or "{" in text
    env, whitespace = _re(_ENV_ASSIGNMENT), _re(_WHITESPACE)
    group_open, group_close, valid_head = (
        _re(_GROUP_OPEN),
        _re(_GROUP_CLOSE),
        _re(_VALID_HEAD),
    )
    found: list[list[str]] = []
    for piece in _re(_SEPARATOR).split(text):
        cleaned = group_open.sub("", piece)
        if has_group:
            cleaned = group_close.sub("", cleaned)
        tokens = [token for token in whitespace.split(cleaned) if token]
        lead = next((i for i, t in enumerate(tokens) if not env.match(t)), len(tokens))
        if tokens[lead:]:
            shaped = _strip_git_flags(_unwrap_env(_unwrap(_unwrap_env(tokens[lead:]))))
            if shaped and valid_head.match(_basename(shaped[0])):
                found.append(shaped)
    return found


def _shape_text(tokens: list[str]) -> str:
    return " ".join([_basename(tokens[0]), *tokens[1:]])


def _sub(head: str, tokens: list[str]) -> str:
    second, subcommand = _at(tokens, 1), _re(_SUBCOMMAND)
    if head in SCRIPT_RUNNERS and second == "run" and len(tokens) > 2:
        return tokens[2] if subcommand.match(tokens[2]) else ""
    if _re(_PYTHON).match(head) and second.endswith(".py"):
        return _basename(second) if subcommand.match(_basename(second)) else ""
    if head in SUBCOMMAND_HEADS and subcommand.match(second):
        return second
    return ""


def _matches(
    include: tuple[re.Pattern[str], ...], exclude: re.Pattern[str] | None, shapes: list[str]
) -> bool:
    return any(
        any(p.search(shape) for p in include) and not (exclude and exclude.search(shape))
        for shape in shapes
    )


def _is_skipped_segment(tokens: list[str]) -> bool:
    head = _basename(tokens[0])
    return head in SKIPPED_HEADS or (head == "git" and _at(tokens, 1) in SKIPPED_GIT_SUBS)


def is_substantive_verification(shape: CommandShape) -> bool:
    return bool(shape.gate_run) or any(
        kind in SUBSTANTIVE_VERIFICATION_KINDS for kind in shape.verification_kinds
    )


def command_shape(command: str) -> CommandShape:
    segments = _segments(command)
    shapes = [_shape_text(tokens) for tokens in segments]
    first = next((t for t in segments if not _is_skipped_segment(t)), None)
    first = first if first is not None else (segments[0] if segments else [])
    mutating_git = next(
        (
            t
            for t in reversed(segments)
            if _basename(t[0]) == "git" and _at(t, 1) in GIT_MUTATING_SUBS
        ),
        None,
    )
    if (
        len(segments) > 1
        and mutating_git is not None
        and first
        and _basename(first[0]) == "git"
        and _at(first, 1) in GIT_CHAIN_SUBS
    ):
        main = mutating_git
    else:
        main = first
    head = _basename(main[0]) if main else ""
    kinds = sorted(
        kind for kind, include, exclude in _COMPILED_RULES if _matches(include, exclude, shapes)
    )
    gate = _matches(_COMPILED_GATES, None, shapes)
    return CommandShape(
        head, _sub(head, main) if main else "", len(segments), tuple(kinds), int(gate)
    )


def _literal(text: str) -> str:
    return "'" + text.replace("\\", "\\\\").replace("'", "\\'") + "'"


def _list(items: tuple[str, ...]) -> str:
    return ", ".join(_literal(item) for item in items)


def _kind_array() -> str:
    clauses = []
    for kind, include, exclude in KIND_RULES:
        matched = " OR ".join(f"match(j, {_literal(p)})" for p in include)
        if exclude:
            matched = f"({matched}) AND NOT match(j, {_literal(exclude)})"
        clauses.append(f"if(arrayExists(j -> {matched}, cs_shapes), {_literal(kind)}, '')")
    return "[" + ", ".join(clauses) + "]"


def _wrapper_step() -> str:
    script = "arrayFirstIndex(xm -> NOT startsWith(xm, '-'), arraySlice(acc, 2))"
    env_rest = (
        f"arrayFold((ea, es) -> {_env_unwrap_step('ea')}, "
        f"range({MAX_ENV_FLAG_SKIPS}), arraySlice(acc, 2))"
    )
    timeout_rest = (
        "arrayFold((ta, ts) -> if("
        "notEmpty(ta) AND startsWith(ta[1], '-'), "
        f"arraySlice(ta, if(ta[1] IN ({_list(TIMEOUT_VALUE_FLAGS)}), 3, 2)), "
        f"ta), range({MAX_ENV_FLAG_SKIPS}), arraySlice(acc, 2))"
    )
    simple_rest = (
        "arrayFold((sa, ss) -> if("
        "notEmpty(sa) AND startsWith(sa[1], '-'), "
        "arraySlice(sa, if("
        f"(h = 'nice' AND sa[1] IN ({_list(NICE_VALUE_FLAGS)})) "
        f"OR (h = 'exec' AND sa[1] IN ({_list(EXEC_VALUE_FLAGS)})) "
        f"OR (h = 'sudo' AND sa[1] IN ({_list(SUDO_VALUE_FLAGS)})) "
        f"OR (h = 'time' AND sa[1] IN ({_list(TIME_VALUE_FLAGS)})), "
        "3, 2)), "
        f"sa), range({MAX_ENV_FLAG_SKIPS}), arraySlice(acc, 2))"
    )

    def _strip_flags_sql(arr_var: str, idx_var: str, elem_var: str) -> str:
        return (
            f"arrayMap({idx_var} -> if({idx_var} = 0, acc, arraySlice({arr_var}, {idx_var})), "
            f"[arrayFirstIndex({elem_var} -> NOT startsWith({elem_var}, '-'), {arr_var})])[1]"
        )

    return (
        "arrayMap(h -> multiIf("
        "h = 'env', "
        f"arrayMap(re -> if(notEmpty(re), re, acc), [{env_rest}])[1], "
        "h = 'timeout', "
        "arrayMap(tv -> if(empty(tv), acc, "
        f"if(match(tv[1], {_literal(_DURATION)}), "
        f"arrayMap(rt -> {_strip_flags_sql('rt', 'kt', 'xt')}, [arraySlice(tv, 2)])[1], tv)), "
        f"[{timeout_rest}])[1], "
        f"h IN ({_list(SIMPLE_WRAPPERS)}) "
        f"OR (h = 'command' AND NOT match(acc[2], {_literal(_COMMAND_LOOKUP_FLAG)})), "
        f"arrayMap(rs -> if(empty(rs), acc, rs), [{simple_rest}])[1], "
        f"concat(h, ' ', acc[2]) IN ({_list(PAIR_WRAPPERS)}) "
        f"OR (match(h, {_literal(_PYTHON)}) AND acc[2] = '-m' AND length(acc) > 2), "
        f"arrayMap(rp -> {_strip_flags_sql('rp', 'kp', 'xp')}, [arraySlice(acc, 3)])[1], "
        f"h IN ({_list(SHELLS)}), "
        "arrayMap(ms -> if(ms > 0 AND endsWith(acc[ms + 1], '.sh'), "
        f"arrayMap(rsh -> {_strip_flags_sql('rsh', 'ksh', 'xsh')}, "
        f"[arraySlice(acc, ms + 1)])[1], acc), [{script}])[1], "
        "acc), [arrayElement(splitByChar('/', acc[1]), -1)])[1]"
    )


def _env_unwrap_step(var: str = "acc") -> str:
    return (
        "if("
        f"notEmpty({var}) "
        "AND ("
        f"match({var}[1], {_literal(_ENV_ASSIGNMENT)}) "
        f"OR startsWith({var}[1], '-')"
        "), "
        f"arraySlice({var}, if({var}[1] IN ({_list(ENV_VALUE_FLAGS)}), 3, 2)), "
        f"{var})"
    )


def _git_flag_step(var: str = "gacc") -> str:
    return (
        "if("
        f"arrayElement(splitByChar('/', {var}[1]), -1) = 'git' "
        f"AND length({var}) > 1 "
        f"AND startsWith({var}[2], '-') "
        f"AND {var}[2] != '--', "
        f"arrayConcat([{var}[1]], "
        f"arraySlice({var}, if({var}[2] IN ({_list(GIT_VALUE_FLAGS)}), 4, 3))), "
        f"{var})"
    )


def fill(template: str, values: dict[str, str]) -> str:
    for name, value in values.items():
        template = template.replace("{" + name + "}", value)
    return template


def sql_parts() -> dict[str, str]:
    return {
        "shell_c_dbl": _literal(_SHELL_C_DBL),
        "shell_c_sgl": _literal(_SHELL_C_SGL),
        "shell_c": _literal(_SHELL_C),
        "quotes": _literal(_QUOTES),
        "heredoc_named": _literal(_HEREDOC_NAMED),
        "heredoc_tail": _literal(_HEREDOC_TAIL),
        "quoted_head": _literal(_QUOTED_HEAD),
        "quoted_text": _literal(_QUOTED_TEXT),
        "arith_sub": _literal(_ARITH_SUB),
        "cmd_sub": _literal(_CMD_SUB),
        "cmd_sub_unclosed": _literal(_CMD_SUB_UNCLOSED),
        "backtick_sub": _literal(_BACKTICK_SUB),
        "array_assign": _literal(_ARRAY_ASSIGN),
        "group_open": _literal(_GROUP_OPEN),
        "group_close": _literal(_GROUP_CLOSE),
        "valid_head": _literal(_VALID_HEAD),
        "separator": _literal(_SEPARATOR),
        "whitespace": _literal(_WHITESPACE),
        "env_assignment": _literal(_ENV_ASSIGNMENT),
        "subcommand": _literal(_SUBCOMMAND),
        "python": _literal(_PYTHON),
        "max_unwraps": str(MAX_UNWRAPS),
        "max_env_flag_skips": str(MAX_ENV_FLAG_SKIPS),
        "max_git_flag_skips": str(MAX_GIT_FLAG_SKIPS),
        "env_unwrap_step": _env_unwrap_step("eacc"),
        "wrapper_step": _wrapper_step(),
        "git_flag_step": _git_flag_step("gacc"),
        "skipped_heads": _list(SKIPPED_HEADS),
        "skipped_git_subs": _list(SKIPPED_GIT_SUBS),
        "git_mutating_subs": _list(GIT_MUTATING_SUBS),
        "git_chain_subs": _list(GIT_CHAIN_SUBS),
        "script_runners": _list(SCRIPT_RUNNERS),
        "subcommand_heads": _list(tuple(sorted(SUBCOMMAND_HEADS))),
        "kinds": _kind_array(),
        "gate": " OR ".join(f"match(j, {_literal(p)})" for p in GATE_PATTERNS),
    }
