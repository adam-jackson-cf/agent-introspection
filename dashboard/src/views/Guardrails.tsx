import { BarList, DailyChart, DataTable, TableView } from "../charts";
import { type Row } from "../contracts";
import {
  HarnessName,
  Kpi,
  Panel,
  RateValue,
  rateSeriesColumns,
  Section,
  SessionLink,
  ViewLink,
  useSelectedHarnesses,
  useVisible,
} from "../components";
import { OTHER_TOKEN } from "../tokens";
import {
  fmtCount,
  fmtPct,
  fmtSeconds,
  HARNESS_COLOR,
  HARNESS_LABEL,
  harnessLabel,
  isHarness,
  maybe,
  num,
  VERIFICATION_LABEL,
} from "../format";

const allRow = (rows: Row[] | undefined): Row =>
  rows?.find((row) => row["harness"] === "") ?? {};

function wideDaily(rows: Row[], field: string, nField?: string): Row[] {
  const days = new Map<string, Row>();
  for (const row of rows) {
    const day = String(row["day"]);
    const out = days.get(day) ?? { day };
    const key = String(row["harness"]);
    out[key] = row[field] ?? null;
    if (nField) out[`${key}_n`] = row[nField];
    days.set(day, out);
  }
  return [...days.values()].toSorted((a, b) =>
    String(a["day"]).localeCompare(String(b["day"])),
  );
}

function SandboxOrDecisionsKpi(props: {
  sandboxShown: boolean;
  sandbox: Row;
  decisions: Row;
}) {
  const { sandboxShown, sandbox, decisions } = props;
  if (sandboxShown)
    return (
      <Kpi
        title="Sandbox denials"
        source="sandbox_kpi"
        value={fmtCount(num(sandbox["denied"]))}
        detail={`${fmtCount(num(sandbox["outcomes"]))} sandbox outcomes`}
        signals={["guard.sandbox"]}
      />
    );
  return (
    <Kpi
      title="Approval decisions"
      source="decision_kpi"
      value={fmtCount(num(decisions["decided"]))}
      detail={`${fmtCount(num(decisions["by_user"]))} decided by the user`}
      signals={["guard.decisions"]}
    />
  );
}

const sandboxSpan = (shown: boolean) => (shown ? 6 : 12) as 6 | 12;

const NO_SHAPE =
  "No verification runs yet: the command shape is stored from the deploy date, and earlier rows are left out, not counted as no verification.";

const harnessOrAll = (row: Row) =>
  row["harness"] === "" ? "All" : <HarnessName value={row["harness"]} />;

function VerificationKinds({ kinds, gates }: { kinds: Row[]; gates: Row[] }) {
  return (
    <>
      {kinds.length === 0 ? (
        <p className="empty">{NO_SHAPE}</p>
      ) : (
        <BarList
          items={kinds.map((entry) => ({
            key: `${String(entry["kind"])} · ${String(entry["harness"])}`,
            label: `${VERIFICATION_LABEL[String(entry["kind"])] ?? String(entry["kind"])} · ${harnessLabel(entry["harness"])}`,
            value: num(entry["runs"]),
            color: isHarness(entry["harness"])
              ? HARNESS_COLOR[entry["harness"]]
              : OTHER_TOKEN,
          }))}
          format={fmtCount}
        />
      )}
      <DataTable
        columns={[
          {
            key: "kind",
            label: "Kind",
            render: (row) =>
              VERIFICATION_LABEL[String(row["kind"])] ?? String(row["kind"]),
          },
          {
            key: "harness",
            label: "Harness",
            render: (row) => <HarnessName value={row["harness"]} />,
          },
          { key: "runs", label: "Runs", numeric: true },
          { key: "failed", label: "Failed", numeric: true },
          {
            key: "rate",
            label: "Failed rate",
            numeric: true,
            render: (row) => (
              <RateValue
                pct={maybe(row["failed_rate"])}
                n={num(row["explicit"])}
              />
            ),
          },
          { key: "caught", label: "Caught", numeric: true },
          { key: "tasks", label: "Tasks", numeric: true },
          {
            key: "last_seen",
            label: "Last seen (UTC)",
            render: (row) => String(row["last_seen"]).slice(0, 16),
          },
        ]}
        rows={kinds}
        empty={NO_SHAPE}
      />
      <details className="table-view">
        <summary>Full gate runs by harness</summary>
        <DataTable
          columns={[
            {
              key: "harness",
              label: "Harness",
              render: (row) => <HarnessName value={row["harness"]} />,
            },
            { key: "runs", label: "Runs", numeric: true },
            { key: "failed", label: "Failed", numeric: true },
          ]}
          rows={gates}
          empty="No full gate run (CI or check-all script, pre-commit, make check) in the selected range."
        />
      </details>
    </>
  );
}

