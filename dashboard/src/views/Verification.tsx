import { DailyChart, DataTable, TableView, type Column } from "../charts";
import { type Row } from "../contracts";
import {
  HarnessName,
  Kpi,
  Panel,
  RateValue,
  rateSeriesColumns,
  Section,
  SessionLink,
  useView,
  VerdictBanner,
  verdictFromData,
  ViewLink,
} from "../components";
import {
  allRow,
  bucketClassLabel,
  fmtCount,
  fmtMs,
  fmtPct,
  humanLabel,
  maybe,
  num,
  orDash,
  SERIES,
  shortTime,
  VERIFICATION_LABEL,
  verifyDepthLabel,
} from "../format";

const DAILY_RATE_SERIES = [
  { key: "verify_rate", label: "Verified after edit", color: SERIES[0]! },
  { key: "vcs_diff_rate", label: "Post-edit diff", color: SERIES[1]! },
  { key: "abandoned_red_rate", label: "Abandoned red", color: SERIES[2]! },
];

const DAILY_VOLUME_SERIES = [
  { key: "verify_calls", label: "Verify calls", color: SERIES[0]! },
  { key: "gate_bypasses", label: "Gate bypasses", color: SERIES[2]! },
  { key: "policy_blocked_calls", label: "Policy denials", color: SERIES[1]! },
];

const DAILY_VOLUME_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  { key: "verify_calls", label: "Verify calls", numeric: true },
  { key: "gate_bypasses", label: "Gate bypasses", numeric: true },
  { key: "policy_blocked_calls", label: "Policy denials", numeric: true },
  { key: "edited_source_tasks", label: "Source tasks", numeric: true },
];

const DEPTH_COLUMNS: Column[] = [
  {
    key: "verify_depth",
    label: "Verification depth",
    render: (row) => verifyDepthLabel(row["verify_depth"]),
  },
  { key: "edited_source_tasks", label: "Source tasks", numeric: true },
  {
    key: "share_rate",
    label: "Share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_rate"])),
  },
  {
    key: "corrected_rate",
    label: "Correction rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["corrected_rate"])}
        n={num(row["corrected_den"])}
      />
    ),
  },
  { key: "abandoned_red_verify", label: "Abandoned red", numeric: true },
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

const VCS_DIFF_COLUMNS: Column[] = [
  {
    key: "post_edit_vcs_diff",
    label: "Post-edit diff",
    render: (row) =>
      num(row["post_edit_vcs_diff"]) === 1 ? "Diff checked" : "No diff check",
  },
  { key: "tasks", label: "Tasks", numeric: true },
  {
    key: "share_rate",
    label: "Share",
    numeric: true,
    render: (row) => fmtPct(maybe(row["share_rate"])),
  },
  {
    key: "corrected_rate",
    label: "Correction rate",
    numeric: true,
    render: (row) => (
      <RateValue
        pct={maybe(row["corrected_rate"])}
        n={num(row["corrected_den"])}
      />
    ),
  },
  { key: "abandoned_red_verify", label: "Abandoned red", numeric: true },
];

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
  { key: "tool", label: "Tool", render: (row) => orDash(row["tool"]) },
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
      <SessionLink harness={row["harness"]} session={row["session_id"]} />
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
      <SessionLink harness={row["harness"]} session={row["session_id"]} />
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

