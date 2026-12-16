"""Streaming local transcript parser for Antigravity CLI (`antigravity-cli`)."""

from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Mapping
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts import trace_import_rows as rows, trace_import_sanitize as san

_HARNESS: Final = "antigravity-cli"
_CWD_LINE_RE: Final = re.compile(
    r"(?:Command Working Directory:\s*|Active Workspaces:\s*\n-\s*)([^\r\n]+)"
)
_PARENT_QUERIES: Final[tuple[str, ...]] = (
    "SELECT parent_id FROM conversation_parents WHERE conversation_id = ? LIMIT 1",
    "SELECT parent_conversation_id FROM conversation_summaries WHERE conversation_id = ? LIMIT 1",
)


@dataclass(slots=True)
class _AgyPendingTool:
    call_id: str
    tool_name: str
    args: Mapping[str, Any]
    start_ts_ns: int
    step_idx: int


@dataclass(slots=True)
class _AgyTurn:
    index: int
    trace_id: str
    root_span_id: str
    start_ts_ns: int
    end_ts_ns: int
    model: str = ""
    effort: str = ""
    interrupted: bool = False
    errored: bool = False
    chat_count: int = 0
    pending_tools: list[_AgyPendingTool] = field(default_factory=list)


@dataclass(slots=True)
class _AgyCtx:
    conversation_id: str
    parent_conv_id: str
    options: rows.ParseOptions
    parsed: rows.ParsedSession
    workdir: str = ""
    turn_counter: int = 0
    current_turn: _AgyTurn | None = None
    seen_steps: set[int] = field(default_factory=set)
    last_event_ts_ns: int | None = None


def _infer_conversation_id(path: Path) -> str:
    parts = path.parts
    for idx, part in enumerate(parts):
        if part == "brain" and idx + 1 < len(parts):
            return parts[idx + 1]
    return path.parent.name if path.name == "transcript.jsonl" else path.stem


def _lookup_parent_conversation(path: Path, conversation_id: str) -> str:
    cur = path.parent
    db_path: Path | None = None
    for _ in range(8):
        candidate = cur / "conversation_summaries.db"
        if candidate.is_file():
            db_path = candidate
            break
        if cur.parent == cur:
            break
        cur = cur.parent
    if db_path is None:
        return ""
    try:
        conn = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    except sqlite3.Error:
        return ""
    with closing(conn):
        for sql in _PARENT_QUERIES:
            try:
                row = conn.execute(sql, (conversation_id,)).fetchone()
            except sqlite3.Error:
                continue
            if row and isinstance(row[0], str) and row[0].strip():
                return row[0].strip()
    return ""


def _new_turn(ctx: _AgyCtx, ts_ns: int) -> _AgyTurn:
    ctx.turn_counter += 1
    key = f"turn:{ctx.turn_counter}:{ts_ns}"
    return _AgyTurn(
        index=ctx.turn_counter,
        trace_id=rows.make_trace_id(_HARNESS, ctx.conversation_id, key),
        root_span_id=rows.make_span_id(_HARNESS, ctx.conversation_id, f"root:{key}"),
        start_ts_ns=ts_ns,
        end_ts_ns=ts_ns,
    )