function VerificationSection({ data }: { data: Record<string, Row[]> }) {
  const kpi = allRow(data["verification_kpi"]);
  const observed = num(kpi["shell_calls"]) > 0;
  return (
    <Section title="Does the agent verify its work?">
      <Kpi
        title="Verification runs"
        source="verification_kpi"
        value={observed ? fmtCount(num(kpi["runs"])) : "—"}
        detail={
          observed
            ? `${fmtCount(num(kpi["failed"]))} failed · ${fmtCount(num(kpi["gate_runs"]))} full gate runs · in ${fmtCount(num(kpi["tasks"]))} tasks`
            : "no shell call carries the command shape yet"
        }
        signals={["guard.verification"]}
      />
      <Panel
        title="Verification runs by kind"
        source={["verification_kinds", "gate_runs"]}
        subtitle="A chained command counts toward each kind it contains, and its outcome applies to all of them; caught means the kind failed in a task and a later run of it passed"
        signals={["guard.verification", "guard.verification_caught"]}
        span={5}
      >
        <VerificationKinds
          kinds={data["verification_kinds"] ?? []}
          gates={data["gate_runs"] ?? []}
        />
      </Panel>
      <Panel
        title="Failures caught in the task"
        source="verification_caught"
        subtitle="A failed verification kind that later passes in the same task"
        signals={["guard.verification_caught"]}
        span={4}
      >
        <DataTable
          columns={[
            { key: "harness", label: "Harness", render: harnessOrAll },
            { key: "failed_kinds", label: "Failed kinds", numeric: true },
            { key: "caught", label: "Caught", numeric: true },
            {
              key: "rate",
              label: "Rate",
              numeric: true,
              render: (row) => (
                <RateValue
                  pct={maybe(row["caught_rate"])}
                  n={num(row["failed_kinds"])}
                />
              ),
            },
            {
              key: "p50",
              label: "P50 to catch",
              numeric: true,
              render: (row) => fmtSeconds(maybe(row["p50_caught_seconds"])),
            },
          ]}
          rows={data["verification_caught"] ?? []}
          empty="No failed verification with a task in the selected range."
        />
      </Panel>
    </Section>
  );
}

