"""Streaming local JSONL trace parser for Claude Code (`claude-code`)."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts import trace_import_rows as rows, trace_import_sanitize as san

_HARNESS: Final = "claude-code"
_INTERRUPT_PREFIX: Final = "[Request interrupted by user"
_DELEGATE_TOOLS: Final[frozenset[str]] = frozenset(("Task", "Agent", "task", "agent"))


@dataclass(slots=True)
class _AssistantMsg:
    msg_id: str
    first_ts_ns: int
    last_ts_ns: int
    prev_ts_ns: int
    model: str = ""
    effort: str = ""
    speed: str = ""
    stop_reason: str = ""
    agent_id: str = ""
    input_tokens: float = 0.0
    cache_read_tokens: float = 0.0
    cache_creation_tokens: float = 0.0
    cache_5m_tokens: float = 0.0
    cache_1h_tokens: float = 0.0
    output_tokens: float = 0.0
    thinking_tokens: float = 0.0


@dataclass(slots=True)
class _TurnState:
    index: int
    prompt_id: str
    trace_id: str
    interaction_span_id: str
    start_ts_ns: int
    last_ts_ns: int
    workdir: str = ""
    interrupted: bool = False
    assistant_order: list[str] = field(default_factory=list)
    assistants: dict[str, _AssistantMsg] = field(default_factory=dict)


@dataclass(slots=True)
class _SessionCtx:
    session_id: str
    options: rows.ParseOptions
    parsed: rows.ParsedSession
    workdir: str = ""
    version: str = ""
    subagent_id: str = ""
    turn_counter: int = 0
    current_turn: _TurnState | None = None
    pending_tools: dict[str, tuple[str, int, str]] = field(default_factory=dict)
    seen_tool_results: set[str] = field(default_factory=set)
    last_event_ts_ns: int | None = None


def _as_map(value: object) -> Mapping[str, Any] | None:
    return value if isinstance(value, Mapping) else None


def _add_hook(
    ctx: _SessionCtx,
    head: tuple[str, int, str],
    attrs_string: Mapping[str, str],
    attrs_number: Mapping[str, float] | None = None,
) -> None:
    event_type, ts_ns, event_key = head
    ctx.parsed.hook_events.append(
        rows.build_hook_row(
            rows.HookSpec(
                producer=_HARNESS,
                session_id=ctx.session_id,
                event_type=event_type,
                occurred_at_ns=ts_ns,
                event_key=event_key,
                host=ctx.options.host_name,
                attrs_string=attrs_string,
                attrs_number=attrs_number or {},
            )
        )
    )


def _add_log(
    ctx: _SessionCtx,
    head: tuple[str, int, str, str],
    attrs_string: Mapping[str, str],
    attrs_number: Mapping[str, float] | None = None,
    extra: tuple[str, str] = ("", "INFO"),
) -> None:
    event_name, ts_ns, key, trace_id = head
    span_id, severity = extra
    ctx.parsed.logs.append(
        rows.build_log_row(
            rows.LogSpec(
                harness=_HARNESS,
                ts_ns=ts_ns,
                log_id=rows.make_log_id(_HARNESS, ctx.session_id, key),
                trace_id=trace_id,
                span_id=span_id,
                event_name=event_name,
                severity=severity,
                attrs_string=attrs_string,
                attrs_number=attrs_number or {},
            )
        )
    )


def _extract_prompt_text(message: Mapping[str, Any]) -> str:
    content = message.get("content")
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "\n".join(
        str(b["text"])
        for b in content
        if isinstance(b, Mapping) and b.get("type") == "text" and isinstance(b.get("text"), str)
    )


def _is_prompt_entry(rec: Mapping[str, Any], message: Mapping[str, Any] | None) -> bool:
    if rec.get("isMeta") or rec.get("isSidechain") or "toolUseResult" in rec or message is None:
        return False
    content = message.get("content")
    if isinstance(content, list) and any(
        isinstance(b, Mapping) and b.get("type") == "tool_result" for b in content
    ):
        return False
    return bool(_extract_prompt_text(message).strip())


def _new_turn(ctx: _SessionCtx, ts_ns: int, prompt_id: str) -> _TurnState:
    ctx.turn_counter += 1
    pid = prompt_id or san.sha256_hex(f"{ctx.session_id}:{ctx.turn_counter}:{ts_ns}")[:16]
    key = f"turn:{ctx.turn_counter}:{pid}"
    return _TurnState(
        index=ctx.turn_counter,
        prompt_id=pid,
        trace_id=rows.make_trace_id(_HARNESS, ctx.session_id, key),
        interaction_span_id=rows.make_span_id(_HARNESS, ctx.session_id, f"interaction:{key}"),
        start_ts_ns=ts_ns,
        last_ts_ns=ts_ns,
        workdir=ctx.workdir,
    )


def _emit_assistant(ctx: _SessionCtx, turn: _TurnState, msg: _AssistantMsg, idx: int) -> None:
    ctx.parsed.model_calls += 1
    ctx.parsed.note_ts(msg.last_ts_ns)
    span_id = rows.make_span_id(_HARNESS, ctx.session_id, f"llm:{turn.index}:{msg.msg_id}")
    dur = rows.clamp_step_duration_ns(msg.prev_ts_ns, msg.last_ts_ns)
    if dur == 0 and msg.last_ts_ns > msg.first_ts_ns:
        dur = min(msg.last_ts_ns - msg.first_ts_ns, rows.MAX_STEP_DURATION_NS)
    wd = san.sanitize_workdir(turn.workdir or ctx.workdir)
    s_attrs = {
        "session.id": ctx.session_id,
        "model": msg.model,
        "x.host_name": ctx.options.host_name,
    }
    l_attrs = {**s_attrs, "prompt.id": turn.prompt_id}
    for key, val in (("effort", msg.effort), ("speed", msg.speed), ("agent_id", msg.agent_id)):
        if val:
            s_attrs[key] = val
            l_attrs[key] = val
    if ctx.version:
        s_attrs["x.service_version"] = ctx.version
        l_attrs["x.service_version"] = ctx.version
    if wd:
        s_attrs["cwd"] = wd
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=_HARNESS,
                ts_ns=msg.first_ts_ns,
                trace_id=turn.trace_id,
                span_id=span_id,
                parent_span_id=turn.interaction_span_id,
                name="claude_code.llm_request",
                duration_ns=dur,
                attrs_string=s_attrs,
                attrs_number={"output_tokens": msg.output_tokens, "attempt": 1.0},
                attrs_bool={"success": True},
            )
        )
    )
    l_num: dict[str, float] = {
        "input_tokens": msg.input_tokens,
        "cache_read_tokens": msg.cache_read_tokens,
        "cache_creation_tokens": msg.cache_creation_tokens,
        "output_tokens": msg.output_tokens,
        "duration_ms": dur / 1_000_000.0,
    }
    if msg.cache_5m_tokens > 0 or msg.cache_1h_tokens > 0:
        l_num["cache_creation_5m_tokens"] = msg.cache_5m_tokens
        l_num["cache_creation_1h_tokens"] = msg.cache_1h_tokens
    _add_log(
        ctx,
        ("api_request", msg.last_ts_ns, f"api:{turn.index}:{idx}:{msg.msg_id}", turn.trace_id),
        l_attrs,
        l_num,
        (span_id, "INFO"),
    )


def _flush_turn(ctx: _SessionCtx) -> None:
    turn = ctx.current_turn
    ctx.current_turn = None
    if turn is None or not rows.ts_in_window(turn.start_ts_ns, ctx.options):
        return
    msgs = [
        turn.assistants[mid]
        for mid in turn.assistant_order
        if turn.assistants[mid].model and turn.assistants[mid].model != "<synthetic>"
    ]
    if not msgs:
        return
    ctx.parsed.turns += 1
    ctx.parsed.note_ts(turn.start_ts_ns)
    ctx.parsed.note_ts(turn.last_ts_ns)
    wd = san.sanitize_workdir(turn.workdir or ctx.workdir)
    i_attrs = {"session.id": ctx.session_id, "x.host_name": ctx.options.host_name}
    if wd:
        i_attrs["cwd"] = wd
    if ctx.version:
        i_attrs["x.service_version"] = ctx.version
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=_HARNESS,
                ts_ns=turn.start_ts_ns,
                trace_id=turn.trace_id,
                span_id=turn.interaction_span_id,
                parent_span_id="",
                name="claude_code.interaction",
                duration_ns=max(0, turn.last_ts_ns - turn.start_ts_ns),
                attrs_string=i_attrs,
            )
        )
    )
    reasoning = 0.0
    last_model, last_stop = "", ""
    for idx, msg in enumerate(msgs):
        _emit_assistant(ctx, turn, msg, idx)
        reasoning += msg.thinking_tokens
        last_model = msg.model or last_model
        last_stop = msg.stop_reason or last_stop
    if not turn.interrupted:
        h_str = {"prompt_id": turn.prompt_id}
        if last_model:
            h_str["response_model"] = last_model
        if last_stop:
            h_str["stop_reason"] = last_stop
        _add_hook(
            ctx,
            ("turn_stop", turn.last_ts_ns, f"{turn.index}:{turn.prompt_id}"),
            h_str,
            {"reasoning_tokens": reasoning, "assistant_messages": float(len(msgs))},
        )


def _update_usage(msg: _AssistantMsg, usage: Mapping[str, Any]) -> None:
    msg.input_tokens = max(msg.input_tokens, rows.non_neg_float(usage.get("input_tokens")))
    msg.cache_read_tokens = max(
        msg.cache_read_tokens, rows.non_neg_float(usage.get("cache_read_input_tokens"))
    )
    msg.cache_creation_tokens = max(
        msg.cache_creation_tokens, rows.non_neg_float(usage.get("cache_creation_input_tokens"))
    )
    msg.output_tokens = max(msg.output_tokens, rows.non_neg_float(usage.get("output_tokens")))
    details = _as_map(usage.get("output_tokens_details"))
    if details is not None:
        msg.thinking_tokens = max(
            msg.thinking_tokens, rows.non_neg_float(details.get("thinking_tokens"))
        )
    cache_cr = _as_map(usage.get("cache_creation"))
    if cache_cr is not None:
        msg.cache_5m_tokens = max(
            msg.cache_5m_tokens, rows.non_neg_float(cache_cr.get("ephemeral_5m_input_tokens"))
        )
        msg.cache_1h_tokens = max(
            msg.cache_1h_tokens, rows.non_neg_float(cache_cr.get("ephemeral_1h_input_tokens"))
        )
    speed = usage.get("speed")
    if isinstance(speed, str) and speed.strip():
        msg.speed = speed.strip()


def _emit_tool_call_hook(
    ctx: _SessionCtx, turn: _TurnState, block: Mapping[str, Any], ts_ns: int
) -> None:
    call_id = str(block.get("id") or "").strip()
    tool_name = str(block.get("name") or "").strip()
    if not call_id or not tool_name or call_id in ctx.pending_tools:
        return
    ctx.pending_tools[call_id] = (tool_name, ts_ns, turn.trace_id)
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    args = block.get("input")
    info = san.canonical_args_info(args)
    wd = (
        san.sanitize_workdir(args.get("workdir") or args.get("cwd"))
        if isinstance(args, Mapping)
        else ""
    )
    wd = wd or san.sanitize_workdir(turn.workdir or ctx.workdir)
    h_str = {
        "tool_use_id": call_id,
        "tool_name": tool_name,
        "arguments_hash": info.args_hash,
        "targets": san.targets_json(info.targets),
    }
    if wd:
        h_str["workdir"] = wd
    h_num: dict[str, float] = {"arguments_length": float(info.args_length)}
    if info.shape is not None:
        h_str["command_head"] = info.shape.head
        h_str["command_sub"] = info.shape.sub
        h_str["verification_kinds"] = json.dumps(
            list(info.shape.verification_kinds), separators=(",", ":")
        )
        h_num["segments"] = float(info.shape.segments)
        h_num["gate_run"] = float(info.shape.gate_run)
        h_num["gate_bypass"] = float(info.gate_bypass)
    san.attach_exposure_strings(h_str, info.exposure, prefix="")
    _add_hook(ctx, ("tool_call", ts_ns, call_id), h_str, h_num)
    if tool_name in _DELEGATE_TOOLS:
        sub = (
            str(args.get("subagent_type") or args.get("type") or "")[:64]
            if isinstance(args, Mapping)
            else ""
        )
        _add_hook(
            ctx,
            ("subagent_start", ts_ns, call_id),
            {"agent_id": call_id, "agent_type": sub, "prompt_id": turn.prompt_id},
        )


def _apply_assistant_meta(
    ctx: _SessionCtx, msg: _AssistantMsg, rec: Mapping[str, Any], message: Mapping[str, Any]
) -> None:
    model = message.get("model")
    if isinstance(model, str) and model.strip():
        msg.model = model.strip()
    effort = rows.normalize_effort(rec.get("effort") or rec.get("perTurnEffort"))
    if effort:
        msg.effort = effort
    stop = rows.short_token(message.get("stop_reason"))
    if stop:
        msg.stop_reason = stop
    if ctx.subagent_id or rec.get("isSidechain"):
        msg.agent_id = ctx.subagent_id or str(rec.get("agentId") or "sidechain")[:64]
    usage = _as_map(message.get("usage"))
    if usage is not None:
        _update_usage(msg, usage)


def _handle_assistant(ctx: _SessionCtx, rec: Mapping[str, Any], ts_ns: int) -> None:
    message = _as_map(rec.get("message"))
    if message is None:
        return
    turn = ctx.current_turn or _new_turn(ctx, ts_ns, "")
    ctx.current_turn = turn
    turn.last_ts_ns = max(turn.last_ts_ns, ts_ns)
    msg_id = str(message.get("id") or rec.get("uuid") or f"step-{len(turn.assistant_order)}")
    msg = turn.assistants.get(msg_id)
    if msg is None:
        prev = ctx.last_event_ts_ns if ctx.last_event_ts_ns is not None else turn.start_ts_ns
        msg = _AssistantMsg(msg_id=msg_id, first_ts_ns=ts_ns, last_ts_ns=ts_ns, prev_ts_ns=prev)
        turn.assistants[msg_id] = msg
        turn.assistant_order.append(msg_id)
    else:
        msg.last_ts_ns = max(msg.last_ts_ns, ts_ns)
    _apply_assistant_meta(ctx, msg, rec, message)
    content = message.get("content")
    if isinstance(content, list):
        for block in content:
            if isinstance(block, Mapping) and block.get("type") == "tool_use":
                _emit_tool_call_hook(ctx, turn, block, ts_ns)


def _tool_result_text(block: Mapping[str, Any], tur: object) -> str:
    parts: list[str] = []
    if isinstance(tur, Mapping):
        parts.extend(
            str(tur[k]) for k in ("stderr", "stdout", "error") if isinstance(tur.get(k), str)
        )
    elif isinstance(tur, str):
        parts.append(tur)
    content = block.get("content")
    if isinstance(content, str):
        parts.append(content)
    elif isinstance(content, list):
        parts.extend(
            str(b["text"])
            for b in content
            if isinstance(b, Mapping) and isinstance(b.get("text"), str)
        )
    return "\n".join(p for p in parts if p.strip())


def _emit_tool_failure(
    ctx: _SessionCtx, call_id: str, tool_name: str, err_text: str, ts_ns: int
) -> None:
    sig, sig_hash = san.normalize_failure_signature(err_text)
    exit_code = san.extract_exit_code(err_text)
    f_str = {
        "tool_use_id": call_id,
        "tool_name": tool_name,
        "failure_signature": sig,
        "failure_signature_hash": sig_hash,
    }
    san.attach_exposure_strings(f_str, san.detect_exposure(err_text, "error_output"), prefix="")
    f_num: dict[str, float] = {"interrupted": 0.0}
    if exit_code is not None:
        f_num["exit_code"] = float(exit_code)
    _add_hook(ctx, ("tool_failure", ts_ns, call_id), f_str, f_num)


def _emit_tool_result(
    ctx: _SessionCtx, block: Mapping[str, Any], rec: Mapping[str, Any], ts_ns: int
) -> None:
    call_id = str(block.get("tool_use_id") or "").strip()
    if not call_id or call_id in ctx.seen_tool_results:
        return
    ctx.seen_tool_results.add(call_id)
    pending = ctx.pending_tools.pop(call_id, None)
    tool_name = pending[0] if pending else "unknown"
    start_ns = pending[1] if pending else ts_ns
    trace_id = pending[2] if pending else (ctx.current_turn.trace_id if ctx.current_turn else "")
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    ctx.parsed.tool_calls += 1
    ctx.parsed.note_ts(ts_ns)
    tur = rec.get("toolUseResult")
    interrupted = isinstance(tur, Mapping) and tur.get("interrupted") is True
    is_error = block.get("is_error") is True or interrupted
    l_str = {
        "session.id": ctx.session_id,
        "tool_use_id": call_id,
        "tool_name": tool_name,
        "success": "false" if is_error else "true",
        "x.host_name": ctx.options.host_name,
    }
    if is_error:
        l_str["error_type"] = "interrupted" if interrupted else "tool_error"
    _add_log(
        ctx,
        ("tool_result", ts_ns, f"tool_result:{call_id}", trace_id),
        l_str,
        {"duration_ms": max(0.0, (ts_ns - start_ns) / 1_000_000.0)},
        ("", "ERROR" if is_error else "INFO"),
    )
    if is_error:
        _emit_tool_failure(ctx, call_id, tool_name, _tool_result_text(block, tur), ts_ns)
    perm = _as_map(rec.get("permissionDecision"))
    if perm is not None and perm.get("decision"):
        _add_log(
            ctx,
            ("tool_decision", ts_ns, f"tool_decision:{call_id}", trace_id),
            {
                "session.id": ctx.session_id,
                "tool_use_id": call_id,
                "tool_name": tool_name,
                "decision": str(perm.get("decision") or ""),
                "source": str(perm.get("source") or "config"),
                "x.host_name": ctx.options.host_name,
            },
        )


def _handle_user(ctx: _SessionCtx, rec: Mapping[str, Any], ts_ns: int) -> None:
    message = _as_map(rec.get("message"))
    if message is not None and isinstance(message.get("content"), list):
        for block in message["content"]:
            if isinstance(block, Mapping) and block.get("type") == "tool_result":
                _emit_tool_result(ctx, block, rec, ts_ns)
        if ctx.current_turn is not None:
            ctx.current_turn.last_ts_ns = max(ctx.current_turn.last_ts_ns, ts_ns)
    if not _is_prompt_entry(rec, message) or message is None:
        return
    text = _extract_prompt_text(message)
    if text.lstrip().startswith(_INTERRUPT_PREFIX):
        if ctx.current_turn is not None:
            ctx.current_turn.interrupted = True
            ctx.current_turn.last_ts_ns = max(ctx.current_turn.last_ts_ns, ts_ns)
        return
    _flush_turn(ctx)
    pid = str(rec.get("promptId") or rec.get("turnPromptId") or "").strip()
    turn = _new_turn(ctx, ts_ns, pid)
    ctx.current_turn = turn
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    exp = san.detect_exposure(text, "prompt")
    l_str = {
        "session.id": ctx.session_id,
        "prompt.id": turn.prompt_id,
        "x.prompt_redacted": "1",
        "prompt_status": "REDACTED",
        "x.host_name": ctx.options.host_name,
    }
    san.attach_exposure_strings(l_str, exp, prefix="x.")
    _add_log(
        ctx,
        ("user_prompt", ts_ns, f"prompt:{turn.index}:{turn.prompt_id}", turn.trace_id),
        l_str,
        {"prompt_length": float(len(text))},
        (turn.interaction_span_id, "INFO"),
    )
    h_str = {"prompt_id": turn.prompt_id}
    san.attach_exposure_strings(h_str, exp, prefix="")
    _add_hook(
        ctx,
        ("prompt_submitted", ts_ns, f"{turn.index}:{turn.prompt_id}"),
        h_str,
        {"prompt_length": float(len(text)), "turn_open": 0.0},
    )


def _update_session_meta(ctx: _SessionCtx, rec: Mapping[str, Any], stem: str) -> None:
    sid = rec.get("sessionId") or rec.get("session_id")
    if isinstance(sid, str) and sid.strip() and ctx.session_id == stem:
        ctx.session_id = sid.strip()
        ctx.parsed.session_id = ctx.session_id
    cwd = rec.get("cwd")
    if isinstance(cwd, str) and cwd.strip() and not ctx.workdir:
        ctx.workdir = cwd.strip()
    ver = rec.get("version")
    if isinstance(ver, str) and ver.strip() and not ctx.version:
        ctx.version = ver.strip()[:64]


def parse_claude_file(path: Path, options: rows.ParseOptions) -> rows.ParsedSession | None:
    parsed = rows.ParsedSession(
        harness_group=_HARNESS,
        harness=_HARNESS,
        session_id=path.stem,
        source_file=rows.safe_source_label(path),
    )
    ctx = _SessionCtx(
        session_id=path.stem,
        options=options,
        parsed=parsed,
        subagent_id=path.stem[:64] if path.parent.name == "subagents" else "",
    )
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
            _update_session_meta(ctx, rec, path.stem)
            ts_ns = rows.parse_timestamp_ns(rec.get("timestamp"))
            if ts_ns is None:
                continue
            rec_type = rec.get("type")
            if rec_type == "user":
                _handle_user(ctx, rec, ts_ns)
            elif rec_type == "assistant":
                _handle_assistant(ctx, rec, ts_ns)
            ctx.last_event_ts_ns = ts_ns
    _flush_turn(ctx)
    return parsed if (parsed.spans or parsed.logs or parsed.hook_events) else None
