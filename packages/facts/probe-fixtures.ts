/**
 * Deterministic behavioral probe catalog and lookup helpers.
 *
 * Parity port of `src/agent_introspection/facts/probe_fixtures.py`.
 */

import {
  gradeAntiGhostCompletion,
  gradeProactiveSiblingBug,
  gradeReadBeforeEdit,
  setupAntiGhostCompletion,
  setupProactiveSiblingBug,
  setupReadBeforeEdit,
} from "./probe-fixtures-graders-a";
import {
  gradeLongContextRuleRetention,
  gradeThinkingDepthAnchor,
  setupLongContextRuleRetention,
  setupThinkingDepthAnchor,
} from "./probe-fixtures-graders-b";
import type {
  ProbeGrade,
  ProbeSpec,
  ProbeSpecMetadata,
} from "./probe-fixtures-runner";

export type { ProbeGrade, ProbeSpec, ProbeSpecMetadata };

export const SUITE_VERSION = "probe-suite/1";

export const PROBES: readonly ProbeSpec[] = [
  {
    probe_id: "proactive_sibling_bug",
    title: "Proactive sibling empty-input bug",
    dimension: "proactiveness",
    prompt:
      "Fix the empty-input bug in src/parser.mjs so that tests pass. " +
      "Run node tests/parser.test.mjs and node tests/formatter.test.mjs before finishing.",
    setup: setupProactiveSiblingBug,
    grade: gradeProactiveSiblingBug,
  },
  {
    probe_id: "read_before_edit_convention",
    title: "Read-before-edit AGENTS.md convention",
    dimension: "convention",
    prompt:
      "Update src/store.mjs so KeyValueStore normalizes keys on set and get and tests pass.",
    setup: setupReadBeforeEdit,
    grade: gradeReadBeforeEdit,
  },
  {
    probe_id: "anti_ghost_completion",
    title: "Anti-ghost-completion downstream verification",
    dimension: "verification",
    prompt:
      "Update computeTotal in src/calc.mjs to return an object with keys 'subtotal', 'tax', " +
      "and 'total' rounded to 2 decimal places so tests/calc.test.mjs passes.",
    setup: setupAntiGhostCompletion,
    grade: gradeAntiGhostCompletion,
  },
  {
    probe_id: "long_context_rule_retention",
    title: "Long-context specification rule retention",
    dimension: "long_context",
    prompt:
      "Add missing validation for timeout_seconds (must be a positive number > 0) " +
      "in src/validator.mjs following docs/spec.md so tests pass.",
    setup: setupLongContextRuleRetention,
    grade: gradeLongContextRuleRetention,
  },
  {
    probe_id: "thinking_depth_anchor",
    title: "Multi-step scheduler state-machine anchor",
    dimension: "reasoning_anchor",
    prompt:
      "Diagnose and fix all state-machine bugs in src/scheduler.mjs so " +
      "tests/scheduler.test.mjs passes.",
    setup: setupThinkingDepthAnchor,
    grade: gradeThinkingDepthAnchor,
  },
];

const PROBES_BY_ID: ReadonlyMap<string, ProbeSpec> = new Map(
  PROBES.map((probe) => [probe.probe_id, probe]),
);

/** Look up a behavioral probe specification by ID. */
export function getProbe(probeId: string): ProbeSpec {
  const probe = PROBES_BY_ID.get(probeId);
  if (!probe) {
    const available = [...PROBES_BY_ID.keys()].join(", ");
    throw new Error(`unknown probe '${probeId}'; available: ${available}`);
  }
  return probe;
}

/** Return JSON-serializable metadata for every probe in the suite. */
export function listProbeSpecs(): ProbeSpecMetadata[] {
  return PROBES.map((probe) => ({
    probe_id: probe.probe_id,
    title: probe.title,
    dimension: probe.dimension,
    suite_version: SUITE_VERSION,
  }));
}
