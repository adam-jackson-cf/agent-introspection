"""ClickHouse SQL schema-catalog validator powered by sqlglot."""

from __future__ import annotations

import sys
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import sqlglot
from sqlglot import exp
from sqlglot.errors import SqlglotError

from agent_introspection.facts import schema as facts_schema
from checks._sql_extract import (
    PLACEHOLDER_COL,
    clean_clickhouse,
    extract_python_sql,
    extract_ts_sql,
    normalize_sql_fragments,
)

DASHBOARD_SQL_FILES: tuple[Path, ...] = (
    Path("dashboard/server/views.ts"),
    Path("dashboard/server/pipeline.ts"),
)
DIAGNOSIS_DIR = Path("src/agent_introspection/diagnosis")
FACTS_SQL_DIR = Path("src/agent_introspection/facts/sql")
DDL_FILES: tuple[str, ...] = (
    "001_tables.sql",
    "002_registry.sql",
    "002_snapshots.sql",
    "006_rollups.sql",
)


@dataclass(frozen=True)
class _Scope:
    known: dict[str, str]
    other: frozenset[str]
    scalars: frozenset[str]
    source: str
    line: int


@dataclass(frozen=True)
class _SelectContext:
    scope: _Scope
    local_known: dict[str, str]
    has_other_src: bool
    visible_aliases: frozenset[str]
    catalog: dict[str, frozenset[str]]


def _leftmost_select(node: exp.Expression) -> exp.Select | None:
    cur: exp.Expression | None = node
    while isinstance(cur, (exp.Union, exp.Subquery)):
        cur = cur.this
    return cur if isinstance(cur, exp.Select) else None


def _unwrap_source(src: exp.Expression) -> exp.Expression:
    while isinstance(src, exp.Final) and src.this is not None:
        src = src.this
    return src


def _select_sources(sel: exp.Select) -> list[exp.Expression]:
    sources: list[exp.Expression] = []
    from_ = sel.args.get("from_")
    if isinstance(from_, exp.From) and from_.this is not None:
        sources.append(_unwrap_source(from_.this))
    for join in sel.args.get("joins") or []:
        if isinstance(join, exp.Join) and join.this is not None:
            sources.append(_unwrap_source(join.this))
    return sources


def _source_columns(
    src: exp.Expression | None,
    catalog: dict[str, set[str]],
    ctes: dict[str, set[str]],
) -> set[str]:
    if isinstance(src, exp.Subquery) and src.this is not None:
        return _query_output_columns(src.this, catalog, ctes)
    if isinstance(src, exp.Table):
        if not src.db and src.name in ctes:
            return set(ctes[src.name])
        if src.db in ("", "introspection") and src.name in catalog:
            return set(catalog[src.name])
    return set()


def _collect_ctes(
    node: exp.Expression,
    catalog: dict[str, set[str]],
    base: dict[str, set[str]],
) -> dict[str, set[str]]:
    ctes = dict(base)
    with_ = node.args.get("with_")
    if isinstance(with_, exp.With):
        for cte in with_.expressions:
            if isinstance(cte, exp.CTE) and cte.this is not None:
                ctes[cte.alias_or_name] = _query_output_columns(cte.this, catalog, ctes)
    return ctes


def _project_columns(
    expressions: Sequence[exp.Expression],
    sources: dict[str, set[str]],
    all_src: set[str],
) -> set[str]:
    out: set[str] = set()
    for expr in expressions:
        if isinstance(expr, exp.Star):
            out |= all_src
        elif isinstance(expr, exp.Column) and isinstance(expr.this, exp.Star):
            out |= sources.get(expr.table, set())
        elif expr.alias_or_name:
            out.add(expr.alias_or_name)
    return out


