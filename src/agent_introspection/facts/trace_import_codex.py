"""Streaming local JSONL rollout parser for Codex harnesses."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from agent_introspection.facts import trace_import_rows as rows, trace_import_sanitize as san

_HARNESS_GROUP: Final = "codex"
_APP_SOURCES: Final = frozenset(("vscode", "app-server", "app_server"))


@dataclass(slots=True)
class _TurnRecord:
    index: int
    turn_id: str
    trace_id: str
    start_ts_ns: int
    end_ts_ns: int
    model: str = ""
    effort: str = ""
    workdir: str = ""
    output_tokens: float = 0.0
    reasoning_tokens: float = 0.0
    duration_ms: float | None = None
    ttft_ms: float | None = None


@dataclass(slots=True)
class _UsageEvent:
    ts_ns: int
    prev_ts_ns: int
    turn_id: str
    trace_id: str
    model: str
    effort: str
    input_tokens: float
    cached_tokens: float
    output_tokens: float
    reasoning_tokens: float
    key: str = ""


@dataclass(slots=True)
class _PendingCall:
    call_id: str
    tool_name: str
    raw_args: str
    ts_ns: int
    trace_id: str
    workdir: str


@dataclass(slots=True)
class _CodexCtx:
    session_id: str
    options: rows.ParseOptions
    parsed: rows.ParsedSession
    harness: str = "codex_cli_rs"
    workdir: str = ""
    version: str = ""
    model: str = ""
    effort: str = ""
    turn_counter: int = 0
    current_turn: _TurnRecord | None = None
    turns: list[_TurnRecord] = field(default_factory=list)
    turns_by_id: dict[str, _TurnRecord] = field(default_factory=dict)
    explicit_usage: list[_UsageEvent] = field(default_factory=list)
    fallback_usage: list[_UsageEvent] = field(default_factory=list)
    seen_fallback_totals: set[tuple[int, int, int]] = field(default_factory=set)
    pending_calls: dict[str, _PendingCall] = field(default_factory=dict)
    explicit_prev_ts_ns: int | None = None
    fallback_prev_ts_ns: int | None = None


def _as_map(value: object) -> Mapping[str, Any] | None:
    return value if isinstance(value, Mapping) else None


def _resolve_codex_harness(originator: str, source: object) -> str:
    orig = originator.strip().lower()
    src = source.strip().lower() if isinstance(source, str) else ""
    if orig == "codex_exec" or src == "exec":
        return "codex_exec"
    if any(k in orig for k in ("desktop", "app", "orca")) or src in _APP_SOURCES:
        return "codex-app-server"
    return "codex_cli_rs"


def _ensure_turn(ctx: _CodexCtx, turn_id: str, ts_ns: int, trace_hint: str = "") -> _TurnRecord:
    if turn_id and turn_id in ctx.turns_by_id:
        turn = ctx.turns_by_id[turn_id]
        turn.end_ts_ns = max(turn.end_ts_ns, ts_ns)
        return turn
    if not turn_id and ctx.current_turn is not None:
        ctx.current_turn.end_ts_ns = max(ctx.current_turn.end_ts_ns, ts_ns)
        return ctx.current_turn
    ctx.turn_counter += 1
    tid = turn_id or f"turn-{ctx.turn_counter}"
    valid_hex = len(trace_hint) >= 32 and all(
        c in "0123456789abcdefABCDEF" for c in trace_hint[:32]
    )
    trace_id = (
        trace_hint[:32].lower()
        if valid_hex
        else rows.make_trace_id(ctx.harness, ctx.session_id, f"turn:{ctx.turn_counter}:{tid}")
    )
    turn = _TurnRecord(
        index=ctx.turn_counter,
        turn_id=tid,
        trace_id=trace_id,
        start_ts_ns=ts_ns,
        end_ts_ns=ts_ns,
        model=ctx.model,
        effort=ctx.effort,
        workdir=ctx.workdir,
    )
    ctx.turns.append(turn)
    ctx.turns_by_id[tid] = turn
    ctx.current_turn = turn
    return turn


def _handle_session_meta(ctx: _CodexCtx, payload: Mapping[str, Any], stem: str) -> None:
    sid = payload.get("id") or payload.get("session_id")
    ctx.session_id = sid.strip() if isinstance(sid, str) and sid.strip() else stem
    if isinstance(payload.get("cwd"), str) and str(payload["cwd"]).strip():
        ctx.workdir = str(payload["cwd"]).strip()
    if isinstance(payload.get("cli_version"), str) and str(payload["cli_version"]).strip():
        ctx.version = str(payload["cli_version"]).strip()[:64]
    ctx.harness = _resolve_codex_harness(
        str(payload.get("originator") or ""), payload.get("source")
    )
    ctx.parsed.harness = ctx.harness
    ctx.parsed.session_id = ctx.session_id


def _mark_boundary(ctx: _CodexCtx, ts_ns: int) -> None:
    ctx.explicit_prev_ts_ns = ts_ns
    ctx.fallback_prev_ts_ns = ts_ns


def _handle_turn_context(ctx: _CodexCtx, payload: Mapping[str, Any], ts_ns: int) -> None:
    for attr, key in (("workdir", "cwd"), ("model", "model")):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            setattr(ctx, attr, val.strip())
    effort = rows.normalize_effort(payload.get("effort"))
    if effort:
        ctx.effort = effort
    turn_id = str(payload.get("turn_id") or "").strip()
    if turn_id:
        turn = _ensure_turn(ctx, turn_id, ts_ns)
        turn.model, turn.effort, turn.workdir = (
            ctx.model or turn.model,
            ctx.effort or turn.effort,
            ctx.workdir or turn.workdir,
        )
    if ctx.explicit_prev_ts_ns is None:
        _mark_boundary(ctx, ts_ns)


def _build_usage(
    ctx: _CodexCtx,
    usage: Mapping[str, Any],
    ts_ns: int,
    turn_id: str,
    key_prev: tuple[str, int | None],
) -> _UsageEvent | None:
    inp, out = (
        rows.non_neg_float(usage.get("input_tokens")),
        rows.non_neg_float(usage.get("output_tokens")),
    )
    if inp <= 0 and out <= 0:
        return None
    turn = _ensure_turn(ctx, turn_id, ts_ns)
    model = turn.model or ctx.model
    if not model or model == "codex-auto-review":
        return None
    key, prev_ts_ns = key_prev
    return _UsageEvent(
        ts_ns=ts_ns,
        prev_ts_ns=prev_ts_ns if prev_ts_ns is not None else turn.start_ts_ns,
        turn_id=turn.turn_id,
        trace_id=turn.trace_id,
        model=model,
        effort=turn.effort or ctx.effort,
        input_tokens=inp,
        cached_tokens=rows.non_neg_float(usage.get("cached_input_tokens")),
        output_tokens=out,
        reasoning_tokens=rows.non_neg_float(usage.get("reasoning_output_tokens")),
        key=key,
    )


def _handle_token_count(
    ctx: _CodexCtx, payload: Mapping[str, Any], ts_ns: int, turn_id: str
) -> None:
    info = _as_map(payload.get("info"))
    last_u = _as_map(info.get("last_token_usage")) if info is not None else None
    if info is None or last_u is None:
        return
    tot_u = _as_map(info.get("total_token_usage"))
    tot_key = (
        int(rows.non_neg_float(tot_u.get("input_tokens"))) if tot_u else 0,
        int(rows.non_neg_float(tot_u.get("output_tokens"))) if tot_u else 0,
        int(rows.non_neg_float(tot_u.get("total_tokens"))) if tot_u else len(ctx.fallback_usage),
    )
    if tot_u is not None and tot_key in ctx.seen_fallback_totals:
        return
    ctx.seen_fallback_totals.add(tot_key)
    key = f"tc:{len(ctx.fallback_usage)}:{ts_ns}"
    ev = _build_usage(ctx, last_u, ts_ns, turn_id, (key, ctx.fallback_prev_ts_ns))
    if ev is not None:
        ctx.fallback_usage.append(ev)
        ctx.fallback_prev_ts_ns = ts_ns


def _emit_turn_aborted(ctx: _CodexCtx, turn: _TurnRecord, ts_ns: int) -> None:
    turn.end_ts_ns = max(turn.end_ts_ns, ts_ns)
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    ctx.parsed.spans.append(
        rows.build_span_row(
            rows.SpanSpec(
                harness=ctx.harness,
                ts_ns=ts_ns,
                trace_id=turn.trace_id,
                span_id=rows.make_span_id(ctx.harness, ctx.session_id, f"int:{turn.turn_id}"),
                parent_span_id="",
                name="turn/interrupt",
                duration_ns=0,
                attrs_string={
                    "turn.id": turn.turn_id,
                    "thread.id": ctx.session_id,
                    "x.host_name": ctx.options.host_name,
                },
            )
        )
    )


def _emit_user_prompt(ctx: _CodexCtx, turn: _TurnRecord, text: str, ts_ns: int) -> None:
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    l_str = {
        "conversation.id": ctx.session_id,
        "x.prompt_redacted": "1",
        "prompt_status": "REDACTED",
        "x.host_name": ctx.options.host_name,
    }
    san.attach_exposure_strings(l_str, san.detect_exposure(text, "prompt"), prefix="x.")
    ctx.parsed.logs.append(
        rows.build_log_row(
            rows.LogSpec(
                harness=ctx.harness,
                ts_ns=ts_ns,
                log_id=rows.make_log_id(
                    ctx.harness, ctx.session_id, f"prompt:{turn.turn_id}:{ts_ns}"
                ),
                trace_id=turn.trace_id,
                span_id="",
                event_name="codex.user_prompt",
                attrs_string=l_str,
                attrs_number={"prompt_length": float(len(text))},
            )
        )
    )


def _handle_event_msg(ctx: _CodexCtx, payload: Mapping[str, Any], ts_ns: int) -> None:
    ev_type = str(payload.get("type") or "")
    turn_id = str(payload.get("turn_id") or "").strip()
    if ev_type == "task_started":
        started = rows.parse_timestamp_ns(payload.get("started_at")) or ts_ns
        _ensure_turn(ctx, turn_id, started, str(payload.get("trace_id") or ""))
        _mark_boundary(ctx, started)
    elif ev_type == "task_complete":
        turn = _ensure_turn(ctx, turn_id, ts_ns)
        dur = rows.non_neg_float(payload.get("duration_ms"))
        if dur > 0:
            turn.duration_ms = dur
        ttft = rows.non_neg_float(payload.get("time_to_first_token_ms"))
        if ttft > 0:
            turn.ttft_ms = ttft
        done = rows.parse_timestamp_ns(payload.get("completed_at"))
        if done is not None:
            turn.end_ts_ns = max(turn.end_ts_ns, done)
    elif ev_type == "turn_aborted":
        _emit_turn_aborted(ctx, _ensure_turn(ctx, turn_id, ts_ns), ts_ns)
    elif ev_type == "user_message":
        _emit_user_prompt(
            ctx, _ensure_turn(ctx, turn_id, ts_ns), str(payload.get("message") or ""), ts_ns
        )
        _mark_boundary(ctx, ts_ns)
    elif ev_type == "token_count":
        _handle_token_count(ctx, payload, ts_ns, turn_id)


def _emit_codex_tool_result(ctx: _CodexCtx, call: _PendingCall, out_text: str, ts_ns: int) -> None:
    if not rows.ts_in_window(ts_ns, ctx.options):
        return
    ctx.parsed.tool_calls += 1
    ctx.parsed.note_ts(ts_ns)
    try:
        parsed_args: object = json.loads(call.raw_args) if call.raw_args.strip() else {}
    except json.JSONDecodeError:
        parsed_args = call.raw_args
    info = san.canonical_args_info(parsed_args, raw_text=call.raw_args)
    exit_code = san.extract_exit_code(out_text)
    failed = (exit_code is not None and exit_code != 0) or out_text.lstrip().lower().startswith(
        "error:"
    )
    sig, sig_hash = san.normalize_failure_signature(out_text) if failed else ("", "")
    wd = (
        san.sanitize_workdir(parsed_args.get("workdir") or parsed_args.get("cwd"))
        if isinstance(parsed_args, Mapping)
        else ""
    )
    wd = wd or san.sanitize_workdir(call.workdir or ctx.workdir)
    l_str = {
        "conversation.id": ctx.session_id,
        "call_id": call.call_id,
        "tool_name": call.tool_name,
        "success": "false" if failed else "true",
        "x.command_head": info.shape.head if info.shape else "",
        "x.command_sub": info.shape.sub if info.shape else "",
        "x.verification_kinds": json.dumps(
            list(info.shape.verification_kinds) if info.shape else [], separators=(",", ":")
        ),
        "x.gate_bypass": str(info.gate_bypass),
        "x.targets": san.targets_json(info.targets),
        "x.arguments_hash": info.args_hash,
        "x.failure_signature": sig,
        "x.failure_signature_hash": sig_hash,
        "x.host_name": ctx.options.host_name,
    }
    if wd:
        l_str["x.workdir"] = wd
    if ctx.version:
        l_str["x.service_version"] = ctx.version
    san.attach_exposure_strings(
        l_str, info.exposure or san.detect_exposure(out_text, "tool_output"), prefix="x."
    )
    out_bytes = len(out_text.encode("utf-8", errors="replace"))
    l_num: dict[str, float] = {
        "duration_ms": max(0.0, (ts_ns - call.ts_ns) / 1_000_000.0),
        "x.arguments_length": float(info.args_length),
        "x.output_length": float(out_bytes),
        "x.output_truncated": 1.0 if out_bytes >= 2086 else 0.0,
        "x.gate_run": float(info.shape.gate_run if info.shape else 0),
        "x.segments": float(info.shape.segments if info.shape else 0),
    }
    if exit_code is not None:
        l_num["x.exit_code"] = float(exit_code)
    ctx.parsed.logs.append(
        rows.build_log_row(
            rows.LogSpec(
                harness=ctx.harness,
                ts_ns=ts_ns,
                log_id=rows.make_log_id(ctx.harness, ctx.session_id, f"tool:{call.call_id}"),
                trace_id=call.trace_id,
                span_id="",
                event_name="codex.tool_result",
                severity="ERROR" if failed else "INFO",
                attrs_string=l_str,
                attrs_number=l_num,
            )
        )
    )


def _handle_response_item(ctx: _CodexCtx, payload: Mapping[str, Any], ts_ns: int) -> None:
    item_type = str(payload.get("type") or "")
    meta = _as_map(payload.get("internal_chat_message_metadata_passthrough"))
    turn_id = str(meta.get("turn_id") or "") if meta else ""
    if item_type in ("function_call", "custom_tool_call"):
        call_id = str(payload.get("call_id") or payload.get("id") or "").strip()
        name = str(payload.get("name") or "").strip()
        if not call_id or not name:
            return
        raw_args = (
            payload.get("arguments") if item_type == "function_call" else payload.get("input")
        )
        turn = _ensure_turn(ctx, turn_id, ts_ns)
        ctx.pending_calls[call_id] = _PendingCall(
            call_id=call_id,
            tool_name=name,
            raw_args=raw_args if isinstance(raw_args, str) else json.dumps(raw_args or {}),
            ts_ns=ts_ns,
            trace_id=turn.trace_id,
            workdir=turn.workdir or ctx.workdir,
        )
    elif item_type in ("function_call_output", "custom_tool_call_output"):
        call = ctx.pending_calls.pop(str(payload.get("call_id") or "").strip(), None)
        if call is None:
            return
        raw_out = payload.get("output")
        out_text = raw_out if isinstance(raw_out, str) else json.dumps(raw_out or "")
        _emit_codex_tool_result(ctx, call, out_text, ts_ns)
        _mark_boundary(ctx, ts_ns)


def _emit_usage_event(ctx: _CodexCtx, ev: _UsageEvent, idx: int) -> None:
    turn = ctx.turns_by_id.get(ev.turn_id)
    if turn is not None:
        turn.output_tokens += ev.output_tokens
        turn.reasoning_tokens += ev.reasoning_tokens
        turn.model = turn.model or ev.model
    if not rows.ts_in_window(ev.ts_ns, ctx.options):
        return
    ctx.parsed.model_calls += 1
    ctx.parsed.note_ts(ev.ts_ns)
    dur_ns = rows.clamp_step_duration_ns(ev.prev_ts_ns, ev.ts_ns)
    start_ns = ev.ts_ns - dur_ns
    run_id, try_id, stream_id, handle_id = (
        rows.make_span_id(ctx.harness, ctx.session_id, f"{pfx}:{idx}:{ev.key}")
        for pfx in ("run", "try", "stream", "handle")
    )
    base_attrs = {
        "conversation.id": ctx.session_id,
        "thread.id": ctx.session_id,
        "turn_id": ev.turn_id,
        "model": ev.model,
        "x.host_name": ctx.options.host_name,
    }
    tok_nums = {
        "gen_ai.usage.input_tokens": ev.input_tokens,
        "gen_ai.usage.output_tokens": ev.output_tokens,
    }
    for sid, pid, name, s_ts, s_dur, nums in (
        (run_id, "", "run_sampling_request", start_ns, dur_ns, {}),
        (try_id, run_id, "try_run_sampling_request", start_ns, dur_ns, {}),
        (stream_id, try_id, "receiving_stream", start_ns, dur_ns, {}),
        (handle_id, stream_id, "handle_responses", ev.ts_ns, 0, tok_nums),
    ):
        ctx.parsed.spans.append(
            rows.build_span_row(
                rows.SpanSpec(
                    harness=ctx.harness,
                    ts_ns=s_ts,
                    trace_id=ev.trace_id,
                    span_id=sid,
                    parent_span_id=pid,
                    name=name,
                    duration_ns=s_dur,
                    attrs_string=base_attrs,
                    attrs_number=nums,
                )
            )
        )
    l_str = {
        "event.kind": "response.completed",
        "conversation.id": ctx.session_id,
        "model": ev.model,
        "x.host_name": ctx.options.host_name,
    }
    if ev.effort:
        l_str["model_reasoning_effort"] = ev.effort
    if ctx.version:
        l_str["x.service_version"] = ctx.version
    l_num: dict[str, float] = {
        "input_token_count": ev.input_tokens,
        "cached_token_count": ev.cached_tokens,
        "output_token_count": ev.output_tokens,
        "reasoning_token_count": ev.reasoning_tokens,
    }
    if turn is not None and turn.ttft_ms is not None and turn.ttft_ms < dur_ns / 1_000_000.0:
        l_num["ttft_ms"] = turn.ttft_ms
    ctx.parsed.logs.append(
        rows.build_log_row(
            rows.LogSpec(
                harness=ctx.harness,
                ts_ns=ev.ts_ns,
                log_id=rows.make_log_id(ctx.harness, ctx.session_id, f"sse:{idx}:{ev.key}"),
                trace_id=ev.trace_id,
                span_id=handle_id,
                event_name="codex.sse_event",
                attrs_string=l_str,
                attrs_number=l_num,
            )
        )
    )


def _emit_turns(ctx: _CodexCtx) -> None:
    explicit_turns = {ev.turn_id for ev in ctx.explicit_usage}
    fallback = [ev for ev in ctx.fallback_usage if ev.turn_id not in explicit_turns]
    for idx, ev in enumerate(sorted([*ctx.explicit_usage, *fallback], key=lambda e: e.ts_ns)):
        _emit_usage_event(ctx, ev, idx)
    for turn in ctx.turns:
        model = turn.model or ctx.model
        if (
            not model
            or model == "codex-auto-review"
            or not rows.ts_in_window(turn.start_ts_ns, ctx.options)
        ):
            continue
        ctx.parsed.turns += 1
        ctx.parsed.note_ts(turn.start_ts_ns)
        ctx.parsed.note_ts(turn.end_ts_ns)
        dur_ns = (
            int(turn.duration_ms * 1_000_000)
            if turn.duration_ms is not None
            else max(0, turn.end_ts_ns - turn.start_ts_ns)
        )
        t_str = {
            "thread.id": ctx.session_id,
            "conversation.id": ctx.session_id,
            "turn.id": turn.turn_id,
            "model": model,
            "x.host_name": ctx.options.host_name,
        }
        effort = turn.effort or ctx.effort
        if effort:
            t_str["codex.turn.reasoning_effort"] = effort
        wd = san.sanitize_workdir(turn.workdir or ctx.workdir)
        if wd:
            t_str["cwd"] = wd
        if ctx.version:
            t_str["x.service_version"] = ctx.version
        ctx.parsed.spans.append(
            rows.build_span_row(
                rows.SpanSpec(
                    harness=ctx.harness,
                    ts_ns=turn.start_ts_ns,
                    trace_id=turn.trace_id,
                    span_id=rows.make_span_id(
                        ctx.harness, ctx.session_id, f"turn:{turn.index}:{turn.turn_id}"
                    ),
                    parent_span_id="",
                    name="session_task.turn",
                    duration_ns=dur_ns,
                    attrs_string=t_str,
                    attrs_number={
                        "codex.turn.token_usage.output_tokens": turn.output_tokens,
                        "codex.turn.token_usage.reasoning_output_tokens": turn.reasoning_tokens,
                    },
                )
            )
        )


def _dispatch_record(ctx: _CodexCtx, rec: Mapping[str, Any], stem: str) -> None:
    rec_type = rec.get("type")
    payload = _as_map(rec.get("payload"))
    if rec_type == "session_meta" and payload is not None:
        _handle_session_meta(ctx, payload, stem)
        return
    ts_ns = rows.parse_timestamp_ns(rec.get("timestamp"))
    if ts_ns is None or payload is None:
        return
    if rec_type == "turn_context":
        _handle_turn_context(ctx, payload, ts_ns)
    elif rec_type == "token_usage_record":
        usage = _as_map(payload.get("usage"))
        if usage is not None:
            k = f"rec:{payload.get('response_id') or len(ctx.explicit_usage)}"
            tid = str(payload.get("turn_id") or "").strip()
            ev = _build_usage(ctx, usage, ts_ns, tid, (k, ctx.explicit_prev_ts_ns))
            if ev is not None:
                ctx.explicit_usage.append(ev)
                ctx.explicit_prev_ts_ns = ts_ns
    elif rec_type == "event_msg":
        _handle_event_msg(ctx, payload, ts_ns)
    elif rec_type == "response_item":
        _handle_response_item(ctx, payload, ts_ns)


def parse_codex_file(path: Path, options: rows.ParseOptions) -> rows.ParsedSession | None:
    parsed = rows.ParsedSession(
        harness_group=_HARNESS_GROUP,
        harness="codex_cli_rs",
        session_id=path.stem,
        source_file=rows.safe_source_label(path),
    )
    ctx = _CodexCtx(session_id=path.stem, options=options, parsed=parsed)
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        for raw_line in handle:
            if not (stripped := raw_line.strip()):
                continue
            try:
                rec = json.loads(stripped)
            except json.JSONDecodeError:
                parsed.malformed_lines += 1
                continue
            if isinstance(rec, Mapping):
                _dispatch_record(ctx, rec, path.stem)
            else:
                parsed.malformed_lines += 1
    _emit_turns(ctx)
    return parsed if (parsed.spans or parsed.logs or parsed.hook_events) else None