function PolicyRefusalsSection({
  data,
  series,
}: {
  data: Record<string, Row[]>;
  series: { key: string; label: string; color: string }[];
}) {
  const kpi = allRow(data["policy_refusals_kpi"]);
  const daily = wideDaily(data["policy_refusals_daily"] ?? [], "refused");
  const byTool = data["policy_refusals_by_tool"] ?? [];
  const ompSeries = series.filter((entry) => entry.key === "oh-my-pi");
  const chartSeries = ompSeries.length > 0 ? ompSeries : series;
  const totalTools = byTool[0] ? num(byTool[0]["total_rows"]) : 0;
  return (
    <Section title="Policy refusals">
      <Kpi
        title="Policy-blocked tool calls"
        source="policy_refusals_kpi"
        value={fmtCount(num(kpi["refused"]))}
        detail={`${fmtPct(maybe(kpi["refused_rate"]), 2)} of ${fmtCount(num(kpi["calls"]))} omp tool calls`}
        signals={["guard.policy_blocked"]}
      />
      <Panel
        title="Daily policy refusals"
        source="policy_refusals_daily"
        subtitle="omp tool calls refused by jev-guard (UTC days)"
        signals={["guard.policy_blocked"]}
        span={5}
      >
        <DailyChart
          rows={daily}
          series={chartSeries}
          kind="stack"
          format={fmtCount}
        />
        <TableView
          columns={[
            { key: "day", label: "Day" },
            ...chartSeries.map((entry) => ({
              key: entry.key,
              label: entry.label,
              numeric: true,
            })),
          ]}
          rows={daily}
        />
      </Panel>
      <Panel
        title="Policy refusals by tool"
        source="policy_refusals_by_tool"
        subtitle="omp tool calls blocked by policy"
        signals={["guard.policy_blocked"]}
        span={4}
      >
        <DataTable
          columns={[
            { key: "tool", label: "Tool" },
            { key: "refused", label: "Refused", numeric: true },
            { key: "tasks", label: "Tasks", numeric: true },
            {
              key: "last_seen",
              label: "Last seen (UTC)",
              render: (row) => String(row["last_seen"]).slice(0, 16),
            },
          ]}
          rows={byTool}
          total={totalTools}
          empty="No policy-blocked tool calls in the selected range."
        />
      </Panel>
    </Section>
  );
}

function guardrailsModel(data: Record<string, Row[]>) {
  return {
    decisions: data["decisions"] ?? [],
    decisionKpi: allRow(data["decision_kpi"]),
    sandboxKpi: allRow(data["sandbox_kpi"]),
    bypass: allRow(data["bypass"]),
    churn: allRow(data["churn_summary"]),
    rejectionDaily: wideDaily(
      data["decisions_daily"] ?? [],
      "rejection_rate",
      "decisions",
    ),
    deniedDaily: wideDaily(data["sandbox_daily"] ?? [], "denied"),
    sandbox: data["sandbox"] ?? [],
    sources: data["decision_sources"] ?? [],
  };
}

