/**
 * Rollup column list, snapshot-window predicates, and date helpers for longitudinal rollups.
 *
 * Parity port of constants and window helpers in `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

import { SNAPSHOT_DAYS } from "../facts/store";
import {
  type ThemeFilterSpec,
  normalizeThemeFilterSpec,
  shiftIsoDateDays,
} from "./theme-queries";
import { parseIsoUtc } from "./themes";

export const MIN_REGIME_SHARE = 0.6;
export const MIN_TREND_LOOKBACK_DAYS = 56;

export const ROLLUP_SUM_COLUMNS = [
  "tasks",
  "edited_source_tasks",
  "verified_tasks",
  "abandoned_red_verify_tasks",
  "ended_on_failed_tool_tasks",
  "post_edit_vcs_diff_tasks",
  "error_burst_tasks",
  "edit_ping_pong_tasks",
  "ignored_instruction_tasks",
  "missed_context_tasks",
  "labelled_tasks",
  "corrected_next_tasks",
  "corrected_next_den",
  "assistant_friction_next_tasks",
  "env_friction_next_tasks",
  "proactive_gap_next_tasks",
  "proactive_gap_next_den",
  "assistant_correction_next_tasks",
  "v2_labelled_tasks",
  "unclassified_correction_tasks",
  "v2_followup_labelled_tasks",
  "v2_assistant_correction_next_tasks",
  "tool_calls",
  "failed_tool_calls",
  "explicit_outcome_calls",
  "verify_calls",
  "zero_edit_verify_flakes",
  "duplicate_exact_rereads",
  "compaction_count",
  "inferred_compaction_count",
  "sidecar_judge_calls",
  "sidecar_judge_seconds",
  "sidecar_judge_cost_usd",
  "sidecar_judge_fired",
  "errored_tasks",
  "interrupted_tasks",
  "steered_tasks",
  "interrupt_observed_tasks",
  "steer_observed_tasks",
  "cache_cliff_tasks",
  "delegated_tasks",
  "delegated_errored_tasks",
  "delegations",
  "cost_usd",
  "subagent_cost_usd",
  "errored_cost_usd",
  "failure_recovery_seconds",
  "failure_recovery_tokens",
  "cache_creation_5m_tokens",
  "cache_creation_1h_tokens",
  "input_tokens",
  "cached_input",
  "cache_creation_input",
  "cache_write_observed_tasks",
  "instruction_load_calls",
  "output_tokens",
  "subagent_tokens",
  "errored_tokens",
  "structural_clean_tokens",
  "verified_edit_tokens",
  "gate_bypasses",
  "gate_bypass_tasks",
  "policy_blocked_calls",
  "env_failure_calls",
  "env_failure_tasks",
  "duration_seconds",
] as const;

export const ROLLUP_SUPPORTED_HYGIENE_MODES: ReadonlySet<string> = new Set([
  "clean_only",
  "clean_interactive",
]);

export interface SnapshotWindowOptions {
  readonly today?: string | Date | null | undefined;
}

export interface LongitudinalRollupsOptions extends SnapshotWindowOptions {
  readonly trendLookbackDays?: number | undefined;
  readonly windowMode?: string | undefined;
}

const DAY_MS = 86_400_000;

export function parseIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const epoch = parseIsoUtc(raw);
  if (epoch === null) return null;
  return new Date(epoch * 1000).toISOString().slice(0, 10);
}

function normalizeDateInput(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.trim().slice(0, 10);
}

function diffIsoDays(endIso: string, startIso: string): number {
  const endMs = Date.parse(`${endIso}T00:00:00Z`);
  const startMs = Date.parse(`${startIso}T00:00:00Z`);
  return Math.round((endMs - startMs) / DAY_MS);
}

export function rangeExceedsSnapshotWindow(
  spec: ThemeFilterSpec,
  observationDate: string | Date,
  options: SnapshotWindowOptions = {},
): boolean {
  const norm = normalizeThemeFilterSpec(spec);
  if (norm.days > SNAPSHOT_DAYS) return true;
  const obsIso = normalizeDateInput(observationDate);
  const nowIso =
    options.today !== null && options.today !== undefined
      ? normalizeDateInput(options.today)
      : new Date().toISOString().slice(0, 10);
  const sinceDate = parseIsoDate(norm.since);
  if (sinceDate !== null) {
    return (
      diffIsoDays(nowIso, sinceDate) > SNAPSHOT_DAYS ||
      diffIsoDays(obsIso, sinceDate) > SNAPSHOT_DAYS
    );
  }
  const untilDate = parseIsoDate(norm.until);
  const anchorIso = untilDate ?? obsIso;
  const startIso = shiftIsoDateDays(anchorIso, -norm.days);
  return diffIsoDays(nowIso, startIso) > SNAPSHOT_DAYS;
}

export function usesLongitudinalRollups(
  spec: ThemeFilterSpec,
  observationDate: string | Date,
  options: LongitudinalRollupsOptions = {},
): boolean {
  const norm = normalizeThemeFilterSpec(spec);
  if (
    rangeExceedsSnapshotWindow(norm, observationDate, { today: options.today })
  ) {
    return true;
  }
  if ((options.windowMode ?? "calendar") === "active_days") return true;
  const required = Math.max(
    options.trendLookbackDays ?? MIN_TREND_LOOKBACK_DAYS,
    MIN_TREND_LOOKBACK_DAYS,
  );
  const sinceDate = parseIsoDate(norm.since);
  if (sinceDate !== null) {
    return (
      diffIsoDays(normalizeDateInput(observationDate), sinceDate) + 1 < required
    );
  }
  return norm.days < required;
}
