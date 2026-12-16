"""SQL snippet extraction and ClickHouse placeholder normalization for checks.sql_schema."""

from __future__ import annotations

import ast
import re
from pathlib import Path

_DOLLAR_IDENT_RE = re.compile(r"([A-Za-z0-9_]+)\$\$([A-Za-z0-9_]+)")
_CH_PARAM_RE = re.compile(r"\{[A-Za-z_][A-Za-z0-9_]*:[^}]+\}")
_TS_TABLE_CONST_RE = re.compile(r'const\s+([A-Z0-9_]+)\s*=\s*"(introspection\.[a-z0-9_]+)"')
_SQL_SELECT_RE = re.compile(r"\bSELECT\b", re.IGNORECASE)
_SQL_FROM_RE = re.compile(r"\bFROM\b", re.IGNORECASE)
_WITH_PLACEHOLDER_COMMA_RE = re.compile(r"\bWITH\s+1\s*,", re.IGNORECASE)
_WITH_PLACEHOLDER_CTE_RE = re.compile(
    r"\bWITH\s+1\s*\n\s*([A-Za-z_][A-Za-z0-9_]*\s+AS\s*\()",
    re.IGNORECASE,
)
_LEADING_PLACEHOLDER_SELECT_RE = re.compile(r"^\s*1\s+(?=SELECT\b)", re.IGNORECASE)
_MIDDLE_PLACEHOLDER_LINE_RE = re.compile(r"(,\s*\n\s*)1(\s*\n\s*[A-Za-z_(])")
_FROM_PLACEHOLDER_RE = re.compile(r"\b(FROM|JOIN)\s+1\b", re.IGNORECASE)
_REGEX_PREV_TOKENS = frozenset({"", "(", "=", ",", ":", "[", "{", ";", "!", "?", "&", "|", "\n"})
PLACEHOLDER_COL = "__placeholder_col__"


def clean_clickhouse(sql: str) -> str:
    """Rewrite ClickHouse `$$` identifiers so sqlglot tokenizes them as identifiers."""
    return _DOLLAR_IDENT_RE.sub(r"\1__\2", sql)


def normalize_sql_fragments(sql: str) -> str:
    """Normalize ClickHouse `{param:Type}` placeholders and template glue into valid SQL."""
    sql = _CH_PARAM_RE.sub("1", sql)
    sql = _WITH_PLACEHOLDER_COMMA_RE.sub("WITH __c0 AS (SELECT 1),", sql)
    sql = _WITH_PLACEHOLDER_CTE_RE.sub(r"WITH \1", sql)
    sql = _LEADING_PLACEHOLDER_SELECT_RE.sub("", sql)
    sql = _MIDDLE_PLACEHOLDER_LINE_RE.sub(r"\g<1>1 AS __placeholder_expr__,\g<2>", sql)
    sql = _FROM_PLACEHOLDER_RE.sub(r"\1 __placeholder_tbl__", sql)
    return clean_clickhouse(sql)


def _skip_quoted(text: str, idx: int) -> int:
    quote, n = text[idx], len(text)
    idx += 1
    while idx < n and text[idx] != quote:
        idx += 2 if text[idx] == "\\" else 1
    return idx + 1


def _skip_regex(text: str, idx: int) -> int:
    idx, n, in_class = idx + 1, len(text), False
    while idx < n:
        ch = text[idx]
        if ch == "\\":
            idx += 2
            continue
        if ch == "[":
            in_class = True
        elif ch == "]":
            in_class = False
        elif ch == "/" and not in_class:
            return idx + 1
        elif ch == "\n":
            return idx
        idx += 1
    return idx


def _skip_comment(text: str, idx: int) -> int:
    n = len(text)
    if text[idx : idx + 2] == "//":
        nl = text.find("\n", idx)
        return n if nl < 0 else nl + 1
    end = text.find("*/", idx + 2)
    return n if end < 0 else end + 2


def _scan_ts_interp(text: str, start: int) -> int:
    depth, idx, n = 1, start + 2, len(text)
    while idx < n and depth > 0:
        ch = text[idx]
        if ch in ("{", "}"):
            depth += 1 if ch == "{" else -1
            idx += 1
        elif ch in ('"', "'", "`"):
            idx = _skip_quoted(text, idx)
        else:
            idx += 1
    return idx


