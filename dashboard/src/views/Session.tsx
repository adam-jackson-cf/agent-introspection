import { DataTable, type Column } from "../charts";
import type { Row, SessionResponse } from "../contracts";
import { HarnessName, Section, ViewLink } from "../components";
import {
  bucketClassLabel,
  correctionKindLabel,
  effortLabel,
  errorCategoryLabel,
  fmtCount,
  fmtFlag,
  fmtProbabilityFlag,
  fmtSeconds,
  fmtUsd,
  frictionTargetLabel,
  maybe,
  num,
  orDash,
  outcomeLabel,
  regimeLabel,
  sentenceCase,
  taskTypeLabel,
  verifyDepthLabel,
} from "../format";

const correctedCell = (row: Row): string =>
  num(row["corrected_next"]) === 1 && row["correction_kind"]
    ? `Yes (${correctionKindLabel(row["correction_kind"])})`
    : fmtFlag(row["corrected_next"]);

const headCounts = (data: SessionResponse["data"]) => {
  const head = data["head_counts"]?.[0];
  return {
    taskTotal: num(head?.["tasks"]),
    callTotal: num(head?.["calls"]),
    signalTotal: num(head?.["signals"]),
    failed: num(head?.["failed"]),
  };
};

const TASK_COLUMNS: Column[] = [
  {
    key: "started",
    label: "Started (UTC)",
    render: (row) => String(row["started"]).slice(0, 19),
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
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "effort",
    label: "Effort",
    render: (row) => effortLabel(row["effort"]),
  },
  {
    key: "task_type",
    label: "Task type",
    render: (row) => taskTypeLabel(row["task_type"]),
  },
  {
    key: "duration_seconds",
    label: "Duration",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["duration_seconds"])),
  },
  {
    key: "verify_depth",
    label: "Verify depth",
    render: (row) => verifyDepthLabel(row["verify_depth"]),
  },
  {
    key: "behavioral_regime",
    label: "Regime",
    render: (row) => regimeLabel(row["behavioral_regime"]),
  },
  {
    key: "outcome_state",
    label: "Outcome",
    render: (row) => outcomeLabel(row["outcome_state"]),
  },
  {
    key: "is_structural_clean",
    label: "Structural clean",
    render: (row) => fmtFlag(row["is_structural_clean"]),
  },
  {
    key: "friction_target_next",
    label: "Friction target",
    render: (row) => frictionTargetLabel(row["friction_target_next"]),
  },
  {
    key: "proactive_gap_next",
    label: "Proactive gap",
    render: (row) => fmtProbabilityFlag(row["proactive_gap_next"]),
  },
  {
    key: "corrected_next",
    label: "Corrected next",
    render: (row) => correctedCell(row),
  },
  {
    key: "cost_usd",
    label: "Spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["cost_usd"])),
  },
  {
    key: "subagent_cost_usd",
    label: "Subagent spend",
    numeric: true,
    render: (row) => fmtUsd(maybe(row["subagent_cost_usd"])),
  },
];

const USAGE_COLUMNS: Column[] = [
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "effort",
    label: "Effort",
    render: (row) => effortLabel(row["effort"]),
  },
  { key: "operations", label: "Operations", numeric: true },
  {
    key: "input",
    label: "Input",
    numeric: true,
    render: (row) => fmtCount(num(row["input"])),
  },
  {
    key: "cached",
    label: "Cached",
    numeric: true,
    render: (row) => fmtCount(num(row["cached"])),
  },
  {
    key: "output",
    label: "Output",
    numeric: true,
    render: (row) => fmtCount(num(row["output"])),
  },
  {
    key: "reasoning",
    label: "Reasoning",
    numeric: true,
    render: (row) => fmtCount(maybe(row["reasoning"])),
  },
];