def _query_output_columns(
    node: exp.Expression,
    catalog: dict[str, set[str]],
    outer_ctes: dict[str, set[str]] | None = None,
) -> set[str]:
    ctes = _collect_ctes(node, catalog, outer_ctes or {})
    sel = _leftmost_select(node)
    if sel is None:
        return set()
    if sel is not node:
        ctes = _collect_ctes(sel, catalog, ctes)
    sources: dict[str, set[str]] = {}
    all_src: set[str] = set()
    for src in _select_sources(sel):
        cols = _source_columns(src, catalog, ctes)
        all_src |= cols
        sources[src.alias_or_name] = cols
    return _project_columns(sel.expressions, sources, all_src)


def _ingest_ddl(sql_text: str, catalog: dict[str, set[str]]) -> None:
    for stmt in sqlglot.parse(clean_clickhouse(sql_text), read="clickhouse"):
        if (
            isinstance(stmt, exp.Create)
            and isinstance(stmt.this, exp.Schema)
            and isinstance(stmt.this.this, exp.Table)
            and stmt.this.this.db in ("", "introspection")
        ):
            cols = {c.name for c in stmt.this.expressions if isinstance(c, exp.ColumnDef)}
            catalog.setdefault(stmt.this.this.name, set()).update(cols)
        elif (
            isinstance(stmt, exp.Alter)
            and isinstance(stmt.this, exp.Table)
            and stmt.this.db in ("", "introspection")
        ):
            cols = {a.name for a in stmt.args.get("actions") or [] if isinstance(a, exp.ColumnDef)}
            catalog.setdefault(stmt.this.name, set()).update(cols)


def _ingest_views(sql_text: str, catalog: dict[str, set[str]]) -> None:
    for stmt in sqlglot.parse(clean_clickhouse(sql_text), read="clickhouse"):
        if (
            isinstance(stmt, exp.Create)
            and isinstance(stmt.this, exp.Table)
            and stmt.expression is not None
            and stmt.this.db in ("", "introspection")
        ):
            catalog[stmt.this.name] = _query_output_columns(stmt.expression, catalog)


@cache
def build_catalog() -> dict[str, frozenset[str]]:
    """Build the authoritative ClickHouse introspection.* table/view column catalog."""
    catalog: dict[str, set[str]] = {}
    for filename in DDL_FILES:
        path = FACTS_SQL_DIR / filename
        if path.is_file():
            _ingest_ddl(path.read_text(encoding="utf-8"), catalog)
    for views_file in facts_schema.VIEW_FILES:
        _ingest_views(facts_schema.render_view_sql(views_file), catalog)
    # store.session_buckets_cache_statements() creates session_buckets_cache from session_buckets.
    if "session_buckets" in catalog:
        catalog["session_buckets_cache"] = set(catalog["session_buckets"])
    for snap in facts_schema.SNAPSHOTS:
        if snap.view in catalog:
            for suffix in ("_snapshot", "_history", "_recent"):
                catalog[f"{snap.view}{suffix}"] = set(catalog[snap.view])
    return {name: frozenset(cols) for name, cols in catalog.items()}


def _check_qualified_column(
    tbl: str, name: str, ctx: _SelectContext, lambdas: frozenset[str]
) -> str | None:
    scope = ctx.scope
    if tbl in lambdas or name.isdigit() or tbl in scope.other or tbl not in scope.known:
        return None
    target = scope.known[tbl]
    if name in ctx.catalog[target]:
        return None
    return f"{scope.source}:{scope.line}: unknown column {tbl}.{name} on introspection.{target}"


def _check_column_ref(col: exp.Column, ctx: _SelectContext, lambdas: frozenset[str]) -> str | None:
    if isinstance(col.this, exp.Star) or not col.name or col.name == PLACEHOLDER_COL:
        return None
    if col.table:
        return _check_qualified_column(col.table, col.name, ctx, lambdas)
    name = col.name
    if name in lambdas or name in ctx.visible_aliases or not ctx.local_known or ctx.has_other_src:
        return None
    allowed = frozenset().union(*(ctx.catalog[t] for t in ctx.local_known.values()))
    if name in allowed:
        return None
    tables = ", ".join(sorted(set(ctx.local_known.values())))
    return f"{ctx.scope.source}:{ctx.scope.line}: unknown column {name} on introspection.{tables}"


