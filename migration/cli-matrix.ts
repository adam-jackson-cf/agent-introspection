import type { SandboxWorld } from "./sandbox";

export type ScenarioGroup =
  "phase1-core" | "phase2-facts" | "phase3-host" | "phase4-diagnosis";

export type SideEffectClass =
  | "read-only"
  | "mutates-home"
  | "mutates-clickhouse"
  | "requires-clickhouse"
  | "requires-dashboard";

export interface DifferentialScenario {
  readonly id: string;
  readonly phase: ScenarioGroup;
  readonly sideEffects: SideEffectClass;
  readonly args: (world: SandboxWorld) => readonly string[];
  readonly expectJson?: boolean;
  readonly ignorePaths?: readonly string[];
}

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
