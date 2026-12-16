"""Hypothesis stateful model test for multi-day facts, subagent DAGs, and rollup refreshes."""

from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass

from hypothesis import Phase, settings, strategies as st
from hypothesis.stateful import Bundle, RuleBasedStateMachine, invariant, rule

from agent_introspection.facts import project_buckets

_NON_INTERACTIVE = frozenset(project_buckets.NON_INTERACTIVE_BUCKET_CLASSES)
_DAYS = ("2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04")
_HARNESSES = ("codex-app-server", "antigravity-cli", "claude-code")
_MODELS = ("gpt-5.4", "claude-opus-4-6")
_BUCKETS: tuple[tuple[str, str], ...] = (
    ("agent-introspection", "code_repo"),
    ("docs:planning", "docs_planning"),
    ("scratch:tmp", "scratch_tmp"),
    ("eval:bench", "eval_sandbox"),
    ("unattributed", "unattributed"),
)

type RollupKey = tuple[str, str, str, str, str, int]


@dataclass(frozen=True)
class _SessionRecord:
    session_id: str
    harness: str
    parent_session_id: str | None
    has_own_task: bool
    project_bucket: str
    bucket_class: str
    is_automated_test: bool


@dataclass(frozen=True)
class _TaskRecord:
    task_id: str
    session_id: str
    harness: str
    start_day: str
    end_day: str
    model: str
    is_subagent: int
    is_errored_system: bool


@dataclass(frozen=True)
class _UsageEvent:
    event_id: str
    session_id: str
    task_id: str | None
    event_day: str
    cost_usd: float
    input_tokens: int
    output_tokens: int


@dataclass(frozen=True)
class _DiagnosticRow:
    task_id: str
    session_id: str
    harness: str
    start_day: str
    model: str
    project_bucket: str
    bucket_class: str
    is_subagent: int
    is_structural_clean: int
    is_clean_interactive: int
    cost_usd: float
    subagent_cost_usd: float
    input_tokens: int
    output_tokens: int
    subagent_tokens: int


@dataclass(frozen=True)
class _RollupRow:
    key: RollupKey
    tasks: int
    sessions: int
    structural_clean_tasks: int
    cost_usd: float
    subagent_cost_usd: float
    input_tokens: int
    output_tokens: int
    subagent_tokens: int
    session_ids: frozenset[str]
    version: int


def _resolve_root_session(
    session_id: str,
    sessions: dict[str, _SessionRecord],
) -> _SessionRecord:
    cur = sessions[session_id]
    seen = {session_id}
    while cur.parent_session_id is not None and cur.parent_session_id not in seen:
        parent = sessions.get(cur.parent_session_id)
        if parent is None:
            break
        seen.add(parent.session_id)
        cur = parent
    return cur


def _effective_bucket(
    sess: _SessionRecord,
    root: _SessionRecord,
) -> tuple[str, str]:
    """Mirror 005_diagnostics.sql parent bucket inheritance for spawned subagent sessions."""
    is_sub = sess.parent_session_id is not None
    if not is_sub:
        return sess.project_bucket, sess.bucket_class
    own_usable = (
        sess.project_bucket != ""
        and sess.project_bucket != "unattributed"
        and not sess.project_bucket.startswith("scratch:")
    )
    if own_usable:
        return sess.project_bucket, sess.bucket_class
    parent_good = (
        root.project_bucket != ""
        and root.project_bucket != "unattributed"
        and not root.project_bucket.startswith("scratch:")
    )
    if parent_good:
        return root.project_bucket, root.bucket_class
    if root.project_bucket not in ("", "unattributed"):
        return root.project_bucket, root.bucket_class
    return sess.project_bucket, sess.bucket_class


