from __future__ import annotations

import re

from agent_introspection.facts import store as facts


def _task_diagnostics_sql() -> str:
    prefix = f"CREATE OR REPLACE VIEW {facts.DATABASE}.task_diagnostics AS"
    for statement in facts.split_statements(facts.view_file_statements("005_diagnostics.sql")[0]):
        if prefix in statement:
            return statement
    raise AssertionError("task_diagnostics view not found in 005_diagnostics.sql")


def _extract_cte(sql: str, name: str) -> str:
    pattern = rf"(?:WITH|,)\s*{name}\s+AS\s*\("
    match = re.search(pattern, sql)
    assert match is not None, f"CTE {name} not found"
    start = match.end()
    depth = 1
    index = start
    while index < len(sql) and depth > 0:
        char = sql[index]
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        index += 1
    assert depth == 0, f"unbalanced parentheses in CTE {name}"
    return sql[start : index - 1]


def _extract_outer_select_columns(sql: str) -> list[str]:
    outer = sql.rsplit("\nSELECT\n", 1)[1].split("\nFROM ", 1)[0]
    aliases: list[str] = []
    depth = 0
    current: list[str] = []
    for char in outer:
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        if char == "," and depth == 0:
            item = "".join(current).strip()
            aliases.append(item.rsplit(" AS ", 1)[-1].strip())
            current = []
        else:
            current.append(char)
    if current:
        item = "".join(current).strip()
        aliases.append(item.rsplit(" AS ", 1)[-1].strip())
    return aliases


def test_prompt_labels_adds_friction_target_columns_non_destructively() -> None:
    install = facts.install_statements()
    for statement in install:
        assert not re.search(
            r"DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?introspection\.prompt_labels\b",
            statement,
            re.IGNORECASE,
        )

    table_statements = facts.split_statements(install[0])

    def index(fragment: str) -> int:
        return next(i for i, stmt in enumerate(table_statements) if fragment in stmt)

    create_idx = index("CREATE TABLE IF NOT EXISTS introspection.prompt_labels")
    target_alter = index(
        "ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS "
        "friction_target LowCardinality(String) DEFAULT ''"
    )
    confidence_alter = index(
        "ALTER TABLE introspection.prompt_labels ADD COLUMN IF NOT EXISTS "
        "friction_target_confidence Float32 DEFAULT 0"
    )
    assert create_idx < target_alter < confidence_alter


def test_task_diagnostics_view_projects_friction_target_and_friction_target_next() -> None:
    sql = _task_diagnostics_sql()

    labels_cte = _extract_cte(sql, "labels")
    assert re.search(r"\bfriction_target\b", labels_cte)
    assert "FROM introspection.prompt_labels FINAL" in labels_cte
    assert "ASOF LEFT JOIN labels AS o" in sql
    assert "ASOF LEFT JOIN prompt_sequence_labelled AS n" in sql

    columns = _extract_outer_select_columns(sql)
    assert "friction_target" in columns
    assert "friction_target_next" in columns
    assert "v2_followup_labelled" in columns
    assert "clean_completion" not in columns
    assert "quick_follow_up" not in columns

    own_expr = re.search(
        r"if\(\s*o\.session_id != ''\s+AND o\.label_ts >= t\.start_ts - INTERVAL 5 SECOND"
        r"\s+AND o\.classifier_version >= 2,\s*toString\(o\.friction_target\),\s*''\s*\)"
        r"\s*\)\s+AS friction_target",
        sql,
    )
    assert own_expr is not None
    next_expr = re.search(
        r"if\(\s*n\.has_label = 1\s+AND n\.session_id != ''"
        r"\s+AND n\.label_ts <= t\.end_ts \+ INTERVAL 60 MINUTE"
        r"\s+AND n\.classifier_version >= 2,\s*toString\(n\.friction_target\),\s*''\s*\)"
        r"\s*\)\s+AS friction_target_next",
        sql,
    )
    assert next_expr is not None


def test_verify_statements_include_friction_target_ddl_and_view_in_scratch_db() -> None:
    statements = facts.verify_statements()
    joined = "\n".join(statements)

    assert not re.search(r"\bintrospection[.;]", joined)
    assert "ADD COLUMN IF NOT EXISTS friction_target LowCardinality(String) DEFAULT ''" in joined
    assert "ADD COLUMN IF NOT EXISTS friction_target_confidence Float32 DEFAULT 0" in joined
    assert "AS friction_target_next" in joined
