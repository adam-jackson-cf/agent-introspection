import type { SnapshotCoverage, ViewResponse } from "./contracts";

const DATASET_LABELS: Record<string, string> = {
  cost_by_work_type: "Token volume by work type",
  cost_drivers: "Theme cost drivers",
  regimes: "Behavioral regimes",
  friction_targets: "Friction attribution",
  correction_kinds: "Correction kinds",
  handoff_and_specificity: "Handoff intent & specificity",
  tasks: "Recent tasks",
  policy_denials: "Policy denials",
  bypass_calls: "Gate bypass calls",
  abandoned_tasks: "Abandoned red-check tasks",
  verify_depth: "Verification depth",
  vcs_diff: "Post-edit VCS diff",
  verification_kinds: "Verification kinds",
  provider_latency: "Provider latency",
  provider_retries: "Provider retries",
  delegation_summary: "Subagent delegation",
  probe_summary: "Probe summary",
  uncached_sessions: "Uncached sessions",
  long_tail: "Long-tail sessions",
  by_tier_ttl: "Service tier & cache TTL",
  repeated_calls: "Repeated tool calls",
  error_categories: "Error categories",
  env_by_host: "Environment failures by host",
  mcp_servers: "MCP server reliability",
  instruction_loads: "Instruction loads",
};

const canClearFiltersToRestore = (coverage: SnapshotCoverage): boolean =>
  coverage.canRestoreByClearingFilters === true ||
  (coverage.reason === "bucket_filter" &&
    coverage.canRestoreByClearingFilters !== false);

function formatDatasetList(datasets: readonly string[]): string {
  return datasets
    .map((key) => DATASET_LABELS[key] ?? key.replaceAll("_", " "))
    .join(", ");
}

export function coverageNoticeBullets(coverage: SnapshotCoverage): string[] {
  const since = coverage.horizonStart.slice(0, 10);
  const days = coverage.horizonDays;
  const datasetNames = formatDatasetList(coverage.datasets);

  if (coverage.reason === "verification") {
    if (coverage.state === "unavailable") {
      const availability = coverage.datasets.includes("policy_denials")
        ? "Task verification metrics and policy denials are unavailable; rollup KPIs and daily trends remain available"
        : "Task verification metrics are unavailable; policy denials remain available";
      return [
        `Verification diagnostics use the ${days}-day live snapshot (from ${since})`,
        availability,
        `Choose a range ending after ${since}, or open Overview or Cost for older history`,
      ];
    }
    return [
      `Verification diagnostics cover ${since} onward only (${days}-day live snapshot horizon)`,
      "Tasks earlier in the selected range are excluded",
    ];
  }

  if (coverage.reason === "snapshot_horizon") {
    if (coverage.state === "unavailable") {
      return [
        `Detailed tables (${datasetNames}) use the ${days}-day live snapshot (from ${since}) and are unavailable before that horizon`,
        "Rollup KPIs and daily trends remain available",
      ];
    }
    return [
      `Detailed tables (${datasetNames}) cover ${since} onward only (${days}-day live snapshot horizon)`,
      "Rollup KPIs and daily trends cover the full selected range",
    ];
  }

  const bullets: string[] =
    coverage.state === "partial"
      ? [
          `Snapshot-backed data on this view covers ${since} onward only (${days}-day live snapshot horizon)`,
          "Earlier activity in the selected range is excluded",
        ]
      : coverage.scope === "datasets"
        ? [
            `Snapshot-backed panels (${datasetNames}) use the ${days}-day live snapshot (from ${since}) and are unavailable before that horizon`,
            "Other panels on this view remain available",
          ]
        : [
            `Snapshot-backed data on this view uses the ${days}-day live snapshot (from ${since})`,
            "Selected range ends before that horizon, so those metrics are unavailable",
          ];

  if (canClearFiltersToRestore(coverage)) {
    bullets.push(
      "Clear the project or category filter for unfiltered history, or open Overview or Cost for project-scoped history",
    );
  }
  return bullets;
}

export function CoverageNotice({
  response,
}: {
  response: ViewResponse | null;
}) {
  if (!response?.coverage) return null;
  const bullets = coverageNoticeBullets(response.coverage);
  return (
    <div
      className="coverage-caveat-strip range-notice"
      role="status"
      data-coverage={response.coverage.state}
    >
      <span className="coverage-caveat-label">Snapshot coverage</span>
      {bullets.map((item) => (
        <span key={item} className="coverage-caveat-item">
          <span className="coverage-caveat-dot" aria-hidden="true" />
          <span>{item}</span>
        </span>
      ))}
    </div>
  );
}