def _materialize_diagnostics(
    sessions: dict[str, _SessionRecord],
    tasks: dict[str, _TaskRecord],
    usage_events: list[_UsageEvent],
) -> list[_DiagnosticRow]:
    """Reference materialization matching 005_diagnostics.sql subagent & bucket rules."""
    task_by_id = dict(tasks)
    first_root_task: dict[str, str] = {}
    for task in tasks.values():
        if task.is_subagent == 0 and task.session_id not in first_root_task:
            first_root_task[task.session_id] = task.task_id

    cost_by_task: dict[str, float] = defaultdict(float)
    sub_cost_by_task: dict[str, float] = defaultdict(float)
    in_tok_by_task: dict[str, int] = defaultdict(int)
    out_tok_by_task: dict[str, int] = defaultdict(int)
    sub_tok_by_task: dict[str, int] = defaultdict(int)

    for ev in usage_events:
        sess = sessions[ev.session_id]
        if ev.task_id is not None and ev.task_id in task_by_id:
            target = ev.task_id
            # Tasked child's own usage stays on the child row; never added to parent too.
            cost_by_task[target] += ev.cost_usd
            in_tok_by_task[target] += ev.input_tokens
            out_tok_by_task[target] += ev.output_tokens
        else:
            # Untasked child thread rolls up into its root session's enclosing root task.
            root = _resolve_root_session(ev.session_id, sessions)
            target = first_root_task[root.session_id]
            cost_by_task[target] += ev.cost_usd
            in_tok_by_task[target] += ev.input_tokens
            out_tok_by_task[target] += ev.output_tokens
            if sess.parent_session_id is not None:
                sub_cost_by_task[target] += ev.cost_usd
                sub_tok_by_task[target] += ev.input_tokens + ev.output_tokens

    rows: list[_DiagnosticRow] = []
    for task in tasks.values():
        sess = sessions[task.session_id]
        root = _resolve_root_session(task.session_id, sessions)
        bucket, bucket_class = _effective_bucket(sess, root)
        is_structural = int(not root.is_automated_test and not task.is_errored_system)
        is_clean_interactive = int(is_structural == 1 and bucket_class not in _NON_INTERACTIVE)
        rows.append(
            _DiagnosticRow(
                task_id=task.task_id,
                session_id=task.session_id,
                harness=task.harness,
                start_day=task.start_day,
                model=task.model,
                project_bucket=bucket,
                bucket_class=bucket_class,
                is_subagent=task.is_subagent,
                is_structural_clean=is_structural,
                is_clean_interactive=is_clean_interactive,
                cost_usd=cost_by_task[task.task_id],
                subagent_cost_usd=sub_cost_by_task[task.task_id],
                input_tokens=in_tok_by_task[task.task_id],
                output_tokens=out_tok_by_task[task.task_id],
                subagent_tokens=sub_tok_by_task[task.task_id],
            )
        )
    return rows


def _aggregate_rollup_groups(
    diagnostics: list[_DiagnosticRow],
    *,
    days: frozenset[str] | None,
    version: int,
) -> dict[RollupKey, _RollupRow]:
    """Mirror select_daily_rollups.sql new_groups aggregation."""
    grouped: dict[RollupKey, list[_DiagnosticRow]] = defaultdict(list)
    for row in diagnostics:
        if days is not None and row.start_day not in days:
            continue
        key: RollupKey = (
            row.start_day,
            row.project_bucket,
            row.bucket_class,
            row.harness,
            row.model,
            row.is_clean_interactive,
        )
        grouped[key].append(row)

    out: dict[RollupKey, _RollupRow] = {}
    for key, items in grouped.items():
        root_sessions = frozenset(d.session_id for d in items if d.is_subagent == 0)
        out[key] = _RollupRow(
            key=key,
            tasks=sum(1 for d in items if d.is_subagent == 0),
            sessions=len(root_sessions),
            structural_clean_tasks=sum(
                1 for d in items if d.is_subagent == 0 and d.is_structural_clean == 1
            ),
            cost_usd=sum(d.cost_usd for d in items),
            subagent_cost_usd=sum(
                d.cost_usd if d.is_subagent == 1 else d.subagent_cost_usd for d in items
            ),
            input_tokens=sum(d.input_tokens for d in items),
            output_tokens=sum(d.output_tokens for d in items),
            subagent_tokens=sum(
                (d.input_tokens + d.output_tokens) if d.is_subagent == 1 else d.subagent_tokens
                for d in items
            ),
            session_ids=root_sessions,
            version=version,
        )
    return out


