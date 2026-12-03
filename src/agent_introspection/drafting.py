from __future__ import annotations

import json
import os
import shlex
import shutil
import sqlite3
import subprocess
import tempfile
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from agent_introspection import candidates
from agent_introspection.config import is_valid_model_name
from agent_introspection.facts import SqlRunner
from agent_introspection.interventions import CANONICAL_TIER_LABELS, InterventionType
from agent_introspection.proposals import (
    CLUSTER_TASK_RATE,
    MIN_METRIC_WINDOW_DAYS,
    SUCCESS_METRICS,
    ProposalInput,
    create_proposal,
    immediate_transaction,
    metric_for_subject,
)
from agent_introspection.review import (
    PROPOSAL_EFFORT,
    PROPOSAL_LIMITS,
    PROPOSAL_MODEL,
    import_model_output,
    release_review_session,
    validate_model_output,
)

CODEX_TIMEOUT_SECONDS = 3600.0
SCHEMA_PLACEHOLDER = "<output-schema.json>"
TELEMETRY_OFF = (
    'otel.exporter="none"',
    'otel.trace_exporter="none"',
    'otel.metrics_exporter="none"',
)


class DraftingError(RuntimeError):
    pass


@dataclass(frozen=True)
class CodexResult:
    returncode: int
    stdout: str
    stderr: str


type CodexRunner = Callable[[list[str], str], CodexResult]
type BinaryLocator = Callable[[str], str | None]


