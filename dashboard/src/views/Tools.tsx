import {
  DailyChart,
  DataTable,
  idleBridges,
  TableView,
  TrackedBarList,
  type Column,
  type TrackedBarRow,
} from "../charts";
import {
  toTrendState,
  TREND_STATE_LABELS,
  type Filters,
  type Row,
} from "../contracts";
import {
  comparatorWindowLabels,
  FoldSection,
  HarnessName,
  HeadContext,
  KeyStrip,
  Kpi,
  Panel,
  RateValue,
  rateSeriesColumns,
  Section,
  SessionLink,
  useView,
  VerdictBanner,
  verdictFromData,
} from "../components";
import {
  allRow,
  bucketClassLabel,
  CHART_SERIES,
  errorCategoryLabel,
  fmtCount,
  fmtMs,
  fmtPct,
  fmtRatio,
  fmtSeconds,
  formatHarnesses,
  formatUtcRange,
  harnessLabel,
  maybe,
  num,
  orDash,
  plural,
  sentenceCase,
  shortTime,
  toolNameLabel,
} from "../format";

const DAY_MS = 86_400_000;

const DAILY_RATE_SERIES = [
  {
    key: "failure_rate",
    label: "Explicit tool failure",
    color: CHART_SERIES[0],
  },
  {
    key: "env_failure_rate",
    label: "Environment failure",
    color: CHART_SERIES[2],
  },
];

function taskScopeLabel(filters: Filters): string {
  if (filters.project_bucket) return `root tasks in ${filters.project_bucket}`;
  const base =
    filters.bucket_class && filters.bucket_class !== "all"
      ? bucketClassLabel(filters.bucket_class)
      : "all categories";
  const suffix = filters.include_unattributed ? " + unattributed" : "";
  return `root tasks (${base}${suffix})`;
}

function fmtTinyPct(rate: number | null, positiveCount: number): string {
  if (rate === null) return "—";
  if (positiveCount > 0 && rate < 0.05) return "<0.1%";
  return fmtPct(rate);
}

function barRateValue(
  rate: number | null,
  positiveCount: number,
): number | null {
  if (rate === null) return null;
  if (rate === 0 && positiveCount > 0) return 0.01;
  return rate;
}

function hasRateIdleGaps(rows: Row[]): boolean {
  if (rows.length < 2) return false;
  const dayNums = rows
    .map((row) => Date.parse(`${String(row["day"] ?? "")}T00:00:00Z`))
    .filter((ms) => Number.isFinite(ms))
    .toSorted((a, b) => a - b);
  for (let i = 1; i < dayNums.length; i += 1) {
    if (dayNums[i]! - dayNums[i - 1]! > DAY_MS) return true;
  }
  return DAILY_RATE_SERIES.some((entry) => {
    const pts = rows.map((row, idx) => [idx, maybe(row[entry.key])] as const);
    return idleBridges(pts).length > 0;
  });
}

function formatTrendDetail(
  trend: Row | undefined,
  recent: number | null,
  prior: number | null,
): string {
  if (recent === null || prior === null) return "Insufficient history";
  const diff = recent - prior;
  const sign = diff > 0 ? "+" : "";
  const recentDen = num(trend?.["recent_den"]);
  const recentTasks = num(trend?.["recent_tasks"]);
  const baseText =
    recentDen > 0
      ? ` · ${plural(recentDen, "call")}`
      : recentTasks > 0
        ? ` · ${plural(recentTasks, "task")}`
        : "";
  return `${sign}${diff.toFixed(1)} pp${baseText}`;
}

function buildErrorCategoryRows(rows: Row[]): TrackedBarRow[] {
  return rows.map((row) => {
    const rawCat = String(row["error_category"] ?? "");
    const label = errorCategoryLabel(rawCat);
    const failures = num(row["failures"]);
    const affectedTasks = num(row["tasks"]);
    const share = maybe(row["share_rate"]);
    const positiveCount = Math.max(failures, affectedTasks);
    const shareText = fmtTinyPct(share, positiveCount);
    return {
      key: rawCat || label,
      ariaLabel: label,
      label,
      bars: [
        {
          value: barRateValue(share, positiveCount),
          max: 100,
          color: CHART_SERIES[0],
          label: shareText,
          title: `${plural(failures, "failed or blocked call")} (${shareText})`,
        },
      ],
      columns: [fmtCount(affectedTasks)],
      detail: [
        { label: "Failed or blocked calls", value: fmtCount(failures) },
        { label: "Share of pool", value: shareText },
        { label: "Affected tasks", value: plural(affectedTasks, "task") },
        { label: "Harnesses", value: formatHarnesses(row["harnesses"]) },
        { label: "Last seen (UTC)", value: shortTime(row["last_seen"]) },
      ],
    };
  });
}

