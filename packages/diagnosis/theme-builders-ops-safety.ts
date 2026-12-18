/**
 * Deterministic Stage 2 theme builder for TH-13 (Session Safety & Data Exposure).
 *
 * Parity port of `_build_th13` from
 * `src/agent_introspection/diagnosis/theme_builders_ops.py`.
 */

import {
  asBool,
  asInt,
  asStr,
  caveat,
  type BucketData,
  type MutableRow,
  type RowRecord,
  type ThemeBuilderResult,
} from "./theme-builders-core";
import {
  sessionMetaKey,
  th13GroupedRows,
  th13SessionMeta,
} from "./theme-builders-ops-safety-spike";
import {
  buildUnavailableTh13,
  th13FlaggedSessions,
  th13Summary,
} from "./theme-builders-ops-safety-summary";

function buildTh13Caveats(
  bucket: BucketData,
  events: readonly RowRecord[],
  summaryBody: MutableRow,
  flaggedCount: number,
  totalFlagged: number,
): Record<string, unknown>[] {
  const caveats: Record<string, unknown>[] = [];
  if (events.length > 0) {
    caveats.push(
      caveat(
        "safety_metadata_only",
        "Safety exposures are metadata-only tags (zero raw secret values stored); " +
          "routine home-path rewrites are excluded.",
      ),
    );
  }
  caveats.push(
    caveat(
      "safety_surface_asymmetry",
      "tool_output content scanning reflects harnesses whose native OTel emits tool " +
        "output (Codex); file-access (sensitive_access), error_output, and argument " +
        "scanning span all harnesses.",
    ),
    caveat(
      "safety_prompt_export_dependency",
      "Prompt exposure visibility depends on prompt_export being enabled for each " +
        "harness; harnesses emitting only prompt_length without prompt text are unscanned.",
    ),
    caveat(
      "safety_hygiene_scope",
      "CLI diagnose themes defaults to interactive hygiene filtering; pass " +
        "--hygiene all to match the Dashboard Safety view's all-sessions default.",
    ),
  );
  const spike = summaryBody["fixture_warning_spike"] as MutableRow | null;
  if (spike && spike["spike_detected"]) {
    caveats.push(
      caveat(
        "fixture_warning_spike",
        `Test-fixture warnings surged in the trailing 14d (${spike["recent_14d"]} vs ` +
          `${spike["prior_14d_equiv"]}/14d prior, ${spike["ratio"]}x); verify no real ` +
          "credentials were checked into test fixtures.",
        "warning",
      ),
    );
  }
  for (const item of bucket.safety_caveats) caveats.push({ ...item });
  if (!bucket.safety_daily_available) {
    if (bucket.safety_daily_caveats.length > 0) {
      for (const item of bucket.safety_daily_caveats) caveats.push({ ...item });
    } else {
      caveats.push(
        caveat(
          "safety_daily_unavailable",
          "Safety daily aggregation query failed; TH-13 trend and 56d fixture baseline " +
            "are unavailable rather than substituting zero.",
          "warning",
        ),
      );
    }
  }
  if (flaggedCount < totalFlagged) {
    caveats.push(
      caveat(
        "safety_examples_truncated",
        `Showing top ${flaggedCount} of ${totalFlagged} flagged sessions ` +
          "(prioritized by compromise secrets, sensitive access, fixture warnings, " +
          "PII, then refusals).",
      ),
    );
  }
  return caveats;
}

export function buildTh13(bucket: BucketData): ThemeBuilderResult {
  const events = [...bucket.safety_events];
  const toolCalls = bucket.tasks
    .filter((t) => !asBool(t["is_subagent"]))
    .reduce((s, t) => s + asInt(t["tool_calls"]), 0);
  if (!bucket.safety_telemetry_available) {
    return buildUnavailableTh13(bucket, toolCalls);
  }
  const sessionMeta = th13SessionMeta(bucket.tasks);
  const [flagged, totalFlagged] = th13FlaggedSessions(events, sessionMeta);
  const summaryBody = th13Summary(bucket, events, toolCalls);
  const summary: MutableRow = {
    status: "ok",
    trend_status: bucket.safety_daily_available ? "ok" : "unavailable",
    ...summaryBody,
    flagged_examples_shown: flagged.length,
    flagged_examples_total: totalFlagged,
    flagged_examples_truncated: flagged.length < totalFlagged,
  };
  const tables: MutableRow = {
    safety_summary: summary,
    by_kind_and_surface: th13GroupedRows(
      events,
      (e) => [
        asStr(e["event_family"], ""),
        asStr(e["kind"], ""),
        asStr(e["surface"], ""),
      ],
      ["event_family", "kind", "surface"],
    ),
    by_tool: th13GroupedRows(
      events,
      (e) => [asStr(e["tool_name"], ""), asStr(e["command_head"], "")],
      ["tool_name", "command_head"],
    ),
    by_harness: th13GroupedRows(events, (e) => [asStr(e["harness"], "")], [
      "harness",
    ]),
    by_model: th13GroupedRows(
      events,
      (e) => {
        const harness = asStr(e["harness"], "");
        const meta = sessionMeta.get(
          sessionMetaKey(harness, asStr(e["session_id"], "")),
        );
        return [meta?.model || "unknown", harness];
      },
      ["model", "harness"],
    ),
    by_task_type: th13GroupedRows(
      events,
      (e) => {
        const meta = sessionMeta.get(
          sessionMetaKey(asStr(e["harness"], ""), asStr(e["session_id"], "")),
        );
        return [meta?.task_type || "unlabelled"];
      },
      ["task_type"],
    ),
  };
  const caveats = buildTh13Caveats(
    bucket,
    events,
    summaryBody,
    flagged.length,
    totalFlagged,
  );
  return [tables, flagged, caveats];
}