def run_codex(command: list[str], prompt: str) -> CodexResult:
    try:
        completed = subprocess.run(
            command,
            input=prompt,
            text=True,
            capture_output=True,
            check=False,
            timeout=CODEX_TIMEOUT_SECONDS,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise DraftingError(f"codex exec could not complete: {exc}") from exc
    return CodexResult(completed.returncode, completed.stdout, completed.stderr)


@dataclass(frozen=True, slots=True)
class CodexAccess:
    run: CodexRunner = run_codex
    locate: BinaryLocator = shutil.which


SYSTEM_CODEX = CodexAccess()


def codex_command(cwd: Path, schema_path: str, model: str = PROPOSAL_MODEL) -> list[str]:
    overrides = [item for value in TELEMETRY_OFF for item in ("-c", value)]
    return [
        "codex",
        "exec",
        "--model",
        model,
        "-c",
        f'model_reasoning_effort="{PROPOSAL_EFFORT}"',
        *overrides,
        "--sandbox",
        "read-only",
        "--skip-git-repo-check",
        "-C",
        str(cwd),
        "--json",
        "--output-schema",
        schema_path,
        "-",
    ]


def _string_list() -> dict[str, Any]:
    return {"type": "array", "items": {"type": "string"}}


def _object(properties: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


def _metric_schema(metrics: list[str], harnesses: list[str]) -> dict[str, Any]:
    harness: dict[str, Any] = {"type": "string"}
    if harnesses:
        harness["enum"] = harnesses
    return _object({
        "metric": {"type": "string", "enum": metrics},
        "harnesses": {"type": "array", "items": harness, "minItems": 1},
        "baseline_days": {"type": "integer", "minimum": MIN_METRIC_WINDOW_DAYS},
        "evaluation_days": {"type": "integer", "minimum": MIN_METRIC_WINDOW_DAYS},
        "max_ratio": {"type": "number", "exclusiveMinimum": 0, "maximum": 1},
    })


def _proposal_schema(
    candidate_ids: list[str], metrics: list[str], harnesses: list[str]
) -> dict[str, Any]:
    tier = _object({
        "tier": {"type": "string", "enum": list(CANONICAL_TIER_LABELS)},
        "can_enforce": {"type": "boolean"},
        "reason_unavailable": {"type": ["string", "null"]},
    })
    handoff = _object({
        "skill_name": {"type": "string"},
        "workflow_owner": {"type": ["string", "null"]},
        "ordered_steps": _string_list(),
    })
    return _object({
        "finding_id": {"type": "string", "enum": candidate_ids},
        "root_cause": {"type": "string"},
        "trend_window": {"type": "string"},
        "occurrence_count": {"type": "integer"},
        "task_count": {"type": "integer"},
        "day_count": {"type": "integer"},
        "representative_evidence": _string_list(),
        "membership_rationale": {"type": "string"},
        "intervention_type": {"type": "string", "enum": [str(t) for t in InterventionType]},
        "scope": {"type": "string"},
        "target": {"type": "string"},
        "intended_change": {"type": "string"},
        "established_tool_audit": {
            "type": "array",
            "items": tier,
            "minItems": len(CANONICAL_TIER_LABELS),
            "maxItems": len(CANONICAL_TIER_LABELS),
        },
        "rejected_alternatives": _string_list(),
        "validation_criteria": _string_list(),
        "rollback_criteria": _string_list(),
        "predicted_success_metric": _metric_schema(metrics, harnesses),
        "create_skill_handoff": {"anyOf": [handoff, {"type": "null"}]},
    })


def output_schema(review: dict[str, Any]) -> dict[str, Any]:
    ids = list(review["ordered_candidate_ids"])
    subjects = [
        candidate.get("finding", {}).get("subject", {})
        for candidate in review["payload"]["candidates"]
    ]
    harnesses = sorted({str(name) for subject in subjects for name in subject.get("harnesses", [])})
    kinds = [metric_for_subject(subject) for subject in subjects]
    metrics = sorted({kind for kind in kinds if kind}) if all(kinds) else list(SUCCESS_METRICS)
    echo = {
        key: {"type": "integer" if key == "schema_version" else "string", "enum": [review[key]]}
        for key in (
            "session_id",
            "nonce",
            "schema_version",
            "payload_hash",
            "requested_model",
            "requested_effort",
        )
    }
    result = _object({
        "candidate_id": {"type": "string", "enum": ids},
        "proposal": _proposal_schema(ids, metrics, harnesses),
    })
    return _object({
        **echo,
        "results": {
            "type": "array",
            "items": result,
            "minItems": len(ids),
            "maxItems": len(ids),
        },
    })


_INSTRUCTIONS = f"""\
You are drafting one intervention proposal for a recurring agent problem: a
tool-failure cluster (the finding subject has tool_family and failure_class). You
are read-only: never edit, create, or delete files, never run commands that change
state, and never apply the intervention. Only investigate and answer.

For each candidate in the review payload below:

1. Root cause. Reason from the candidate's evidence pack only (for example daily
   counts, working directories, command shape, failure signatures, what the agent
   did next, task outcomes and labels, example tasks). State the most likely cause of the
   recurrence, not a restatement of the symptom.
2. Established-tool audit. The working directory is the one where the cluster's
   failures ran most (the evidence pack's first workdir) when it exists on this
   machine. Inspect the established tools of its repository first (package scripts,
   Makefile/justfile, pyproject/tool configs, pre-commit and lint configs, CI,
   hooks, AGENTS.md, skills). Record established_tool_audit as exactly these
   three tiers in this order: {json.dumps(list(CANONICAL_TIER_LABELS))}. For
   each give can_enforce (true only if that tier can deterministically prevent
   or catch the failure) and reason_unavailable (null when can_enforce is true,
   otherwise a concrete reason). At most one tier may be true: the first tier
   that can enforce it.
3. Choose exactly one intervention_type:
   - the first tier that can enforce: established_tool, new_tool or
     bespoke_script, in that order;
   - otherwise, if a workflow skill owns the behavior: improve_skill, with
     create_skill_handoff naming that skill;
   - otherwise, if the behavior is a repeated ordered workflow with no owner:
     create_skill, with create_skill_handoff describing the ordered steps;
   - otherwise agents_guidance, with scope folder, project or cross-project and
     target "folder guidance", "project guidance" or "~/.codex/AGENTS.md".
   create_skill_handoff is null for every other type.
4. predicted_success_metric: {{"metric": "{CLUSTER_TASK_RATE}", "harnesses":
   the subset of the finding's harnesses the change affects, "baseline_days"
   and "evaluation_days": integers >= {MIN_METRIC_WINDOW_DAYS}, "max_ratio": a
   number in (0, 1]}}. {CLUSTER_TASK_RATE} is the share of tasks that hit the
   failure cluster. Success means the share in the evaluation window after the
   change is applied is at most max_ratio times the share in the baseline window
   before.
5. Copy occurrence_count, task_count and day_count from the finding
   (occurrence_count, canonical_task_count, local_day_count), set finding_id to
   the candidate id, and put evidence references (signatures, example task ids)
   in representative_evidence. Give concrete validation and rollback criteria.

Answer with only the JSON document matching the output schema. Echo
session_id, nonce, schema_version, payload_hash, requested_model and
requested_effort exactly as given, with one result per candidate in the given
order. Keep the whole document under {PROPOSAL_LIMITS.max_output_characters}
characters.
"""


def build_prompt(review: dict[str, Any]) -> str:
    envelope = {
        key: review[key]
        for key in (
            "session_id",
            "nonce",
            "schema_version",
            "payload_hash",
            "requested_model",
            "requested_effort",
            "ordered_candidate_ids",
        )
    }
    return (
        f"{_INSTRUCTIONS}\nReview envelope:\n{json.dumps(envelope, sort_keys=True)}\n\n"
        f"Review payload:\n{json.dumps(review['payload'], sort_keys=True)}\n"
    )


def _usable_directory(path: Path) -> bool:
    return path.is_dir() and os.access(path, os.R_OK | os.X_OK)


def working_directory(review: dict[str, Any], fallback: Path) -> Path:
    for candidate in review["payload"]["candidates"]:
        for entry in candidate.get("evidence", {}).get("workdirs", []):
            raw = entry.get("workdir")
            if raw:
                path = Path(str(raw)).expanduser()
                if _usable_directory(path):
                    return path
    return fallback


@dataclass
class CodexRun:
    thread_id: str | None = None
    message: str | None = None
    usage: dict[str, int] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)


def _record_event(run: CodexRun, event: dict[str, Any]) -> None:
    kind = event.get("type")
    if kind == "thread.started":
        run.thread_id = str(event.get("thread_id") or "") or None
    elif kind == "item.completed":
        item = event.get("item") or {}
        if item.get("type") == "agent_message" and isinstance(item.get("text"), str):
            run.message = item["text"]
    elif kind == "turn.completed":
        for key, value in (event.get("usage") or {}).items():
            if isinstance(value, int) and not isinstance(value, bool):
                run.usage[key] = run.usage.get(key, 0) + value
    elif kind in ("turn.failed", "error"):
        error = event.get("error")
        detail = error.get("message") if isinstance(error, dict) else event.get("message")
        run.errors.append(str(detail or kind))


def parse_events(stdout: str) -> CodexRun:
    run = CodexRun()
    for line in stdout.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            _record_event(run, event)
    return run


def provenance(run: CodexRun, model: str = PROPOSAL_MODEL) -> dict[str, Any]:
    if not run.thread_id:
        raise DraftingError("codex exec reported no thread id")
    input_tokens = run.usage.get("input_tokens")
    output_tokens = run.usage.get("output_tokens")
    if input_tokens is None or output_tokens is None:
        raise DraftingError("codex exec reported no token usage")
    return {
        "model": model,
        "effort": PROPOSAL_EFFORT,
        "trace_id": run.thread_id,
        "token_count": input_tokens + output_tokens,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
    }


def import_proposals(
    connection: sqlite3.Connection, document: dict[str, Any], provenance: dict[str, Any]
) -> list[str]:
    with immediate_transaction(connection):
        results = validate_model_output(connection, document, provenance=provenance)
        proposal_inputs: list[ProposalInput] = []
        for result in results:
            payload = result.get("proposal")
            if not isinstance(payload, dict):
                raise ValueError("proposal result requires a proposal object")
            proposal_input = ProposalInput(**payload)
            if proposal_input.finding_id != result.get("candidate_id"):
                raise ValueError("proposal finding_id must match its reviewed candidate_id")
            finding = connection.execute(
                "SELECT trend_state FROM findings WHERE id = ?", (proposal_input.finding_id,)
            ).fetchone()
            if finding is None or finding[0] != "actionable":
                raise ValueError("only actionable findings can produce proposals")
            proposal_inputs.append(proposal_input)
        import_model_output(connection, document, provenance=provenance, outer_transaction=True)
        return [
            create_proposal(connection, value, outer_transaction=True) for value in proposal_inputs
        ]


@dataclass(frozen=True)
class DraftRequest:
    reserved_model_budget: int
    batch_id: str | None = None
    dry_run: bool = False
    model: str = PROPOSAL_MODEL


def _resolve_codex(codex: CodexRunner | CodexAccess) -> CodexAccess:
    if isinstance(codex, CodexAccess):
        return codex
    return CodexAccess(run=codex, locate=lambda _name: "/fake/codex")


def _validate_model(model: str) -> str:
    if not is_valid_model_name(model):
        raise ValueError("drafting model must be a valid model name without whitespace")
    return model


def _validate_working_directory(cwd: Path) -> Path:
    if not _usable_directory(cwd):
        raise DraftingError(f"drafting working directory is not an accessible directory: {cwd}")
    return cwd


def _validate_codex_binary(locate: BinaryLocator) -> None:
    if locate("codex") is None:
        raise DraftingError("codex executable not found on PATH")


def _export(
    connection: sqlite3.Connection, run: SqlRunner, request: DraftRequest
) -> dict[str, Any]:
    return candidates.export(
        connection,
        run,
        reserved_model_budget=request.reserved_model_budget,
        batch_id=request.batch_id,
        model=request.model,
    )


def _dry_run(
    connection: sqlite3.Connection, run: SqlRunner, request: DraftRequest, fallback_cwd: Path
) -> dict[str, Any]:
    scratch = sqlite3.connect(":memory:")
    try:
        connection.backup(scratch)
        exported = _export(scratch, run, request)
    finally:
        scratch.close()
    if exported["status"] != "exported":
        return exported
    review = exported["review"]
    cwd = _validate_working_directory(working_directory(review, fallback_cwd))
    command = codex_command(cwd, SCHEMA_PLACEHOLDER, review["requested_model"])
    return {
        "status": "dry_run",
        "review": review,
        "command": command,
        "command_line": shlex.join(command),
        "output_schema": output_schema(review),
        "prompt": build_prompt(review),
    }


def _output_document(result: CodexResult, parsed: CodexRun) -> dict[str, Any]:
    if result.returncode != 0 or parsed.errors:
        lines = result.stderr.strip().splitlines()
        detail = "; ".join(parsed.errors) or (lines[-1] if lines else f"exit {result.returncode}")
        raise DraftingError(f"codex exec failed: {detail}")
    if parsed.message is None:
        raise DraftingError("codex exec produced no agent message")
    try:
        document = json.loads(parsed.message)
    except json.JSONDecodeError as exc:
        raise ValueError("codex output is not a JSON document") from exc
    if not isinstance(document, dict):
        raise ValueError("codex output must be a JSON object")
    return document


def _execute_draft(
    connection: sqlite3.Connection,
    review: dict[str, Any],
    cwd: Path,
    access: CodexAccess,
) -> dict[str, Any]:
    _validate_working_directory(cwd)
    requested_model = str(review["requested_model"])
    with tempfile.TemporaryDirectory(prefix="agent-introspection-draft-") as directory:
        schema_path = Path(directory) / "output-schema.json"
        schema_path.write_text(json.dumps(output_schema(review)))
        result = access.run(
            codex_command(cwd, str(schema_path), requested_model),
            build_prompt(review),
        )
    parsed = parse_events(result.stdout)
    document = _output_document(result, parsed)
    model_provenance = provenance(parsed, model=requested_model)
    proposal_ids = import_proposals(connection, document, model_provenance)
    return {
        "status": "created",
        "proposal_ids": proposal_ids,
        "review_session_id": review["session_id"],
        "cwd": str(cwd),
        "trace_id": model_provenance["trace_id"],
        "token_count": model_provenance["token_count"],
    }


def draft(
    connection: sqlite3.Connection,
    run: SqlRunner,
    request: DraftRequest,
    *,
    codex: CodexRunner | CodexAccess = SYSTEM_CODEX,
    fallback_cwd: Path | None = None,
) -> dict[str, Any]:
    access = _resolve_codex(codex)
    _validate_model(request.model)
    _validate_codex_binary(access.locate)
    cwd_fallback = fallback_cwd or Path.cwd()
    if request.dry_run:
        return _dry_run(connection, run, request, cwd_fallback)
    exported = _export(connection, run, request)
    if exported["status"] != "exported":
        return exported
    review = exported["review"]
    imported = False
    try:
        outcome = _execute_draft(
            connection, review, working_directory(review, cwd_fallback), access
        )
        imported = True
        return outcome
    finally:
        if not imported:
            release_review_session(connection, review["session_id"])
