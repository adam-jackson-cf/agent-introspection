from __future__ import annotations

import re
import sys
import tomllib
from collections.abc import Iterator
from pathlib import Path

SIGNAL_TOML = Path("src/agent_introspection/facts/sql/signal_support.toml")
DASHBOARD_SRC = Path("dashboard/src")
DASHBOARD_VIEWS = DASHBOARD_SRC / "views"
OVERVIEW_MODEL = DASHBOARD_VIEWS / "overview/model.ts"
SERVER_VIEWS = Path("dashboard/server/views.ts")
SERVER_PIPELINE = Path("dashboard/server/pipeline.ts")
FACTS_TABLES_SQL = (
    Path("src/agent_introspection/facts/sql/001_tables.sql"),
    Path("src/agent_introspection/facts/sql/006_rollups.sql"),
)
FACTS_PKG = Path("src/agent_introspection/facts")
PRODUCERS_PY = Path("src/agent_introspection/host/producers.py")
TELEMETRY_DIR = Path("telemetry")

_STRIP_SIGNALS_RE = re.compile(r"signals=\{\[\s*([^\]]+)\s*\]\}", re.DOTALL)
_SIGNAL_CALL_RE = re.compile(
    r"(?:notApplicable|signalCoverageNote|isSignalNotEmitted|supportForSignal)"
    r"\([^)]*[\"']([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)[\"']"
)
_SIGNAL_LITERAL_RE = re.compile(r"[\"']([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)[\"']")
_CALENDAR_COPY_RE = re.compile(r"\b(?:Prior 42d|prior 42-day|14d vs\.? 42d|Trailing 14d)\b")
_AE19_RE = re.compile(r"\bAE-19\b")
_NULL_SENTINEL_RE = re.compile(r"\?\?\s*-1\b")
_SORT_FN_RE = re.compile(
    r"(?:function\s+compare\w*|\.(?:sort|toSorted)\s*\()[\s\S]{0,600}",
)
_THEME_ID_RE = re.compile(r"[\"'](TH-\d{2})[\"']")
_CREATE_TABLE_RE = re.compile(
    r"CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+introspection\.([a-z0-9_]+)", re.IGNORECASE
)
_INTERNAL_SERVICE_RE = re.compile(
    r"(?:service\.name|SERVICE_NAME)[^\n\"']{0,40}[\"'](agent-introspection(?:-[a-z0-9-]+)?)[\"']"
)
_CSS_FORBIDDEN_HIDDEN_RE = re.compile(
    r"(\.highlight-dl-row\s+dt|\.highlight-meta-dd)[^{]*\{[^}]*overflow\s*:\s*hidden",
    re.DOTALL,
)
_PANEL_POPOVER_BLOCK_RE = re.compile(r"\.panel-popover\s*\{([^}]*)\}", re.DOTALL)


