import { useMemo, useState } from "react";
import type { Row, SignalSupport } from "../../contracts";
import { Panel, Section } from "../../components";
import { num } from "../../format";
import { ExpandableDataTable } from "../../visualizations/expandable-table";
import { CHART_GUIDES } from "../chart-guides";
import {
  buildModelColumns,
  buildProjectColumns,
  buildTaskColumns,
  buildToolColumns,
  type ToolSortMode,
} from "./causes-columns";
import { SafetyMapVisuals } from "./map-visuals";
import { formatToolCommandLabel, SAFETY_COLORS } from "./model";
import type { SessionDrillFilter } from "./trigger-legend";

const TOOL_SORT_OPTIONS: readonly { id: ToolSortMode; label: string }[] = [
  { id: "total_events", label: "Total" },
  { id: "secret_exposures", label: "Secrets" },
  { id: "tool_refusals", label: "Refusals" },
];

function ToolSortControl({
  mode,
  onChange,
}: {
  mode: ToolSortMode;
  onChange: (next: ToolSortMode) => void;
}) {
  return (
    <div
      className="safety-seg"
      role="group"
      aria-label="Sort tools and commands"
    >
      {TOOL_SORT_OPTIONS.map((opt) => (
        <button
          key={opt.id}
          type="button"
          data-label={opt.label}
          aria-pressed={mode === opt.id}
          className={
            mode === opt.id ? "safety-seg-btn active" : "safety-seg-btn"
          }
          onClick={() => onChange(opt.id)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function SafetyCausesTab({
  byProject,
  summary,
  byTool,
  byTaskType,
  byModel,
  toolRefusalsMissing,
  onOpenSessions,
}: {
  byProject: Row[];
  summary: Row;
  byTool: Row[];
  byTaskType: Row[];
  byModel: Row[];
  toolRefusalsMissing: SignalSupport[] | null;
  onOpenSessions: (filter: string | SessionDrillFilter) => void;
}) {
  const [toolSort, setToolSort] = useState<ToolSortMode>("total_events");
  const panelSignals = toolRefusalsMissing
    ? ["safety.secret_exposures", "safety.sensitive_access"]
    : ["safety.secret_exposures", "safety.tool_refusals"];

  const sortedTools = useMemo(
    () =>
      byTool
        .toSorted(
          (a, b) =>
            num(b[toolSort]) - num(a[toolSort]) ||
            num(b["total_events"]) - num(a["total_events"]),
        )
        .slice(0, 15),
    [byTool, toolSort],
  );
  const maxToolEvents = Math.max(
    1,
    ...sortedTools.map((r) => num(r["total_events"])),
  );

  return (
    <Section zone="breakdown" dataQ="TH-13" hideContributors>
      <SafetyMapVisuals
        byProject={byProject}
        summary={summary}
        toolRefusalsMissing={toolRefusalsMissing}
        panelSignals={panelSignals}
      />

      <Panel
        title="Projects with exposures & refusals"
        titleTip="Which repositories concentrate secret exposures, PII, tool blocks, or sensitive file touches, alongside interactive tool-call volume."
        signals={panelSignals}
        source="by_project"
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
        chartGuide={CHART_GUIDES["safetyProjects"]}
      >
        <ExpandableDataTable
          rows={byProject}
          columns={buildProjectColumns(toolRefusalsMissing, onOpenSessions)}
          empty="No project-level safety events in this window."
          rowKey={(r) => String(r["project_bucket"] ?? "")}
        />
      </Panel>

      <Panel
        title="Tools & commands driving safety events"
        titleTip="Tool calls and shell command heads most frequently involved in exposures, blocks, or sensitive file touches."
        signals={
          toolRefusalsMissing
            ? ["safety.sensitive_access"]
            : ["safety.sensitive_access", "safety.tool_refusals"]
        }
        source="by_tool"
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
        chartGuide={CHART_GUIDES["safetyTable"]}
        headerAction={
          <ToolSortControl mode={toolSort} onChange={setToolSort} />
        }
      >
        <div className="pm-top-bar">
          <div className="aa-dot-legend">
            <span>
              <i
                style={{ background: SAFETY_COLORS.secret }}
                aria-hidden="true"
              />
              Includes secrets
            </span>
            <span>
              <i
                style={{ background: SAFETY_COLORS.refusal }}
                aria-hidden="true"
              />
              Refusal-led
            </span>
            <span>
              <i
                style={{ background: SAFETY_COLORS.sensitive }}
                aria-hidden="true"
              />
              Sensitive-access-led
            </span>
            <span>
              <i style={{ background: SAFETY_COLORS.pii }} aria-hidden="true" />
              PII-only
            </span>
          </div>
        </div>
        <ExpandableDataTable
          rows={sortedTools}
          columns={buildToolColumns(
            toolSort,
            maxToolEvents,
            toolRefusalsMissing,
            onOpenSessions,
          )}
          empty="No tool-attributed safety events in this window."
          rowKey={(r) => formatToolCommandLabel(r)}
        />
      </Panel>

      <Panel
        title="Task types & instruction compliance"
        titleTip="Which workflows produce safety events and whether they co-occur with user corrections or ignored instructions."
        signals={panelSignals}
        source="by_task_type"
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
        chartGuide={CHART_GUIDES["safetyProjects"]}
      >
        <div className="safety-table-compact safety-task-table">
          <ExpandableDataTable
            rows={byTaskType}
            columns={buildTaskColumns(toolRefusalsMissing, onOpenSessions)}
            empty="No task-type safety joins in this window."
            rowKey={(r) => String(r["task_type"] ?? "")}
          />
        </div>
      </Panel>

      <Panel
        title="Models & harnesses"
        titleTip="Distribution of exposures, refusals, and sensitive file touches across served models and harnesses."
        signals={panelSignals}
        source="by_model"
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
        chartGuide={CHART_GUIDES["safetyProjects"]}
      >
        <ExpandableDataTable
          rows={byModel}
          columns={buildModelColumns(toolRefusalsMissing, onOpenSessions)}
          empty="No model-level safety events in this window."
          rowKey={(r) =>
            `${String(r["model"] ?? "")}::${String(r["harness"] ?? "")}`
          }
        />
      </Panel>
    </Section>
  );
}
