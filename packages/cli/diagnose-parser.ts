/**
 * CLI argument parser definitions for `agent-introspection diagnose ...`.
 *
 * Parity port of parser builders in `src/agent_introspection/cli/diagnose.py`.
 */

import { NON_INTERACTIVE_BUCKET_CLASSES } from "../diagnosis/sql";
import { BUCKET_CLASS_FILTER_CHOICES } from "../facts/project-buckets";
import { type CommandParser, type SubparsersBuilder } from "./args";
import {
  HYGIENE_CHOICES,
  SAFETY_FAMILY_CHOICES,
  SAFETY_TIER_CHOICES,
  WINDOW_MODE_CHOICES,
} from "./diagnose-helpers";

function addBucketFilterArgs(parser: CommandParser): void {
  parser
    .addOption("--bucket", {
      defaultValue: "",
      help: "filter by project_bucket",
    })
    .addOption("--bucket-class", {
      choices: BUCKET_CLASS_FILTER_CHOICES,
      defaultValue: null,
      help:
        "filter by activity category " +
        "(code_generation, prose_generation, sandbox_automation, all) or bucket_class",
    })
    .addFlag(
      "--include-unattributed",
      "include unattributed buckets alongside the selected class or category filter",
    )
    .addFlag(
      "--include-all-classes",
      "include non-interactive bucket classes " +
        `(${NON_INTERACTIVE_BUCKET_CLASSES.join(", ")})`,
    );
}

function addV2Parsers(parser: SubparsersBuilder): void {
  parser
    .addParser("scope", {
      help: "Stage 0 scoping: inventory project buckets, tiers, and AE-18 baselines",
    })
    .addAppendOption("--search-root", { defaultValue: [] })
    .addOption("--overrides", { defaultValue: null })
    .addIntOption("--days", { defaultValue: null })
    .addFlag("--no-history")
    .addOption("--output", { defaultValue: null });

  parser
    .addParser("extract", {
      help: "Stage 1 external anchor extraction: git/AST, AE-18, AE-16 fault linkage, and bridges",
    })
    .addOption("--repo", { required: true })
    .addOption("--bucket", { defaultValue: "" })
    .addOption("--since", { defaultValue: null })
    .addOption("--until", { defaultValue: null })
    .addIntOption("--max-commits", { defaultValue: 200 })
    .addAppendOption("--agent-rails-log", { defaultValue: [] })
    .addOption("--jev-audit-dir", { defaultValue: null })
    .addAppendOption("--session-jsonl", { defaultValue: [] })
    .addOption("--session-harness", { defaultValue: "claude-code" })
    .addFlag("--include-gh")
    .addOption("--gh-repo", { defaultValue: null })
    .addFlag("--offline")
    .addOption("--output", { defaultValue: null });

  parser
    .addParser("themes", {
      help: "Stage 2 deterministic TH-01..TH-13 theme packets with AE-19 trend gating",
    })
    .addOption("--bucket", { defaultValue: "" })
    .addOption("--bucket-class", {
      choices: BUCKET_CLASS_FILTER_CHOICES,
      defaultValue: null,
      help:
        "filter by activity category " +
        "(code_generation, prose_generation, sandbox_automation, all) or bucket_class",
    })
    .addFlag(
      "--include-unattributed",
      "include unattributed buckets alongside the selected class or category filter",
    )
    .addAppendOption("--theme", { defaultValue: [] })
    .addOption("--harness", { defaultValue: "" })
    .addOption("--hygiene", { choices: HYGIENE_CHOICES, defaultValue: null })
    .addOption("--as-of", { defaultValue: null })
    .addIntOption("--days", { defaultValue: 90 })
    .addIntOption("--recent-days", { defaultValue: 14 })
    .addIntOption("--prior-days", { defaultValue: 42 })
    .addOption("--window-mode", {
      choices: WINDOW_MODE_CHOICES,
      defaultValue: "calendar",
    })
    .addOption("--since", { defaultValue: null })
    .addOption("--until", { defaultValue: null })
    .addAppendOption("--extract-json", { defaultValue: [] })
    .addFlag("--run-jev")
    .addFlag(
      "--portfolio",
      "include portfolio-wide 11-theme health trends and Best/Worst project pockets",
    )
    .addAppendOption("--family", {
      choices: SAFETY_FAMILY_CHOICES,
      defaultValue: [],
      help: "filter TH-13 safety events to specific event_family value(s)",
    })
    .addFlag(
      "--exclude-pii",
      "exclude pii_exposure events from TH-13 safety tables",
    )
    .addOption("--tier", {
      choices: SAFETY_TIER_CHOICES,
      defaultValue: "all",
      help: "filter TH-13 safety events by exposure_tier (compromise, test_fixture_warning, all)",
    })
    .addOption("--output", { defaultValue: null });
}

/** Register `diagnose summary|drift|session|scope|extract|themes` on the root parser. */
export function addDiagnoseParser(commands: SubparsersBuilder): void {
  const parser = commands
    .addParser("diagnose", {
      help: "run rollup summaries, PCA Q + MEWMA drift checks, session trajectories, and studies",
    })
    .addSubparsers("diagnose_command", { required: true });

  const summaryParser = parser
    .addParser("summary", {
      help: "rollup-backed diagnostic summary with AE-19 bucket trends and PCA Q + MEWMA alerts",
    })
    .addIntOption("--days", { defaultValue: 30 })
    .addOption("--harness", { defaultValue: "" })
    .addOption("--window-mode", {
      choices: WINDOW_MODE_CHOICES,
      defaultValue: "calendar",
      help: "trend window mode (calendar or active/active_days)",
    });
  addBucketFilterArgs(summaryParser);

  const driftParser = parser
    .addParser("drift", {
      help: "PCA Q + MEWMA and Stop-hook drift analysis with structural-clean filters",
    })
    .addOption("--model", { defaultValue: "" })
    .addOption("--harness", { defaultValue: "" });
  addBucketFilterArgs(driftParser);
  driftParser
    .addIntOption("--baseline-days", { defaultValue: 60 })
    .addIntOption("--recent-days", { defaultValue: 14 })
    .addFlag("--by-effort");

  parser
    .addParser("session", {
      help: "annotated Facts v2 per-task trajectory for a single session",
    })
    .addPositional("harness", { help: "harness name, e.g. claude-code" })
    .addPositional("session_id", { help: "session identifier" })
    .addIntOption("--safety-limit", {
      defaultValue: 100,
      help: "maximum safety events returned per page (full counts always computed)",
    })
    .addIntOption("--safety-offset", {
      defaultValue: 0,
      help: "offset into the session's chronological safety events for pagination",
    })
    .addOption("--safety-family", {
      choices: SAFETY_FAMILY_CHOICES,
      defaultValue: "",
      help: "filter returned safety events to a single event_family",
    })
    .addOption("--safety-tier", {
      choices: SAFETY_TIER_CHOICES,
      defaultValue: "",
      help: "filter returned safety events by exposure_tier (compromise, test_fixture_warning, all)",
    });

  addV2Parsers(parser);
}