function buildFailingToolRows(rows: Row[], maxFailed: number): TrackedBarRow[] {
  return rows.slice(0, 12).map((row) => {
    const rawTool = String(row["tool"] ?? "");
    const toolLabel = toolNameLabel(rawTool);
    const harness = harnessLabel(row["harness"]);
    const failed = num(row["failed"]);
    const explicit = num(row["explicit"]);
    const rate = maybe(row["failure_rate"]);
    const rateText = fmtTinyPct(rate, failed);
    return {
      key: `${String(row["harness"] ?? "")}-${rawTool}`,
      ariaLabel: `${toolLabel} (${harness})`,
      label: (
        <span title={rawTool}>
          {toolLabel} ({harness})
        </span>
      ),
      bars: [
        {
          value: failed,
          max: maxFailed,
          color: CHART_SERIES[0],
          label: fmtCount(failed),
          title: `${fmtCount(failed)} failed of ${plural(explicit, "explicit call")} (${rateText})`,
        },
      ],
      columns: [rateText, fmtMs(maybe(row["p95_duration_ms"]))],
      detail: [
        { label: "Tool", value: toolLabel },
        { label: "Harness", value: harness },
        {
          label: "Failed / explicit calls",
          value: `${fmtCount(failed)} / ${fmtCount(explicit)}`,
        },
        { label: "Total calls", value: fmtCount(num(row["calls"])) },
        {
          label: "Failed tasks",
          value: plural(num(row["failed_tasks"]), "task"),
        },
        {
          label: "P95 call duration",
          value: fmtMs(maybe(row["p95_duration_ms"])),
        },
      ],
    };
  });
}

function buildMcpDetailRows(args: {
  row: Row;
  serverLabel: string;
  toolLabel: string;
  distinctTools: number | null;
  harness: string;
}): { label: string; value: string }[] {
  const { row, serverLabel, toolLabel, distinctTools, harness } = args;
  const failed = num(row["failed"]);
  const explicit = num(row["explicit"]);
  const breakdown = String(row["tool_breakdown"] ?? "").trim();
  return [
    { label: "MCP server", value: serverLabel },
    ...(distinctTools !== null
      ? [{ label: "Distinct tools", value: fmtCount(distinctTools) }]
      : []),
    ...(toolLabel
      ? [
          {
            label: distinctTools !== null ? "Top failing tool" : "Tool",
            value: toolLabel,
          },
        ]
      : []),
    ...(breakdown ? [{ label: "Per-tool detail", value: breakdown }] : []),
    { label: "Harness", value: harness },
    {
      label: "Failed / explicit calls",
      value: `${fmtCount(failed)} / ${fmtCount(explicit)}`,
    },
    { label: "Total calls", value: fmtCount(num(row["calls"])) },
    {
      label: "Failed tasks",
      value: plural(num(row["failed_tasks"]), "task"),
    },
  ];
}

const mcpTitleAttr = (serverName: string, rawTool: string): string =>
  rawTool && rawTool !== serverName
    ? `${serverName} (${rawTool})`
    : serverName || rawTool;

function buildMcpServerRows(rows: Row[], maxFailed: number): TrackedBarRow[] {
  return rows.slice(0, 12).map((row) => {
    const serverName = String(row["mcp_server_name"] ?? "");
    const rawTool = String(row["top_tool"] ?? row["tool"] ?? "");
    const distinctTools = maybe(row["distinct_tools"] ?? row["tools"]);
    const serverLabel = toolNameLabel(serverName || rawTool);
    const toolLabel = rawTool ? toolNameLabel(rawTool) : "";
    const harness = harnessLabel(row["harness"]);
    const failed = num(row["failed"]);
    const explicit = num(row["explicit"]);
    const rateText = fmtTinyPct(maybe(row["failure_rate"]), failed);
    return {
      key: `${String(row["harness"] ?? "")}-${serverName}-${rawTool}`,
      ariaLabel: `${serverLabel} (${harness})`,
      label: (
        <span title={mcpTitleAttr(serverName, rawTool)}>
          {serverLabel} ({harness})
        </span>
      ),
      bars: [
        {
          value: failed,
          max: maxFailed,
          color: CHART_SERIES[0],
          label: fmtCount(failed),
          title: `${fmtCount(failed)} failed of ${plural(explicit, "explicit call")} (${rateText})`,
        },
      ],
      columns: [rateText, fmtMs(maybe(row["p95_duration_ms"]))],
      detail: buildMcpDetailRows({
        row,
        serverLabel,
        toolLabel,
        distinctTools,
        harness,
      }),
    };
  });
}

