#!/usr/bin/env node
/**
 * Black-box CLI differential oracle runner (`oracle-diff`).
 *
 * Runs an oracle CLI (known-good Python) and a candidate CLI (TypeScript port)
 * against identical isolated sandbox worlds and verifies exact parity on:
 *   1. Exit codes (`0`, `10`, `30`, `50`, `60`, `70`)
 *   2. Canonical JSON stdout (with path normalization & float epsilon)
 *   3. Stderr egress hygiene (no unredacted sandbox `$HOME` or canary leaks)
 *   4. Fake `$HOME` filesystem side effects
 *
 * Pure Node >=18 stdlib (`node:*` only).
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  OFFLINE_CLI_SCENARIOS,
  type DifferentialScenario,
  type MigrationPhase,
} from "./cli-matrix";
import {
  compareJson,
  formatDiffs,
  type DiffEntry,
  type KnownDrift,
} from "./compare";
import { createSandboxWorld, snapshotTree, type SandboxWorld } from "./sandbox";

export interface CommandSpec {
  readonly bin: string;
  readonly prefixArgs: readonly string[];
}

export interface ExecutionOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly homeFiles: Record<string, string>;
}

export interface ScenarioResult {
  readonly id: string;
  readonly phase: MigrationPhase;
  readonly passed: boolean;
  readonly oracleExitCode: number;
  readonly candidateExitCode: number;
  readonly diffs: readonly DiffEntry[];
  readonly allowedDrifts: readonly DiffEntry[];
  readonly notes: readonly string[];
}

export interface SuiteReport {
  readonly passed: boolean;
  readonly total: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly scenarios: readonly ScenarioResult[];
}

export interface RunSuiteOptions {
  readonly oracle: CommandSpec;
  readonly candidate: CommandSpec;
  readonly scenarios?: readonly DifferentialScenario[];
  readonly knownDrifts?: readonly KnownDrift[];
  readonly floatEpsilon?: number;
  readonly clickhouseUrl?: string;
}

export function parseCommandSpec(raw: string): CommandSpec {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const bin = parts[0];
  if (!bin) throw new Error("Command specification must not be empty");
  return { bin, prefixArgs: parts.slice(1) };
}

function normalizeSandboxText(text: string, world: SandboxWorld): string {
  return text
    .replaceAll(world.homeDir, "<SANDBOX_HOME>")
    .replaceAll(world.rootDir, "<SANDBOX_ROOT>");
}

function runInWorld(
  spec: CommandSpec,
  args: readonly string[],
  world: SandboxWorld,
): ExecutionOutput {
  const res = spawnSync(spec.bin, [...spec.prefixArgs, ...args], {
    env: world.env,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (res.error) {
    throw new Error(`Failed to spawn ${spec.bin}: ${res.error.message}`);
  }
  const norm = (text: string) => normalizeSandboxText(text, world);
  return {
    exitCode: res.status ?? -1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    homeFiles: snapshotTree(world.homeDir, norm),
  };
}

interface StdoutComparisonInput {
  readonly scenario: DifferentialScenario;
  readonly oracleOut: ExecutionOutput;
  readonly candidateOut: ExecutionOutput;
  readonly oracleWorld: SandboxWorld;
  readonly candidateWorld: SandboxWorld;
  readonly options: RunSuiteOptions;
}

function compareStdout(input: StdoutComparisonInput): {
  diffs: DiffEntry[];
  allowedDrifts: DiffEntry[];
  notes: string[];
} {
  const {
    scenario,
    oracleOut,
    candidateOut,
    oracleWorld,
    candidateWorld,
    options,
  } = input;
  const notes: string[] = [];
  if (scenario.expectJson !== true) {
    const oText = normalizeSandboxText(oracleOut.stdout, oracleWorld).trim();
    const cText = normalizeSandboxText(
      candidateOut.stdout,
      candidateWorld,
    ).trim();
    if (oText !== cText) {
      return {
        diffs: [
          { path: "$.stdout", kind: "value", expected: oText, actual: cText },
        ],
        allowedDrifts: [],
        notes,
      };
    }
    return { diffs: [], allowedDrifts: [], notes };
  }

  let expectedJson: unknown;
  let actualJson: unknown;
  try {
    expectedJson = JSON.parse(
      normalizeSandboxText(oracleOut.stdout, oracleWorld),
    );
  } catch (err) {
    notes.push(`oracle stdout is not valid JSON: ${String(err)}`);
    return {
      diffs: [
        {
          path: "$.stdout",
          kind: "type",
          expected: "json",
          actual: oracleOut.stdout,
        },
      ],
      allowedDrifts: [],
      notes,
    };
  }
  try {
    actualJson = JSON.parse(
      normalizeSandboxText(candidateOut.stdout, candidateWorld),
    );
  } catch (err) {
    notes.push(`candidate stdout is not valid JSON: ${String(err)}`);
    return {
      diffs: [
        {
          path: "$.stdout",
          kind: "type",
          expected: expectedJson,
          actual: candidateOut.stdout,
        },
      ],
      allowedDrifts: [],
      notes,
    };
  }

  const cmp = compareJson(expectedJson, actualJson, {
    suite: scenario.id,
    floatEpsilon: options.floatEpsilon ?? 1e-6,
    ignorePaths: new Set(scenario.ignorePaths ?? []),
    knownDrifts: options.knownDrifts ?? [],
  });
  return {
    diffs: [...cmp.diffs],
    allowedDrifts: [...cmp.allowedDrifts],
    notes,
  };
}

export function runScenario(
  scenario: DifferentialScenario,
  options: RunSuiteOptions,
): ScenarioResult {
  const oracleWorld = createSandboxWorld(options.clickhouseUrl);
  const candidateWorld = createSandboxWorld(options.clickhouseUrl);
  try {
    const oracleOut = runInWorld(
      options.oracle,
      scenario.args(oracleWorld),
      oracleWorld,
    );
    const candidateOut = runInWorld(
      options.candidate,
      scenario.args(candidateWorld),
      candidateWorld,
    );

    const diffs: DiffEntry[] = [];
    const notes: string[] = [];

    if (oracleOut.exitCode !== candidateOut.exitCode) {
      diffs.push({
        path: "$.exit_code",
        kind: "value",
        expected: oracleOut.exitCode,
        actual: candidateOut.exitCode,
      });
    }

    const stdoutCmp = compareStdout({
      scenario,
      oracleOut,
      candidateOut,
      oracleWorld,
      candidateWorld,
      options,
    });
    diffs.push(...stdoutCmp.diffs);
    notes.push(...stdoutCmp.notes);

    const fsCmp = compareJson(oracleOut.homeFiles, candidateOut.homeFiles, {
      suite: `${scenario.id}:fs`,
      knownDrifts: options.knownDrifts ?? [],
    });
    for (const diff of fsCmp.diffs) {
      diffs.push({ ...diff, path: `$.home_fs${diff.path.slice(1)}` });
    }

    if (candidateOut.stderr.includes(candidateWorld.homeDir)) {
      diffs.push({
        path: "$.stderr",
        kind: "value",
        expected: "redacted home path",
        actual: "raw sandbox homeDir leaked in stderr",
      });
    }

    return {
      id: scenario.id,
      phase: scenario.phase,
      passed: diffs.length === 0,
      oracleExitCode: oracleOut.exitCode,
      candidateExitCode: candidateOut.exitCode,
      diffs,
      allowedDrifts: [...stdoutCmp.allowedDrifts, ...fsCmp.allowedDrifts],
      notes,
    };
  } finally {
    oracleWorld.cleanup();
    candidateWorld.cleanup();
  }
}

export function runDifferentialSuite(options: RunSuiteOptions): SuiteReport {
  const scenarios = options.scenarios ?? OFFLINE_CLI_SCENARIOS;
  const results = scenarios.map((scenario) => runScenario(scenario, options));
  const passedCount = results.filter((res) => res.passed).length;
  return {
    passed: passedCount === results.length,
    total: results.length,
    passedCount,
    failedCount: results.length - passedCount,
    scenarios: results,
  };
}

function loadKnownDrifts(path: string | undefined): readonly KnownDrift[] {
  if (!path) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8")) as {
    drifts?: KnownDrift[];
  };
  return parsed.drifts ?? [];
}

function runCli(): void {
  const parsed = parseArgs({
    options: {
      oracle: { type: "string", default: "uv run agent-introspection" },
      candidate: { type: "string", default: "uv run agent-introspection" },
      phase: { type: "string" },
      drifts: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const phaseFilter = parsed.values.phase as MigrationPhase | undefined;
  const scenarios = phaseFilter
    ? OFFLINE_CLI_SCENARIOS.filter((s) => s.phase === phaseFilter)
    : OFFLINE_CLI_SCENARIOS;
  const report = runDifferentialSuite({
    oracle: parseCommandSpec(parsed.values.oracle),
    candidate: parseCommandSpec(parsed.values.candidate),
    scenarios,
    knownDrifts: loadKnownDrifts(parsed.values.drifts),
  });
  if (parsed.values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const item of report.scenarios) {
      const tag = item.passed ? "PASS" : "FAIL";
      console.log(
        `[${tag}] ${item.id} (oracle=${item.oracleExitCode}, candidate=${item.candidateExitCode})`,
      );
      if (!item.passed) {
        console.log(formatDiffs(item.diffs));
      }
    }
    console.log(
      `Summary: ${report.passedCount}/${report.total} passed, ${report.failedCount} failed`,
    );
  }
  if (!report.passed) process.exitCode = 1;
}

if (import.meta.main) {
  runCli();
}
