from __future__ import annotations

import ast
import re
import tomllib
from collections.abc import Iterable
from pathlib import Path, PurePosixPath

TS_DECLARATION = re.compile(
    r"^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?"
    r"(?:function\*?|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)",
    re.M,
)
TS_LOCAL_LIST = re.compile(r"^export\s+(?:type\s+)?\{([^}]*)\}\s*;?\s*$", re.M)
TS_DEFAULT_NAME = re.compile(r"^export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$", re.M)
TS_REEXPORT_LIST = re.compile(
    r"^export\s+(?:type\s+)?\{([^}]*)\}\s*from\s+[\"']([^\"']+)[\"']", re.M
)
TS_REEXPORT_ALL = re.compile(r"^export\s+\*\s+from\s+[\"']([^\"']+)[\"']", re.M)
TS_SUFFIXES = (".ts", ".tsx")
PACKAGE_INDEXES = frozenset({"__init__.py", "index.ts", "index.tsx"})
ENTRY_POINT_TABLES = ("scripts", "gui-scripts")

type Symbol = tuple[str, int, int]


def _list_names(body: str) -> list[str]:
    names: list[str] = []
    for item in body.split(","):
        words = item.replace("type ", " ").split()
        if words:
            names.append(words[0])
    return names


def _line(source: str, offset: int) -> int:
    return source.count("\n", 0, offset) + 1


def typescript_symbols(source: str) -> list[Symbol]:
    symbols = [(m.group(1), _line(source, m.start()), 1) for m in TS_DECLARATION.finditer(source)]
    declared = {name for name, _, _ in symbols}
    listed: dict[str, int] = {}
    for match in TS_LOCAL_LIST.finditer(source):
        for name in _list_names(match.group(1)):
            listed[name] = listed.get(name, 0) + 1
    for match in TS_DEFAULT_NAME.finditer(source):
        listed[match.group(1)] = listed.get(match.group(1), 0) + 1
    for name, mentions in listed.items():
        if name in declared:
            continue
        found = re.search(rf"\b(?:function\*?|const|let|var|class)\s+{re.escape(name)}\b", source)
        line = _line(source, found.start()) if found else 1
        symbols.append((name, line, mentions + 1))
    return symbols


def python_symbols(tree: ast.Module) -> list[Symbol]:
    symbols: list[Symbol] = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            symbols.append((node.name, node.lineno, 1))
        elif isinstance(node, ast.Assign):
            symbols.extend((t.id, node.lineno, 1) for t in node.targets if isinstance(t, ast.Name))
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            symbols.append((node.target.id, node.lineno, 1))
    return [symbol for symbol in symbols if not symbol[0].startswith("__")]


def _dunder_all(tree: ast.Module) -> list[str] | None:
    for node in tree.body:
        targets = node.targets if isinstance(node, ast.Assign) else []
        value = node.value if isinstance(node, ast.Assign) else None
        if any(isinstance(t, ast.Name) and t.id == "__all__" for t in targets) and isinstance(
            value, (ast.List, ast.Tuple)
        ):
            return [
                e.value
                for e in value.elts
                if isinstance(e, ast.Constant) and isinstance(e.value, str)
            ]
    return None


def _parse(path: Path) -> ast.Module | None:
    try:
        return ast.parse(path.read_text(encoding="utf-8"))
    except (SyntaxError, OSError, UnicodeDecodeError):
        return None


def _public_names(tree: ast.Module) -> list[str]:
    listed = _dunder_all(tree)
    if listed is not None:
        return listed
    return [name for name, _, _ in python_symbols(tree) if not name.startswith("_")]


def _python_module(
    production: set[str], package: PurePosixPath, node: ast.ImportFrom
) -> str | None:
    base = package
    for _ in range(max(node.level - 1, 0)):
        base = base.parent
    parts = (node.module or "").split(".") if node.module else []
    stem = base.joinpath(*parts) if node.level else PurePosixPath(*parts)
    for candidate in (f"{stem}.py", f"{stem}/__init__.py"):
        for path in production:
            if path == candidate or path.endswith(f"/{candidate}"):
                return path
    return None


def _python_exports(root: Path, production: set[str], path: str) -> set[str]:
    tree = _parse(root / path)
    if tree is None:
        return set()
    names = set(_dunder_all(tree) or [])
    if PurePosixPath(path).name != "__init__.py":
        return names
    for node in tree.body:
        if not isinstance(node, ast.ImportFrom):
            continue
        for alias in node.names:
            if alias.name != "*":
                names.add(alias.name)
                continue
            target = _python_module(production, PurePosixPath(path).parent, node)
            target_tree = None if target is None else _parse(root / target)
            names.update([] if target_tree is None else _public_names(target_tree))
    return names


def _typescript_module(
    production: set[str], directory: PurePosixPath, specifier: str
) -> str | None:
    if not specifier.startswith("."):
        return None
    stem = PurePosixPath(*[part for part in (directory / specifier).parts if part != "."])
    for candidate in (
        str(stem),
        *(f"{stem}{suffix}" for suffix in TS_SUFFIXES),
        f"{stem}/index.ts",
    ):
        if candidate in production:
            return candidate
    return None


def _typescript_exports(root: Path, production: set[str], path: str) -> set[str]:
    source = (root / path).read_text(encoding="utf-8")
    names = {
        name for match in TS_REEXPORT_LIST.finditer(source) for name in _list_names(match.group(1))
    }
    for match in TS_REEXPORT_ALL.finditer(source):
        target = _typescript_module(production, PurePosixPath(path).parent, match.group(1))
        if target is not None:
            names.update(
                name
                for name, _, _ in typescript_symbols((root / target).read_text(encoding="utf-8"))
            )
    return names


def _entry_points(root: Path) -> set[str]:
    manifest = root / "pyproject.toml"
    if not manifest.is_file():
        return set()
    project = tomllib.loads(manifest.read_text(encoding="utf-8")).get("project", {})
    tables = [project.get(name, {}) for name in ENTRY_POINT_TABLES]
    tables.extend(project.get("entry-points", {}).values())
    return {
        str(target).split(":")[-1].split(".")[-1].strip()
        for table in tables
        for target in table.values()
    }


def declared_exports(root: Path, production: Iterable[str]) -> set[str]:
    paths = set(production)
    names = _entry_points(root)
    for path in sorted(paths):
        if path.endswith(".py"):
            names |= _python_exports(root, paths, path)
        elif PurePosixPath(path).name in PACKAGE_INDEXES:
            names |= _typescript_exports(root, paths, path)
    return names