def _emit_tool_span(
    ctx: _AgyCtx,
    turn: _AgyTurn,
    tool: _AgyPendingTool,
    end_ts_ns: int,
    error_text: str | None = None,
) -> None:
    if not rows.ts_in_window(end_ts_ns, ctx.options):
        return
    is_error = error_text is not None
    err_body = error_text or ""
    ctx.parsed.tool_calls += 1
    ctx.parsed.note_ts(end_ts_ns)
    info = san.canonical_args_info(tool.args)
    wd = san.sanitize_workdir(tool.args.get("Cwd") or tool.args.get("cwd") or ctx.workdir)
    sig, sig_hash = san.normalize_failure_signature(err_body) if is_error else ("", "")
    attrs_str: dict[str, str] = {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.system": "google_antigravity",
        "gen_ai.conversation.id": ctx.conversation_id,
        "gen_ai.tool.name": tool.tool_name,
        "gen_ai.tool.call.id": tool.call_id,
        "agy.tool.status": "error" if is_error else "ok",
        "agy.tool.args_hash": info.args_hash,
        "agy.tool.targets": san.targets_json(info.targets, max_json_chars=san.ATTR_STR_CHARS),
        "x.host_name": ctx.options.host_name,
    }
    if wd:
        attrs_str["agy.tool.workdir"] = wd
    if ctx.parent_conv_id:
        attrs_str["agy.parent_conversation_id"] = ctx.parent_conv_id
    if is_error and sig:
        attrs_str["agy.error.signature"] = sig
        attrs_str["agy.error.signature_hash"] = sig_hash
    attrs_num: dict[str, float] = {
        "agy.step_idx": float(tool.step_idx),
        "agy.tool.args_length": float(info.args_length),
    }
    attrs_bool: dict[str, bool] = {"agy.is_subagent": bool(ctx.parent_conv_id)}
    if tool.tool_name == "run_command" and info.shape is not None:
        attrs_str["agy.command.head"] = info.shape.head
        attrs_str["agy.command.sub"] = info.shape.sub
        attrs_str["agy.command.verification_kinds"] = json.dumps(
            list(info.shape.verification_kinds), separators=(",", ":")
        )
        attrs_num["agy.command.segments"] = float(info.shape.segments)
        attrs_bool["agy.command.gate_run"] = bool(info.shape.gate_run)
        attrs_bool["agy.command.gate_bypass"] = bool(info.gate_bypass)
    if tool.tool_name == "call_mcp_tool":
        srv = str(tool.args.get("ServerName") or "").strip()
        if srv:
            attrs_str["agy.tool.mcp_server"] = srv
    san.attach_exposure_strings(
        attrs_str,
        info.exposure or (san.detect_exposure(err_body, "error_output") if is_error else None),
        prefix="x.",
    )
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=_HARNESS,
                ts_ns=tool.start_ts_ns,
                trace_id=turn.trace_id,
                span_id=rows.make_span_id(_HARNESS, ctx.conversation_id, f"tool:{tool.call_id}"),
                parent_span_id=turn.root_span_id,
                name=f"execute_tool {tool.tool_name}",
                duration_ns=max(0, end_ts_ns - tool.start_ts_ns),
                has_error=is_error,
                status_code="STATUS_CODE_ERROR" if is_error else "STATUS_CODE_OK",
                status_message=sig,
                attrs_string=attrs_str,
                attrs_number=attrs_num,
                attrs_bool=attrs_bool,
            )
        )
    )


def _drain_pending_tools(ctx: _AgyCtx, turn: _AgyTurn, end_ts_ns: int) -> None:
    while turn.pending_tools:
        tool = turn.pending_tools.pop(0)
        _emit_tool_span(ctx, turn, tool, end_ts_ns)


def _flush_turn(ctx: _AgyCtx) -> None:
    turn = ctx.current_turn
    ctx.current_turn = None
    if turn is None:
        return
    _drain_pending_tools(ctx, turn, turn.end_ts_ns)
    if turn.chat_count == 0 or not rows.ts_in_window(turn.start_ts_ns, ctx.options):
        return
    ctx.parsed.turns += 1
    ctx.parsed.note_ts(turn.start_ts_ns)
    ctx.parsed.note_ts(turn.end_ts_ns)
    wd = san.sanitize_workdir(ctx.workdir)
    attrs_str = {
        "gen_ai.conversation.id": ctx.conversation_id,
        "gen_ai.request.model": turn.model,
        "x.host_name": ctx.options.host_name,
    }
    if turn.effort:
        attrs_str["agy.request.reasoning.effort"] = turn.effort
    if wd:
        attrs_str["cwd"] = wd
        attrs_str["agy.tool.workdir"] = wd
    if ctx.parent_conv_id:
        attrs_str["agy.parent_conversation_id"] = ctx.parent_conv_id
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=_HARNESS,
                ts_ns=turn.start_ts_ns,
                trace_id=turn.trace_id,
                span_id=turn.root_span_id,
                parent_span_id="",
                name="invoke_agent",
                duration_ns=max(0, turn.end_ts_ns - turn.start_ts_ns),
                has_error=turn.errored,
                status_code="STATUS_CODE_ERROR" if turn.errored else "STATUS_CODE_OK",
                attrs_string=attrs_str,
                attrs_bool={
                    "agy.interrupted": turn.interrupted,
                    "agy.errored": turn.errored,
                    "agy.is_subagent": bool(ctx.parent_conv_id),
                },
            )
        )
    )


