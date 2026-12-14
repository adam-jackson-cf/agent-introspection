"""Deterministic workspace helper for UX persona exploration runs and R1-R6 aggregation."""

from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

UTILITIES = frozenset({"anchor", "helpful", "neutral", "confusing", "dead_end"})
OUTCOMES = frozenset({"completed", "partial", "blocked"})
PERSONA_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
RUN_ITER_RE = re.compile(r"-iter-(\d{3,})$")
TRIAL_FILE_RE = re.compile(r"^(?P<persona>[a-z0-9][a-z0-9_-]*)-r(?P<trial>\d+)\.jsonl$")
RUBRIC_KEYS = ("r1_comprehension", "r2_signal_vs_confusion", "r3_task_fit")


def _now_utc_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _now_stamp() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H%M%SZ")


def _load_json_arg(raw: str) -> dict[str, Any]:
    text = sys.stdin.read() if raw == "-" else raw
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("payload must be a JSON object")
    return parsed


def _require_str(doc: dict[str, Any], key: str, *, allow_empty: bool = False) -> str:
    val = doc.get(key)
    if not isinstance(val, str):
        raise ValueError(f"field {key!r} must be a string")
    if not allow_empty and not val.strip():
        raise ValueError(f"field {key!r} must be non-empty")
    return val


def _optional_str(doc: dict[str, Any], key: str) -> str:
    if key not in doc:
        return ""
    return _require_str(doc, key, allow_empty=True)


def _require_score(doc: dict[str, Any], key: str) -> int:
    val = doc.get(key)
    if isinstance(val, bool) or not isinstance(val, int) or val < 0 or val > 3:
        raise ValueError(f"field {key!r} must be an integer 0..3")
    return val


def _require_str_list(doc: dict[str, Any], key: str) -> list[str]:
    val = doc.get(key)
    if not isinstance(val, list) or not all(isinstance(x, str) for x in val):
        raise ValueError(f"field {key!r} must be a list of strings")
    return list(val)


def _optional_str_list(doc: dict[str, Any], key: str) -> list[str]:
    if key not in doc:
        return []
    return _require_str_list(doc, key)


def _validate_task(task: Any, pid: str) -> None:
    if not isinstance(task, dict):
        raise ValueError(f"persona {pid!r}: each task must be an object")
    for field in ("id", "question", "done_when"):
        _require_str(task, field)


def _validate_persona_entry(item: Any, seen: set[str]) -> None:
    if not isinstance(item, dict):
        raise ValueError("each persona must be an object")
    pid = _require_str(item, "id")
    if not PERSONA_ID_RE.match(pid):
        raise ValueError(f"invalid persona id {pid!r}")
    if pid in seen:
        raise ValueError(f"duplicate persona id {pid!r}")
    seen.add(pid)
    for field in ("name", "role", "knowledge_level", "start_url"):
        _require_str(item, field)
    spots = _require_str_list(item, "blind_spots")
    if not spots or any(not s.strip() for s in spots):
        raise ValueError(f"persona {pid!r}: 'blind_spots' must contain non-empty strings")
    tasks = item.get("tasks")
    if not isinstance(tasks, list) or not tasks:
        raise ValueError(f"persona {pid!r}: 'tasks' must be a non-empty list")
    for task in tasks:
        _validate_task(task, pid)


def validate_personas_doc(doc: dict[str, Any]) -> dict[str, Any]:
    _require_str(doc, "app_name")
    if "base_url" in doc:
        _require_str(doc, "base_url")
    personas = doc.get("personas")
    if not isinstance(personas, list) or not personas:
        raise ValueError("'personas' must be a non-empty list")
    seen: set[str] = set()
    for item in personas:
        _validate_persona_entry(item, seen)
    return {"valid": True, "persona_count": len(personas), "ids": sorted(seen)}