const SIGNATURE_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "tool",
    label: "Tool",
    render: (row) => (
      <span title={String(row["tool"] ?? "")}>
        {toolNameLabel(row["tool"])}
      </span>
    ),
  },
  {
    key: "error_category",
    label: "Category",
    render: (row) => errorCategoryLabel(row["error_category"]),
  },
  {
    key: "signature",
    label: "Signature",
    render: (row) => orDash(row["signature"]),
  },
  { key: "occurrences", label: "Count", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  { key: "sessions", label: "Sessions", numeric: true },
  {
    key: "example_session",
    label: "Example",
    render: (row) => (
      <SessionLink
        harness={row["harness"]}
        session={row["example_session"]}
        showCopy
      />
    ),
  },
];

const REPEATED_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "example_session",
    label: "Session",
    render: (row) => (
      <SessionLink
        harness={row["harness"]}
        session={row["example_session"]}
        showCopy
      />
    ),
  },
  {
    key: "tool",
    label: "Tool",
    render: (row) => (
      <span title={String(row["tool"] ?? "")}>
        {toolNameLabel(row["tool"])}
      </span>
    ),
  },
  {
    key: "command",
    label: "Command",
    render: (row) => orDash(row["command"]),
  },
  { key: "attempts", label: "Attempts", numeric: true },
  { key: "longest_run", label: "Longest run", numeric: true },
  { key: "failed", label: "Failed", numeric: true },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => shortTime(row["started"]),
  },
];

const MCP_CONNECTION_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "server_name",
    label: "MCP server",
    render: (row) => (
      <span title={String(row["server_name"] ?? "")}>
        {toolNameLabel(row["server_name"])}
      </span>
    ),
  },
  {
    key: "transport_type",
    label: "Transport",
    render: (row) => sentenceCase(String(row["transport_type"] ?? "")),
  },
  {
    key: "server_scope",
    label: "Scope",
    render: (row) => sentenceCase(String(row["server_scope"] ?? "")),
  },
  { key: "events", label: "Events", numeric: true },
  { key: "failed", label: "Failed", numeric: true },
  {
    key: "failure_rate",
    label: "Failure rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["failure_rate"])} n={num(row["events"])} />
    ),
  },
  {
    key: "p50_duration_ms",
    label: "P50",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p50_duration_ms"])),
  },
  {
    key: "p95_duration_ms",
    label: "P95",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p95_duration_ms"])),
  },
  {
    key: "last_error_code",
    label: "Last error",
    render: (row) => orDash(row["last_error_code"]),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const ENV_BY_HOST_COLUMNS: Column[] = [
  {
    key: "host_name",
    label: "Host",
    render: (row) => (
      <span className="bucket-key">{orDash(row["host_name"])}</span>
    ),
  },
  {
    key: "project_bucket",
    label: "Project bucket",
    render: (row) => (
      <span className="bucket-key">{orDash(row["project_bucket"])}</span>
    ),
  },
  {
    key: "bucket_class",
    label: "Class",
    render: (row) => bucketClassLabel(row["bucket_class"]),
  },
  { key: "tool_calls", label: "Calls", numeric: true },
  { key: "env_failures", label: "Env failures", numeric: true },
  {
    key: "env_failure_rate",
    label: "Env rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["env_failure_rate"])}
        n={num(row["tool_calls"])}
      />
    ),
  },
  { key: "permission_sandbox", label: "Permission / sandbox", numeric: true },
  { key: "env_missing", label: "Missing env", numeric: true },
  { key: "path_not_found", label: "Path not found", numeric: true },
  { key: "timeout_oom", label: "Timeout / OOM", numeric: true },
  { key: "build_compile", label: "Build / compile", numeric: true },
  {
    key: "host_sandbox_denied",
    label: "Sandbox denied",
    numeric: true,
    render: (row) =>
      `${fmtCount(num(row["host_sandbox_denied"]))} / ${fmtCount(num(row["host_sandbox_outcomes"]))}`,
  },
];

