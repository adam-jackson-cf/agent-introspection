/**
 * Cohort indexing and drift entry assembly for `diagnose drift`.
 *
 * Parity port of `_index_drift_rows`, `_matching_pca_signals`, and `_build_drift_entry`
 * in `src/agent_introspection/diagnosis/drift.py`.
 */

import {
  driftControlCharts,
  driftMetricsBundle,
  driftStatus,
} from "./drift-metrics";
import { type MultivariateAlert } from "./drift-multivariate";
import {
  type CohortKey,
  type DriftEntry,
  type DriftIndex,
  type DriftSignal,
  type TaskTypeWindowMap,
  type WindowRowMap,
  cohortKeyId,
} from "./drift-specs";
import { type SqlRow, asInt } from "./sql";

function rowCohortKey(row: SqlRow): CohortKey {
  const effort = row["effort"];
  return [
    String(row["model"]),
    String(row["harness"]),
    effort === undefined || effort === null ? "" : String(effort),
  ];
}

export function indexDriftRows(
  taskRows: readonly SqlRow[],
  callRows: readonly SqlRow[],
  dailyTaskRows: readonly SqlRow[],
  dailyCallRows: readonly SqlRow[],
): DriftIndex {
  const cohortKeys = new Map<string, CohortKey>();
  const cohorts = new Map<string, TaskTypeWindowMap>();
  const callsByCohort = new Map<string, WindowRowMap>();
  const dailyTasks = new Map<string, SqlRow[]>();
  const dailyCalls = new Map<string, SqlRow[]>();

  for (const row of taskRows) {
    const key = rowCohortKey(row);
    const id = cohortKeyId(key);
    cohortKeys.set(id, key);
    let byType = cohorts.get(id);
    if (byType === undefined) {
      byType = new Map<string, WindowRowMap>();
      cohorts.set(id, byType);
    }
    const taskType = String(row["task_type"]);
    const windows = byType.get(taskType) ?? {};
    windows[String(row["window"])] = row;
    byType.set(taskType, windows);
  }
  for (const row of callRows) {
    const id = cohortKeyId(rowCohortKey(row));
    const windows = callsByCohort.get(id) ?? {};
    windows[String(row["window"])] = row;
    callsByCohort.set(id, windows);
  }
  for (const row of dailyTaskRows) {
    const id = cohortKeyId(rowCohortKey(row));
    const list = dailyTasks.get(id) ?? [];
    list.push(row);
    dailyTasks.set(id, list);
  }
  for (const row of dailyCallRows) {
    const id = cohortKeyId(rowCohortKey(row));
    const list = dailyCalls.get(id) ?? [];
    list.push(row);
    dailyCalls.set(id, list);
  }
  return { cohortKeys, cohorts, callsByCohort, dailyTasks, dailyCalls };
}

export function matchingPcaSignals(
  key: CohortKey,
  mvAlerts: readonly MultivariateAlert[],
  byEffort: boolean,
): DriftSignal[] {
  const [mName, hName, effortVal] = key;
  const hits: DriftSignal[] = [];
  for (const alert of mvAlerts) {
    if (alert.model !== mName || alert.harness !== hName) continue;
    if (byEffort && alert.effort !== effortVal) continue;
    const features = [...alert.dominant_features];
    hits.push({
      metric: features.join(", ") || "multivariate",
      detector: "pca_q_mewma",
      effort: alert.effort,
      service_tier: alert.service_tier,
      dominant_features: features,
      first_alert_index: alert.first_alert_index,
    });
  }
  return hits;
}

export function buildDriftEntry(
  key: CohortKey,
  index: DriftIndex,
  mvAlerts: readonly MultivariateAlert[],
  byEffort: boolean,
): DriftEntry {
  const [mName, hName, effortVal] = key;
  const id = cohortKeyId(key);
  const byType = index.cohorts.get(id)!;
  const callWindows = index.callsByCohort.get(id) ?? {};
  let baseTasks = 0;
  let recTasks = 0;
  for (const windows of byType.values()) {
    baseTasks += asInt(windows["baseline"]?.["tasks"]);
    recTasks += asInt(windows["recent"]?.["tasks"]);
  }
  const [metrics, watchHits] = driftMetricsBundle(byType, callWindows);
  const [charts, cusumHits, ewmaHits] = driftControlCharts(
    index.dailyTasks.get(id) ?? [],
    index.dailyCalls.get(id) ?? [],
  );
  const [status, triggered] = driftStatus(baseTasks, recTasks, {
    pca: matchingPcaSignals(key, mvAlerts, byEffort),
    cusum: cusumHits,
    ewma: ewmaHits,
    watch: watchHits,
  });
  return {
    model: mName,
    harness: hName,
    status,
    triggered_signals: triggered,
    sample_counts: {
      baseline_tasks: baseTasks,
      recent_tasks: recTasks,
      baseline_calls: asInt(callWindows["baseline"]?.["calls"]),
      recent_calls: asInt(callWindows["recent"]?.["calls"]),
    },
    metrics,
    control_charts: charts,
    ...(byEffort ? { effort: effortVal } : {}),
  };
}