def _walk_select_node(
    node: exp.Expression, ctx: _SelectContext, lambdas: frozenset[str], issues: list[str]
) -> None:
    if isinstance(node, exp.Lambda):
        params = {p.name for p in node.expressions if isinstance(p, exp.Identifier)}
        if node.this is not None:
            _walk_select_node(node.this, ctx, lambdas | params, issues)
        return
    if isinstance(node, (exp.Select, exp.Union)):
        issues.extend(_validate_expr(node, ctx.catalog, ctx.scope))
        return
    if isinstance(node, exp.Column):
        if issue := _check_column_ref(node, ctx, lambdas):
            issues.append(issue)
        return
    for child in node.iter_expressions():
        _walk_select_node(child, ctx, lambdas, issues)


def _validate_with_clause(
    sel: exp.Select, catalog: dict[str, frozenset[str]], outer: _Scope
) -> tuple[set[str], list[str]]:
    scalars = set(outer.scalars)
    issues: list[str] = []
    with_ = sel.args.get("with_")
    if isinstance(with_, exp.With):
        for cte in with_.expressions:
            if not isinstance(cte, exp.CTE) or cte.this is None:
                continue
            if isinstance(cte.this, (exp.Select, exp.Union, exp.Subquery)):
                cte_scope = _Scope({}, frozenset(), frozenset(scalars), outer.source, outer.line)
                issues.extend(_validate_expr(cte.this, catalog, cte_scope))
            else:
                scalars.add(cte.alias_or_name)
    return scalars, issues


def _bind_select_sources(
    sel: exp.Select,
    catalog: dict[str, frozenset[str]],
    outer: _Scope,
    scalars: set[str],
) -> tuple[dict[str, str], set[str], dict[str, str], bool, list[str]]:
    known, other = dict(outer.known), set(outer.other)
    local_known: dict[str, str] = {}
    has_other = False
    issues: list[str] = []
    for src in _select_sources(sel):
        if isinstance(src, exp.Table) and src.db == "introspection" and src.name in catalog:
            alias = src.alias_or_name
            local_known[alias] = src.name
            known[alias] = src.name
            other.discard(alias)
            continue
        has_other = True
        if alias := src.alias_or_name:
            other.add(alias)
            known.pop(alias, None)
        if isinstance(src, exp.Subquery) and src.this is not None:
            sub_scope = _Scope(
                known, frozenset(other), frozenset(scalars), outer.source, outer.line
            )
            issues.extend(_validate_expr(src.this, catalog, sub_scope))
    return known, other, local_known, has_other, issues


def _has_dynamic_projection(sel: exp.Select) -> bool:
    for expr in sel.expressions:
        if isinstance(expr, exp.Literal) and expr.is_int and expr.this == "1":
            return True
        if isinstance(expr, exp.Alias) and expr.alias == "__placeholder_expr__":
            return True
    return False


def _validate_select(
    sel: exp.Select, catalog: dict[str, frozenset[str]], outer: _Scope
) -> list[str]:
    scalars, issues = _validate_with_clause(sel, catalog, outer)
    known, other, local_known, has_other, src_issues = _bind_select_sources(
        sel, catalog, outer, scalars
    )
    issues.extend(src_issues)
    select_aliases = {e.alias for e in sel.expressions if isinstance(e, exp.Alias) and e.alias}
    inner_scope = _Scope(known, frozenset(other), frozenset(scalars), outer.source, outer.line)
    ctx = _SelectContext(
        scope=inner_scope,
        local_known=local_known,
        has_other_src=has_other,
        visible_aliases=frozenset(select_aliases | scalars),
        catalog=catalog,
    )
    post_ctx = (
        _SelectContext(inner_scope, local_known, True, ctx.visible_aliases, catalog)
        if _has_dynamic_projection(sel)
        else ctx
    )
    for key, val in sel.args.items():
        if key in ("from_", "joins", "with_"):
            continue
        node_ctx = post_ctx if key in ("having", "group", "order") else ctx
        for item in val if isinstance(val, list) else [val]:
            if isinstance(item, exp.Expression):
                _walk_select_node(item, node_ctx, frozenset(), issues)
    for join in sel.args.get("joins") or []:
        if isinstance(join, exp.Join) and isinstance(join.args.get("on"), exp.Expression):
            _walk_select_node(join.args["on"], ctx, frozenset(), issues)
    return issues