def _emit_planner_chat(
    ctx: _AgyCtx, turn: _AgyTurn, rec: Mapping[str, Any], ts_ns: int, step_idx: int
) -> None:
    model = str(rec.get("model") or "").strip()
    uncached = rows.non_neg_float(rec.get("input_tokens"))
    cache_read = rows.non_neg_float(rec.get("cache_read_tokens"))
    output = rows.non_neg_float(rec.get("output_tokens"))
    if not model or (uncached + cache_read <= 0 and output <= 0):
        return
    turn.chat_count += 1
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    ctx.parsed.model_calls += 1
    ctx.parsed.note_ts(ts_ns)
    status = str(rec.get("status") or "DONE").strip()
    is_err = status.upper() in ("ERROR", "FAILED", "CANCELED", "CANCELLED")
    prev = ctx.last_event_ts_ns if ctx.last_event_ts_ns is not None else turn.start_ts_ns
    dur_ns = rows.clamp_step_duration_ns(prev, ts_ns)
    s_str = {
        "gen_ai.operation.name": "chat",
        "gen_ai.system": "google_antigravity",
        "gen_ai.provider.name": "google_antigravity",
        "gen_ai.conversation.id": ctx.conversation_id,
        "gen_ai.request.model": model,
        "gen_ai.response.model": model,
        "agy.step_status": status,
        "x.host_name": ctx.options.host_name,
    }
    effort = rows.normalize_effort(model)
    if effort:
        s_str["agy.request.reasoning.effort"] = effort
    wd = san.sanitize_workdir(ctx.workdir)
    if wd:
        s_str["cwd"] = wd
    if ctx.parent_conv_id:
        s_str["agy.parent_conversation_id"] = ctx.parent_conv_id
    tool_calls = rec.get("tool_calls")
    tc_count = len(tool_calls) if isinstance(tool_calls, list) else 0
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=_HARNESS,
                ts_ns=ts_ns - dur_ns,
                trace_id=turn.trace_id,
                span_id=rows.make_span_id(
                    _HARNESS, ctx.conversation_id, f"chat:{turn.index}:{step_idx}"
                ),
                parent_span_id=turn.root_span_id,
                name="chat",
                duration_ns=dur_ns,
                has_error=is_err,
                status_code="STATUS_CODE_ERROR" if is_err else "STATUS_CODE_OK",
                status_message=status if is_err else "",
                attrs_string=s_str,
                attrs_number={
                    "gen_ai.usage.input_tokens": uncached + cache_read,
                    "gen_ai.usage.cache_read.input_tokens": cache_read,
                    "gen_ai.usage.output_tokens": output,
                    "agy.usage.uncached_input_tokens": uncached,
                    "agy.step_index": float(step_idx),
                    "agy.tool_call_count": float(tc_count),
                },
                attrs_bool={
                    "agy.has_thinking": isinstance(rec.get("thinking"), str)
                    and bool(str(rec["thinking"]).strip())
                },
            )
        )
    )


def _queue_planner_tools(turn: _AgyTurn, rec: Mapping[str, Any], ts_ns: int, step_idx: int) -> None:
    tool_calls = rec.get("tool_calls")
    if not isinstance(tool_calls, list):
        return
    for tc_idx, tc in enumerate(tool_calls):
        if not isinstance(tc, Mapping):
            continue
        name = str(tc.get("name") or "").strip()
        if not name:
            continue
        raw_args = tc.get("args")
        args: Mapping[str, Any] = raw_args if isinstance(raw_args, Mapping) else {}
        call_id = str(tc.get("id") or f"step-{step_idx}-tc-{tc_idx}")
        turn.pending_tools.append(_AgyPendingTool(call_id, name, args, ts_ns, step_idx))


def _handle_planner_response(ctx: _AgyCtx, rec: Mapping[str, Any], ts_ns: int) -> None:
    step_idx = rec.get("step_index")
    if isinstance(step_idx, bool) or not isinstance(step_idx, int) or step_idx in ctx.seen_steps:
        return
    ctx.seen_steps.add(step_idx)
    turn = ctx.current_turn or _new_turn(ctx, ts_ns)
    ctx.current_turn = turn
    _drain_pending_tools(ctx, turn, ts_ns)
    turn.end_ts_ns = max(turn.end_ts_ns, ts_ns)
    model = str(rec.get("model") or "").strip()
    turn.model = turn.model or model
    turn.effort = turn.effort or rows.normalize_effort(model)
    upper = str(rec.get("status") or "DONE").strip().upper()
    if upper in ("CANCELED", "CANCELLED"):
        turn.interrupted = True
    elif upper in ("ERROR", "FAILED"):
        turn.errored = True
    _emit_planner_chat(ctx, turn, rec, ts_ns, step_idx)
    _queue_planner_tools(turn, rec, ts_ns, step_idx)