def _validate_step(doc: dict[str, Any]) -> dict[str, Any]:
    step = doc.get("step")
    if isinstance(step, bool) or not isinstance(step, int) or step < 1:
        raise ValueError("field 'step' must be an integer >= 1")
    utility = _require_str(doc, "utility")
    if utility not in UTILITIES:
        raise ValueError(f"field 'utility' must be one of {sorted(UTILITIES)}")
    return {
        "record_type": "step",
        "ts": _now_utc_iso(),
        "step": step,
        "url": _require_str(doc, "url"),
        "page": _require_str(doc, "page"),
        "area": _optional_str(doc, "area"),
        "action": _require_str(doc, "action"),
        "intent": _optional_str(doc, "intent"),
        "observation": _require_str(doc, "observation"),
        "r1_comprehension": _require_score(doc, "r1_comprehension"),
        "r2_signal_vs_confusion": _require_score(doc, "r2_signal_vs_confusion"),
        "r3_task_fit": _require_score(doc, "r3_task_fit"),
        "utility": utility,
        "missing": _optional_str(doc, "missing"),
        "visible_nav": _optional_str_list(doc, "visible_nav"),
        "visible_tabs": _optional_str_list(doc, "visible_tabs"),
        "screenshot": _optional_str(doc, "screenshot"),
    }


def _validate_verdict(doc: dict[str, Any]) -> dict[str, Any]:
    outcome = _require_str(doc, "task_outcome")
    if outcome not in OUTCOMES:
        raise ValueError(f"field 'task_outcome' must be one of {sorted(OUTCOMES)}")
    return {
        "record_type": "verdict",
        "ts": _now_utc_iso(),
        "persona_id": _require_str(doc, "persona_id"),
        "task_outcome": outcome,
        "summary": _require_str(doc, "summary"),
        "top_anchors": _optional_str_list(doc, "top_anchors"),
        "unused_or_skipped": _optional_str_list(doc, "unused_or_skipped"),
        "top_missing": _optional_str_list(doc, "top_missing"),
    }


def _append_jsonl(log_path: Path, record: dict[str, Any]) -> None:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    line = json.dumps(record, ensure_ascii=False) + "\n"
    with log_path.open("a", encoding="utf-8") as fh:
        fh.write(line)


def _next_iteration(runs_dir: Path) -> int:
    if not runs_dir.is_dir():
        return 1
    highest = 0
    for child in runs_dir.iterdir():
        if child.is_dir():
            match = RUN_ITER_RE.search(child.name)
            if match:
                highest = max(highest, int(match.group(1)))
    return highest + 1


def _init_run(root: Path, timestamp: str | None) -> dict[str, str]:
    runs_dir = root / "runs"
    runs_dir.mkdir(parents=True, exist_ok=True)
    stamp = timestamp or _now_stamp()
    iteration = _next_iteration(runs_dir)
    run_id = f"{stamp}-iter-{iteration:03d}"
    run_dir = runs_dir / run_id
    run_dir.mkdir(parents=True, exist_ok=False)
    return {"run_id": run_id, "run_dir": str(run_dir)}


def _read_trial(path: Path) -> dict[str, Any]:
    match = TRIAL_FILE_RE.match(path.name)
    persona = match.group("persona") if match else path.stem
    trial = f"r{match.group('trial')}" if match else "r1"
    steps: list[dict[str, Any]] = []
    verdict: dict[str, Any] | None = None
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not raw.strip():
            continue
        item = json.loads(raw)
        rtype = item.get("record_type")
        if rtype == "step":
            steps.append(item)
        elif rtype == "verdict":
            verdict = item
        else:
            raise ValueError(f"{path}:{lineno}: unknown record_type {rtype!r}")
    return {
        "path": str(path),
        "persona": persona,
        "trial": trial,
        "steps": steps,
        "verdict": verdict,
    }


def _score_stats(values: list[int]) -> dict[str, Any]:
    if not values:
        return {"mean": None, "min": None, "max": None, "n": 0}
    return {
        "mean": round(sum(values) / len(values), 2),
        "min": min(values),
        "max": max(values),
        "n": len(values),
    }


