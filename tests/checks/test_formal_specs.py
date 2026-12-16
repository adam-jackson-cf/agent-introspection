"""Static structural checks for the Quint (TLA+) formal verification specs."""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SPECS_DIR = REPO_ROOT / "specs"
README_PATH = SPECS_DIR / "README.md"

EXPECTED_SPECS: dict[str, tuple[str, tuple[str, ...]]] = {
    "relay_spool_and_rollups.qnt": (
        "relay_spool_and_rollups",
        (
            "noRawSecretOrPathEgress",
            "boundedSpoolCapacity",
            "noDoubleCountedRollups",
            "eventualDeliveryWhenHealthy",
        ),
    ),
    "subagent_cost_conservation.qnt": (
        "subagent_cost_conservation",
        (
            "exactCostConservation",
            "noChildCountDoubleCount",
            "validBucketInheritance",
            "acyclicParentChain",
        ),
    ),
    "land_gate_trunk_queue.qnt": (
        "land_gate_trunk_queue",
        (
            "onlyQualifiedHeadMerges",
            "noTransientCachePoisoning",
            "noStuckIntegratingJob",
            "cancelledJobNeverMerges",
        ),
    ),
}


def test_formal_specs_exist_and_declare_expected_structure() -> None:
    assert SPECS_DIR.is_dir(), f"Missing specs directory: {SPECS_DIR}"
    assert README_PATH.is_file(), f"Missing specs documentation: {README_PATH}"
    readme = README_PATH.read_text(encoding="utf-8")
    assert readme.strip(), "specs/README.md must not be empty"

    for filename, (module_name, invariants) in EXPECTED_SPECS.items():
        spec_path = SPECS_DIR / filename
        assert spec_path.is_file(), f"Missing Quint spec: {spec_path}"
        content = spec_path.read_text(encoding="utf-8")
        assert content.strip(), f"Quint spec is empty: {spec_path}"
        assert re.search(rf"^\s*module\s+{re.escape(module_name)}\s*\{{", content, re.MULTILINE), (
            f"{filename} must declare `module {module_name}`"
        )
        assert re.search(r"^\s*action\s+init\b", content, re.MULTILINE), (
            f"{filename} must declare `action init`"
        )
        assert re.search(r"^\s*action\s+step\b", content, re.MULTILINE), (
            f"{filename} must declare `action step`"
        )
        assert filename in readme, f"specs/README.md must document {filename}"

        for inv in invariants:
            assert re.search(rf"^\s*val\s+{re.escape(inv)}\s*:\s*bool\b", content, re.MULTILINE), (
                f"{filename} must declare boolean invariant `val {inv}: bool`"
            )
            assert inv in readme, f"specs/README.md must document invariant {inv}"