def _scan_ts_template(text: str, start: int) -> tuple[str, int]:
    idx, n, parts = start + 1, len(text), []
    while idx < n and text[idx] != "`":
        if text[idx] == "\\":
            parts.append(text[idx : idx + 2])
            idx += 2
        elif text[idx : idx + 2] == "${":
            end = _scan_ts_interp(text, idx)
            parts.append(text[idx:end])
            idx = end
        else:
            parts.append(text[idx])
            idx += 1
    return "".join(parts), idx + 1


def extract_ts_templates(text: str) -> list[tuple[int, str]]:
    """Extract (line_number, template_body) pairs from TypeScript source."""
    templates: list[tuple[int, str]] = []
    idx, n, prev = 0, len(text), ""
    while idx < n:
        ch = text[idx]
        if ch == "/" and text[idx + 1 : idx + 2] in ("/", "*"):
            idx = _skip_comment(text, idx)
        elif ch == "/" and prev in _REGEX_PREV_TOKENS:
            idx, prev = _skip_regex(text, idx), "/"
        elif ch in ('"', "'"):
            idx, prev = _skip_quoted(text, idx), ch
        elif ch == "`":
            line = text.count("\n", 0, idx) + 1
            body, idx = _scan_ts_template(text, idx)
            templates.append((line, body))
            prev = "`"
        else:
            if not ch.isspace():
                prev = ch
            idx += 1
    return templates


def _normalize_ts_sql(raw: str, table_consts: dict[str, str]) -> str:
    text = _CH_PARAM_RE.sub("1", raw)
    out: list[str] = []
    idx, n = 0, len(text)
    while idx < n:
        if text[idx : idx + 2] == "${":
            end = _scan_ts_interp(text, idx)
            expr = text[idx + 2 : end - 1].strip()
            nxt = text[end : end + 1]
            prev = out[-1][-1:] if out else ""
            if expr in table_consts:
                out.append(table_consts[expr])
            elif (nxt and (nxt.isalnum() or nxt == "_")) or (prev.isalnum() or prev == "_"):
                out.append("")
            elif prev == ".":
                out.append(PLACEHOLDER_COL)
            else:
                out.append("1")
            idx = end
        else:
            out.append(text[idx])
            idx += 1
    return normalize_sql_fragments("".join(out))


def extract_ts_sql(path: Path) -> list[tuple[int, str]]:
    """Extract normalized SQL queries referencing introspection.* from a TS file."""
    text = path.read_text(encoding="utf-8")
    table_consts = dict(_TS_TABLE_CONST_RE.findall(text))
    found: list[tuple[int, str]] = []
    for line, body in extract_ts_templates(text):
        if not (_SQL_SELECT_RE.search(body) and _SQL_FROM_RE.search(body)):
            continue
        if "introspection." not in body and not any(name in body for name in table_consts):
            continue
        found.append((line, _normalize_ts_sql(body, table_consts)))
    return found


def _render_joined_str(node: ast.JoinedStr) -> str:
    parts: list[str] = []
    values = node.values
    for idx, val in enumerate(values):
        if isinstance(val, ast.Constant) and isinstance(val.value, str):
            parts.append(val.value)
            continue
        nxt = values[idx + 1] if idx + 1 < len(values) else None
        nxt_str = nxt.value if isinstance(nxt, ast.Constant) and isinstance(nxt.value, str) else ""
        prev_str = parts[-1] if parts else ""
        if nxt_str.startswith("."):
            parts.append("introspection")
        elif nxt_str[:1].isalnum() or nxt_str.startswith("_"):
            parts.append("")
        elif prev_str.endswith("."):
            parts.append(PLACEHOLDER_COL)
        else:
            parts.append("1")
    return "".join(parts)


def _render_py_str(node: ast.AST) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return _render_joined_str(node)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left, right = _render_py_str(node.left), _render_py_str(node.right)
        return None if left is None or right is None else left + right
    return None


def extract_python_sql(path: Path) -> list[tuple[int, str]]:
    """Extract SQL-like string/f-string expressions referencing introspection.* from Python."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: list[tuple[int, str]] = []
    visited: set[int] = set()

    def visit(node: ast.AST) -> None:
        if id(node) in visited:
            return
        if isinstance(node, (ast.JoinedStr, ast.BinOp, ast.Constant)):
            rendered = _render_py_str(node)
            if (
                rendered
                and "introspection." in rendered
                and _SQL_SELECT_RE.search(rendered)
                and _SQL_FROM_RE.search(rendered)
            ):
                found.append((getattr(node, "lineno", 1), rendered))
                visited.update(id(desc) for desc in ast.walk(node))
                return
        for child in ast.iter_child_nodes(node):
            visit(child)

    visit(tree)
    return found