def _is_weak_step(step: dict[str, Any]) -> bool:
    low_score = any(step[k] <= 1 for k in RUBRIC_KEYS)
    return low_score or step["utility"] in {"confusing", "dead_end"}


def _collect_trials(run_dirs: list[Path]) -> list[dict[str, Any]]:
    trials: list[dict[str, Any]] = []
    for run_dir in run_dirs:
        for path in sorted(run_dir.glob("*.jsonl")):
            if TRIAL_FILE_RE.match(path.name):
                trials.append(_read_trial(path))
    return trials


def _summarize_personas(trials: list[dict[str, Any]]) -> list[dict[str, Any]]:
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for tr in trials:
        grouped[tr["persona"]].append(tr)
    rows: list[dict[str, Any]] = []
    for pid in sorted(grouped):
        trs = grouped[pid]
        outcomes = Counter(t["verdict"]["task_outcome"] for t in trs if t["verdict"])
        steps = [s for t in trs for s in t["steps"]]
        rows.append({
            "persona": pid,
            "trials": len(trs),
            "steps": len(steps),
            "outcomes": dict(sorted(outcomes.items())),
            "r1": _score_stats([s["r1_comprehension"] for s in steps]),
            "r2": _score_stats([s["r2_signal_vs_confusion"] for s in steps]),
            "r3": _score_stats([s["r3_task_fit"] for s in steps]),
        })
    return rows


