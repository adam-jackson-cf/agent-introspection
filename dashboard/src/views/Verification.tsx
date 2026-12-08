import {
  DailyChart,
  DataTable,
  idleBridges,
  TableView,
  TrackedBarList,
  type Column,
  type Series,
  type TrackedBarRow,
} from "../charts";
import {
  toTrendState,
  TREND_STATE_LABELS,
  VERIFY_DEPTHS,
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
  notApplicable,
  NotApplicableNotice,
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
  fmtCount,
  fmtMs,
  fmtPct,
  fmtRatio,
  formatUtcRange,
  humanLabel,
  maybe,
  num,
  orDash,
  plural,
  shortTime,
  toolNameLabel,
  VERIFICATION_LABEL,
  verifyDepthLabel,
} from "../format";

const DAY_MS = 86_400_000;

const DAILY_VERIFY_SERIES: Series[] = [
  { key: "verify_rate", label: "Verified after edit", color: CHART_SERIES[1] },
  { key: "vcs_diff_rate", label: "Post-edit diff", color: CHART_SERIES[0] },
];

const DAILY_ABANDONED_SERIES: Series[] = [
  {
    key: "abandoned_red_rate",
    label: "Abandoned red",
    color: CHART_SERIES[2],
  },
];

const fmtSmallRateAxis = (value: number | null): string =>
  fmtPct(value, value !== null && value > 0 && value < 10 ? 1 : 0);

function hasRateIdleGaps(rows: Row[], series: readonly Series[]): boolean {
  if (rows.length < 2) return false;
  const dayNums = rows
    .map((row) => Date.parse(`${String(row["day"] ?? "")}T00:00:00Z`))
    .filter((ms) => Number.isFinite(ms))
    .toSorted((a, b) => a - b);
  for (let i = 1; i < dayNums.length; i += 1) {
    if (dayNums[i]! - dayNums[i - 1]! > DAY_MS) return true;
  }
  return series.some((entry) => {
    const pts = rows.map((row, idx) => [idx, maybe(row[entry.key])] as const);
    return idleBridges(pts).length > 0;
  });
}

function buildRateKeyItems(
  swatch: string,
  label: string,
  minRateN: number,
  hasIdleGaps: boolean,
) {
  return [
    { swatch, label },
    {
      swatch,
      hollow: true,
      label: `Hollow point: low daily volume (< ${minRateN} tasks)`,
    },
    ...(hasIdleGaps
      ? [
          {
            swatch: "var(--color-axis)",
            dashed: true,
            label: "Dashed bridge: spans days with no observation",
          },
        ]
      : []),
  ];
}

function buildVerifyKeyItems(minRateN: number, hasIdleGaps: boolean) {
  return [
    {
      swatch: CHART_SERIES[1],
      label: "Verified after edit (edited tasks, higher is better)",
    },
    {
      swatch: CHART_SERIES[0],
      label: "Post-edit diff (edited tasks, higher is better)",
    },
    {
      swatch: CHART_SERIES[1],
      hollow: true,
      label: `Hollow point: low daily volume (< ${minRateN} tasks)`,
    },
    ...(hasIdleGaps
      ? [
          {
            swatch: "var(--color-axis)",
            dashed: true,
            label: "Dashed bridge: spans days with no observation",
          },
        ]
      : []),
  ];
}

function taskScopeLabel(filters: Filters): string {
  if (filters.project_bucket) return `root tasks in ${filters.project_bucket}`;
  const base =
    filters.bucket_class && filters.bucket_class !== "all"
      ? bucketClassLabel(filters.bucket_class)
      : "all categories";
  const suffix = filters.include_unattributed ? " + unattributed" : "";
  return `root tasks (${base}${suffix})`;
}

function formatDeltaPp(
  recent: number | null,
  prior: number | null,
  base?: number,
): string {
  if (recent === null || prior === null) return "Insufficient history";
  const diff = recent - prior;
  const sign = diff > 0 ? "+" : "";
  const baseText =
    base !== undefined && base > 0 ? ` · ${plural(base, "task")}` : "";
  return `${sign}${diff.toFixed(1)} pp${baseText}`;
}

