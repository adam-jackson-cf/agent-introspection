/**
 * Behavioral probe catalog, workspace runner, and ClickHouse history API.
 *
 * Parity port of `src/agent_introspection/facts/probes.py`.
 */

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import type { SqlRunner } from "../core/clickhouse";
import {
  PROBES,
  SUITE_VERSION,
  getProbe,
  listProbeSpecs,
  type ProbeGrade,
  type ProbeSpec,
} from "./probe-fixtures";
import {
  HARNESSES,
  normalizeExecutionStatus,
  subprocessExecutor,
  type DryProbeResult,
  type ExecutionStatus,
  type ExecutionTelemetry,
  type Executor,
  type LiveProbeResult,
  type ProbeListResult,
  type ProbeRunConfig,
  type ProbeRunSummary,
} from "./probes-exec";
import { probeHistory, storeProbeRuns } from "./probes-history";
import { buildProbeRunRow, liveResultFromRow } from "./probes-rows";

export * from "./probe-fixtures";
export * from "./probes-exec";
export * from "./probes-history";
export { buildProbeRunRow } from "./probes-rows";
export const history = probeHistory;

export interface RunProbesOptions {
  readonly executor?: Executor | undefined;
  readonly runSql?: SqlRunner | undefined;
  readonly workspaceRoot?: string | undefined;
}

/** Return the exact JSON shape of `agent-introspection probe list`. */
export function listProbes(): ProbeListResult {
  return {
    suite_version: SUITE_VERSION,
    count: PROBES.length,
    probes: listProbeSpecs(),
  };
}

function collectFiles(root: string, dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(root, full, out);
    } else if (entry.isFile()) {
      out.push(relative(root, full).replaceAll("\\", "/"));
    }
  }
}

function selectProbes(probeId: string): readonly ProbeSpec[] {
  return probeId ? [getProbe(probeId)] : PROBES;
}

function runOneDry(
  probe: ProbeSpec,
  workspaceRoot: string | undefined,
): DryProbeResult {
  const workspace = mkdtempSync(
    join(workspaceRoot ?? tmpdir(), `probe_${probe.probe_id}_`),
  );
  try {
    probe.setup(workspace);
    const baseline = probe.grade(workspace);
    const files: string[] = [];
    collectFiles(workspace, workspace, files);
    return {
      probe_id: probe.probe_id,
      title: probe.title,
      dimension: probe.dimension,
      files: [...files].sort(),
      baseline_passed: baseline.passed,
      baseline_proactive_passed: baseline.proactive_passed,
      baseline_score: baseline.score,
      baseline_checks: baseline.checks,
      notes: baseline.notes,
    };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function summarizeDryRuns(
  config: ProbeRunConfig,
  selected: readonly ProbeSpec[],
  workspaceRoot: string | undefined,
): ProbeRunSummary {
  const dryResults = selected.map((probe) => runOneDry(probe, workspaceRoot));
  return {
    suite_version: SUITE_VERSION,
    harness: config.harness,
    model: config.model ?? "",
    effort: config.effort || "unset",
    dry_run: true,
    stored: 0,
    total: dryResults.length,
    results: dryResults,
  };
}

async function runOneLive(
  probe: ProbeSpec,
  config: ProbeRunConfig,
  executor: Executor,
  workspaceRoot: string | undefined,
): Promise<[LiveProbeResult, Record<string, unknown>]> {
  const workspace = mkdtempSync(
    join(workspaceRoot ?? tmpdir(), `probe_${probe.probe_id}_`),
  );
  let telemetry: ExecutionTelemetry;
  let execStatus: ExecutionStatus;
  let grade: ProbeGrade;
  try {
    probe.setup(workspace);
    telemetry = await executor(
      probe,
      workspace,
      config.harness,
      config.model ?? "",
      config.effort ?? "",
    );
    const exitCode = Math.trunc(telemetry.exit_code ?? 0);
    execStatus = normalizeExecutionStatus(
      telemetry.status ?? "completed",
      exitCode,
    );
    grade =
      execStatus === "completed"
        ? probe.grade(workspace)
        : {
            passed: false,
            proactive_passed: false,
            score: 0.0,
            checks: {},
            notes: `execution ${execStatus} (exit ${exitCode})`,
          };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
  const row = buildProbeRunRow(probe, grade, telemetry, config);
  return [liveResultFromRow(probe, grade, telemetry, execStatus, row), row];
}

function summarizeLiveRuns(
  config: ProbeRunConfig,
  results: readonly LiveProbeResult[],
  stored: number,
): ProbeRunSummary {
  const completedCount = results.filter(
    (r) => r.execution_status === "completed",
  ).length;
  const timeoutCount = results.filter(
    (r) => r.execution_status === "timeout",
  ).length;
  return {
    suite_version: SUITE_VERSION,
    harness: config.harness,
    model: config.model ?? "",
    effort: config.effort || "unset",
    dry_run: false,
    stored,
    total: results.length,
    completed_count: completedCount,
    timeout_count: timeoutCount,
    error_count: results.length - completedCount - timeoutCount,
    passed_count: results.filter((r) => r.passed).length,
    proactive_passed_count: results.filter((r) => r.proactive_passed).length,
    results,
  };
}

/** Run selected probes in dry-run or live mode and optionally persist to ClickHouse. */
export async function runProbes(
  config: ProbeRunConfig,
  options: RunProbesOptions = {},
): Promise<ProbeRunSummary> {
  if (!(HARNESSES as readonly string[]).includes(config.harness)) {
    throw new Error(
      `unknown harness '${config.harness}'; expected one of: ${HARNESSES.join(", ")}`,
    );
  }
  const selected = selectProbes(config.probe_id ?? "");
  if (config.dry_run) {
    return summarizeDryRuns(config, selected, options.workspaceRoot);
  }
  const activeExecutor = options.executor ?? subprocessExecutor();
  const results: LiveProbeResult[] = [];
  const rows: Record<string, unknown>[] = [];
  for (const probe of selected) {
    const [result, row] = await runOneLive(
      probe,
      config,
      activeExecutor,
      options.workspaceRoot,
    );
    results.push(result);
    rows.push(row);
  }
  const stored = options.runSql
    ? await storeProbeRuns(options.runSql, rows)
    : 0;
  return summarizeLiveRuns(config, results, stored);
}