def _line_no(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def _line_text(text: str, pos: int) -> str:
    start = text.rfind("\n", 0, pos) + 1
    end = text.find("\n", pos)
    return text[start : len(text) if end < 0 else end]


def _load_valid_signals() -> set[str]:
    data = tomllib.loads(SIGNAL_TOML.read_text(encoding="utf-8"))
    return {str(s["id"]) for s in data.get("signal", [])} | {
        str(s["id"]) for s in data.get("excluded", [])
    }


def _check_signal_refs(valid_signals: set[str]) -> Iterator[str]:
    for path in sorted(DASHBOARD_SRC.rglob("*.ts*")):
        if ".test." in path.name:
            continue
        text = path.read_text(encoding="utf-8")
        for block in _STRIP_SIGNALS_RE.finditer(text):
            for lit in _SIGNAL_LITERAL_RE.finditer(block.group(1)):
                sig = lit.group(1)
                if sig not in valid_signals:
                    yield f"{path}:{_line_no(text, block.start())}: unknown signal ID {sig!r}"
        for call in _SIGNAL_CALL_RE.finditer(text):
            sig = call.group(1)
            if sig not in valid_signals:
                yield f"{path}:{_line_no(text, call.start())}: unknown signal ID {sig!r}"


def _check_theme_copy_completeness() -> Iterator[str]:
    if not SERVER_VIEWS.is_file() or not OVERVIEW_MODEL.is_file():
        return
    server_themes = set(_THEME_ID_RE.findall(SERVER_VIEWS.read_text(encoding="utf-8")))
    model_text = OVERVIEW_MODEL.read_text(encoding="utf-8")
    copy_match = re.search(r"export\s+const\s+THEME_COPY[\s\S]*?\n\};", model_text)
    if copy_match is None:
        yield f"{OVERVIEW_MODEL}:1: THEME_COPY table not found"
        return
    model_themes = set(_THEME_ID_RE.findall(copy_match.group(0)))
    for missing in sorted(server_themes - model_themes):
        yield f"{OVERVIEW_MODEL}:1: THEME_COPY is missing theme ID {missing!r}"


def _check_view_ui_hygiene() -> Iterator[str]:
    for path in sorted(DASHBOARD_VIEWS.rglob("*.ts*")):
        if ".test." in path.name:
            continue
        text = path.read_text(encoding="utf-8")
        for m in _CALENDAR_COPY_RE.finditer(text):
            line = _line_text(text, m.start())
            if line.lstrip().startswith("//") or "ui-lint: allow(calendar-copy)" in line:
                continue
            yield (
                f"{path}:{_line_no(text, m.start())}: hardcoded calendar baseline copy "
                f"{m.group(0)!r}; use windowBaselineLabels()"
            )
        for m in _AE19_RE.finditer(text):
            line = _line_text(text, m.start())
            stripped = line.lstrip()
            if stripped.startswith(("//", "*", "/*")) or "ui-lint: allow(ae19)" in line:
                continue
            yield f"{path}:{_line_no(text, m.start())}: internal 'AE-19' code leaked in view copy"
        for block in _SORT_FN_RE.finditer(text):
            for m in _NULL_SENTINEL_RE.finditer(block.group(0)):
                pos = block.start() + m.start()
                line = _line_text(text, pos)
                if "ui-lint: allow(null-sentinel)" in line:
                    continue
                yield (
                    f"{path}:{_line_no(text, pos)}: '?? -1' inside comparator sorts nulls first "
                    "on ascending; use compareNullableNumber()"
                )


def _check_css_safety() -> Iterator[str]:
    popover_blocks: list[tuple[Path, int, str]] = []
    for path in sorted(DASHBOARD_SRC.rglob("*.css")):
        text = path.read_text(encoding="utf-8")
        for m in _CSS_FORBIDDEN_HIDDEN_RE.finditer(text):
            yield (
                f"{path}:{_line_no(text, m.start())}: {m.group(1)} must not set overflow: hidden "
                "(clips HoverTip tooltips and right-aligned text)"
            )
        for m in _PANEL_POPOVER_BLOCK_RE.finditer(text):
            popover_blocks.append((path, _line_no(text, m.start()), m.group(1)))
    if popover_blocks:
        combined = "\n".join(body for _, _, body in popover_blocks)
        if "max-height" not in combined or "overflow-y" not in combined:
            path, line, _ = popover_blocks[0]
            yield f"{path}:{line}: .panel-popover must define max-height and overflow-y: auto"


def _check_schema_and_service_completeness() -> Iterator[str]:
    facts_text = "\n".join(py.read_text(encoding="utf-8") for py in sorted(FACTS_PKG.glob("*.py")))
    pipeline_text = SERVER_PIPELINE.read_text(encoding="utf-8")
    raw_tables = {"spans", "logs", "hook_events", "canonical_events"}
    for sql_file in FACTS_TABLES_SQL:
        text = sql_file.read_text(encoding="utf-8")
        for match in _CREATE_TABLE_RE.finditer(text):
            table = match.group(1)
            if table not in facts_text:
                yield (
                    f"{FACTS_PKG}:1: persistent table introspection.{table} missing from facts pkg"
                )
            if table in raw_tables and table not in pipeline_text:
                yield (
                    f"{SERVER_PIPELINE}:1: raw table introspection.{table} "
                    "missing from pipeline audit"
                )
    producers_text = PRODUCERS_PY.read_text(encoding="utf-8")
    seen_services: set[str] = set()
    for ts_file in sorted(TELEMETRY_DIR.rglob("*.ts")):
        if ts_file.name.endswith(".test.ts"):
            continue
        seen_services.update(_INTERNAL_SERVICE_RE.findall(ts_file.read_text(encoding="utf-8")))
    for svc in sorted(seen_services):
        if svc not in producers_text:
            yield f"{PRODUCERS_PY}:1: internal OTel service {svc!r} not registered in producers.py"


def check_all() -> list[str]:
    valid_signals = _load_valid_signals()
    return [
        *_check_signal_refs(valid_signals),
        *_check_theme_copy_completeness(),
        *_check_view_ui_hygiene(),
        *_check_css_safety(),
        *_check_schema_and_service_completeness(),
    ]


def main() -> int:
    violations = check_all()
    if violations:
        print("\n".join(violations), file=sys.stderr)
    else:
        print("checks.signal_refs: registry, UI copy/sort, CSS, and schema checks passed")
    return int(bool(violations))


if __name__ == "__main__":
    raise SystemExit(main())