def _validate_expr(node: exp.Expr, catalog: dict[str, frozenset[str]], scope: _Scope) -> list[str]:
    if isinstance(node, exp.Select):
        return _validate_select(node, catalog, scope)
    if isinstance(node, exp.Union):
        left = _validate_expr(node.this, catalog, scope) if node.this is not None else []
        right = (
            _validate_expr(node.expression, catalog, scope) if node.expression is not None else []
        )
        return [*left, *right]
    if isinstance(node, exp.Subquery) and node.this is not None:
        return _validate_expr(node.this, catalog, scope)
    return []


def _parse_clickhouse(sql: str) -> list[exp.Expr | None]:
    normalized = normalize_sql_fragments(sql)
    try:
        return sqlglot.parse(normalized, read="clickhouse")
    except SqlglotError:
        stripped = normalized.strip()
        if not (stripped.upper().startswith("WITH ") and stripped.endswith(")")):
            return []
        try:
            return sqlglot.parse(f"{normalized}\nSELECT 1", read="clickhouse")
        except SqlglotError:
            return []


def check_sql_text(
    sql: str,
    catalog: dict[str, frozenset[str]] | None = None,
    *,
    source: str = "<sql>",
    line: int = 1,
) -> list[str]:
    """Parse and validate a ClickHouse SQL string against the schema catalog."""
    schema_catalog = build_catalog() if catalog is None else catalog
    statements = _parse_clickhouse(sql)
    scope = _Scope({}, frozenset(), frozenset(), source, line)
    return [
        issue
        for stmt in statements
        if stmt is not None
        for issue in _validate_expr(stmt, schema_catalog, scope)
    ]


def _check_file(path: Path, catalog: dict[str, frozenset[str]]) -> list[str]:
    if not path.is_file():
        return []
    if path.suffix in (".ts", ".tsx", ".mts", ".cts"):
        return [
            issue
            for line, sql in extract_ts_sql(path)
            for issue in check_sql_text(sql, catalog, source=str(path), line=line)
        ]
    if path.suffix == ".py":
        return [
            issue
            for line, raw in extract_python_sql(path)
            for issue in check_sql_text(raw, catalog, source=str(path), line=line)
        ]
    if path.suffix == ".sql":
        return check_sql_text(path.read_text(encoding="utf-8"), catalog, source=str(path), line=1)
    return []


def default_paths() -> list[Path]:
    paths: list[Path] = list(DASHBOARD_SQL_FILES)
    if DIAGNOSIS_DIR.is_dir():
        paths.extend(sorted(DIAGNOSIS_DIR.glob("*.py")))
    return paths


def check_paths(
    paths: Iterable[Path],
    catalog: dict[str, frozenset[str]] | None = None,
) -> list[str]:
    schema_catalog = build_catalog() if catalog is None else catalog
    return [issue for path in paths for issue in _check_file(path, schema_catalog)]


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    paths = [Path(arg) for arg in args] if args else default_paths()
    violations = check_paths(paths)
    if violations:
        print("\n".join(violations), file=sys.stderr)
    else:
        print(f"checks.sql_schema: {len(paths)} files, 0 violations")
    return int(bool(violations))


if __name__ == "__main__":
    raise SystemExit(main())
