/**
 * Test fixtures and Python oracle runner helpers for `drift-session-summary.test.ts`.
 */

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type SqlRunner } from "../core/clickhouse";

export { makeSessionFixture } from "./session-test-fixtures";
export { makeSummaryFixture } from "./summary-test-fixtures";

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(MODULE_DIR, "../..");
const PYTHON = resolve(REPO_ROOT, ".venv/bin/python");

export function runPython<T>(script: string, input: unknown): T {
  const out = execFileSync(PYTHON, ["-c", script], {
    cwd: REPO_ROOT,
    input: JSON.stringify(input),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(out) as T;
}

export function toJsonl(rows: readonly Record<string, unknown>[]): string {
  return rows.map((r) => JSON.stringify(r)).join("\n");
}

export function mockRunner(
  routes: readonly (readonly [string, string | (() => never)])[],
): { readonly calls: string[]; readonly run: SqlRunner } {
  const calls: string[] = [];
  const run: SqlRunner = async (sql: string): Promise<string> => {
    calls.push(sql);
    for (const [needle, body] of routes) {
      if (sql.includes(needle)) {
        if (typeof body === "function") return body();
        return body;
      }
    }
    return "";
  };
  return { calls, run };
}

export interface DriftFixture {
  readonly mvRows: Record<string, unknown>[];
  readonly hookRows: Record<string, unknown>[];
  readonly taskStrata: Record<string, unknown>[];
  readonly calls: Record<string, unknown>[];
  readonly dailyTasks: Record<string, unknown>[];
  readonly dailyCalls: Record<string, unknown>[];
  readonly attrRows: Record<string, unknown>[];
}

function makeMvRows(): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < 25; i += 1) {
    rows.push({
      harness: "claude_code",
      model: "claude-sonnet",
      effort: "high",
      service_tier: "standard",
      window: "baseline",
      window_total: 25,
      duration_seconds: 10 + (i % 5),
      model_steps: 4 + (i % 3),
      tool_calls: 6 + (i % 4),
      failed_tool_calls: i % 2,
      reasoning_per_step: 100 + i * 2,
      min_cache_rate: 0.8 + (i % 3) * 0.02,
      peak_input_tokens: 10000 + i * 50,
      cost_usd: 0.1 + (i % 4) * 0.01,
    });
  }
  for (let i = 0; i < 12; i += 1) {
    rows.push({
      harness: "claude_code",
      model: "claude-sonnet",
      effort: "high",
      service_tier: "standard",
      window: "recent",
      window_total: 12,
      duration_seconds: 120 + i * 5,
      model_steps: 30 + i,
      tool_calls: 45 + i,
      failed_tool_calls: 8 + (i % 3),
      reasoning_per_step: 450 + i * 10,
      min_cache_rate: 0.25,
      peak_input_tokens: 90000 + i * 500,
      cost_usd: 2.5 + i * 0.1,
    });
  }
  return rows;
}

export function makeDriftFixture(): DriftFixture {
  const hookRows = [
    ...[100, 105, 110, 102, 108].map((v) => ({
      window: "baseline",
      latency_ms: v,
    })),
    ...[400, 420, 450, 430, 410].map((v) => ({
      window: "recent",
      latency_ms: v,
    })),
  ];
  const taskStrata = [
    {
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      task_type: "bugfix",
      window: "baseline",
      tasks: 30,
      corrected_n: 3,
      corrected_den: 30,
      frustrated_n: 1,
      frustrated_den: 30,
      loop_n: 1,
      cache_cliff_n: 2,
      min_cache_rate_p50: 0.85,
      reasoning_per_step_p50: 120.5,
      reasoning_share_p50: 0.25,
      model_steps_p50: 5,
      read_edit_ratio_p50: 2.5,
      reads_before_edit_p50: 3,
      blind_edit_n: 2,
      edited_den: 25,
      verified_after_edit_n: 22,
      green_at_stop_n: 20,
      green_at_stop_den: 22,
      continue_tax_n: 1,
      continue_tax_den: 30,
      ask_user_n: 2,
      incomplete_correction_n: 1,
      proactive_gap_n: 2,
      proactive_gap_den: 30,
    },
    {
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      task_type: "bugfix",
      window: "recent",
      tasks: 25,
      corrected_n: 12,
      corrected_den: 25,
      frustrated_n: 6,
      frustrated_den: 25,
      loop_n: 4,
      cache_cliff_n: 8,
      min_cache_rate_p50: 0.55,
      reasoning_per_step_p50: 80.25,
      reasoning_share_p50: 0.18,
      model_steps_p50: 8,
      read_edit_ratio_p50: 1.1,
      reads_before_edit_p50: 1,
      blind_edit_n: 9,
      edited_den: 20,
      verified_after_edit_n: 8,
      green_at_stop_n: 6,
      green_at_stop_den: 12,
      continue_tax_n: 5,
      continue_tax_den: 25,
      ask_user_n: 4,
      incomplete_correction_n: 5,
      proactive_gap_n: 9,
      proactive_gap_den: 25,
    },
  ];
  const calls = [
    {
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "baseline",
      calls: 100,
      rated_calls: 95,
      failed_calls: 2,
      ttft_p50: 0.85,
      output_rate: 62.4,
    },
    {
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "recent",
      calls: 90,
      rated_calls: 85,
      failed_calls: 12,
      ttft_p50: 1.65,
      output_rate: 45.2,
    },
  ];
  const dailyTasks = [
    {
      day: "2026-03-01",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "baseline",
      corrected_rate: 10,
      reasoning_per_step_p50: 120,
      read_edit_ratio_p50: 2.5,
      verified_after_edit_rate: 90,
    },
    {
      day: "2026-03-02",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "baseline",
      corrected_rate: 12,
      reasoning_per_step_p50: 118,
      read_edit_ratio_p50: 2.4,
      verified_after_edit_rate: 88,
    },
    {
      day: "2026-03-10",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "recent",
      corrected_rate: 55,
      reasoning_per_step_p50: 60,
      read_edit_ratio_p50: 0.8,
      verified_after_edit_rate: 30,
    },
    {
      day: "2026-03-11",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "recent",
      corrected_rate: 60,
      reasoning_per_step_p50: 55,
      read_edit_ratio_p50: 0.7,
      verified_after_edit_rate: 25,
    },
  ];
  const dailyCalls = [
    {
      day: "2026-03-01",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "baseline",
      ttft_p50: 0.8,
      output_rate: 60,
    },
    {
      day: "2026-03-02",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "baseline",
      ttft_p50: 0.9,
      output_rate: 62,
    },
    {
      day: "2026-03-10",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "recent",
      ttft_p50: 2.4,
      output_rate: 30,
    },
    {
      day: "2026-03-11",
      model: "claude-sonnet",
      harness: "claude_code",
      effort: "",
      window: "recent",
      ttft_p50: 2.8,
      output_rate: 28,
    },
  ];
  return {
    mvRows: makeMvRows(),
    hookRows,
    taskStrata,
    calls,
    dailyTasks,
    dailyCalls,
    attrRows: [{ harness: "claude_code", tasks: 25, unattributed_tasks: 15 }],
  };
}
