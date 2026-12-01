#!/usr/bin/env python3
from __future__ import annotations

import ast
import re
import sys
from dataclasses import dataclass
from pathlib import Path

from gates.git import GitError, tracked_files
from gates.proof.settings import (
    SUITE_LAYOUT_KEYS,
    SettingsError,
    load_proofs,
    matches,
    suite_layout,
    under,
)
from gates.test_evidence.declared_exports import (
    Symbol,
    declared_exports,
    python_symbols,
    typescript_symbols,
)

RULE = "TEST.no-test-hooks"
SOURCE_PATTERNS = ("**/*.py", "**/*.ts", "**/*.tsx")
SHELL_SUFFIXES = (".sh", ".bash")
REFERENCE_PATTERNS = (
    *SOURCE_PATTERNS,
    "**/*.sh",
    "**/*.bash",
    "**/*.toml",
    "**/*.json",
    "**/*.yml",
    "**/*.yaml",
)
ENV_READERS = frozenset({"getenv", "get", "pop", "setdefault"})
TS_ENV_READ = re.compile(
    r"\b(?:process\.env|Bun\.env|import\.meta\.env)(?:\.(\w+)|\[\s*[\"'](\w+)[\"']\s*\])"
)
TS_MODULE_READ = re.compile(r"\b(?:require\.cache|import\.meta\.vitest)\b")
SHELL_SHEBANG = re.compile(r"^#!.*[/\s](?:ba|da|k)?sh(?:\s|$)")
SHELL_READ = re.compile(r"(?<!\\)\$(?:\{([A-Za-z_]\w*)|([A-Za-z_]\w*))")
STRING_LITERAL = re.compile(r"[\"'`]([^\"'`]*)[\"'`]")
WORD_SPLIT = re.compile(r"[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])")


@dataclass(frozen=True, slots=True)
class Scope:
    root: Path
    production: list[str]
    tests: list[str]
    references: list[str]
    markers: frozenset[str]


def tokens(name: str) -> set[str]:
    return {part.lower() for part in WORD_SPLIT.split(name) if part}


def load_scope(root: Path) -> Scope:
    suite = suite_layout(
        load_proofs(root), require=(*SUITE_LAYOUT_KEYS, "support_files", "test_marker_tokens")
    )
    markers = frozenset(token.lower() for token in suite.test_marker_tokens)
    test_root = suite.support_dir.rsplit("/", 1)[0]

    def is_test(path: str) -> bool:
        return bool(
            matches(path, [*suite.test_file_patterns, *suite.support_files])
            or under(path, test_root)
        )

    shell = {path for path in tracked_files(root, ("**",)) if is_shell_script(root, path)}
    listed = sorted(
        path
        for path in {*tracked_files(root, REFERENCE_PATTERNS), *shell}
        if not suite.is_fixture(path)
    )
    sources = [path for path in listed if matches(path, SOURCE_PATTERNS) or path in shell]
    production = [path for path in sources if not is_test(path)]
    tests = [path for path in sources if is_test(path) and matches(path, SOURCE_PATTERNS)]
    references = [path for path in listed if not is_test(path)]
    return Scope(root, production, tests, references, markers)


def is_shell_script(root: Path, path: str) -> bool:
    name = path.rsplit("/", 1)[-1]
    if name.endswith(SHELL_SUFFIXES):
        return True
    if "." in name:
        return False
    try:
        with (root / path).open(encoding="utf-8") as handle:
            return bool(SHELL_SHEBANG.match(handle.readline()))
    except (OSError, UnicodeDecodeError):
        return False


