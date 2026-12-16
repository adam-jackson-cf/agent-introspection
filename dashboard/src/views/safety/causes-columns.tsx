import type { ReactNode } from "react";
import type { Row, SignalSupport } from "../../contracts";
import { HoverTip, ViewLink } from "../../components";
import { fmtCount, fmtPct, maybe, num } from "../../format";
import type { RichColumn } from "../../visualizations/expandable-table";
import {
  extractRuleIds,
  fmtPer1k,
  formatToolCommandLabel,
  humanHarness,
  humanSafetyKind,
  humanTaskType,
  SAFETY_COLORS,
} from "./model";
import {
  buildToolDrillFilter,
  SessionCountButton,
  type SessionDrillFilter,
} from "./trigger-legend";

export type ToolSortMode =
  "total_events" | "secret_exposures" | "tool_refusals";

function toolBarColor(row: Row): string {
  if (num(row["secret_exposures"]) > 0) return SAFETY_COLORS.secret;
  if (num(row["tool_refusals"]) > 0) return SAFETY_COLORS.refusal;
  if (num(row["sensitive_access"]) > 0) return SAFETY_COLORS.sensitive;
  return SAFETY_COLORS.pii;
}

function ToolLabelCell({ row }: { row: Row }) {
  const label = formatToolCommandLabel(row);
  const rules = extractRuleIds(row);
  return (
    <span className="safety-tool-label">
      <span className="mono">{label}</span>
      {rules.length > 0 && (
        <span className="safety-rule-badges">
          {rules.map((rule) => (
            <span
              key={rule}
              className="safety-rule-badge"
              title={`Guardrail rule: ${rule}`}
            >
              {rule}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

function ToolEventBarCell({
  val,
  maxVal,
  color,
}: {
  val: number;
  maxVal: number;
  color: string;
}) {
  const pct = maxVal > 0 ? Math.max(2, Math.min(100, (val / maxVal) * 100)) : 0;
  return (
    <span className="bar-col-track">
      <span className="bar-track" aria-hidden="true">
        <span
          className="bar-fill"
          style={{ width: `${pct}%`, background: color }}
        />
      </span>
      <span className="bar-inline-val">{fmtCount(val)}</span>
    </span>
  );
}

function taskTypeRateValue(row: Row): number | null {
  const direct = maybe(row["rate_per_1k_calls"]);
  if (direct !== null) return direct;
  const calls = num(row["total_calls"]);
  return calls > 0 ? (1000 * num(row["total_events"])) / calls : null;
}

function taskTypeRateCell(row: Row): ReactNode {
  const rate = taskTypeRateValue(row);
  const calls = num(row["total_calls"]);
  if (rate === null) {
    return (
      <HoverTip
        align="right"
        underline
        tip="No tool-call denominator recorded for this task type in the selected window."
      >
        <span tabIndex={0}>—</span>
      </HoverTip>
    );
  }
  if (calls > 0) {
    return (
      <HoverTip
        align="right"
        tip={`${fmtCount(num(row["total_events"]))} events across ${fmtCount(calls)} tool calls.`}
      >
        <span tabIndex={0}>{fmtPer1k(rate)}</span>
      </HoverTip>
    );
  }
  return fmtPer1k(rate);
}

function modelRefusalCell(
  row: Row,
  toolRefusalsMissing: SignalSupport[] | null,
): ReactNode {
  if (
    toolRefusalsMissing ||
    String(row["harness"] ?? "") === "antigravity-cli"
  ) {
    return (
      <HoverTip
        align="right"
        underline
        tip="Antigravity CLI does not emit tool refusal or approval decision events."
      >
        <span tabIndex={0}>—</span>
      </HoverTip>
    );
  }
  return fmtCount(num(row["tool_refusals"]));
}

const fmtCalls = (row: Row) =>
  num(row["tool_calls"]) > 0 ? fmtCount(num(row["tool_calls"])) : "—";

const fmtRefusals = (row: Row, missing: SignalSupport[] | null) =>
  missing ? "—" : fmtCount(num(row["tool_refusals"]));

export function buildProjectColumns(
  toolRefusalsMissing: SignalSupport[] | null,
  onOpenSessions: (filter: string | SessionDrillFilter) => void,
): RichColumn[] {
  return [
    {
      key: "project_bucket",
      label: "Project",
      render: (row) => {
        const name = String(row["project_bucket"] ?? "").trim();
        return name ? (
          <ViewLink view="safety" filterPatch={{ project_bucket: name }}>
            {name}
          </ViewLink>
        ) : (
          "—"
        );
      },
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (r) => fmtCount(num(r["secret_exposures"])),
    },
    {
      key: "fixture_warnings",
      label: "Fixture warnings",
      numeric: true,
      render: (r) => fmtCount(num(r["fixture_warnings"])),
    },
    {
      key: "pii_exposures",
      label: "PII / email",
      numeric: true,
      render: (r) => fmtCount(num(r["pii_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (r) => fmtRefusals(r, toolRefusalsMissing),
    },
    {
      key: "sensitive_access",
      label: "Sensitive access",
      numeric: true,
      render: (r) => fmtCount(num(r["sensitive_access"])),
    },
    { key: "tool_calls", label: "Tool calls", numeric: true, render: fmtCalls },
    {
      key: "secret_per_1k_calls",
      label: "Secrets / 1k",
      numeric: true,
      render: (row) => {
        const calls = num(row["tool_calls"]);
        const rate = maybe(row["secret_per_1k_calls"]);
        if (calls <= 0 || rate === null) {
          return (
            <HoverTip
              align="right"
              underline
              tip="No interactive tool calls recorded for this project in the selected window."
            >
              <span tabIndex={0}>—</span>
            </HoverTip>
          );
        }
        return fmtPer1k(rate);
      },
    },
    {
      key: "flagged_sessions",
      label: "Flagged sessions",
      numeric: true,
      headerTip:
        "Click any count to jump to Flagged sessions filtered to this project.",
      render: (row) => {
        const bucket = String(row["project_bucket"] ?? "").trim();
        return (
          <SessionCountButton
            count={num(row["flagged_sessions"])}
            label={bucket || "project"}
            onClick={() => onOpenSessions(bucket)}
          />
        );
      },
    },
  ];
}

export function buildToolColumns(
  _toolSort: ToolSortMode,
  maxToolEvents: number,
  toolRefusalsMissing: SignalSupport[] | null,
  onOpenSessions: (filter: string | SessionDrillFilter) => void,
): RichColumn[] {
  return [
    {
      key: "tool_name",
      label: "Tool / command",
      sortValue: (r) => formatToolCommandLabel(r),
      render: (r) => <ToolLabelCell row={r} />,
    },
    {
      key: "total_events",
      label: "Safety events",
      sortValue: (r) => num(r["total_events"]),
      render: (r) => (
        <ToolEventBarCell
          val={num(r["total_events"])}
          maxVal={maxToolEvents}
          color={toolBarColor(r)}
        />
      ),
    },
    {
      key: "top_kind",
      label: "Top trigger",
      sortValue: (r) => humanSafetyKind(r["top_kind"]),
      render: (r) => humanSafetyKind(r["top_kind"]),
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (r) => fmtCount(num(r["secret_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (r) => fmtRefusals(r, toolRefusalsMissing),
    },
    {
      key: "sessions",
      label: "Sessions",
      numeric: true,
      headerTip:
        "Click any count to jump to Flagged sessions filtered to this tool or command.",
      render: (row) => (
        <SessionCountButton
          count={num(row["sessions"])}
          label={formatToolCommandLabel(row)}
          onClick={() => onOpenSessions(buildToolDrillFilter(row))}
        />
      ),
    },
  ];
}

export function buildTaskColumns(
  toolRefusalsMissing: SignalSupport[] | null,
  onOpenSessions: (filter: string | SessionDrillFilter) => void,
): RichColumn[] {
  return [
    {
      key: "task_type",
      label: "Task type",
      sortValue: (r) => humanTaskType(r["task_type"]),
      render: (r) => (
        <span title={humanTaskType(r["task_type"])}>
          {humanTaskType(r["task_type"])}
        </span>
      ),
    },
    {
      key: "total_sessions",
      label: "Total sessions",
      numeric: true,
      render: (r) =>
        num(r["total_sessions"]) > 0 ? fmtCount(num(r["total_sessions"])) : "—",
    },
    {
      key: "total_events",
      label: "Events",
      numeric: true,
      render: (r) => fmtCount(num(r["total_events"])),
    },
    {
      key: "rate_per_1k_calls",
      label: "Per 1k calls",
      numeric: true,
      sortValue: taskTypeRateValue,
      render: taskTypeRateCell,
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (r) => fmtCount(num(r["secret_exposures"])),
    },
    {
      key: "fixture_warnings",
      label: "Fixture warnings",
      numeric: true,
      render: (r) => fmtCount(num(r["fixture_warnings"])),
    },
    {
      key: "pii_exposures",
      label: "PII / email",
      numeric: true,
      render: (r) => fmtCount(num(r["pii_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (r) => fmtRefusals(r, toolRefusalsMissing),
    },
    {
      key: "sensitive_access",
      label: "Sensitive",
      numeric: true,
      render: (r) => fmtCount(num(r["sensitive_access"])),
    },
    {
      key: "sessions",
      label: "Flagged sessions",
      numeric: true,
      headerTip:
        "Click any count to jump to Flagged sessions filtered to this task type.",
      render: (row) => {
        const label = humanTaskType(row["task_type"]);
        return (
          <SessionCountButton
            count={num(row["sessions"])}
            label={label}
            onClick={() => onOpenSessions(label)}
          />
        );
      },
    },
    {
      key: "corrected_sessions",
      label: "With correction",
      numeric: true,
      render: (row) => {
        const corr = num(row["corrected_sessions"]);
        const sess = num(row["sessions"]);
        const text =
          corr <= 0 || sess <= 0
            ? fmtCount(corr)
            : `${fmtCount(corr)} (${fmtPct((100 * corr) / sess, 0)})`;
        return <span title={text}>{text}</span>;
      },
    },
    {
      key: "ignored_instruction_sessions",
      label: "Ignored rule",
      numeric: true,
      render: (r) => fmtCount(num(r["ignored_instruction_sessions"])),
    },
  ];
}

export function buildModelColumns(
  toolRefusalsMissing: SignalSupport[] | null,
  onOpenSessions: (filter: string | SessionDrillFilter) => void,
): RichColumn[] {
  return [
    { key: "model", label: "Model" },
    {
      key: "harness",
      label: "Harness",
      sortValue: (r) => humanHarness(r["harness"]),
      render: (r) => humanHarness(r["harness"]),
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (r) => fmtCount(num(r["secret_exposures"])),
    },
    {
      key: "fixture_warnings",
      label: "Fixture warnings",
      numeric: true,
      render: (r) => fmtCount(num(r["fixture_warnings"])),
    },
    {
      key: "pii_exposures",
      label: "PII / email",
      numeric: true,
      render: (r) => fmtCount(num(r["pii_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (r) => modelRefusalCell(r, toolRefusalsMissing),
    },
    {
      key: "sensitive_access",
      label: "Sensitive",
      numeric: true,
      render: (r) => fmtCount(num(r["sensitive_access"])),
    },
    { key: "tool_calls", label: "Tool calls", numeric: true, render: fmtCalls },
    {
      key: "sessions",
      label: "Sessions",
      numeric: true,
      headerTip:
        "Click any count to jump to Flagged sessions filtered to this model or harness.",
      render: (row) => {
        const model = String(row["model"] ?? "").trim();
        const query =
          model && model !== "unknown" ? model : humanHarness(row["harness"]);
        return (
          <SessionCountButton
            count={num(row["sessions"])}
            label={model || query}
            onClick={() => onOpenSessions(query)}
          />
        );
      },
    },
  ];
}
