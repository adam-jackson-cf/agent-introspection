import { spawnSync } from "node:child_process";
import {
  OFFLINE_CLI_SCENARIOS,
  type DifferentialScenario,
  type ScenarioGroup,
} from "./cli-matrix";
import { compareJson, type DiffEntry, type KnownDrift } from "./compare";
import {
  createSandboxWorld,
  normalizeSandboxText,
  parseJsonTreeEntries,
  snapshotTree,
  tryParseJsonStdout,
  type SandboxWorld,
} from "./sandbox";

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
  readonly phase: ScenarioGroup;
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
  if (scenario.expectJson !== true) {
    const oText = normalizeSandboxText(oracleOut.stdout, oracleWorld).trim();
    const cText = normalizeSandboxText(
      candidateOut.stdout,
      candidateWorld,
    ).trim();
    const diffs: DiffEntry[] =
      oText === cText
        ? []
        : [{ path: "$.stdout", kind: "value", expected: oText, actual: cText }];
    return { diffs, allowedDrifts: [], notes: [] };
  }
  const expParsed = tryParseJsonStdout("oracle", oracleOut.stdout, oracleWorld);
  if (!expParsed.ok) {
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
      notes: [expParsed.note],
    };
  }
  const actParsed = tryParseJsonStdout(
    "candidate",
    candidateOut.stdout,
    candidateWorld,
  );
  if (!actParsed.ok) {
    return {
      diffs: [
        {
          path: "$.stdout",
          kind: "type",
          expected: expParsed.value,
          actual: candidateOut.stdout,
        },
      ],
      allowedDrifts: [],
      notes: [actParsed.note],
    };
  }
  const cmp = compareJson(expParsed.value, actParsed.value, {
    suite: scenario.id,
    floatEpsilon: options.floatEpsilon ?? 1e-6,
    ignorePaths: new Set(scenario.ignorePaths ?? []),
    knownDrifts: options.knownDrifts ?? [],
  });
  return {
    diffs: [...cmp.diffs],
    allowedDrifts: [...cmp.allowedDrifts],
    notes: [],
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

    const fsCmp = compareJson(
      parseJsonTreeEntries(oracleOut.homeFiles),
      parseJsonTreeEntries(candidateOut.homeFiles),
      {
        suite: `${scenario.id}:fs`,
        floatEpsilon: options.floatEpsilon ?? 1e-6,
        knownDrifts: options.knownDrifts ?? [],
      },
    );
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
