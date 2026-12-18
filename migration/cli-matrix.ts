/**
 * Declarative Stage 1 CLI command inventory and deterministic differential scenarios.
 *
 * Covers every subcommand group across Phases 1–4 so migration progress is
 * tracked against the full known-good Python CLI contract.
 */

import type { SandboxWorld } from "./sandbox";

export type MigrationPhase =
  "phase1-core" | "phase2-facts" | "phase3-host" | "phase4-diagnosis";

export type SideEffectClass =
  | "read-only"
  | "mutates-home"
  | "mutates-clickhouse"
  | "requires-clickhouse"
  | "requires-dashboard";

export interface CliCommandInventoryEntry {
  readonly command: string;
  readonly phase: MigrationPhase;
  readonly sideEffects: SideEffectClass;
}

export interface DifferentialScenario {
  readonly id: string;
  readonly phase: MigrationPhase;
  readonly sideEffects: SideEffectClass;
  readonly args: (world: SandboxWorld) => readonly string[];
  readonly expectJson?: boolean;
  readonly ignorePaths?: readonly string[];
}

export const CLI_COMMAND_INVENTORY: readonly CliCommandInventoryEntry[] = [
  // Phase 2: facts + probe
  {
    command: "facts install",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "facts status",
    phase: "phase2-facts",
    sideEffects: "requires-clickhouse",
  },
  {
    command: "facts verify",
    phase: "phase2-facts",
    sideEffects: "requires-clickhouse",
  },
  {
    command: "facts refresh",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "facts sync",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "facts backfill",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "facts classify",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "facts backup",
    phase: "phase2-facts",
    sideEffects: "mutates-home",
  },
  {
    command: "facts restore",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "facts cluster",
    phase: "phase2-facts",
    sideEffects: "requires-clickhouse",
  },
  {
    command: "facts import",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "facts schedule install|status|remove",
    phase: "phase2-facts",
    sideEffects: "mutates-home",
  },
  { command: "probe list", phase: "phase2-facts", sideEffects: "read-only" },
  {
    command: "probe run",
    phase: "phase2-facts",
    sideEffects: "mutates-clickhouse",
  },
  {
    command: "probe history",
    phase: "phase2-facts",
    sideEffects: "requires-clickhouse",
  },
  // Phase 3: host + onboarding + dashboard
  { command: "signoz detect", phase: "phase3-host", sideEffects: "read-only" },
  { command: "harness list", phase: "phase3-host", sideEffects: "read-only" },
  {
    command: "harness configure",
    phase: "phase3-host",
    sideEffects: "mutates-home",
  },
  {
    command: "harness remove-hooks",
    phase: "phase3-host",
    sideEffects: "mutates-home",
  },
  { command: "harness impact", phase: "phase3-host", sideEffects: "read-only" },
  {
    command: "producers discover|profile|fingerprint",
    phase: "phase3-host",
    sideEffects: "read-only",
  },
  {
    command: "relay install|doctor|flush|status",
    phase: "phase3-host",
    sideEffects: "mutates-home",
  },
  {
    command: "gateway install|serve",
    phase: "phase3-host",
    sideEffects: "mutates-home",
  },
  {
    command: "dashboard install|status|remove",
    phase: "phase3-host",
    sideEffects: "mutates-home",
  },
  {
    command:
      "dashboard views|facets|view|overview|session|calls|signals|safety",
    phase: "phase3-host",
    sideEffects: "requires-dashboard",
  },
  { command: "setup", phase: "phase3-host", sideEffects: "mutates-home" },
  { command: "doctor", phase: "phase3-host", sideEffects: "read-only" },
  // Phase 4: diagnosis
  {
    command: "diagnose scope",
    phase: "phase4-diagnosis",
    sideEffects: "read-only",
  },
  {
    command: "diagnose extract",
    phase: "phase4-diagnosis",
    sideEffects: "read-only",
  },
  {
    command: "diagnose themes",
    phase: "phase4-diagnosis",
    sideEffects: "requires-clickhouse",
  },
  {
    command: "diagnose summary",
    phase: "phase4-diagnosis",
    sideEffects: "requires-clickhouse",
  },
  {
    command: "diagnose drift",
    phase: "phase4-diagnosis",
    sideEffects: "requires-clickhouse",
  },
  {
    command: "diagnose session",
    phase: "phase4-diagnosis",
    sideEffects: "requires-clickhouse",
  },
];

export const OFFLINE_CLI_SCENARIOS: readonly DifferentialScenario[] = [
  {
    id: "probe_list",
    phase: "phase2-facts",
    sideEffects: "read-only",
    args: () => ["probe", "list"],
    expectJson: true,
  },
  {
    id: "harness_list",
    phase: "phase3-host",
    sideEffects: "read-only",
    args: () => ["harness", "list"],
    expectJson: true,
  },
  {
    id: "harness_impact_claude",
    phase: "phase3-host",
    sideEffects: "read-only",
    args: () => ["harness", "impact", "claude-code"],
    expectJson: true,
  },
  {
    id: "relay_status_empty_home",
    phase: "phase3-host",
    sideEffects: "read-only",
    args: () => ["relay", "status"],
    expectJson: true,
  },
  {
    id: "facts_import_discover_claude",
    phase: "phase2-facts",
    sideEffects: "read-only",
    args: (world) => [
      "facts",
      "import",
      "--discover",
      "--no-defaults",
      "--days",
      "0",
      "--source",
      `claude-code=${world.traceFile}`,
    ],
    expectJson: true,
  },
  {
    id: "harness_configure_claude_dry_run",
    phase: "phase3-host",
    sideEffects: "read-only",
    args: () => ["harness", "configure", "--dry-run", "claude-code"],
    expectJson: true,
  },
  {
    id: "harness_configure_claude_mutates_home",
    phase: "phase3-host",
    sideEffects: "mutates-home",
    args: () => ["harness", "configure", "claude-code"],
    expectJson: true,
  },
  {
    id: "facts_import_invalid_source_exit50",
    phase: "phase2-facts",
    sideEffects: "read-only",
    args: () => ["facts", "import", "--dry-run", "--source", "missing-equals"],
    expectJson: false,
  },
  {
    id: "bad_config_exit10",
    phase: "phase1-core",
    sideEffects: "read-only",
    args: (world) => [
      "--config",
      `${world.rootDir}/nonexistent.toml`,
      "facts",
      "status",
    ],
    expectJson: false,
  },
  {
    id: "diagnose_extract_offline",
    phase: "phase4-diagnosis",
    sideEffects: "read-only",
    args: (world) => [
      "diagnose",
      "extract",
      "--offline",
      "--repo",
      world.repoDir,
      "--bucket",
      "demo-repo",
      "--until",
      "2026-06-16T00:00:00Z",
    ],
    expectJson: true,
  },
  {
    id: "diagnose_extract_offline_output",
    phase: "phase4-diagnosis",
    sideEffects: "mutates-home",
    args: (world) => [
      "diagnose",
      "extract",
      "--offline",
      "--repo",
      world.repoDir,
      "--bucket",
      "demo-repo",
      "--until",
      "2026-06-16T00:00:00Z",
      "--output",
      `${world.homeDir}/extract-out.json`,
    ],
    expectJson: true,
  },
  {
    id: "diagnose_extract_missing_repo_exit50",
    phase: "phase4-diagnosis",
    sideEffects: "read-only",
    args: (world) => [
      "diagnose",
      "extract",
      "--offline",
      "--repo",
      `${world.rootDir}/missing-repo`,
    ],
    expectJson: false,
  },
];