function formatObservedCorrected(row: Row | undefined): string {
  if (!row) return "";
  const den = num(row["corrected_den"]);
  if (den <= 0) return "";
  return `${fmtPct(maybe(row["corrected_rate"]))} (${fmtCount(num(row["corrected_n"]))} / ${fmtCount(den)})`;
}

function buildDepthRows(rows: Row[]): TrackedBarRow[] {
  const byDepth = new Map(
    rows.map((row) => [String(row["verify_depth"]), row]),
  );
  const totalEdited = rows.reduce(
    (sum, row) => sum + num(row["edited_source_tasks"]),
    0,
  );
  const ordered = [...VERIFY_DEPTHS]
    .map((depth) => {
      const row = byDepth.get(depth);
      const editedCount = row ? num(row["edited_source_tasks"]) : 0;
      const share =
        row && maybe(row["share_rate"]) !== null
          ? maybe(row["share_rate"])
          : totalEdited > 0
            ? (editedCount / totalEdited) * 100
            : 0;
      return { depth, row, editedCount, share };
    })
    .toSorted((a, b) => b.editedCount - a.editedCount);

  return ordered.map(({ depth, row, editedCount, share }) => {
    const label = verifyDepthLabel(depth);
    return {
      key: depth,
      ariaLabel: label,
      label,
      bars: [
        {
          value: share,
          max: 100,
          color: CHART_SERIES[0],
          label: fmtPct(share),
          title: `${fmtCount(editedCount)} of ${plural(totalEdited, "edited task")} (${fmtPct(share)})`,
        },
      ],
      columns: [formatObservedCorrected(row)],
      detail: [
        { label: "Edited source tasks", value: fmtCount(editedCount) },
        { label: "Share of edited tasks", value: fmtPct(share) },
        {
          label: "Corrected / labelled",
          value: formatObservedCorrected(row) || "No labelled follow-ups",
        },
        {
          label: "Abandoned red",
          value: fmtCount(row ? num(row["abandoned_red_verify"]) : 0),
        },
      ],
    };
  });
}

function buildDiffRows(rows: Row[]): TrackedBarRow[] {
  const byFlag = new Map(
    rows.map((row) => [num(row["post_edit_vcs_diff"]) === 1 ? 1 : 0, row]),
  );
  const total = rows.reduce((sum, row) => sum + num(row["tasks"]), 0);
  const cohorts = [
    { flag: 0, label: "No diff check" },
    { flag: 1, label: "Diff checked" },
  ]
    .map((cohort) => {
      const row = byFlag.get(cohort.flag);
      const count = row ? num(row["tasks"]) : 0;
      const share =
        row && maybe(row["share_rate"]) !== null
          ? maybe(row["share_rate"])
          : total > 0
            ? (count / total) * 100
            : 0;
      return { ...cohort, row, count, share };
    })
    .toSorted((a, b) => b.count - a.count);

  return cohorts.map(({ flag, label, row, count, share }) => ({
    key: `vcs-diff-${flag}`,
    ariaLabel: label,
    label,
    bars: [
      {
        value: share,
        max: 100,
        color: CHART_SERIES[0],
        label: fmtPct(share),
        title: `${fmtCount(count)} of ${plural(total, "edited task")} (${fmtPct(share)})`,
      },
    ],
    columns: [formatObservedCorrected(row)],
    detail: [
      { label: "Edited source tasks", value: fmtCount(count) },
      { label: "Share of edited tasks", value: fmtPct(share) },
      {
        label: "Corrected / labelled",
        value: formatObservedCorrected(row) || "No labelled follow-ups",
      },
      {
        label: "Abandoned red",
        value: fmtCount(row ? num(row["abandoned_red_verify"]) : 0),
      },
    ],
  }));
}