def _tombstone_row(key: RollupKey, version: int) -> _RollupRow:
    return _RollupRow(
        key=key,
        tasks=0,
        sessions=0,
        structural_clean_tasks=0,
        cost_usd=0.0,
        subagent_cost_usd=0.0,
        input_tokens=0,
        output_tokens=0,
        subagent_tokens=0,
        session_ids=frozenset(),
        version=version,
    )


def _final_non_empty(log: list[_RollupRow]) -> dict[RollupKey, _RollupRow]:
    """ClickHouse ReplacingMergeTree(refreshed_at) FINAL + non-empty predicate."""
    latest: dict[RollupKey, _RollupRow] = {}
    for row in log:
        prev = latest.get(row.key)
        if prev is None or row.version >= prev.version:
            latest[row.key] = row
    return {
        k: r
        for k, r in latest.items()
        if r.tasks > 0 or r.input_tokens > 0 or r.output_tokens > 0 or r.cost_usd > 0.0
    }


class DailyRollupStateMachine(RuleBasedStateMachine):
    """Stateful model comparing incremental ReplacingMergeTree rollups against a full oracle."""

    roots = Bundle("roots")
    sessions_bundle = Bundle("sessions")
    tasks_bundle = Bundle("tasks")

    def __init__(self) -> None:
        super().__init__()
        self.sessions: dict[str, _SessionRecord] = {}
        self.tasks: dict[str, _TaskRecord] = {}
        self.usage_events: list[_UsageEvent] = []
        self.rollup_log: list[_RollupRow] = []
        self.dirty_days: set[str] = set()
        self._seq = 0
        self._version = 0

    def _next_id(self, prefix: str) -> str:
        self._seq += 1
        return f"{prefix}-{self._seq}"

    def _refresh_days(self, days: frozenset[str]) -> None:
        self._version += 1
        version = self._version
        diag = _materialize_diagnostics(self.sessions, self.tasks, self.usage_events)
        new_groups = _aggregate_rollup_groups(diag, days=days, version=version)
        existing = _final_non_empty(self.rollup_log)
        for row in new_groups.values():
            self.rollup_log.append(row)
        for key in existing:
            if key[0] in days and key not in new_groups:
                self.rollup_log.append(_tombstone_row(key, version))
        self.dirty_days -= set(days)

    @rule(
        target=roots,
        harness=st.sampled_from(_HARNESSES),
        bucket_pair=st.sampled_from(_BUCKETS),
        day_spec=st.tuples(
            st.integers(min_value=0, max_value=len(_DAYS) - 1),
            st.booleans(),
            st.sampled_from(_MODELS),
        ),
        flags=st.tuples(st.booleans(), st.booleans()),
    )
    def create_root_session(
        self,
        harness: str,
        bucket_pair: tuple[str, str],
        day_spec: tuple[int, bool, str],
        flags: tuple[bool, bool],
    ) -> str:
        start_idx, straddle, model = day_spec
        is_automated_test, is_errored_system = flags
        sid = self._next_id("root")
        tid = self._next_id("task")
        start_day = _DAYS[start_idx]
        end_day = _DAYS[min(len(_DAYS) - 1, start_idx + (1 if straddle else 0))]
        self.sessions[sid] = _SessionRecord(
            session_id=sid,
            harness=harness,
            parent_session_id=None,
            has_own_task=True,
            project_bucket=bucket_pair[0],
            bucket_class=bucket_pair[1],
            is_automated_test=is_automated_test,
        )
        self.tasks[tid] = _TaskRecord(
            task_id=tid,
            session_id=sid,
            harness=harness,
            start_day=start_day,
            end_day=end_day,
            model=model,
            is_subagent=0,
            is_errored_system=is_errored_system,
        )
        self.dirty_days.add(start_day)
        return sid

    @rule(
        target=sessions_bundle,
        parent_id=st.one_of(roots, sessions_bundle),
        has_own_task=st.booleans(),
        bucket_pair=st.sampled_from(_BUCKETS),
        day_model=st.tuples(
            st.integers(min_value=0, max_value=len(_DAYS) - 1),
            st.sampled_from(_MODELS),
        ),
    )
    def spawn_child_subagent(
        self,
        parent_id: str,
        has_own_task: bool,
        bucket_pair: tuple[str, str],
        day_model: tuple[int, str],
    ) -> str:
        start_idx, model = day_model
        parent = self.sessions[parent_id]
        cid = self._next_id("child")
        self.sessions[cid] = _SessionRecord(
            session_id=cid,
            harness=parent.harness,
            parent_session_id=parent_id,
            has_own_task=has_own_task,
            project_bucket=bucket_pair[0],
            bucket_class=bucket_pair[1],
            is_automated_test=False,
        )
        if has_own_task:
            tid = self._next_id("subtask")
            start_day = _DAYS[start_idx]
            self.tasks[tid] = _TaskRecord(
                task_id=tid,
                session_id=cid,
                harness=parent.harness,
                start_day=start_day,
                end_day=start_day,
                model=model,
                is_subagent=1,
                is_errored_system=False,
            )
            self.dirty_days.add(start_day)
        return cid

    @rule(
        session_id=st.one_of(roots, sessions_bundle),
        cost_cents=st.integers(min_value=1, max_value=500),
        input_tokens=st.integers(min_value=10, max_value=5000),
        output_tokens=st.integers(min_value=5, max_value=2000),
        event_day=st.sampled_from(_DAYS),
    )
    def append_usage_event(
        self,
        session_id: str,
        cost_cents: int,
        input_tokens: int,
        output_tokens: int,
        event_day: str,
    ) -> None:
        sess = self.sessions[session_id]
        own_task = next(
            (t for t in self.tasks.values() if t.session_id == session_id),
            None,
        )
        self.usage_events.append(
            _UsageEvent(
                event_id=self._next_id("u"),
                session_id=session_id,
                task_id=own_task.task_id if (sess.has_own_task and own_task is not None) else None,
                event_day=event_day,
                cost_usd=cost_cents / 100.0,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
            )
        )
        if own_task is not None:
            self.dirty_days.add(own_task.start_day)
        else:
            root = _resolve_root_session(session_id, self.sessions)
            root_task = next(t for t in self.tasks.values() if t.session_id == root.session_id)
            self.dirty_days.add(root_task.start_day)

    @rule(
        root_id=roots,
        new_bucket=st.sampled_from(_BUCKETS),
    )
    def reattribute_root_bucket(
        self,
        root_id: str,
        new_bucket: tuple[str, str],
    ) -> None:
        old = self.sessions[root_id]
        self.sessions[root_id] = _SessionRecord(
            session_id=old.session_id,
            harness=old.harness,
            parent_session_id=None,
            has_own_task=True,
            project_bucket=new_bucket[0],
            bucket_class=new_bucket[1],
            is_automated_test=old.is_automated_test,
        )
        for task in self.tasks.values():
            if _resolve_root_session(task.session_id, self.sessions).session_id == root_id:
                self.dirty_days.add(task.start_day)

    @rule(day=st.sampled_from(_DAYS))
    def incremental_refresh_single_day(self, day: str) -> None:
        self._refresh_days(frozenset({day}))

    @rule()
    def idempotent_re_refresh_all_days(self) -> None:
        all_days = frozenset(_DAYS)
        self._refresh_days(all_days)
        before = _final_non_empty(self.rollup_log)
        self._refresh_days(all_days)
        after = _final_non_empty(self.rollup_log)
        assert set(before) == set(after)
        for key in before:
            b, a = before[key], after[key]
            assert (b.tasks, b.sessions, b.structural_clean_tasks) == (
                a.tasks,
                a.sessions,
                a.structural_clean_tasks,
            )
            assert math.isclose(b.cost_usd, a.cost_usd, abs_tol=1e-9)
            assert math.isclose(b.subagent_cost_usd, a.subagent_cost_usd, abs_tol=1e-9)
            assert (b.input_tokens, b.output_tokens, b.subagent_tokens) == (
                a.input_tokens,
                a.output_tokens,
                a.subagent_tokens,
            )

    def _assert_oracle_parity(
        self, actual: dict[RollupKey, _RollupRow], oracle: dict[RollupKey, _RollupRow]
    ) -> None:
        assert set(actual) == set(oracle)
        for key, expected in oracle.items():
            got = actual[key]
            assert got.tasks == expected.tasks
            assert got.sessions == expected.sessions
            assert got.structural_clean_tasks == expected.structural_clean_tasks
            assert got.session_ids == expected.session_ids
            assert math.isclose(got.cost_usd, expected.cost_usd, abs_tol=1e-9)
            assert math.isclose(got.subagent_cost_usd, expected.subagent_cost_usd, abs_tol=1e-9)
            assert got.input_tokens == expected.input_tokens
            assert got.output_tokens == expected.output_tokens
            assert got.subagent_tokens == expected.subagent_tokens

    def _assert_conservation(self, actual: dict[RollupKey, _RollupRow]) -> None:
        raw_root_cost = sum(
            ev.cost_usd
            for ev in self.usage_events
            if self.sessions[ev.session_id].parent_session_id is None
        )
        raw_sub_cost = sum(
            ev.cost_usd
            for ev in self.usage_events
            if self.sessions[ev.session_id].parent_session_id is not None
        )
        rollup_total_cost = sum(r.cost_usd for r in actual.values())
        rollup_sub_cost = sum(r.subagent_cost_usd for r in actual.values())
        assert math.isclose(rollup_sub_cost, raw_sub_cost, abs_tol=1e-9)
        assert math.isclose(rollup_total_cost, raw_root_cost + raw_sub_cost, abs_tol=1e-9)

        raw_root_toks = sum(
            ev.input_tokens + ev.output_tokens
            for ev in self.usage_events
            if self.sessions[ev.session_id].parent_session_id is None
        )
        raw_sub_toks = sum(
            ev.input_tokens + ev.output_tokens
            for ev in self.usage_events
            if self.sessions[ev.session_id].parent_session_id is not None
        )
        rollup_total_toks = sum(r.input_tokens + r.output_tokens for r in actual.values())
        rollup_sub_toks = sum(r.subagent_tokens for r in actual.values())
        assert rollup_sub_toks == raw_sub_toks
        assert rollup_total_toks == raw_root_toks + raw_sub_toks

    @invariant()
    def check_conservation_and_oracle_parity(self) -> None:
        if self.dirty_days:
            self._refresh_days(frozenset(self.dirty_days))

        diag = _materialize_diagnostics(self.sessions, self.tasks, self.usage_events)
        raw_oracle = list(_aggregate_rollup_groups(diag, days=None, version=0).values())
        oracle = _final_non_empty(raw_oracle)
        actual = _final_non_empty(self.rollup_log)

        self._assert_oracle_parity(actual, oracle)
        self._assert_conservation(actual)

        expected_root_tasks = sum(1 for t in self.tasks.values() if t.is_subagent == 0)
        assert sum(r.tasks for r in actual.values()) == expected_root_tasks
        for row in diag:
            if row.is_clean_interactive == 1:
                assert row.is_structural_clean == 1
        clean_tasks = sum(r.tasks for k, r in actual.items() if k[5] == 1)
        structural_tasks = sum(r.structural_clean_tasks for r in actual.values())
        assert clean_tasks <= structural_tasks


TestDailyRollupStateMachine = DailyRollupStateMachine.TestCase
TestDailyRollupStateMachine.settings = settings(
    max_examples=80,
    stateful_step_count=18,
    deadline=None,
    derandomize=True,
    database=None,
    phases=tuple(phase for phase in Phase if phase is not Phase.explain),
)