const MODEL_CALL_COLUMNS: Column[] = [
  {
    key: "outcome",
    label: "Outcome",
    render: (row) => sentenceCase(String(row["outcome"] ?? "")),
  },
  {
    key: "error_class",
    label: "Error",
    render: (row) => sentenceCase(String(row["error_class"] ?? "")),
  },
  { key: "n", label: "Calls", numeric: true },
  {
    key: "ttft_p50",
    label: "TTFT P50",
    numeric: true,
    render: (row) => fmtSeconds(maybe(row["ttft_p50"])),
  },
];

const TOOL_CALL_COLUMNS: Column[] = [
  {
    key: "at",
    label: "At (UTC)",
    render: (row) => String(row["at"]).slice(0, 19),
  },
  { key: "tool", label: "Tool" },
  {
    key: "outcome",
    label: "Outcome",
    render: (row) => sentenceCase(String(row["outcome"] ?? "")),
  },
  {
    key: "error_category",
    label: "Error category",
    render: (row) => errorCategoryLabel(row["error_category"]),
  },
  {
    key: "command_head",
    label: "Command",
    render: (row) => String(row["command"] ?? "—"),
  },
  { key: "exit_code", label: "Exit", numeric: true },
  {
    key: "failure_signature",
    label: "Failure signature",
    render: (row) => String(row["failure_signature"] ?? "") || "—",
  },
  {
    key: "targets",
    label: "Targets",
    render: (row) => String(row["targets"] ?? "") || "—",
  },
];

const SIGNAL_COLUMNS: Column[] = [
  {
    key: "at",
    label: "At (UTC)",
    render: (row) => String(row["at"]).slice(0, 19),
  },
  {
    key: "signal",
    label: "Signal",
    render: (row) => sentenceCase(String(row["signal"] ?? "")),
  },
  {
    key: "detail",
    label: "Detail",
    render: (row) => sentenceCase(String(row["detail"] ?? "")),
  },
  {
    key: "source",
    label: "Source",
    render: (row) => sentenceCase(String(row["source"] ?? "")),
  },
  { key: "tool", label: "Tool", render: (row) => orDash(row["tool"]) },
];

export function Session({ response }: { response: SessionResponse }) {
  const { data } = response;
  const tasks = data["tasks"] ?? [];
  const calls = data["calls"] ?? [];
  const { taskTotal, callTotal, signalTotal, failed } = headCounts(data);
  return (
    <>
      <div className="session-head">
        <HarnessName value={response.harness} />
        <code>{response.session}</code>
        <span>
          {taskTotal} tasks · {callTotal} tool calls · {failed} failed
        </span>
      </div>
      <Section title="Tasks">
        <article className="panel" data-span={12}>
          <div className="panel-body">
            <DataTable
              columns={TASK_COLUMNS}
              rows={tasks}
              empty="No tasks in this session (usage without a task boundary, or a slash command)."
            />
          </div>
        </article>
      </Section>
      <Section title="Model usage and calls">
        <article className="panel" data-span={7}>
          <div className="panel-body">
            <DataTable
              columns={USAGE_COLUMNS}
              rows={data["usage"] ?? []}
              empty="No model usage in this session."
            />
          </div>
        </article>
        <article className="panel" data-span={5}>
          <div className="panel-body">
            <DataTable
              columns={MODEL_CALL_COLUMNS}
              rows={data["model_calls"] ?? []}
              empty="No model calls in this session."
            />
          </div>
        </article>
      </Section>
      <Section title="Tool calls">
        <article className="panel" data-span={12}>
          <div className="panel-body">
            <DataTable
              columns={TOOL_CALL_COLUMNS}
              rows={calls}
              total={callTotal}
              empty="No tool calls in this session."
            />
            <ViewLink view="tools">Open Tools</ViewLink>
          </div>
        </article>
      </Section>
      <Section title="User and policy signals">
        <article className="panel" data-span={12}>
          <div className="panel-body">
            <DataTable
              columns={SIGNAL_COLUMNS}
              rows={data["signals"] ?? []}
              total={signalTotal}
              empty="No interrupts, steers, approvals, or sandbox outcomes in this session."
            />
          </div>
        </article>
      </Section>
    </>
  );
}

export default Session;
