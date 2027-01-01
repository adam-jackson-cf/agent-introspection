import { sentenceCase } from "../../format";

const LOADER_VIEW_LABELS: Record<string, string> = {
  load_hook_events: "Load hook events",
  load_logs: "Load logs",
  load_spans: "Load spans",
  refresh_daily_anchor_rollups_history: "Daily anchor rollups (history)",
  refresh_daily_anchor_rollups_today: "Daily anchor rollups (today)",
  refresh_daily_route_counts_history: "Daily route counts (history)",
  refresh_daily_route_counts_recent: "Daily route counts (recent)",
  refresh_daily_ingest_counts_history: "Daily ingest counts (history)",
  refresh_daily_ingest_counts_recent: "Daily ingest counts (recent)",
  refresh_daily_unrouted_counts_history: "Daily unrouted counts (history)",
  refresh_daily_unrouted_counts_recent: "Daily unrouted counts (recent)",
  refresh_daily_pipeline_sanitization_history:
    "Daily sanitization audit (history)",
  refresh_daily_pipeline_sanitization_recent:
    "Daily sanitization audit (recent)",
  refresh_codex_session_harnesses: "Codex session harnesses cache",
  refresh_codex_spawn_sessions: "Codex spawn sessions cache",
  refresh_delegation_events_history: "Delegation events (history)",
  refresh_delegation_events_recent: "Delegation events (recent)",
  refresh_delegation_topology_history: "Delegation topology (history)",
  refresh_delegation_topology_recent: "Delegation topology (recent)",
  refresh_hook_executions_history: "Hook executions (history)",
  refresh_hook_executions_recent: "Hook executions (recent)",
  refresh_instruction_events_history: "Instruction events (history)",
  refresh_instruction_events_recent: "Instruction events (recent)",
  refresh_model_call_attempts_history: "Model call attempts (history)",
  refresh_model_call_attempts_recent: "Model call attempts (recent)",
  refresh_model_calls_history: "Model calls (history)",
  refresh_model_calls_recent: "Model calls (recent)",
  refresh_sidecar_judges_history: "Sidecar judges (history)",
  refresh_sidecar_judges_recent: "Sidecar judges (recent)",
  refresh_task_diagnostics_history: "Task diagnostics (history)",
  refresh_task_diagnostics_recent: "Task diagnostics (recent)",
  refresh_task_outcomes_history: "Task outcomes (history)",
  refresh_task_outcomes_recent: "Task outcomes (recent)",
  refresh_tool_calls_history: "Tool calls (history)",
  refresh_tool_calls_recent: "Tool calls (recent)",
  refresh_usage_events_history: "Usage events (history)",
  refresh_usage_events_recent: "Usage events (recent)",
  refresh_user_signals_history: "User signals (history)",
  refresh_user_signals_recent: "User signals (recent)",
  refresh_sidecar_judges: "Sidecar judges",
};

export const humanLoaderView = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  if (!raw) return "—";
  if (raw in LOADER_VIEW_LABELS) return LOADER_VIEW_LABELS[raw]!;
  const scoped = raw.match(/^refresh_(.+)_(history|recent|today)$/);
  if (scoped) {
    return `${sentenceCase(scoped[1]!)} (${scoped[2]})`;
  }
  return sentenceCase(raw);
};