export default function Verification({
  data,
}: {
  data: Record<string, Row[]>;
}) {
  const { minRateN } = useView();
  const kpi = allRow(data["kpi"]);
  const tasks = num(kpi["tasks"]);
  const edited = num(kpi["edited_source_tasks"]);
  const daily = data["daily"] ?? [];
  const dailyRates = daily.map((row) => ({
    ...row,
    verify_rate_n: num(row["edited_source_tasks"]),
    vcs_diff_rate_n: num(row["edited_source_tasks"]),
    abandoned_red_rate_n: num(row["tasks"]),
  }));

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} />
      <Section title="At a glance" zone="primary" strip columns={5}>
        <Kpi
          title="Verified after edit"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["verified_rate"]))}
          detail={`${fmtCount(num(kpi["verified_tasks"]))} of ${fmtCount(edited)} source-editing tasks`}
          n={edited}
          signals={["verification.depth"]}
        />
        <Kpi
          title="Abandoned red checks"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["abandoned_red_rate"]))}
          detail={`${fmtCount(num(kpi["abandoned_red_verify"]))} of ${fmtCount(tasks)} tasks ended red`}
          n={tasks}
          signals={["verification.abandoned_red"]}
        />
        <Kpi
          title="Post-edit diff check"
          source="kpi"
          span={1}
          value={fmtPct(maybe(kpi["vcs_diff_rate"]))}
          detail={`${fmtCount(num(kpi["post_edit_vcs_diff"]))} of ${fmtCount(edited)} source-editing tasks`}
          n={edited}
          signals={["verification.post_edit_diff"]}
        />
        <Kpi
          title="Gate bypasses"
          source="kpi"
          span={1}
          value={fmtCount(num(kpi["gate_bypasses"]))}
          detail={`${fmtCount(num(kpi["gate_bypass_tasks"]))} tasks · ${fmtCount(num(kpi["zero_edit_verify_flakes"]))} zero-edit flakes`}
          signals={["guard.gate_bypass"]}
        />
        <Kpi
          title="Policy denials"
          source="kpi"
          span={1}
          value={fmtCount(num(kpi["policy_blocked_calls"]))}
          detail={`${fmtCount(num(kpi["verify_calls"]))} verification calls in range`}
          signals={["guard.policy_blocked"]}
        />
      </Section>
      <Section title="Daily verification and guardrail trend" zone="primary">
        <Panel
          title="Daily verification and abandoned-red rates"
          source="daily"
          subtitle="Verified, post-edit diff, and abandoned-red rates per day over the selected range (UTC days); dashed bridges connect active days across idle gaps"
          signals={[
            "verification.depth",
            "verification.post_edit_diff",
            "verification.abandoned_red",
          ]}
          span={6}
        >
          <DailyChart
            rows={dailyRates}
            series={DAILY_RATE_SERIES}
            seriesKind="rate"
            height={220}
            max={100}
            fixed
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 0)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_RATE_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>
        <Panel
          title="Daily verification and guardrail volume"
          source="daily"
          subtitle="Verification calls, gate bypasses, and policy-blocked calls per calendar day (UTC days)"
          signals={[
            "guard.verification",
            "guard.gate_bypass",
            "guard.policy_blocked",
          ]}
          span={6}
        >
          <DailyChart
            rows={daily}
            series={DAILY_VOLUME_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtCount}
          />
          <TableView columns={DAILY_VOLUME_COLUMNS} rows={daily} />
        </Panel>
      </Section>
      <Section title="Verification depth, kinds, and diff checks" zone="detail">
        <Panel
          title="Verification depth"
          source="verify_depth"
          subtitle="Highest verification tier on source-editing tasks; share uses source-editing tasks and correction rate uses labelled follow-up prompts"
          signals={["verification.depth"]}
          span={6}
        >
          <DataTable
            columns={DEPTH_COLUMNS}
            rows={data["verify_depth"] ?? []}
            empty="No source-editing tasks in the selected range."
          />
        </Panel>
        <Panel
          title="Post-edit diff adoption"
          source="vcs_diff"
          subtitle="Source-editing tasks split by post-edit version-control diff check; correction rate compares labelled follow-up prompts"
          signals={["verification.post_edit_diff"]}
          span={6}
        >
          <DataTable
            columns={VCS_DIFF_COLUMNS}
            rows={data["vcs_diff"] ?? []}
            empty="No source-editing diff data in the selected range."
          />
        </Panel>
        <Panel
          title="Verification runs by kind"
          source="verification_kinds"
          subtitle="Chained shell commands count toward each verification kind they run; caught counts failed kinds that later passed in the same task"
          signals={["guard.verification"]}
          span={12}
        >
          <DataTable
            columns={KIND_COLUMNS}
            rows={data["verification_kinds"] ?? []}
            empty="No verification commands recorded in the selected range."
          />
        </Panel>
      </Section>
      <Section title="Guardrails, hooks, and abandoned checks" zone="detail">
        <Panel
          title="Hook executions"
          source="hook_executions"
          subtitle="Lifecycle hook calls with P50/P95 duration, blocking counts, non-blocking errors, cancellations, and injected context size"
          signals={["verification.hooks"]}
          span={12}
        >
          <DataTable
            columns={HOOK_COLUMNS}
            rows={data["hook_executions"] ?? []}
            empty="No lifecycle hook executions in the selected range."
          />
        </Panel>
        <Panel
          title="Policy denials"
          source="policy_denials"
          subtitle="Policy-blocked tool calls grouped by harness, tool, and project bucket"
          signals={["guard.policy_blocked"]}
          span={6}
        >
          <DataTable
            columns={POLICY_DENIAL_COLUMNS}
            rows={data["policy_denials"] ?? []}
            empty="No policy-blocked tool calls in the selected range."
          />
        </Panel>
        <Panel
          title="Approval decisions"
          source="decisions"
          subtitle="Tool approval and rejection counts grouped by decision and source"
          signals={["guard.decisions", "guard.rejections"]}
          span={6}
        >
          <DataTable
            columns={DECISION_COLUMNS}
            rows={data["decisions"] ?? []}
            empty="No tool approval decisions in the selected range."
          />
        </Panel>
        <Panel
          title="Gate bypass commands"
          source="bypass_calls"
          subtitle="Commands matching --no-verify, HUSKY=0, SKIP=, or --no-gpg-sign; raw command arguments are never stored"
          signals={["guard.gate_bypass"]}
          span={6}
        >
          <DataTable
            columns={BYPASS_COLUMNS}
            rows={data["bypass_calls"] ?? []}
            empty="No quality-gate bypass commands in the selected range."
          />
        </Panel>
        <Panel
          title="Abandoned red verification tasks"
          source="abandoned_tasks"
          subtitle="Latest source-editing tasks that stopped on a failing verification check; open a session to inspect tool calls"
          signals={["verification.abandoned_red"]}
          span={6}
        >
          <DataTable
            columns={ABANDONED_COLUMNS}
            rows={data["abandoned_tasks"] ?? []}
            empty="No abandoned red verification tasks in the selected range."
          />
          <ViewLink view="tools">Open Tools</ViewLink>
        </Panel>
      </Section>
    </>
  );
}
