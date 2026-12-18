/**
 * Phase 3 CLI placeholder for `agent-introspection diagnose ...` subcommands.
 *
 * Registers the `diagnose` command group cleanly for parser parity; full
 * diagnosis engines will replace this module in Phase 4.
 */

import {
  CliValidationError,
  strArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";
import type { CliContext } from "./context";

const HYGIENE_CHOICES = ["structural_clean", "clean_interactive"] as const;
const WINDOW_MODE_CHOICES = ["calendar", "active", "active_days"] as const;
const SAFETY_FAMILY_CHOICES = [
  "secret_exposure",
  "pii_exposure",
  "tool_refusal",
  "sensitive_access",
] as const;
const SAFETY_TIER_CHOICES = [
  "compromise",
  "test_fixture_warning",
  "all",
] as const;

/** Register `diagnose summary|drift|session|scope|extract|themes` on the root parser. */
export function addDiagnoseParser(commands: SubparsersBuilder): void {
  const parser = commands
    .addParser("diagnose", {
      help: "run rollup summaries, PCA Q + MEWMA drift checks, session trajectories, and studies",
    })
    .addSubparsers("diagnose_command", { required: true });

  parser
    .addParser("summary", {
      help: "rollup-backed diagnostic summary with AE-19 bucket trends and PCA Q + MEWMA alerts",
    })
    .addIntOption("--days", { defaultValue: 30 })
    .addOption("--harness", { defaultValue: "" })
    .addOption("--window-mode", {
      choices: WINDOW_MODE_CHOICES,
      defaultValue: "calendar",
    })
    .addOption("--bucket", { defaultValue: "" })
    .addOption("--bucket-class", { defaultValue: null })
    .addFlag("--include-unattributed")
    .addFlag("--include-all-classes");

  parser
    .addParser("drift", {
      help: "PCA Q + MEWMA and Stop-hook drift analysis with structural-clean filters",
    })
    .addOption("--model", { defaultValue: "" })
    .addOption("--harness", { defaultValue: "" })
    .addOption("--bucket", { defaultValue: "" })
    .addOption("--bucket-class", { defaultValue: null })
    .addFlag("--include-unattributed")
    .addFlag("--include-all-classes")
    .addIntOption("--baseline-days", { defaultValue: 60 })
    .addIntOption("--recent-days", { defaultValue: 14 })
    .addFlag("--by-effort");

  parser
    .addParser("session", {
      help: "annotated Facts v2 per-task trajectory for a single session",
    })
    .addPositional("harness", { help: "harness name, e.g. claude-code" })
    .addPositional("session_id", { help: "session identifier" })
    .addIntOption("--safety-limit", { defaultValue: 100 })
    .addIntOption("--safety-offset", { defaultValue: 0 })
    .addOption("--safety-family", {
      choices: SAFETY_FAMILY_CHOICES,
      defaultValue: "",
    })
    .addOption("--safety-tier", {
      choices: SAFETY_TIER_CHOICES,
      defaultValue: "",
    });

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
    .addOption("--bucket-class", { defaultValue: null })
    .addFlag("--include-unattributed")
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
    .addFlag("--portfolio")
    .addAppendOption("--family", {
      choices: SAFETY_FAMILY_CHOICES,
      defaultValue: [],
    })
    .addFlag("--exclude-pii")
    .addOption("--tier", {
      choices: SAFETY_TIER_CHOICES,
      defaultValue: "all",
    })
    .addOption("--output", { defaultValue: null });
}

/** Phase 3 placeholder handler until Phase 4 diagnosis engines are ported. */
export function diagnoseCommand(
  args: ParsedArgs,
  _ctx?: CliContext,
): Record<string, unknown> {
  const sub = strArg(args, "diagnose_command", "unknown");
  throw new CliValidationError(
    `diagnose ${sub} is not yet implemented in the TypeScript CLI (scheduled for Phase 4)`,
  );
}