def _handle_generic(ctx: _AgyCtx, rec: Mapping[str, Any], ts_ns: int) -> None:
    turn = ctx.current_turn
    if turn is None:
        return
    turn.end_ts_ns = max(turn.end_ts_ns, ts_ns)
    if not turn.pending_tools:
        return
    tool = turn.pending_tools.pop(0)
    status = str(rec.get("status") or "").upper()
    exit_code = rec.get("exit_code")
    failed = status in ("ERROR", "FAILED") or (
        isinstance(exit_code, int) and not isinstance(exit_code, bool) and exit_code != 0
    )
    err_text = str(rec.get("content") or "") if failed else None
    _emit_tool_span(ctx, turn, tool, ts_ns, err_text)


def _handle_user_input(ctx: _AgyCtx, rec: Mapping[str, Any], ts_ns: int) -> None:
    _flush_turn(ctx)
    turn = _new_turn(ctx, ts_ns)
    ctx.current_turn = turn
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    text = str(rec.get("content") or "")
    l_str = {
        "gen_ai.conversation.id": ctx.conversation_id,
        "session.id": ctx.conversation_id,
        "x.prompt_redacted": "1",
        "prompt_status": "REDACTED",
        "x.host_name": ctx.options.host_name,
    }
    if ctx.parent_conv_id:
        l_str["agy.parent_conversation_id"] = ctx.parent_conv_id
    san.attach_exposure_strings(l_str, san.detect_exposure(text, "prompt"), prefix="x.")
    ctx.parsed.logs.append(
        rows.build_log_row(
            rows.LogSpec(
                harness=_HARNESS,
                ts_ns=ts_ns,
                log_id=rows.make_log_id(
                    _HARNESS, ctx.conversation_id, f"prompt:{turn.index}:{ts_ns}"
                ),
                trace_id=turn.trace_id,
                span_id=turn.root_span_id,
                event_name="agy.user_prompt",
                attrs_string=l_str,
                attrs_number={"agy.prompt_length": float(len(text))},
            )
        )
    )


def _dispatch_agy_record(ctx: _AgyCtx, rec: Mapping[str, Any]) -> None:
    rec_type = str(rec.get("type") or "")
    if rec_type == "SYSTEM_MESSAGE" and not ctx.workdir:
        match = _CWD_LINE_RE.search(str(rec.get("content") or ""))
        if match:
            ctx.workdir = match.group(1).strip()
        return
    ts_ns = rows.parse_timestamp_ns(rec.get("created_at"))
    if ts_ns is None:
        return
    if rec_type == "USER_INPUT":
        _handle_user_input(ctx, rec, ts_ns)
    elif rec_type == "PLANNER_RESPONSE":
        _handle_planner_response(ctx, rec, ts_ns)
    elif rec_type == "GENERIC":
        _handle_generic(ctx, rec, ts_ns)
    ctx.last_event_ts_ns = ts_ns


def parse_agy_file(path: Path, options: rows.ParseOptions) -> rows.ParsedSession | None:
    conv_id = _infer_conversation_id(path)
    parent_id = _lookup_parent_conversation(path, conv_id)
    parsed = rows.ParsedSession(
        harness_group=_HARNESS,
        harness=_HARNESS,
        session_id=conv_id,
        source_file=rows.safe_source_label(path),
    )
    ctx = _AgyCtx(conversation_id=conv_id, parent_conv_id=parent_id, options=options, parsed=parsed)
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for raw_line in handle:
            stripped = raw_line.strip()
            if not stripped:
                continue
            try:
                rec = json.loads(stripped)
            except json.JSONDecodeError:
                parsed.malformed_lines += 1
                continue
            if not isinstance(rec, Mapping):
                parsed.malformed_lines += 1
                continue
            _dispatch_agy_record(ctx, rec)
    _flush_turn(ctx)
    return parsed if (parsed.spans or parsed.logs or parsed.hook_events) else None