function TrendGateInfo({ trend }: { trend: Row | undefined }) {
  const { filters } = useView();
  const recent = maybe(trend?.["recent_rate"]);
  const prior = maybe(trend?.["prior_rate"]);
  const state = toTrendState(trend?.["trend_state"]);
  const labels = comparatorWindowLabels(trend, filters.window_mode);
  return (
    <>
      <div>
        <strong>{TREND_STATE_LABELS[state]}</strong> (
        {labels.comparison.toLowerCase()})
      </div>
      <div>
        {labels.recentLabel}: {fmtPct(recent)} · {labels.priorLabel}:{" "}
        {fmtPct(prior)} · Ratio: {fmtRatio(maybe(trend?.["rate_ratio"]))}
      </div>
      <div>
        Window base: {fmtCount(num(trend?.["recent_tasks"]))} recent /{" "}
        {fmtCount(num(trend?.["prior_tasks"]))} prior tasks across{" "}
        {fmtCount(num(trend?.["active_days"]))} active days.
      </div>
    </>
  );
}

function rankByFailures(rows: Row[]): { rows: Row[]; maxFailed: number } {
  const sorted = rows.toSorted((a, b) => num(b["failed"]) - num(a["failed"]));
  const filtered = sorted.some((row) => num(row["failed"]) > 0)
    ? sorted.filter((row) => num(row["failed"]) > 0)
    : sorted;
  const maxFailed = Math.max(1, ...filtered.map((row) => num(row["failed"])));
  return { rows: filtered, maxFailed };
}

function ToolsFolds({ data }: { data: Record<string, Row[]> }) {
  const signatures = data["signatures"] ?? [];
  const repeatedCalls = data["repeated_calls"] ?? [];
  const mcpConnections = data["mcp_connections"] ?? [];
  const envByHost = data["env_by_host"] ?? [];
  return (
    <div
      style={{ gridColumn: "1 / -1" }}
      data-zone="breakdown"
      data-q="Q11 Q12"
    >
      <FoldSection
        summary="Recurring signatures"
        source="signatures"
        count={signatures.length}
        defaultOpen={false}
        dataQ="Q11"
      >
        <DataTable
          columns={SIGNATURE_COLUMNS}
          rows={signatures}
          label="Recurring signatures"
          empty="No failure signatures in the selected range."
        />
      </FoldSection>
      <FoldSection
        summary="Repeated call loops (consecutive run ≥ 2)"
        source="repeated_calls"
        count={repeatedCalls.length}
        defaultOpen={false}
        dataQ="Q11"
      >
        <p className="scope">
          Identical tool calls executed consecutively (longest run ≥ 2) within
          the same task.
        </p>
        <DataTable
          columns={REPEATED_COLUMNS}
          rows={repeatedCalls}
          label="Repeated call loops"
          empty="No consecutive repeated tool call loops (longest run ≥ 2) in the selected range."
        />
      </FoldSection>
      <FoldSection
        summary="MCP connections"
        source="mcp_connections"
        count={mcpConnections.length}
        defaultOpen={false}
        dataQ="Q11"
      >
        <DataTable
          columns={MCP_CONNECTION_COLUMNS}
          rows={mcpConnections}
          label="MCP connections"
          empty="No MCP server connection events in the selected range."
        />
      </FoldSection>
      <FoldSection
        summary="Environment failures by host"
        source="env_by_host"
        count={envByHost.length}
        defaultOpen={false}
        dataQ="Q12"
      >
        <DataTable
          columns={ENV_BY_HOST_COLUMNS}
          rows={envByHost}
          label="Environment failures by host"
          empty="No environment, build, or sandbox failures in the selected range."
        />
      </FoldSection>
    </div>
  );
}