const HOOK_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "hook_name",
    label: "Hook",
    render: (row) => (
      <span className="bucket-key">{orDash(row["hook_name"])}</span>
    ),
  },
  {
    key: "hook_event",
    label: "Event",
    render: (row) => humanLabel(row["hook_event"]),
  },
  { key: "calls", label: "Calls", numeric: true },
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
  { key: "blocks", label: "Blocks", numeric: true },
  { key: "errors", label: "Errors", numeric: true },
  { key: "cancels", label: "Cancels", numeric: true },
  {
    key: "context_chars",
    label: "Context chars",
    numeric: true,
    render: (row) => fmtCount(maybe(row["context_chars"])),
  },
];

const POLICY_DENIAL_COLUMNS: Column[] = [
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
  { key: "denied", label: "Denied", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const DECISION_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "decision",
    label: "Decision",
    render: (row) => humanLabel(row["decision"]),
  },
  {
    key: "source",
    label: "Source",
    render: (row) => humanLabel(row["source"]),
  },
  { key: "n", label: "Decisions", numeric: true },
];

const BYPASS_COLUMNS: Column[] = [
  { key: "at", label: "At (UTC)", render: (row) => orDash(row["at"]) },
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "session_id",
    label: "Session",
    render: (row) => (
      <SessionLink
        harness={row["harness"]}
        session={row["session_id"]}
        showCopy
      />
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
    key: "command",
    label: "Command",
    render: (row) => orDash(row["command"]),
  },
  {
    key: "outcome",
    label: "Outcome",
    render: (row) => humanLabel(row["outcome"]),
  },
];