def _summarize_pages(trials: list[dict[str, Any]]) -> list[dict[str, Any]]:
    page_steps: dict[str, list[dict[str, Any]]] = defaultdict(list)
    page_trials: dict[str, set[str]] = defaultdict(set)
    for tr in trials:
        trial_key = f"{tr['persona']}:{tr['trial']}:{tr['path']}"
        for s in tr["steps"]:
            page_steps[s["page"]].append(s)
            page_trials[s["page"]].add(trial_key)
    rows: list[dict[str, Any]] = []
    for page, steps in sorted(page_steps.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        weak = sum(1 for s in steps if _is_weak_step(s))
        rows.append({
            "page": page,
            "trials": len(page_trials[page]),
            "steps": len(steps),
            "weak_steps": weak,
            "weak_pct": round(100.0 * weak / len(steps), 1),
            "r1_mean": _score_stats([s["r1_comprehension"] for s in steps])["mean"],
            "r2_mean": _score_stats([s["r2_signal_vs_confusion"] for s in steps])["mean"],
            "r3_mean": _score_stats([s["r3_task_fit"] for s in steps])["mean"],
        })
    return rows


def _collect_trial_chrome(
    steps: list[dict[str, Any]],
    untouched_nav: Counter[str],
    untouched_tabs: Counter[str],
) -> None:
    visited_pages = {s["page"].strip().lower() for s in steps}
    visited_areas = {s["area"].strip().lower() for s in steps if s["area"].strip()}
    seen_nav = {item.strip() for s in steps for item in s["visible_nav"] if item.strip()}
    seen_tabs = {
        f"{s['page']}>{item.strip()}" for s in steps for item in s["visible_tabs"] if item.strip()
    }
    for nav in seen_nav:
        if nav.lower() not in visited_pages:
            untouched_nav[nav] += 1
    for tab in seen_tabs:
        tab_label = tab.split(">", 1)[1].lower()
        if tab_label not in visited_areas and tab_label not in visited_pages:
            untouched_tabs[tab] += 1


def _collect_trial_r4_r5_r6(
    trial: dict[str, Any],
    r4_gaps: dict[str, Counter[str]],
    r4_verdict_missing: Counter[str],
    r5_anchors: dict[str, set[str]],
    r6_counts: tuple[Counter[str], Counter[str], Counter[str]],
) -> None:
    untouched_nav, untouched_tabs, skipped_verdict = r6_counts
    pid = trial["persona"]
    for step in trial["steps"]:
        if step["missing"].strip():
            r4_gaps[step["page"]][pid] += 1
        if step["utility"] == "anchor":
            surf = f"{step['page']} > {step['area']}" if step["area"].strip() else step["page"]
            r5_anchors[surf].add(pid)
    _collect_trial_chrome(trial["steps"], untouched_nav, untouched_tabs)
    verdict = trial["verdict"]
    if not verdict:
        return
    for anchor in verdict.get("top_anchors", []):
        r5_anchors[f"Verdict > {anchor}"].add(pid)
    for missing in verdict.get("top_missing", []):
        r4_verdict_missing[missing] += 1
    for skipped in verdict.get("unused_or_skipped", []):
        skipped_verdict[skipped] += 1


def _summarize_r4_r5_r6(trials: list[dict[str, Any]]) -> dict[str, Any]:
    r4_gaps: dict[str, Counter[str]] = defaultdict(Counter)
    r4_verdict_missing: Counter[str] = Counter()
    r5_anchors: dict[str, set[str]] = defaultdict(set)
    untouched_nav: Counter[str] = Counter()
    untouched_tabs: Counter[str] = Counter()
    skipped_verdict: Counter[str] = Counter()

    for trial in trials:
        _collect_trial_r4_r5_r6(
            trial,
            r4_gaps,
            r4_verdict_missing,
            r5_anchors,
            (untouched_nav, untouched_tabs, skipped_verdict),
        )

    return {
        "r4_gaps_by_page": [
            {"page": p, "gap_steps": sum(c.values()), "personas": sorted(c)}
            for p, c in sorted(r4_gaps.items(), key=lambda kv: (-sum(kv[1].values()), kv[0]))
        ],
        "r4_verdict_missing": r4_verdict_missing.most_common(),
        "r5_anchors": [
            {"surface": surf, "personas": sorted(pids), "persona_count": len(pids)}
            for surf, pids in sorted(r5_anchors.items(), key=lambda kv: (-len(kv[1]), kv[0]))
        ],
        "r6_untouched_nav": untouched_nav.most_common(),
        "r6_untouched_tabs": untouched_tabs.most_common(),
        "r6_verdict_skipped": skipped_verdict.most_common(),
    }


def aggregate_runs(run_dirs: list[Path], out_dir: Path) -> dict[str, Any]:
    trials = _collect_trials(run_dirs)
    all_steps = [s for tr in trials for s in tr["steps"]]
    outcomes = Counter(tr["verdict"]["task_outcome"] for tr in trials if tr["verdict"])
    summary: dict[str, Any] = {
        "schema_version": 1,
        "generated_at": _now_utc_iso(),
        "run_dirs": [str(d) for d in run_dirs],
        "total_trials": len(trials),
        "persona_count": len({tr["persona"] for tr in trials}),
        "step_count": len(all_steps),
        "outcomes": dict(sorted(outcomes.items())),
        "overall_scores": {k: _score_stats([s[k] for s in all_steps]) for k in RUBRIC_KEYS},
        "personas": _summarize_personas(trials),
        "pages": _summarize_pages(trials),
        **_summarize_r4_r5_r6(trials),
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "aggregate.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return summary


def _run_self_test() -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / ".ux-explore"
        personas = {
            "app_name": "Demo App",
            "notes": "optional metadata accepted",
            "personas": [
                {
                    "id": "alex",
                    "name": "Alex",
                    "role": "Lead",
                    "knowledge_level": "High product, low internals",
                    "blind_spots": ["Does not know internal jargon"],
                    "start_url": "http://127.0.0.1:3000/",
                    "tasks": [
                        {
                            "id": "T1",
                            "question": "Find top error driver.",
                            "done_when": "Named top error driver.",
                        }
                    ],
                }
            ],
        }
        val = validate_personas_doc(personas)
        assert val["persona_count"] == 1
        r1 = _init_run(root, "2026-12-14T100000Z")
        r2 = _init_run(root, "2026-12-14T100500Z")
        assert r1["run_id"].endswith("-iter-001")
        assert r2["run_id"].endswith("-iter-002")
        log_path = Path(r1["run_dir"]) / "alex-r1.jsonl"
        _append_jsonl(
            log_path,
            _validate_step({
                "step": 1,
                "url": "http://127.0.0.1:3000/",
                "page": "Overview",
                "action": "open",
                "observation": "Clear headline cards.",
                "r1_comprehension": 3,
                "r2_signal_vs_confusion": 3,
                "r3_task_fit": 3,
                "utility": "anchor",
                "visible_nav": ["Overview", "Settings", "Audit"],
                "visible_tabs": ["Summary", "Trends"],
            }),
        )
        _append_jsonl(
            log_path,
            _validate_step({
                "step": 2,
                "url": "http://127.0.0.1:3000/audit",
                "page": "Audit",
                "area": "Events",
                "action": "click",
                "intent": "Inspect errors",
                "observation": "Missing error filter.",
                "r1_comprehension": 2,
                "r2_signal_vs_confusion": 1,
                "r3_task_fit": 1,
                "utility": "confusing",
                "missing": "Filter by error type",
                "visible_nav": ["Overview", "Settings", "Audit"],
                "visible_tabs": ["Events", "Raw"],
            }),
        )
        _append_jsonl(
            log_path,
            _validate_verdict({
                "persona_id": "alex",
                "task_outcome": "partial",
                "summary": "Found overview but audit lacks filter.",
                "top_anchors": ["Overview"],
                "unused_or_skipped": ["Settings"],
                "top_missing": ["Filter by error type"],
            }),
        )
        try:
            _validate_step({"step": 3, "utility": "anchor", "r1_comprehension": 9})
            raise AssertionError("invalid score should fail")
        except ValueError:
            pass
        run_dir = Path(r1["run_dir"])
        agg = aggregate_runs([run_dir], run_dir)
        assert agg["total_trials"] == 1
        assert ("Settings", 1) in agg["r6_untouched_nav"]
        assert ("Overview>Trends", 1) in agg["r6_untouched_tabs"]
        assert (run_dir / "aggregate.json").is_file()
    return {"self_test": "PASS"}


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="UX persona exploration workspace CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)
    vp = sub.add_parser("validate-personas")
    vp.add_argument("--root", default=".ux-explore")
    ir = sub.add_parser("init-run")
    ir.add_argument("--root", default=".ux-explore")
    ir.add_argument("--timestamp", default=None)
    for name in ("log-step", "log-verdict"):
        lp = sub.add_parser(name)
        lp.add_argument("--log", required=True)
        lp.add_argument("--payload-json", required=True)
    ag = sub.add_parser("aggregate")
    ag.add_argument("--run-dir", action="append", required=True)
    ag.add_argument("--out-dir", default=None)
    sub.add_parser("self-test")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    if args.cmd == "validate-personas":
        path = Path(args.root) / "personas.json"
        doc = json.loads(path.read_text(encoding="utf-8"))
        print(json.dumps(validate_personas_doc(doc)))
    elif args.cmd == "init-run":
        print(json.dumps(_init_run(Path(args.root), args.timestamp)))
    elif args.cmd == "log-step":
        rec = _validate_step(_load_json_arg(args.payload_json))
        _append_jsonl(Path(args.log), rec)
        print(json.dumps({"appended": "step", "step": rec["step"]}))
    elif args.cmd == "log-verdict":
        rec = _validate_verdict(_load_json_arg(args.payload_json))
        _append_jsonl(Path(args.log), rec)
        print(json.dumps({"appended": "verdict", "task_outcome": rec["task_outcome"]}))
    elif args.cmd == "aggregate":
        dirs = [Path(d) for d in args.run_dir]
        out_dir = Path(args.out_dir) if args.out_dir else dirs[-1]
        agg = aggregate_runs(dirs, out_dir)
        print(json.dumps({"total_trials": agg["total_trials"], "steps": agg["step_count"]}))
    elif args.cmd == "self-test":
        print(json.dumps(_run_self_test()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