function ToolsBreakdown({ data }: { data: Record<string, Row[]> }) {
  const errorCategories = data["error_categories"] ?? [];
  const byTool = data["by_tool"] ?? [];
  const byMcpTool =
    data["by_mcp_tool"] ??
    byTool.filter((row) => String(row["mcp_server_name"] ?? "").trim() !== "");
  const totalCategoryFailures = errorCategories.reduce(
    (sum, row) => sum + num(row["failures"]),
    0,
  );
  const standardTools = rankByFailures(
    byTool.filter((row) => String(row["mcp_server_name"] ?? "").trim() === ""),
  );
  const mcpTools = rankByFailures(byMcpTool);

  return (
    <Section
      title="Error categories and tool reliability"
      zone="breakdown"
      dataQ="Q11 Q12"
      hideContributors
    >
      <div
        style={{ gridColumn: "1 / -1" }}
        data-zone="breakdown"
        data-q="Q11 Q12"
      >
        <dl className="head-context">
          <div className="head-context-row">
            <dt>Call pool</dt>
            <dd>
              All tool calls in range including subagent calls (
              {plural(totalCategoryFailures, "failed or policy-blocked call")}{" "}
              classified)
            </dd>
          </div>
        </dl>
      </div>

      <Panel
        title="Error categories"
        source="error_categories"
        subtitle="Deterministic categories across failed and policy-blocked tool calls"
        signals={["tools.error_category"]}
        span={12}
        zone="breakdown"
        dataQ="Q11"
        hideContributors
        infoExtra={
          <>
            <div>
              <strong>Other error</strong>: tool failures that did not match a
              build/compile, test/lint, permission/sandbox, missing-env,
              path-not-found, timeout/OOM, or MCP rule (for example, edit-match
              rejections, malformed arguments, or generic non-zero shell exits).
              Open <strong>Recurring signatures</strong> below to inspect exact
              messages.
            </div>
            <div>
              <strong>Permission or sandbox</strong>: OS, filesystem, or sandbox
              access denials. <strong>Path not found</strong>: missing files or
              directories. A single task can appear in multiple categories;
              nonzero shares under 0.05% display as <code>&lt;0.1%</code>.
            </div>
          </>
        }
      >
        <KeyStrip
          items={[
            {
              swatch: CHART_SERIES[0],
              label: "Bar fill: category share of classified failures",
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: 0..100% scale",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="Category"
          barHeaders={["Share (0..100%)"]}
          columnHeaders={["Affected tasks"]}
          rows={buildErrorCategoryRows(errorCategories)}
          empty="No classified tool errors in the selected range."
        />
      </Panel>

      <Panel
        title="Top failing tools"
        source="by_tool"
        subtitle="Ranked by failed calls; rate uses explicit outcomes, P95 covers timed calls"
        signals={["tools.failure_rate", "tools.calls"]}
        span={12}
        zone="breakdown"
        dataQ="Q11"
        hideContributors
      >
        <KeyStrip
          items={[
            {
              swatch: CHART_SERIES[0],
              label: `Failed calls (0..${plural(standardTools.maxFailed, "failed call")})`,
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: scale maximum",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="Tool (Harness)"
          barHeaders={[
            `Failed calls (0..${fmtCount(standardTools.maxFailed)})`,
          ]}
          columnHeaders={["Failure rate", "P95 call duration"]}
          rows={buildFailingToolRows(
            standardTools.rows,
            standardTools.maxFailed,
          )}
          empty="No tool calls in the selected range."
        />
      </Panel>

      <Panel
        title="Top failing MCP servers"
        source={["by_mcp_tool", "by_tool"]}
        subtitle="MCP servers ranked by failed calls; rate uses explicit outcomes, expand ▸ for tool detail"
        signals={["tools.failure_rate", "tools.calls"]}
        span={12}
        zone="breakdown"
        dataQ="Q11"
        hideContributors
      >
        <KeyStrip
          items={[
            {
              swatch: CHART_SERIES[0],
              label: `Failed calls (0..${plural(mcpTools.maxFailed, "failed call")})`,
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: scale maximum",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="MCP server (Harness)"
          barHeaders={[`Failed calls (0..${fmtCount(mcpTools.maxFailed)})`]}
          columnHeaders={["Failure rate", "P95 call duration"]}
          rows={buildMcpServerRows(mcpTools.rows, mcpTools.maxFailed)}
          empty="No MCP server tool calls in the selected range."
        />
      </Panel>

      <ToolsFolds data={data} />
    </Section>
  );
}

export default function Tools({ data }: { data: Record<string, Row[]> }) {
  const { minRateN, filters } = useView();
  const kpi = allRow(data["kpi"]);
  const trend = data["trend"]?.[0];
  const tasks = num(kpi["tasks"]);
  const toolCalls = num(kpi["tool_calls"]);
  const explicitOutcomeCalls =
    maybe(kpi["explicit_outcome_calls"]) ?? toolCalls;
  const dailyRates = (data["daily"] ?? []).map((row) => ({
    ...row,
    failure_rate_n:
      maybe(row["explicit_outcome_calls"]) ?? num(row["tool_calls"]),
    env_failure_rate_n: num(row["tool_calls"]),
  }));
  const trendRecent = maybe(trend?.["recent_rate"]);
  const trendPrior = maybe(trend?.["prior_rate"]);
  const trendState = toTrendState(trend?.["trend_state"]);
  const rateKeyItems = [
    {
      swatch: CHART_SERIES[0],
      label: "Explicit tool failure (root tool calls, lower is better)",
    },
    {
      swatch: CHART_SERIES[2],
      label: "Environment failure (root tool calls, lower is better)",
    },
    {
      swatch: CHART_SERIES[0],
      hollow: true,
      label: `Hollow point: low daily volume (< ${minRateN} calls)`,
    },
    ...(hasRateIdleGaps(dailyRates)
      ? [
          {
            swatch: "var(--color-axis)",
            dashed: true,
            label: "Dashed bridge: spans idle days with no runs",
          },
        ]
      : []),
  ];

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} dataQ="Q10" />
      <HeadContext
        dataQ="Q10"
        rows={[
          { label: "Range", value: formatUtcRange(filters) },
          {
            label: "Root calls",
            value: plural(toolCalls, "root tool call"),
          },
          {
            label: "Tasks",
            value: `${fmtCount(tasks)} ${taskScopeLabel(filters)}`,
          },
        ]}
      />

      <Section zone="series" dataQ="Q10">
        <Panel
          title="Daily failure rates"
          source="daily"
          subtitle="Lower is better · share of root tool calls per calendar day (UTC days)"
          signals={["tools.failure_rate", "tools.env_failures"]}
          span={12}
          zone="series"
          dataQ="Q10"
        >
          <KeyStrip items={rateKeyItems} />
          <DailyChart
            rows={dailyRates}
            series={DAILY_RATE_SERIES}
            seriesKind="rate"
            height={220}
            max={100}
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 1)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_RATE_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>
      </Section>

      <Section
        title="Tool reliability summary"
        zone="deltas"
        dataQ="Q10"
        strip
        columns={5}
      >
        <Kpi
          title="Trend gate: Tool failure"
          source="trend"
          span={1}
          dataQ="Q10"
          value={fmtPct(trendRecent)}
          detail={formatTrendDetail(trend, trendRecent, trendPrior)}
          trendState={trendState}
          signals={["tools.failure_rate"]}
          infoExtra={<TrendGateInfo trend={trend} />}
        />
        <Kpi
          title="Selected-window failure rate"
          source="kpi"
          span={1}
          dataQ="Q10"
          value={fmtPct(maybe(kpi["failure_rate"]))}
          detail={plural(num(kpi["failed_tool_calls"]), "failed root call")}
          n={explicitOutcomeCalls}
          signals={["tools.failure_rate"]}
        />
        <Kpi
          title="Error bursts"
          source="kpi"
          span={1}
          dataQ="Q10"
          value={fmtPct(maybe(kpi["error_burst_rate"]))}
          detail={`${fmtCount(num(kpi["error_burst_tasks"]))} / ${plural(tasks, "task")}`}
          n={tasks}
          signals={["tools.error_bursts"]}
          infoExtra={
            <>
              Edit ping-pong tasks: {fmtCount(num(kpi["edit_ping_pong_tasks"]))}{" "}
              ({fmtPct(maybe(kpi["edit_ping_pong_rate"]))} of root tasks).
            </>
          }
        />
        <Kpi
          title="Environment failures"
          source="kpi"
          span={1}
          dataQ="Q10"
          value={fmtPct(maybe(kpi["env_failure_rate"]))}
          detail={plural(num(kpi["env_failure_calls"]), "failed call")}
          n={toolCalls}
          signals={["tools.env_failures"]}
          infoExtra={
            <>
              <div>
                Affected tasks: {fmtCount(num(kpi["env_failure_tasks"]))}
              </div>
              <div>
                Build &amp; compile errors:{" "}
                {fmtCount(num(kpi["build_compile_errors"]))} · Env-friction
                follow-ups: {fmtCount(num(kpi["env_friction_next_tasks"]))}
              </div>
            </>
          }
        />
        <Kpi
          title="Recovery time"
          source="kpi"
          span={1}
          dataQ="Q10"
          value={fmtSeconds(maybe(kpi["failure_recovery_seconds"]))}
          detail="Total in range · tokens in info"
          signals={["tools.failure_rate"]}
          infoExtra={
            <>
              Recovery tokens: {fmtCount(maybe(kpi["failure_recovery_tokens"]))}{" "}
              tokens spent recovering after failed tool calls.
            </>
          }
        />
      </Section>

      <ToolsBreakdown data={data} />
    </>
  );
}
