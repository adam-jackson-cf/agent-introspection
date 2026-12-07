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
  ViewLink,
} from "../components";
import {
  bucketClassLabel,
  fmtCount,
  fmtPct,
  maybe,
  num,
  orDash,
  SERIES,
  shortTime,
  verifyDepthLabel,
} from "../format";

const allRow = (rows: Row[] | undefined): Row =>
  (rows ?? []).find((row) => row["harness"] === "") ?? {};

const DAILY_SERIES = [
  { key: "verify_rate", label: "Verified after edit", color: SERIES[0]! },
  { key: "vcs_diff_rate", label: "Post-edit diff", color: SERIES[1]! },
  { key: "abandoned_red_rate", label: "Abandoned red", color: SERIES[2]! },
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

const POLICY_DENIAL_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "tool", label: "Tool" },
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
  const edited = num(kpi["edited_source_tasks"]);
  const dailyRows = (data["daily"] ?? []).map((row) => ({
    ...row,
    verify_rate_n: num(row["edited_source_tasks"]),
    vcs_diff_rate_n: num(row["edited_source_tasks"]),
    abandoned_red_rate_n: num(row["edited_source_tasks"]),
  }));

  return (
    <>
      <Section title="At a glance" zone="primary" strip>
        <Kpi
          title="Verified after edit"
          source="kpi"
          value={fmtPct(maybe(kpi["verified_rate"]))}
          detail={`${fmtCount(num(kpi["verified_tasks"]))} of ${fmtCount(edited)} source-editing tasks in selected range`}
          n={edited}
          signals={["guard.verification"]}
        />
        <Kpi
          title="Post-edit diff check"
          source="kpi"
          value={fmtPct(maybe(kpi["vcs_diff_rate"]))}
          detail={`${fmtCount(num(kpi["post_edit_vcs_diff"]))} of ${fmtCount(edited)} source-editing tasks in selected range`}
          n={edited}
          signals={["guard.verification"]}
        />
        <Kpi
          title="Abandoned red checks"
          source="kpi"
          value={fmtPct(maybe(kpi["abandoned_red_rate"]))}
          detail={`${fmtCount(num(kpi["abandoned_red_verify"]))} tasks ended red in selected range`}
          n={edited}
          signals={["guard.verification"]}
        />
        <Kpi
          title="Gate bypasses"
          source="kpi"
          value={fmtCount(num(kpi["gate_bypasses"]))}
          detail={`${fmtCount(num(kpi["zero_edit_verify_flakes"]))} zero-edit verification flakes in selected range`}
          signals={["guard.gate_bypass"]}
        />
      </Section>
      <Section title="Verification depth and daily trend" zone="primary">
        <Panel
          title="Verification depth"
          source="verify_depth"
          subtitle="Highest verification tier on source-editing tasks in selected range; share uses source-editing tasks and correction rate uses labelled follow-up prompts"
          signals={["guard.verification", "intent.corrected"]}
          span={6}
        >
          <DataTable
            columns={DEPTH_COLUMNS}
            rows={data["verify_depth"] ?? []}
            empty="No source-editing tasks in the selected range."
          />
        </Panel>
        <Panel
          title="Daily verification rates"
          source="daily"
          subtitle="Share of source-editing tasks verified, diff-checked, or abandoned red in selected range (UTC days); dashed bridges connect active days across idle gaps"
          signals={["guard.verification"]}
          span={6}
        >
          <DailyChart
            rows={dailyRows}
            series={DAILY_SERIES}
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
              ...rateSeriesColumns(DAILY_SERIES),
            ]}
            rows={dailyRows}
          />
        </Panel>
      </Section>
      <Section
        title="Diff inspection, policy denials, and abandoned checks"
        zone="detail"
      >
        <Panel
          title="Post-edit diff adoption"
          source="vcs_diff"
          subtitle="Source-editing tasks split by post-edit version-control diff in selected range; correction rate compares labelled follow-up prompts"
          signals={["guard.verification", "intent.corrected"]}
          span={6}
        >
          <DataTable
            columns={VCS_DIFF_COLUMNS}
            rows={data["vcs_diff"] ?? []}
            empty="No source-editing diff data in the selected range."
          />
        </Panel>
        <Panel
          title="Policy denials"
          source="policy_denials"
          subtitle="Policy-blocked tool calls in selected range, grouped by harness, tool, and project bucket"
          signals={["guard.policy_blocked"]}
          span={6}
        >
          <DataTable
            columns={POLICY_DENIAL_COLUMNS}
            rows={data["policy_denials"] ?? []}
            empty="No policy-blocked tool calls in the selected range."
          />
          <ViewLink view="guardrails">
            Open Verification and guardrails
          </ViewLink>
        </Panel>
        <Panel
          title="Abandoned red verification tasks"
          source="abandoned_tasks"
          subtitle="Latest source-editing tasks that stopped on a failing verification check in selected range; open a session to inspect tool calls"
          signals={["guard.verification"]}
          span={12}
        >
          <DataTable
            columns={ABANDONED_COLUMNS}
            rows={data["abandoned_tasks"] ?? []}
            empty="No abandoned red verification tasks in the selected range."
          />
          <ViewLink view="tools">Open Tool failures</ViewLink>
        </Panel>
      </Section>
    </>
  );
}
