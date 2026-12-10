from __future__ import annotations

import ast
import sys
from collections.abc import Iterator
from pathlib import Path

PACKAGE = "agent_introspection"
PACKAGE_ROOT = Path("src") / PACKAGE
FOUNDATION = frozenset({
    "command_shape",
    "config",
    "diagnose_stats",
    "json_types",
    "redact",
})
FACTS_LAYER = frozenset({
    "facts",
    "facts_backup",
    "facts_http",
    "facts_registry",
    "facts_rollups",
    "facts_schema",
    "classify",
    "error_clustering",
    "inbox",
    "probes",
    "probe_fixtures",
    "project_buckets",
    "project_buckets_sql",
})
DIAGNOSIS_LAYER = frozenset({"analysis", "diagnose"})
CLI_IMPORTS: frozenset[tuple[str, str]] = frozenset()


def _is_cli(module: str) -> bool:
    return module == "cli"


def _imported_modules(tree: ast.AST, package: str) -> Iterator[tuple[str, int]]:
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name, node.lineno
        elif isinstance(node, ast.ImportFrom):
            prefix = package.split(".") if node.level else []
            parent = prefix[: len(prefix) - node.level + 1]
            module = ".".join([*parent, node.module or ""]).strip(".")
            for alias in node.names:
                yield f"{module}.{alias.name}", node.lineno


def _violations(path: Path, package_root: Path = PACKAGE_ROOT) -> Iterator[str]:
    parts = path.relative_to(package_root).with_suffix("").parts
    package = ".".join((PACKAGE, *parts[:-1]))
    for name, line in _imported_modules(ast.parse(path.read_bytes(), filename=str(path)), package):
        root, _, remainder = name.partition(".")
        target = remainder.split(".", 1)[0]
        if root != PACKAGE:
            continue
        if parts[0] in FOUNDATION and target != parts[0]:
            yield f"{path}:{line}: foundation module must be independent of {name}"
        elif parts[0] in FACTS_LAYER and target in DIAGNOSIS_LAYER:
            yield f"{path}:{line}: facts-layer module must not import diagnosis-layer module {name}"
        elif not _is_cli(parts[0]) and _is_cli(target) and (parts[0], target) not in CLI_IMPORTS:
            yield f"{path}:{line}: application module must be independent of {name}"


def main() -> int:
    paths = map(Path, sys.argv[1:]) if len(sys.argv) > 1 else sorted(PACKAGE_ROOT.rglob("*.py"))
    violations = [violation for path in paths for violation in _violations(path)]
    if violations:
        print("\n".join(violations), file=sys.stderr)
    else:
        print("Python import boundaries passed")
    return int(bool(violations))


if __name__ == "__main__":
    raise SystemExit(main())