export default function Guardrails({ data }: { data: Record<string, Row[]> }) {
  const selected = useSelectedHarnesses();
  const sandboxShown = useVisible("guard.sandbox");
  const {
    decisions,
    decisionKpi,
    sandboxKpi,
    bypass,
    churn,
    rejectionDaily,
    deniedDaily,
    sandbox,
    sources,
  } = guardrailsModel(data);
  const series = selected.map((harness) => ({
    key: harness,
    label: HARNESS_LABEL[harness],
    color: HARNESS_COLOR[harness],
  }));
  const span = sandboxSpan(sandboxShown);
  return (
    <>
      <Section title="At a glance">
        <Kpi
          title="Rejected tool calls"
          source="decision_kpi"
          value={fmtPct(maybe(decisionKpi["rejection_rate"]), 2)}
          detail={`${fmtCount(num(decisionKpi["rejected"]))} of ${fmtCount(num(decisionKpi["decided"]))} approval decisions`}
          n={num(decisionKpi["decided"])}
          signals={["guard.rejections", "guard.decisions"]}
        />
        <SandboxOrDecisionsKpi
          sandboxShown={sandboxShown}
          sandbox={sandboxKpi}
          decisions={decisionKpi}
        />
        <Kpi
          title="Quality-gate bypass"
          source="bypass"
          value={fmtCount(num(bypass["bypass"]))}
          detail={`commands in ${fmtCount(num(bypass["tasks"]))} tasks, of ${fmtCount(num(bypass["commands"]))} shell commands`}
          signals={["guard.gate_bypass"]}
        />
        <Kpi
          title="Command churn"
          source="churn_summary"
          value={fmtCount(num(churn["tasks"]))}
          detail={`tasks with ≥ 3 distinct commands on one file (${fmtCount(num(churn["pairs"]))} files)`}
          signals={["guard.command_churn"]}
        />
      </Section>
      <Section title="Daily trend">
        <Panel
          title="Daily rejection rate"
          source="decisions_daily"
          subtitle="Rejected / all approval decisions, per harness (UTC days)"
          signals={["guard.rejections"]}
          span={span}
        >
          <DailyChart
            rows={rejectionDaily}
            series={series}
            kind="line"
            format={(value) => fmtPct(value, 2)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(series),
            ]}
            rows={rejectionDaily}
          />
          <ViewLink view="interventions">Open Findings and fixes</ViewLink>
        </Panel>
        <Panel
          title="Daily sandbox denials"
          source="sandbox_daily"
          subtitle="Stacked by harness (UTC days)"
          signals={["guard.sandbox"]}
        >
          <DailyChart
            rows={deniedDaily}
            series={series}
            kind="stack"
            format={fmtCount}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...series.map((entry) => ({
                key: entry.key,
                label: entry.label,
                numeric: true,
              })),
            ]}
            rows={deniedDaily}
          />
        </Panel>
      </Section>
      <VerificationSection data={data} />
      <PolicyRefusalsSection data={data} series={series} />
      <Section
        title={
          sandboxShown ? "Who approves, and what is denied?" : "Who approves?"
        }
      >
        <Panel
          title="Approval decisions by source"
          source={["decision_sources", "decisions"]}
          subtitle="Config policy, the user, or the automated approval reviewer"
          signals={["guard.decisions"]}
          span={span}
        >
          <BarList
            items={sources.map((entry) => ({
              key: `${String(entry["harness"])} · ${String(entry["source_label"])}`,
              label: `${harnessLabel(entry["harness"])} · ${String(entry["source_label"])}`,
              value: num(entry["n"]),
              color: isHarness(entry["harness"])
                ? HARNESS_COLOR[entry["harness"]]
                : OTHER_TOKEN,
            }))}
            format={fmtCount}
          />
          <DataTable
            columns={[
              {
                key: "harness",
                label: "Harness",
                render: (row) => <HarnessName value={row["harness"]} />,
              },
              { key: "decision", label: "Decision" },
              { key: "source", label: "Source" },
              { key: "n", label: "Decisions", numeric: true },
            ]}
            rows={decisions}
          />
        </Panel>
        <Panel
          title="Sandbox outcomes by tool"
          signals={["guard.sandbox"]}
          source="sandbox"
        >
          <DataTable
            columns={[
              {
                key: "harness",
                label: "Harness",
                render: (row) => <HarnessName value={row["harness"]} />,
              },
              { key: "outcome", label: "Outcome" },
              { key: "tool", label: "Tool" },
              { key: "n", label: "Outcomes", numeric: true },
            ]}
            rows={sandbox}
          />
        </Panel>
      </Section>
      <Section title="Exemplars">
        <Panel
          title="Quality-gate bypass commands"
          source={["bypass_calls", "bypass"]}
          subtitle="--no-verify, HUSKY=0, SKIP=, or --no-gpg-sign; the command text itself is not stored"
          signals={["guard.gate_bypass"]}
        >
          <DataTable
            columns={[
              {
                key: "at",
                label: "At (UTC)",
              },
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
                  />
                ),
              },
              {
                key: "command",
                label: "Command",
                render: (row) => String(row["command"]) || "—",
              },
              { key: "outcome", label: "Outcome" },
            ]}
            rows={data["bypass_calls"] ?? []}
            total={num(bypass["bypass"])}
            empty="No quality-gate bypass in the selected range."
          />
          <ViewLink view="tools">Open Tool failures</ViewLink>
        </Panel>
        <Panel
          title="Command churn"
          source="churn"
          subtitle="Files hit by ≥ 3 distinct tool commands in one task"
          signals={["guard.command_churn"]}
        >
          <DataTable
            columns={[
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
                  />
                ),
              },
              { key: "target", label: "File" },
              { key: "commands", label: "Commands", numeric: true },
              { key: "calls", label: "Calls", numeric: true },
              { key: "failed", label: "Failed", numeric: true },
            ]}
            rows={data["churn"] ?? []}
            total={num(churn["pairs"])}
            empty="No file was hit by three or more distinct commands in one task."
          />
          <ViewLink view="tools">Open Tool failures</ViewLink>
        </Panel>
      </Section>
    </>
  );
}