const KIND_COLUMNS: Column[] = [
  {
    key: "kind",
    label: "Verification kind",
    render: (row) =>
      VERIFICATION_LABEL[String(row["kind"])] ?? humanLabel(row["kind"]),
  },
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "runs", label: "Runs", numeric: true },
  { key: "failed", label: "Failed", numeric: true },
  {
    key: "failed_rate",
    label: "Failed rate",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["failed_rate"])} n={num(row["explicit"])} />
    ),
  },
  {
    key: "p50_ms",
    label: "P50",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p50_ms"])),
  },
  {
    key: "p95_ms",
    label: "P95",
    numeric: true,
    render: (row) => fmtMs(maybe(row["p95_ms"])),
  },
  { key: "caught", label: "Caught", numeric: true },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const ABANDONED_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "session_id",
    label: "Session",
    render: (row) => (
      <SessionLink
        harness={row["harness"]}
        session={row["session_id"]}
        showCopy
      />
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
  {
    key: "verify_depth",
    label: "Depth",
    render: (row) => verifyDepthLabel(row["verify_depth"]),
  },
  { key: "edit_calls", label: "Edits", numeric: true },
  { key: "verify_calls", label: "Verify calls", numeric: true },
  { key: "failed_tool_calls", label: "Failed calls", numeric: true },
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => shortTime(row["started"]),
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

function VerificationFolds({ data }: { data: Record<string, Row[]> }) {
  const view = useView();
  const policyMissing = notApplicable(view, ["guard.policy_blocked"]);
  const hooks = data["hook_executions"] ?? [];
  const denials = data["policy_denials"] ?? [];
  const decisions = data["decisions"] ?? [];
  const bypasses = data["bypass_calls"] ?? [];
  const kinds = data["verification_kinds"] ?? [];
  const abandoned = data["abandoned_tasks"] ?? [];
  return (
    <div style={{ gridColumn: "1 / -1" }} data-zone="breakdown" data-q="Q5 Q6">
      <FoldSection
        summary="Lifecycle hooks"
        source="hook_executions"
        count={hooks.length}
        defaultOpen={false}
        dataQ="Q6"
      >
        <DataTable
          columns={HOOK_COLUMNS}
          rows={hooks}
          label="Lifecycle hooks"
          empty="No lifecycle hook executions in the selected range."
        />
      </FoldSection>
      <FoldSection
        summary="Policy refusals (all tool calls incl. subagent/unattributed)"
        source="policy_denials"
        count={denials.length}
        defaultOpen={false}
        dataQ="Q6"
      >
        {policyMissing ? (
          <NotApplicableNotice entries={policyMissing} />
        ) : (
          <DataTable
            columns={POLICY_DENIAL_COLUMNS}
            rows={denials}
            label="Policy refusals"
            empty="No policy-blocked tool calls in the selected range."
          />
        )}
      </FoldSection>
      <FoldSection
        summary="Approval decisions"
        source="decisions"
        count={decisions.length}
        defaultOpen={false}
        dataQ="Q6"
      >
        <DataTable
          columns={DECISION_COLUMNS}
          rows={decisions}
          label="Approval decisions"
          empty="No tool approval decisions in the selected range."
        />
      </FoldSection>
      <FoldSection
        summary="Gate bypasses (all tool calls incl. subagent)"
        source="bypass_calls"
        count={bypasses.length}
        defaultOpen={false}
        dataQ="Q6"
      >
        <DataTable
          columns={BYPASS_COLUMNS}
          rows={bypasses}
          label="Gate bypasses"
          empty="No quality-gate bypass commands in the selected range."
        />
      </FoldSection>
      <FoldSection
        summary="Verification kinds"
        source="verification_kinds"
        count={kinds.length}
        defaultOpen={false}
        dataQ="Q5"
      >
        <DataTable
          columns={KIND_COLUMNS}
          rows={kinds}
          label="Verification kinds"
          empty="No verification commands recorded in the selected range."
        />
      </FoldSection>
      <FoldSection
        summary="Abandoned red sessions"
        source="abandoned_tasks"
        count={abandoned.length}
        defaultOpen={false}
        dataQ="Q5"
      >
        <DataTable
          columns={ABANDONED_COLUMNS}
          rows={abandoned}
          label="Abandoned red sessions"
          empty="No abandoned red verification tasks in the selected range."
        />
      </FoldSection>
    </div>
  );
}

function VerificationBreakdown({
  data,
  kpi,
  edited,
}: {
  data: Record<string, Row[]>;
  kpi: Row;
  edited: number;
}) {
  const view = useView();
  const policyMissing = notApplicable(view, ["guard.policy_blocked"]);
  const depthRows = data["verify_depth"] ?? [];
  const diffRows = data["vcs_diff"] ?? [];
  const depthTotal =
    depthRows.reduce((sum, row) => sum + num(row["edited_source_tasks"]), 0) ||
    edited;
  const diffTotal =
    diffRows.reduce((sum, row) => sum + num(row["tasks"]), 0) || edited;
  return (
    <Section
      title="Verification depth and guardrails"
      zone="breakdown"
      dataQ="Q5 Q6"
      hideContributors
    >
      <Panel
        title="Verification depth tiers"
        source="verify_depth"
        subtitle="Single-window snapshot shares across source-editing tasks; Corrected / labelled uses labelled follow-up prompts as denominator"
        signals={["verification.depth"]}
        span={12}
        zone="breakdown"
        dataQ="Q5"
        hideContributors
        infoExtra={
          <>
            <div>
              Highest verification tier reached after the final source edit:
              Full gate green, Unit tests green, Type check green, Lint only,
              Remote CI, Stale verification (edits after last green check),
              Failed verification, and No verification.
            </div>
            <div>
              <strong>Corrected / labelled</strong> shows the share of tasks
              with a labelled follow-up prompt that triggered a correction;
              cells stay blank when a tier has zero labelled follow-ups.
            </div>
            <div>
              Both the KPI summary (<code>daily_anchor_rollups</code>) and{" "}
              <code>verify_depth</code> share the same root-task (
              <code>is_subagent = 0</code>) cohort; any small count difference
              comes only from refresh cadence or in-flight tasks crossing UTC
              day boundaries.
            </div>
          </>
        }
      >
        <KeyStrip
          items={[
            {
              swatch: CHART_SERIES[0],
              label: "Bar fill: single-window cohort share (no prior tick)",
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: 0..100% scale",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="Tier"
          barHeaders={[
            `Share of ${plural(depthTotal, "edited task")} (0..100%)`,
          ]}
          columnHeaders={["Corrected / labelled"]}
          rows={buildDepthRows(depthRows)}
          empty="No source-editing tasks in the selected range."
        />
      </Panel>

      <Panel
        title="Post-edit VCS diff adoption"
        source="vcs_diff"
        subtitle="Whether source-editing tasks ran a VCS diff check after editing; Corrected / labelled counts labelled follow-up tasks"
        signals={["verification.post_edit_diff"]}
        span={12}
        zone="breakdown"
        dataQ="Q5"
        hideContributors
        infoExtra={
          <>
            <div>
              Splits source-editing tasks by whether a version-control diff
              check ran after the final edit.{" "}
              <strong>Corrected / labelled</strong> uses labelled follow-up
              tasks as its denominator (blank when zero labelled follow-ups
              exist).
            </div>
            <div>
              Both the KPI summary (<code>daily_anchor_rollups</code>) and{" "}
              <code>vcs_diff</code> share the same root-task (
              <code>is_subagent = 0</code>) cohort; any small count difference
              comes only from refresh cadence or in-flight tasks crossing UTC
              day boundaries.
            </div>
          </>
        }
      >
        <KeyStrip
          items={[
            {
              swatch: CHART_SERIES[0],
              label: "Bar fill: single-window cohort share (no prior tick)",
            },
            {
              swatch: "var(--color-raised)",
              label: "Unfilled track: 0..100% scale",
            },
          ]}
        />
        <TrackedBarList
          labelHeader="Cohort"
          barHeaders={[
            `Share of ${plural(diffTotal, "edited task")} (0..100%)`,
          ]}
          columnHeaders={["Corrected / labelled"]}
          rows={buildDiffRows(diffRows)}
          empty="No source-editing diff data in the selected range."
        />
      </Panel>

      <Panel
        title="Guardrails and hooks summary"
        source="kpi"
        subtitle="Root task guardrail counts in selected range; detailed tables below cover all tool calls"
        signals={["guard.gate_bypass", "guard.policy_blocked"]}
        span={12}
        zone="breakdown"
        dataQ="Q6"
        hideContributors
      >
        <dl className="head-context">
          <div className="head-context-row">
            <dt>Gate bypasses</dt>
            <dd>
              {plural(num(kpi["gate_bypasses"]), "call")} across{" "}
              {plural(num(kpi["gate_bypass_tasks"]), "task")}
            </dd>
          </div>
          <div className="head-context-row">
            <dt>Zero-edit verification flakes</dt>
            <dd>{plural(num(kpi["zero_edit_verify_flakes"]), "task")}</dd>
          </div>
          <div className="head-context-row">
            <dt>Policy denials</dt>
            <dd>
              {policyMissing
                ? "Not applicable for enabled harnesses"
                : plural(num(kpi["policy_blocked_calls"]), "call")}
            </dd>
          </div>
          <div className="head-context-row">
            <dt>Verification calls</dt>
            <dd>{plural(num(kpi["verify_calls"]), "call")} in range</dd>
          </div>
        </dl>
      </Panel>

      <VerificationFolds data={data} />
    </Section>
  );
}

export default function Verification({
  data,
}: {
  data: Record<string, Row[]>;
}) {
  const { minRateN, filters } = useView();
  const kpi = allRow(data["kpi"]);
  const trend = data["trend"]?.[0];
  const tasks = num(kpi["tasks"]);
  const edited = num(kpi["edited_source_tasks"]);
  const dailyRates = (data["daily"] ?? []).map((row) => ({
    ...row,
    verify_rate_n: num(row["edited_source_tasks"]),
    vcs_diff_rate_n: num(row["edited_source_tasks"]),
    abandoned_red_rate_n: num(row["tasks"]),
  }));

  const trendRecent = maybe(trend?.["recent_rate"]);
  const trendPrior = maybe(trend?.["prior_rate"]);
  const trendState = toTrendState(trend?.["trend_state"]);

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} dataQ="Q4" />
      <HeadContext
        dataQ="Q4"
        rows={[
          { label: "Range", value: formatUtcRange(filters) },
          {
            label: "Tasks",
            value: `${fmtCount(tasks)} ${taskScopeLabel(filters)}`,
          },
        ]}
      />

      <Section zone="series" dataQ="Q4">
        <Panel
          title="Daily verification and post-edit diff rates"
          source="daily"
          subtitle="Higher is better · share of edited tasks verified or diff-checked after edit (UTC days)"
          signals={["verification.depth", "verification.post_edit_diff"]}
          span={6}
          zone="series"
          dataQ="Q4"
          infoExtra={
            <p>
              Both rates divide by edited source tasks (
              <code>edited_source_code = 1</code>) per UTC day. Hollow points
              mark days with fewer than {minRateN} edited tasks.
            </p>
          }
        >
          <KeyStrip
            items={buildVerifyKeyItems(
              minRateN,
              hasRateIdleGaps(dailyRates, DAILY_VERIFY_SERIES),
            )}
          />
          <DailyChart
            rows={dailyRates}
            series={DAILY_VERIFY_SERIES}
            seriesKind="rate"
            height={200}
            max={100}
            fixed
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 0)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_VERIFY_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>

        <Panel
          title="Daily abandoned red rate"
          source="daily"
          subtitle="Lower is better · share of root tasks ending on failed checks (UTC days)"
          signals={["verification.abandoned_red"]}
          span={6}
          zone="series"
          dataQ="Q4"
        >
          <KeyStrip
            items={buildRateKeyItems(
              CHART_SERIES[2],
              "Abandoned red (all root tasks, lower is better)",
              minRateN,
              hasRateIdleGaps(dailyRates, DAILY_ABANDONED_SERIES),
            )}
          />
          <DailyChart
            rows={dailyRates}
            series={DAILY_ABANDONED_SERIES}
            seriesKind="rate"
            height={200}
            max={100}
            markers={{ minN: minRateN }}
            format={fmtSmallRateAxis}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_ABANDONED_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>
      </Section>

      <Section
        title="Verification summary"
        zone="deltas"
        dataQ="Q4"
        strip
        columns={3}
      >
        <Kpi
          title="Trend gate: Abandoned red"
          source="trend"
          span={1}
          dataQ="Q4"
          value={fmtPct(trendRecent)}
          detail={formatDeltaPp(
            trendRecent,
            trendPrior,
            num(trend?.["recent_tasks"]),
          )}
          trendState={trendState}
          signals={["verification.abandoned_red"]}
          infoExtra={<TrendGateInfo trend={trend} />}
        />
        <Kpi
          title="Verified after edit (selected)"
          source="kpi"
          span={1}
          dataQ="Q4"
          value={fmtPct(maybe(kpi["verified_rate"]))}
          detail={`${fmtCount(num(kpi["verified_tasks"]))} / ${plural(edited, "edited task")}`}
          n={edited}
          signals={["verification.depth"]}
        />
        <Kpi
          title="Post-edit diff"
          source="kpi"
          span={1}
          dataQ="Q4"
          value={fmtPct(
            maybe(kpi["vcs_diff_rate"] ?? kpi["post_edit_diff_rate"]),
          )}
          detail={`${fmtCount(num(kpi["post_edit_vcs_diff"]))} / ${plural(edited, "edited task")}`}
          n={edited}
          signals={["verification.post_edit_diff"]}
          infoExtra={
            <p>
              Share of source-editing tasks (<code>edited_source_code = 1</code>
              ) that ran a version-control diff check after the final edit.
            </p>
          }
        />
      </Section>

      <VerificationBreakdown data={data} kpi={kpi} edited={edited} />
    </>
  );
}
