"""Streaming local JSONL session parser for Oh-My-Pi (`oh-my-pi`)."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts import trace_import_rows as rows, trace_import_sanitize as san

_HARNESS: Final = "oh-my-pi"
_PRODUCER: Final = "omp"


@dataclass(slots=True)
class _OmpTurn:
    index: int
    trace_id: str
    root_span_id: str
    start_ts_ns: int
    end_ts_ns: int
    provider: str = ""
    model: str = ""
    response_model: str = ""
    aborted_chats: int = 0
    error_chats: int = 0
    chat_count: int = 0


@dataclass(slots=True)
class _OmpCtx:
    session_id: str
    options: rows.ParseOptions
    parsed: rows.ParsedSession
    workdir: str = ""
    version: str = ""
    model: str = ""
    effort: str = ""
    turn_counter: int = 0
    current_turn: _OmpTurn | None = None
    pending_tools: dict[str, tuple[str, int, str, str]] = field(default_factory=dict)


def _as_map(value: object) -> Mapping[str, Any] | None:
    return value if isinstance(value, Mapping) else None


def _text_from_content(content: object) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    return "\n".join(
        str(b["text"]) for b in content if isinstance(b, Mapping) and isinstance(b.get("text"), str)
    )


def _new_turn(ctx: _OmpCtx, ts_ns: int) -> _OmpTurn:
    ctx.turn_counter += 1
    key = f"run:{ctx.turn_counter}:{ts_ns}"
    return _OmpTurn(
        index=ctx.turn_counter,
        trace_id=rows.make_trace_id(_HARNESS, ctx.session_id, key),
        root_span_id=rows.make_span_id(_HARNESS, ctx.session_id, f"root:{key}"),
        start_ts_ns=ts_ns,
        end_ts_ns=ts_ns,
        model=ctx.model,
    )


def _flush_turn(ctx: _OmpCtx) -> None:
    turn = ctx.current_turn
    ctx.current_turn = None
    if turn is None or turn.chat_count == 0 or not turn.model:
        return
    if not rows.ts_in_window(turn.start_ts_ns, ctx.options):
        return
    ctx.parsed.turns += 1
    ctx.parsed.note_ts(turn.start_ts_ns)
    ctx.parsed.note_ts(turn.end_ts_ns)
    attrs_str = {
        "gen_ai.conversation.id": ctx.session_id,
        "gen_ai.provider.name": turn.provider or "anthropic",
        "gen_ai.request.model": turn.model,
        "x.host_name": ctx.options.host_name,
    }
    if turn.response_model:
        attrs_str["gen_ai.response.model"] = turn.response_model
    wd = san.sanitize_workdir(ctx.workdir)
    if wd:
        attrs_str["cwd"] = wd
    if ctx.version:
        attrs_str["x.service_version"] = ctx.version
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
                has_error=turn.error_chats > 0,
                status_code="STATUS_CODE_ERROR" if turn.error_chats > 0 else "STATUS_CODE_OK",
                attrs_string=attrs_str,
                attrs_number={
                    "pi.gen_ai.agent.chats.stop_reason.aborted.count": float(turn.aborted_chats),
                    "pi.gen_ai.agent.chats.stop_reason.error.count": float(turn.error_chats),
                },
            )
        )
    )


def _emit_omp_tool_call_hook(
    ctx: _OmpCtx, turn: _OmpTurn, block: Mapping[str, Any], ts_ns: int
) -> None:
    call_id = str(block.get("id") or "").strip()
    tool_name = str(block.get("name") or "").strip()
    if not call_id or not tool_name:
        return
    ctx.pending_tools[call_id] = (tool_name, ts_ns, turn.trace_id, turn.root_span_id)
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    args = block.get("arguments") if "arguments" in block else block.get("input")
    info = san.canonical_args_info(args)
    wd = (
        san.sanitize_workdir(args.get("workdir") or args.get("cwd"))
        if isinstance(args, Mapping)
        else ""
    )
    wd = wd or san.sanitize_workdir(ctx.workdir)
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
    ctx.parsed.hook_events.append(
        rows.build_hook_row(
            rows.HookSpec(
                producer=_PRODUCER,
                session_id=ctx.session_id,
                event_type="tool_call",
                occurred_at_ns=ts_ns,
                event_key=call_id,
                host=ctx.options.host_name,
                attrs_string=h_str,
                attrs_number=h_num,
            )
        )
    )


def _extract_omp_effort(msg: Mapping[str, Any], default_effort: str) -> str:
    controls = _as_map(msg.get("requestControls"))
    eff_map = _as_map(controls.get("effort")) if controls else None
    if eff_map is not None:
        top = rows.normalize_effort(eff_map.get("topLevel") or eff_map.get("tail"))
        if top:
            return top
    return default_effort


def _handle_assistant_msg(ctx: _OmpCtx, msg: Mapping[str, Any], ts_ns: int, entry_id: str) -> None:
    turn = ctx.current_turn or _new_turn(ctx, ts_ns)
    ctx.current_turn = turn
    model = str(msg.get("model") or ctx.model or "").strip()
    provider = str(msg.get("provider") or turn.provider or "anthropic").strip()
    dur_ms = rows.non_neg_float(msg.get("duration"))
    completed_ns = rows.parse_timestamp_ns(msg.get("completedAt"))
    start_ns = rows.parse_timestamp_ns(msg.get("timestamp")) or ts_ns
    dur_ns = (
        int(dur_ms * 1_000_000)
        if dur_ms > 0
        else (max(0, completed_ns - start_ns) if completed_ns and completed_ns >= start_ns else 0)
    )
    end_ns = max(start_ns + dur_ns, completed_ns or ts_ns)
    turn.end_ts_ns = max(turn.end_ts_ns, end_ns)
    if model:
        turn.model = turn.model or model
        turn.response_model = model
    if provider:
        turn.provider = provider
    stop = str(msg.get("stopReason") or "").strip().lower()
    is_aborted = stop in ("aborted", "cancelled", "canceled")
    is_error = stop in ("error", "failed")
    if is_aborted:
        turn.aborted_chats += 1
    elif is_error:
        turn.error_chats += 1
    usage = _as_map(msg.get("usage"))
    if usage is not None and model:
        turn.chat_count += 1
        if rows.ts_in_window(start_ns, ctx.options):
            _emit_chat_span(ctx, turn, msg, usage, (start_ns, dur_ns, entry_id))
    content = msg.get("content")
    if isinstance(content, list):
        for block in content:
            if isinstance(block, Mapping) and block.get("type") in ("toolCall", "tool_use"):
                _emit_omp_tool_call_hook(ctx, turn, block, end_ns)


def _chat_span_attrs(
    ctx: _OmpCtx, turn: _OmpTurn, msg: Mapping[str, Any], stop: str
) -> tuple[dict[str, str], bool, bool]:
    is_aborted = stop in ("aborted", "cancelled", "canceled")
    is_err = is_aborted or stop in ("error", "failed")
    model = str(msg.get("model") or turn.model).strip()
    s_str = {
        "gen_ai.operation.name": "chat",
        "gen_ai.conversation.id": ctx.session_id,
        "gen_ai.provider.name": str(msg.get("provider") or turn.provider or "anthropic"),
        "gen_ai.request.model": model,
        "gen_ai.response.model": model,
        "x.host_name": ctx.options.host_name,
    }
    effort = _extract_omp_effort(msg, ctx.effort)
    if effort:
        s_str["pi.gen_ai.request.reasoning.effort"] = effort
    if is_aborted:
        s_str["error.type"] = "aborted"
    elif is_err:
        s_str["error.type"] = "error"
    elif stop:
        s_str["gen_ai.response.finish_reasons"] = json.dumps([stop], separators=(",", ":"))
    wd = san.sanitize_workdir(ctx.workdir)
    if wd:
        s_str["cwd"] = wd
    if ctx.version:
        s_str["x.service_version"] = ctx.version
    return s_str, is_aborted, is_err


def _emit_chat_span(
    ctx: _OmpCtx,
    turn: _OmpTurn,
    msg: Mapping[str, Any],
    usage: Mapping[str, Any],
    timing: tuple[int, int, str],
) -> None:
    start_ns, dur_ns, entry_id = timing
    total_input = (
        rows.non_neg_float(usage.get("input"))
        + rows.non_neg_float(usage.get("cacheRead"))
        + rows.non_neg_float(usage.get("cacheWrite"))
    )
    output = rows.non_neg_float(usage.get("output"))
    if total_input <= 0 and output <= 0:
        return
    ctx.parsed.model_calls += 1
    ctx.parsed.note_ts(start_ns)
    stop = str(msg.get("stopReason") or "").strip().lower()
    s_str, is_aborted, is_err = _chat_span_attrs(ctx, turn, msg, stop)
    s_num: dict[str, float] = {
        "gen_ai.usage.input_tokens": total_input,
        "gen_ai.usage.cache_read.input_tokens": rows.non_neg_float(usage.get("cacheRead")),
        "gen_ai.usage.cache_creation.input_tokens": rows.non_neg_float(usage.get("cacheWrite")),
        "gen_ai.usage.output_tokens": output,
        "gen_ai.usage.reasoning.output_tokens": rows.non_neg_float(usage.get("reasoning")),
    }
    ttft_ms = rows.non_neg_float(msg.get("ttft"))
    if ttft_ms > 0:
        s_num["gen_ai.response.time_to_first_chunk"] = ttft_ms / 1000.0
    cost = _as_map(usage.get("cost"))
    total_cost = rows.non_neg_float(cost.get("total")) if cost else 0.0
    if total_cost > 0:
        s_num["pi.gen_ai.cost.estimated_usd"] = total_cost
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=_HARNESS,
                ts_ns=start_ns,
                trace_id=turn.trace_id,
                span_id=rows.make_span_id(
                    _HARNESS, ctx.session_id, f"chat:{turn.index}:{entry_id}:{start_ns}"
                ),
                parent_span_id=turn.root_span_id,
                name="chat",
                duration_ns=dur_ns,
                has_error=is_err,
                status_code="STATUS_CODE_ERROR" if is_err else "STATUS_CODE_OK",
                status_message="Interrupted by user" if is_aborted else "",
                attrs_string=s_str,
                attrs_number=s_num,
            )
        )
    )


def _emit_omp_tool_failure(
    ctx: _OmpCtx, call_key: str, tool_name: str, out_text: str, ts_ns: int
) -> tuple[str, str]:
    sig, sig_hash = san.normalize_failure_signature(out_text)
    f_str = {
        "tool_use_id": call_key,
        "tool_name": tool_name,
        "failure_signature": sig,
        "failure_signature_hash": sig_hash,
    }
    san.attach_exposure_strings(f_str, san.detect_exposure(out_text, "error_output"), prefix="")
    exit_code = san.extract_exit_code(out_text)
    f_num: dict[str, float] = {"interrupted": 0.0}
    if exit_code is not None:
        f_num["exit_code"] = float(exit_code)
    ctx.parsed.hook_events.append(
        rows.build_hook_row(
            rows.HookSpec(
                producer=_PRODUCER,
                session_id=ctx.session_id,
                event_type="tool_failure",
                occurred_at_ns=ts_ns,
                event_key=call_key,
                host=ctx.options.host_name,
                attrs_string=f_str,
                attrs_number=f_num,
            )
        )
    )
    return sig, sig_hash


def _handle_tool_result_msg(ctx: _OmpCtx, msg: Mapping[str, Any], ts_ns: int) -> None:
    call_id = str(msg.get("toolCallId") or "").strip()
    tool_name = str(msg.get("toolName") or "").strip()
    pending = ctx.pending_tools.pop(call_id, None) if call_id else None
    if pending is not None:
        tool_name = tool_name or pending[0]
        start_ns, trace_id, parent_id = pending[1], pending[2], pending[3]
    else:
        turn = ctx.current_turn
        start_ns = ts_ns
        trace_id = turn.trace_id if turn else rows.make_trace_id(_HARNESS, ctx.session_id, "orphan")
        parent_id = turn.root_span_id if turn else ""
    if ctx.current_turn is not None:
        ctx.current_turn.end_ts_ns = max(ctx.current_turn.end_ts_ns, ts_ns)
    if not tool_name or not rows.ts_in_window(ts_ns, ctx.options):
        return
    ctx.parsed.tool_calls += 1
    ctx.parsed.note_ts(ts_ns)
    details = _as_map(msg.get("details"))
    dur_ms = rows.non_neg_float(details.get("totalDurationMs")) if details else 0.0
    dur_ns = int(dur_ms * 1_000_000) if dur_ms > 0 else max(0, ts_ns - start_ns)
    is_error = msg.get("isError") is True
    call_key = call_id or f"tool:{ts_ns}:{tool_name}"
    sig = (
        _emit_omp_tool_failure(
            ctx, call_key, tool_name, _text_from_content(msg.get("content")), ts_ns
        )[0]
        if is_error
        else ""
    )
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=_HARNESS,
                ts_ns=start_ns,
                trace_id=trace_id,
                span_id=rows.make_span_id(_HARNESS, ctx.session_id, f"tool:{call_key}"),
                parent_span_id=parent_id,
                name=f"execute_tool {tool_name}",
                duration_ns=dur_ns,
                has_error=is_error,
                status_code="STATUS_CODE_ERROR" if is_error else "STATUS_CODE_OK",
                status_message=sig,
                attrs_string={
                    "gen_ai.operation.name": "execute_tool",
                    "gen_ai.conversation.id": ctx.session_id,
                    "gen_ai.tool.name": tool_name,
                    "gen_ai.tool.call.id": call_key,
                    "pi.gen_ai.tool.status": "error" if is_error else "ok",
                    "x.host_name": ctx.options.host_name,
                },
            )
        )
    )
    if tool_name.lower() == "task":
        ctx.parsed.spans.append(
            rows.build_span_row(
                rows.SpanSpec(
                    harness=_HARNESS,
                    ts_ns=start_ns,
                    trace_id=trace_id,
                    span_id=rows.make_span_id(_HARNESS, ctx.session_id, f"subagent:{call_key}"),
                    parent_span_id=parent_id,
                    name="invoke_agent subagent",
                    duration_ns=dur_ns,
                    attrs_string={
                        "gen_ai.conversation.id": ctx.session_id,
                        "x.host_name": ctx.options.host_name,
                    },
                )
            )
        )


def _handle_user_msg(ctx: _OmpCtx, msg: Mapping[str, Any], ts_ns: int) -> None:
    text = _text_from_content(msg.get("content"))
    _flush_turn(ctx)
    turn = _new_turn(ctx, ts_ns)
    ctx.current_turn = turn
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    l_str = {
        "session.id": ctx.session_id,
        "x.prompt_redacted": "1",
        "prompt_status": "REDACTED",
        "x.host_name": ctx.options.host_name,
    }
    san.attach_exposure_strings(l_str, san.detect_exposure(text, "prompt"), prefix="x.")
    ctx.parsed.logs.append(
        rows.build_log_row(
            rows.LogSpec(
                harness=_HARNESS,
                ts_ns=ts_ns,
                log_id=rows.make_log_id(_HARNESS, ctx.session_id, f"prompt:{turn.index}:{ts_ns}"),
                trace_id=turn.trace_id,
                span_id=turn.root_span_id,
                event_name="omp.user_prompt",
                attrs_string=l_str,
                attrs_number={"prompt_length": float(len(text))},
            )
        )
    )


def _handle_message_entry(ctx: _OmpCtx, rec: Mapping[str, Any]) -> None:
    msg = _as_map(rec.get("message"))
    ts_ns = rows.parse_timestamp_ns(rec.get("timestamp")) or (
        rows.parse_timestamp_ns(msg.get("timestamp")) if msg else None
    )
    if msg is None or ts_ns is None:
        return
    role = msg.get("role")
    if role == "user":
        _handle_user_msg(ctx, msg, ts_ns)
    elif role == "assistant":
        _handle_assistant_msg(ctx, msg, ts_ns, str(rec.get("id") or ""))
    elif role == "toolResult":
        _handle_tool_result_msg(ctx, msg, ts_ns)


def _handle_entry(ctx: _OmpCtx, rec: Mapping[str, Any]) -> None:
    runtime = _as_map(rec.get("runtime"))
    if runtime is not None and isinstance(runtime.get("version"), str) and not ctx.version:
        ctx.version = str(runtime["version"]).strip()[:64]
    rec_type = rec.get("type")
    if rec_type == "session":
        sid = str(rec.get("id") or "").strip()
        if sid:
            ctx.session_id = sid
            ctx.parsed.session_id = sid
        if isinstance(rec.get("cwd"), str) and str(rec["cwd"]).strip():
            ctx.workdir = str(rec["cwd"]).strip()
    elif rec_type == "model_change":
        if isinstance(rec.get("model"), str) and str(rec["model"]).strip():
            ctx.model = str(rec["model"]).strip()
    elif rec_type == "thinking_level_change":
        ctx.effort = rows.normalize_effort(rec.get("thinkingLevel")) or ctx.effort
    elif rec_type == "message":
        _handle_message_entry(ctx, rec)


def parse_omp_file(path: Path, options: rows.ParseOptions) -> rows.ParsedSession | None:
    parsed = rows.ParsedSession(
        harness_group=_HARNESS,
        harness=_HARNESS,
        session_id=path.stem,
        source_file=rows.safe_source_label(path),
    )
    ctx = _OmpCtx(session_id=path.stem, options=options, parsed=parsed)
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
            _handle_entry(ctx, rec)
    _flush_turn(ctx)
    return parsed if (parsed.spans or parsed.logs or parsed.hook_events) else None