def _literal(node: ast.expr | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _dotted(node: ast.expr) -> str:
    if isinstance(node, ast.Attribute):
        return f"{_dotted(node.value)}.{node.attr}"
    return node.id if isinstance(node, ast.Name) else ""


def _read_keys(node: ast.AST) -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
        owner = _dotted(node.func.value)
        key = _literal(node.args[0]) if node.args else None
        if key is not None and owner in {"os", "os.environ"} and node.func.attr in ENV_READERS:
            found.append(("environment", key))
        if key is not None and owner == "sys.modules" and node.func.attr == "get":
            found.append(("loaded module", key))
    elif isinstance(node, ast.Subscript):
        owner = _dotted(node.value)
        key = _literal(node.slice)
        if key is not None and owner in {"os.environ", "sys.modules"}:
            found.append(("environment" if owner == "os.environ" else "loaded module", key))
    elif isinstance(node, ast.Compare) and any(
        isinstance(op, (ast.In, ast.NotIn)) for op in node.ops
    ):
        key = _literal(node.left)
        owners = {_dotted(item) for item in node.comparators}
        if key is not None and owners & {"os.environ", "sys.modules"}:
            kind = "environment" if "os.environ" in owners else "loaded module"
            found.append((kind, key))
    return found


def python_findings(scope: Scope, path: str) -> list[str]:
    source = (scope.root / path).read_text(encoding="utf-8")
    try:
        tree = ast.parse(source, filename=path)
    except SyntaxError as error:
        return [f"{path}:{error.lineno or 0}: {RULE}: cannot parse the source; fix the syntax"]
    findings: list[str] = []
    for node in ast.walk(tree):
        for kind, key in _read_keys(node):
            if tokens(key) & scope.markers:
                findings.append(
                    f"{path}:{getattr(node, 'lineno', 0)}: {RULE}: reads the test marker {key} "
                    f"from the {kind}; take the behaviour from real configuration or an input "
                    "the product already has"
                )
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            arguments = [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]
            findings.extend(
                f"{path}:{argument.lineno}: {RULE}: {node.name} declares the test-only parameter "
                f"{argument.arg}; drive the behaviour through a real input or an adapter seam"
                for argument in arguments
                if tokens(argument.arg) & scope.markers
            )
    return findings


def _environment_findings(scope: Scope, path: str, number: int, line: str) -> list[str]:
    values = {token for literal in STRING_LITERAL.findall(line) for token in tokens(literal)}
    keys = [match.group(1) or match.group(2) or "" for match in TS_ENV_READ.finditer(line)]
    return [
        f"{path}:{number}: {RULE}: reads the test marker {key} from the environment; "
        "take the behaviour from real configuration"
        for key in keys
        if (tokens(key) | values) & scope.markers
    ]


def typescript_findings(scope: Scope, path: str) -> list[str]:
    findings: list[str] = []
    for number, line in enumerate((scope.root / path).read_text(encoding="utf-8").splitlines(), 1):
        findings.extend(_environment_findings(scope, path, number, line))
        if TS_MODULE_READ.search(line):
            findings.append(
                f"{path}:{number}: {RULE}: reads the loaded test modules; remove the test branch"
            )
    return findings


def shell_findings(scope: Scope, path: str) -> list[str]:
    findings: list[str] = []
    for number, line in enumerate((scope.root / path).read_text(encoding="utf-8").splitlines(), 1):
        for match in SHELL_READ.finditer(line):
            name = match.group(1) or match.group(2)
            if tokens(name) & scope.markers:
                findings.append(
                    f"{path}:{number}: {RULE}: reads the test marker {name} from the "
                    "environment; rename a variable the script owns, or take the behaviour "
                    "from real configuration"
                )
    return findings


def source_findings(scope: Scope, path: str) -> list[str]:
    if path.endswith(".py"):
        return python_findings(scope, path)
    if path.endswith((".ts", ".tsx")):
        return typescript_findings(scope, path)
    if is_shell_script(scope.root, path):
        return shell_findings(scope, path)
    return []


def _declared(scope: Scope, path: str) -> list[Symbol]:
    source = (scope.root / path).read_text(encoding="utf-8")
    if path.endswith(".py"):
        try:
            return python_symbols(ast.parse(source))
        except SyntaxError:
            return []
    return typescript_symbols(source) if path.endswith((".ts", ".tsx")) else []


def _word_counts(scope: Scope, paths: list[str]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for path in paths:
        for word in re.findall(
            r"[A-Za-z_$][\w$]*", (scope.root / path).read_text(encoding="utf-8")
        ):
            counts[word] = counts.get(word, 0) + 1
    return counts


def test_only_findings(scope: Scope) -> list[str]:
    production_words = _word_counts(scope, scope.references)
    test_words = _word_counts(scope, scope.tests)
    exported = declared_exports(scope.root, scope.production)
    findings: list[str] = []
    for path in scope.production:
        for name, line, mentions in _declared(scope, path):
            if name in exported:
                continue
            if production_words.get(name, 0) <= mentions and test_words.get(name, 0) > 0:
                findings.append(
                    f"{path}:{line}: {RULE}: {name} is referenced only from tests; delete it, or "
                    "make the tests reach the behaviour through the production entry point"
                )
    return findings


def main(argv: list[str]) -> int:
    try:
        scope = load_scope(Path.cwd())
    except (SettingsError, GitError, OSError) as error:
        print(f"{RULE}: {error}", file=sys.stderr)
        return 1
    paths = argv or scope.production
    findings: list[str] = []
    for path in paths:
        if not (scope.root / path).is_file():
            findings.append(f"{path}: {RULE}: no such production source; pass an existing path")
        else:
            findings.extend(source_findings(scope, path))
    if not argv:
        findings.extend(test_only_findings(scope))
    for finding in findings:
        print(finding, file=sys.stderr)
    print(
        f"gates.test_evidence.production_test_hooks: {len(paths)} files, "
        f"{len(findings)} violations",
        file=sys.stderr,
    )
    return 1 if findings else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
