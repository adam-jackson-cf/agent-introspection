from __future__ import annotations

import ast
import re
import sys
from collections.abc import Iterator
from pathlib import Path

PACKAGE = "agent_introspection"
PACKAGE_ROOT = Path("src") / PACKAGE
TELEMETRY_ROOT = Path("telemetry")

PYTHON_TIERS = frozenset({"foundation", "facts", "diagnosis", "host", "cli"})
ALLOWED_TIER_IMPORTS: dict[str, frozenset[str]] = {
    "foundation": frozenset({"foundation"}),
    "facts": frozenset({"foundation", "facts"}),
    "diagnosis": frozenset({"foundation", "facts", "diagnosis"}),
    "host": frozenset({"foundation", "facts", "host"}),
    "cli": PYTHON_TIERS,
}
FOUNDATION_INTERNAL_ALLOWLIST: frozenset[tuple[str, str]] = frozenset({("egress", "redact")})

_TS_IMPORT_RE = re.compile(
    r"""(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']"""
)
_RAW_CLI_JSON_PRINT_RE = re.compile(r"\bprint\s*\(\s*json\.dumps\s*\(")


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


def _check_python_edge(
    path: Path, line: int, source_parts: tuple[str, ...], target_parts: tuple[str, ...], name: str
) -> str | None:
    source_tier = source_parts[0]
    target_tier = target_parts[0]
    if target_tier not in PYTHON_TIERS:
        return None
    if target_tier not in ALLOWED_TIER_IMPORTS[source_tier]:
        return (
            f"{path}:{line}: {source_tier}-tier module must not import "
            f"{target_tier}-tier module {name}"
        )
    if (
        source_tier == "foundation"
        and len(source_parts) >= 2
        and len(target_parts) >= 2
        and source_parts[1] != "__init__"
        and target_parts[1] != source_parts[1]
        and (source_parts[1], target_parts[1]) not in FOUNDATION_INTERNAL_ALLOWLIST
    ):
        return f"{path}:{line}: foundation module must be independent of {name}"
    return None


def _violations(path: Path, package_root: Path = PACKAGE_ROOT) -> Iterator[str]:
    parts = path.relative_to(package_root).with_suffix("").parts
    if parts == ("__init__",):
        return
    if len(parts) < 2 or parts[0] not in PYTHON_TIERS:
        yield (
            f"{path}:1: Python modules under {PACKAGE}/ must live in a tier folder "
            f"({', '.join(sorted(PYTHON_TIERS))})"
        )
        return
    package = ".".join((PACKAGE, *parts[:-1]))
    raw = path.read_bytes()
    if parts[0] == "cli" and parts[1] != "app":
        text = raw.decode("utf-8")
        for match in _RAW_CLI_JSON_PRINT_RE.finditer(text):
            line = text.count("\n", 0, match.start()) + 1
            yield (
                f"{path}:{line}: CLI module must return payloads via cli/app.py egress gate "
                "instead of raw print(json.dumps(...))"
            )
    for name, line in _imported_modules(ast.parse(raw, filename=str(path)), package):
        root, _, remainder = name.partition(".")
        if root != PACKAGE or not remainder:
            continue
        target_parts = tuple(remainder.split("."))
        violation = _check_python_edge(path, line, parts, target_parts, name)
        if violation is not None:
            yield violation


def _is_telemetry_test(path: Path) -> bool:
    return path.name.endswith(".test.ts") or path.name == "support.ts"


def _ts_violations(path: Path, telemetry_root: Path = TELEMETRY_ROOT) -> Iterator[str]:
    if _is_telemetry_test(path):
        return
    rel = path.relative_to(telemetry_root)
    if len(rel.parts) < 2:
        return
    source_tier = rel.parts[0]
    if source_tier not in ("protocol", "relay", "gateway"):
        return
    text = path.read_text(encoding="utf-8")
    for match in _TS_IMPORT_RE.finditer(text):
        spec = match.group(1)
        if not spec.startswith("."):
            continue
        resolved = (path.parent / spec).resolve()
        try:
            target_rel = resolved.relative_to(telemetry_root.resolve())
        except ValueError:
            line = text.count("\n", 0, match.start()) + 1
            yield f"{path}:{line}: telemetry module must not import outside telemetry/ ({spec})"
            continue
        target_tier = target_rel.parts[0] if target_rel.parts else ""
        line = text.count("\n", 0, match.start()) + 1
        if source_tier == "protocol" and target_tier != "protocol":
            yield f"{path}:{line}: telemetry/protocol must not import {target_tier} ({spec})"
        elif source_tier == "relay" and target_tier == "gateway":
            yield f"{path}:{line}: telemetry/relay must not import sibling gateway ({spec})"
        elif source_tier == "gateway" and target_tier == "relay":
            yield f"{path}:{line}: telemetry/gateway must not import sibling relay ({spec})"


def main() -> int:
    if len(sys.argv) > 1:
        paths = [Path(arg) for arg in sys.argv[1:]]
        py_paths = [p for p in paths if p.suffix == ".py"]
        ts_paths = [p for p in paths if p.suffix == ".ts" and TELEMETRY_ROOT in p.parents]
    else:
        py_paths = sorted(PACKAGE_ROOT.rglob("*.py"))
        ts_paths = sorted(TELEMETRY_ROOT.rglob("*.ts")) if TELEMETRY_ROOT.is_dir() else []
    violations = [
        *(violation for path in py_paths for violation in _violations(path)),
        *(violation for path in ts_paths for violation in _ts_violations(path)),
    ]
    if violations:
        print("\n".join(violations), file=sys.stderr)
    else:
        print("Architecture import boundaries passed")
    return int(bool(violations))


if __name__ == "__main__":
    raise SystemExit(main())
