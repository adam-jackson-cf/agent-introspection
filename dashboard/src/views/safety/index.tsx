import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import type {
  Filters,
  Row,
  SafetyHygiene,
  SignalSupport,
  WindowMode,
} from "../../contracts";
import {
  CoverageCaveatStrip,
  HoverTip,
  notApplicable,
  Panel,
  Section,
  SessionLink,
  useSyncUrlParam,
  useView,
  ViewLink,
} from "../../components";
import {
  DataTable,
  TrackedBarList,
  type Column,
  type TrackedBarRow,
} from "../../charts";
import {
  fmtCount,
  fmtPct,
  formatUtcRange,
  maybe,
  num,
  windowBaselineLabels,
} from "../../format";
import { SafetyMapVisuals } from "./map-visuals";
import { CHART_GUIDES } from "../chart-guides";
import { SafetyDailyTab } from "./daily";
import {
  describeActiveSafetyScope,
  extractRuleIds,
  fmtPer1k,
  formatShortTimestamp,
  formatToolCommandLabel,
  humanHarness,
  humanSafetyKind,
  humanTaskType,
  isSafetyScopeNarrowed,
  kindColor,
  parseKindTags,
  SAFETY_COLORS,
  type SafetyFamily,
} from "./model";
import { SafetyHighlights } from "./highlights";
import "./styles.css";

export type SafetyTab = "causes" | "sessions" | "trends";

const SAFETY_TABS: readonly { id: SafetyTab; label: string }[] = [
  { id: "causes", label: "Safety map" },
  { id: "sessions", label: "Flagged sessions" },
  { id: "trends", label: "Daily trajectories" },
];

const SAFETY_SIGNALS = [
  "safety.secret_exposures",
  "safety.pii_exposures",
  "safety.tool_refusals",
  "safety.sensitive_access",
];

let rememberedSafetyTab: SafetyTab = "causes";

function readInitialSafetyTab(override?: SafetyTab): SafetyTab {
  if (override) return override;
  if (typeof window === "undefined") return "causes";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "trends" || raw === "causes" || raw === "sessions") {
    rememberedSafetyTab = raw;
    return raw;
  }
  return rememberedSafetyTab;
}

function syncSafetyTabUrl(tab: SafetyTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "causes") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function SafetyTabBar({
  active,
  onSelect,
}: {
  active: SafetyTab;
  onSelect: (tab: SafetyTab) => void;
}) {
  const ids = SAFETY_TABS.map((t) => t.id);
  const move = (next: SafetyTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`safety-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = ids.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      move(ids[(idx + 1) % ids.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      move(ids[(idx - 1 + ids.length) % ids.length]!);
    }
  };
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Safety views"
      onKeyDown={onKeyDown}
    >
      {SAFETY_TABS.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`safety-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`safety-tabpanel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            className={selected ? "section-tab active" : "section-tab"}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

const HYGIENE_TIP =
  "All sessions is the default for security completeness so automated bots, eval sandboxes, and headless runs cannot hide secret leaks or policy blocks. Switch to Interactive only to match other analytical views.";

function SafetyHygieneToggle() {
  const { filters, viewHref, navigate } = useView();
  const mode: SafetyHygiene =
    filters.hygiene === "interactive" ? "interactive" : "all";
  const select = (nextMode: SafetyHygiene) => {
    if (nextMode === mode) return;
    const next: Filters = {
      ...filters,
      hygiene: nextMode === "interactive" ? "interactive" : undefined,
    };
    navigate(viewHref("safety", next), next);
  };
  return (
    <HoverTip align="right" tip={HYGIENE_TIP}>
      <div
        className="safety-seg"
        role="group"
        aria-label="Session hygiene scope"
      >
        <button
          type="button"
          data-label="All sessions"
          aria-pressed={mode === "all"}
          className={
            mode === "all" ? "safety-seg-btn active" : "safety-seg-btn"
          }
          onClick={() => select("all")}
        >
          All sessions
        </button>
        <button
          type="button"
          data-label="Interactive only"
          aria-pressed={mode === "interactive"}
          className={
            mode === "interactive" ? "safety-seg-btn active" : "safety-seg-btn"
          }
          onClick={() => select("interactive")}
        >
          Interactive only
        </button>
      </div>
    </HoverTip>
  );
}

function SafetyComplianceScopeBanner() {
  const { filters, viewHref, navigate } = useView();
  if (!isSafetyScopeNarrowed(filters)) return null;
  const scopeLabel = describeActiveSafetyScope(filters);
  const expandScope = () => {
    const next: Filters = {
      ...filters,
      bucket_class: "all",
      include_unattributed: true,
      project_bucket: undefined,
    };
    navigate(viewHref("safety", next), next);
  };
  return (
    <div
      className="coverage-caveat-strip"
      role="status"
      aria-label="Safety compliance scope notice"
    >
      <span className="coverage-caveat-label">Compliance scope</span>
      <span>
        Scope narrowed to {scopeLabel} — unattributed or non-code-gen safety
        events may be hidden.
      </span>
      <button
        type="button"
        className="safety-scope-expand-btn"
        onClick={expandScope}
      >
        Include all categories &amp; unattributed
      </button>
    </div>
  );
}

function TabContextNote({
  totalCalls,
  totalTasks,
  rangeText,
  windowMode,
  summaryUnavailable = false,
}: {
  totalCalls: number;
  totalTasks: number;
  rangeText: string;
  windowMode: WindowMode;
  summaryUnavailable?: boolean | undefined;
}) {
  const baseline = windowBaselineLabels(windowMode).compareLong;
  if (summaryUnavailable) {
    return (
      <span className="toolbar-scope-note">
        <HoverTip
          align="right"
          tip="Safety summary and baseline totals could not be loaded for this scope or date range. Try a shorter range or retry."
        >
          <span tabIndex={0}>Baseline: {baseline} · Summary unavailable</span>
        </HoverTip>
      </span>
    );
  }
  const tip = `Metadata-only exposure tags, tool refusals, and sensitive target touches across ${rangeText} (${fmtCount(totalCalls)} tool calls · ${fmtCount(totalTasks)} tasks). Zero raw secret values are persisted.`;
  return (
    <span className="toolbar-scope-note">
      <HoverTip align="right" tip={tip}>
        <span tabIndex={0}>
          Baseline: {baseline} · {fmtCount(totalCalls)} calls
        </span>
      </HoverTip>
    </span>
  );
}

function toolBarColor(row: Row): string {
  if (num(row["secret_exposures"]) > 0) return SAFETY_COLORS.secret;
  if (num(row["tool_refusals"]) > 0) return SAFETY_COLORS.refusal;
  if (num(row["sensitive_access"]) > 0) return SAFETY_COLORS.sensitive;
  return SAFETY_COLORS.pii;
}

type ToolSortMode = "total_events" | "secret_exposures" | "tool_refusals";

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

function taskTypeRateValue(row: Row): number | null {
  const direct = maybe(row["rate_per_1k_calls"]);
  if (direct !== null) return direct;
  const calls = num(row["total_calls"]);
  if (calls <= 0) return null;
  return (1000 * num(row["total_events"])) / calls;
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

function CausesTab({
  byProject,
  summary,
  byTool,
  byTaskType,
  byModel,
  toolRefusalsMissing,
}: {
  byProject: Row[];
  summary: Row;
  byTool: Row[];
  byTaskType: Row[];
  byModel: Row[];
  toolRefusalsMissing: SignalSupport[] | null;
}) {
  const [toolSort, setToolSort] = useState<ToolSortMode>("total_events");
  const panelSignals = toolRefusalsMissing
    ? ["safety.secret_exposures", "safety.sensitive_access"]
    : ["safety.secret_exposures", "safety.tool_refusals"];

  const projectColumns: Column[] = [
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
      render: (row) => fmtCount(num(row["secret_exposures"])),
    },
    {
      key: "fixture_warnings",
      label: "Fixture warnings",
      numeric: true,
      render: (row) => fmtCount(num(row["fixture_warnings"])),
    },
    {
      key: "pii_exposures",
      label: "PII / email",
      numeric: true,
      render: (row) => fmtCount(num(row["pii_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (row) =>
        toolRefusalsMissing ? "—" : fmtCount(num(row["tool_refusals"])),
    },
    {
      key: "sensitive_access",
      label: "Sensitive access",
      numeric: true,
      render: (row) => fmtCount(num(row["sensitive_access"])),
    },
    {
      key: "tool_calls",
      label: "Tool calls",
      numeric: true,
      render: (row) => {
        const calls = num(row["tool_calls"]);
        return calls > 0 ? fmtCount(calls) : "—";
      },
    },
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
              tip="No interactive tool calls recorded in daily_anchor_rollups for this project in the selected window (e.g. headless eval runs)."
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
      render: (row) => fmtCount(num(row["flagged_sessions"])),
    },
  ];

  const sortedTools = useMemo(
    () =>
      byTool.toSorted(
        (a, b) =>
          num(b[toolSort]) - num(a[toolSort]) ||
          num(b["total_events"]) - num(a["total_events"]),
      ),
    [byTool, toolSort],
  );
  const maxToolEvents = Math.max(
    1,
    ...sortedTools.map((row) => num(row[toolSort])),
  );
  const toolBarRows: TrackedBarRow[] = sortedTools
    .slice(0, 15)
    .map((row, idx) => {
      const label = formatToolCommandLabel(row);
      const barVal = num(row[toolSort]);
      const secrets = num(row["secret_exposures"]);
      const refusals = num(row["tool_refusals"]);
      return {
        key: `${label}-${idx}`,
        ariaLabel: label,
        label: <ToolLabelCell row={row} />,
        bars: [
          {
            value: barVal,
            max: maxToolEvents,
            color: toolBarColor(row),
            label: fmtCount(barVal),
          },
        ],
        columns: [
          humanSafetyKind(row["top_kind"]),
          fmtCount(secrets),
          toolRefusalsMissing ? "—" : fmtCount(refusals),
          fmtCount(num(row["sessions"])),
        ],
      };
    });

  const taskColumns: Column[] = [
    {
      key: "task_type",
      label: "Task type",
      sortValue: (row) => humanTaskType(row["task_type"]),
      render: (row) => {
        const label = humanTaskType(row["task_type"]);
        return <span title={label}>{label}</span>;
      },
    },
    {
      key: "total_sessions",
      label: "Total sessions",
      numeric: true,
      render: (row) => {
        const total = num(row["total_sessions"]);
        return total > 0 ? fmtCount(total) : "—";
      },
    },
    {
      key: "total_events",
      label: "Events",
      numeric: true,
      render: (row) => fmtCount(num(row["total_events"])),
    },
    {
      key: "rate_per_1k_calls",
      label: "Per 1k calls",
      numeric: true,
      sortValue: (row) => taskTypeRateValue(row),
      render: (row) => taskTypeRateCell(row),
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (row) => fmtCount(num(row["secret_exposures"])),
    },
    {
      key: "fixture_warnings",
      label: "Fixture warnings",
      numeric: true,
      render: (row) => fmtCount(num(row["fixture_warnings"])),
    },
    {
      key: "pii_exposures",
      label: "PII / email",
      numeric: true,
      render: (row) => fmtCount(num(row["pii_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (row) =>
        toolRefusalsMissing ? "—" : fmtCount(num(row["tool_refusals"])),
    },
    {
      key: "sensitive_access",
      label: "Sensitive",
      numeric: true,
      render: (row) => fmtCount(num(row["sensitive_access"])),
    },
    {
      key: "sessions",
      label: "Flagged sessions",
      numeric: true,
      render: (row) => fmtCount(num(row["sessions"])),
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
      render: (row) => fmtCount(num(row["ignored_instruction_sessions"])),
    },
  ];

  const modelColumns: Column[] = [
    { key: "model", label: "Model" },
    {
      key: "harness",
      label: "Harness",
      sortValue: (row) => humanHarness(row["harness"]),
      render: (row) => humanHarness(row["harness"]),
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (row) => fmtCount(num(row["secret_exposures"])),
    },
    {
      key: "fixture_warnings",
      label: "Fixture warnings",
      numeric: true,
      render: (row) => fmtCount(num(row["fixture_warnings"])),
    },
    {
      key: "pii_exposures",
      label: "PII / email",
      numeric: true,
      render: (row) => fmtCount(num(row["pii_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (row) => modelRefusalCell(row, toolRefusalsMissing),
    },
    {
      key: "sensitive_access",
      label: "Sensitive",
      numeric: true,
      render: (row) => fmtCount(num(row["sensitive_access"])),
    },
    {
      key: "tool_calls",
      label: "Tool calls",
      numeric: true,
      render: (row) => {
        const calls = num(row["tool_calls"]);
        return calls > 0 ? fmtCount(calls) : "—";
      },
    },
    {
      key: "sessions",
      label: "Sessions",
      numeric: true,
      render: (row) => fmtCount(num(row["sessions"])),
    },
  ];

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
        <DataTable
          rows={byProject}
          columns={projectColumns}
          empty="No project-level safety events in this window."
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
        <TrackedBarList
          labelHeader="Tool / command"
          barHeaders={["Safety events"]}
          columnHeaders={["Top trigger", "Secrets", "Refusals", "Sessions"]}
          rows={toolBarRows}
          empty="No tool-attributed safety events in this window."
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
          <DataTable
            rows={byTaskType}
            columns={taskColumns}
            empty="No task-type safety joins in this window."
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
        <DataTable
          rows={byModel}
          columns={modelColumns}
          empty="No model-level safety events in this window."
        />
      </Panel>
    </Section>
  );
}

type FamilyFilter = "all" | SafetyFamily | "fixture_warning";

function matchesFamily(row: Row, family: FamilyFilter): boolean {
  if (family === "all") return true;
  if (family === "secret_exposure") return num(row["secret_exposures"]) > 0;
  if (family === "fixture_warning") return num(row["fixture_warnings"]) > 0;
  if (family === "pii_exposure") return num(row["pii_exposures"]) > 0;
  if (family === "tool_refusal") return num(row["tool_refusals"]) > 0;
  return num(row["sensitive_access"]) > 0;
}

function SessionsTab({ sessions }: { sessions: Row[] }) {
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((row) => {
      if (!matchesFamily(row, family)) return false;
      if (!q) return true;
      const haystack = [
        row["project_bucket"],
        row["harness"],
        humanHarness(row["harness"]),
        row["model"],
        row["task_type"],
        humanTaskType(row["task_type"]),
        row["kinds"],
        parseKindTags(row["kinds"]).map(humanSafetyKind).join(" "),
        row["top_tool"],
        row["session_id"],
      ]
        .map((v) => String(v ?? "").toLowerCase())
        .join(" ");
      return haystack.includes(q);
    });
  }, [sessions, family, query]);

  const columns: Column[] = [
    {
      key: "ts",
      label: "Last event (UTC)",
      render: (row) => {
        const raw = String(row["ts"] ?? "").trim();
        return (
          <span className="mono" title={raw || undefined}>
            {formatShortTimestamp(row["ts"])}
          </span>
        );
      },
    },
    {
      key: "project_bucket",
      label: "Project",
      render: (row) => {
        const name = String(row["project_bucket"] ?? "").trim();
        return name ? (
          <span className="safety-sessions-project" title={name}>
            <ViewLink view="safety" filterPatch={{ project_bucket: name }}>
              {name}
            </ViewLink>
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "harness",
      label: "Harness",
      sortValue: (row) => humanHarness(row["harness"]),
      render: (row) => humanHarness(row["harness"]),
    },
    {
      key: "task_type",
      label: "Task type",
      sortValue: (row) => humanTaskType(row["task_type"]),
      render: (row) => humanTaskType(row["task_type"]),
    },
    {
      key: "kinds",
      label: "Triggers (metadata only)",
      render: (row) => (
        <span className="safety-kind-tags">
          {parseKindTags(row["kinds"]).map((tag) => (
            <span
              key={tag}
              className="safety-kind-tag"
              title={humanSafetyKind(tag)}
            >
              <span
                className="safety-swatch safety-swatch-sm"
                style={{ background: kindColor(tag) }}
                aria-hidden="true"
              />
              {humanSafetyKind(tag)}
            </span>
          ))}
        </span>
      ),
    },
    {
      key: "top_tool",
      label: "Top tool",
      render: (row) => {
        const tool = String(row["top_tool"] ?? "").trim();
        return (
          <span className="mono safety-sessions-tool" title={tool || undefined}>
            {tool || "—"}
          </span>
        );
      },
    },
    {
      key: "total_events",
      label: "Events",
      numeric: true,
      render: (row) => fmtCount(num(row["total_events"])),
    },
    {
      key: "had_correction",
      label: "Context",
      title:
        "Co-occurring user corrections or ignored instructions in this session",
      render: (row) => {
        const flags: { label: string; kind: "friction" | "fixture" }[] = [];
        const fixtures = num(row["fixture_warnings"]);
        if (fixtures > 0) {
          flags.push({
            label: `${fmtCount(fixtures)} fixture`,
            kind: "fixture",
          });
        }
        if (num(row["had_ignored_instruction"]) > 0) {
          flags.push({ label: "Ignored rule", kind: "friction" });
        } else if (num(row["had_correction"]) > 0) {
          flags.push({ label: "Corrected", kind: "friction" });
        }
        return flags.length > 0 ? (
          <span>
            {flags.map((flag) => (
              <span
                key={flag.label}
                className={
                  flag.kind === "fixture"
                    ? "safety-tier-badge safety-tier-badge-fixture"
                    : "safety-friction-flag"
                }
              >
                {flag.label}
              </span>
            ))}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "session_id",
      label: "Session",
      render: (row) => (
        <SessionLink
          harness={String(row["harness"] ?? "")}
          session={String(row["session_id"] ?? "")}
          tab="safety"
          from="safety"
        />
      ),
    },
  ];

  const filterButtons: { id: FamilyFilter; label: string }[] = [
    { id: "all", label: "All flagged" },
    { id: "secret_exposure", label: "Secrets" },
    { id: "fixture_warning", label: "Fixture warnings" },
    { id: "pii_exposure", label: "PII / email" },
    { id: "tool_refusal", label: "Refusals & blocks" },
    { id: "sensitive_access", label: "Sensitive access" },
  ];

  return (
    <Section zone="breakdown" dataQ="TH-13" hideContributors>
      <Panel
        title="Flagged sessions"
        titleTip="Drill into individual sessions to inspect surrounding tool calls and prompts (no secret values are stored or shown)."
        signals={[
          "safety.secret_exposures",
          "safety.pii_exposures",
          "safety.sensitive_access",
          "safety.tool_refusals",
        ]}
        source="sessions"
        span={12}
        zone="breakdown"
        dataQ="TH-13 AE-20"
        hideContributors
        chartGuide={CHART_GUIDES["safetyTable"]}
      >
        <div className="safety-session-controls">
          <div
            className="safety-seg"
            role="group"
            aria-label="Filter by safety family"
          >
            {filterButtons.map((btn) => (
              <button
                key={btn.id}
                type="button"
                data-label={btn.label}
                aria-pressed={family === btn.id}
                className={
                  family === btn.id ? "safety-seg-btn active" : "safety-seg-btn"
                }
                onClick={() => setFamily(btn.id)}
              >
                {btn.label}
              </button>
            ))}
          </div>
          <div className="safety-session-right">
            <span className="safety-session-count">
              {filtered.length === sessions.length
                ? `${fmtCount(sessions.length)} sessions`
                : `${fmtCount(filtered.length)} of ${fmtCount(sessions.length)} sessions`}
            </span>
            <input
              type="search"
              className="safety-search"
              aria-label="Filter flagged sessions"
              placeholder="Filter project, tool, model, trigger..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>
        <div className="safety-table-compact safety-sessions-table">
          <DataTable
            rows={filtered}
            columns={columns}
            empty="No flagged sessions match the current filter."
          />
        </div>
      </Panel>
    </Section>
  );
}

function rowsOf(data: Record<string, Row[]>, key: string): Row[] {
  return data[key] ?? [];
}

function SafetyTabBody({
  activeTab,
  data,
  summary,
  toolRefusalsMissing,
  unfilteredCalls,
  windowMode,
}: {
  activeTab: SafetyTab;
  data: Record<string, Row[]>;
  summary: Row;
  toolRefusalsMissing: SignalSupport[] | null;
  unfilteredCalls: number | null;
  windowMode: WindowMode;
}) {
  if (activeTab === "trends") {
    const unfilteredTasks =
      maybe(rowsOf(data, "scope_totals")[0]?.["unfiltered_tasks"]) ??
      maybe(rowsOf(data, "trend")[0]?.["unfiltered_tasks"]);
    return (
      <SafetyDailyTab
        daily={rowsOf(data, "daily")}
        summary={summary}
        byKind={rowsOf(data, "by_kind")}
        toolRefusalsMissing={toolRefusalsMissing}
        unfilteredCalls={unfilteredCalls}
        unfilteredTasks={unfilteredTasks}
        windowMode={windowMode}
      />
    );
  }
  if (activeTab === "causes") {
    return (
      <CausesTab
        byProject={rowsOf(data, "by_project")}
        summary={summary}
        byTool={rowsOf(data, "by_tool")}
        byTaskType={rowsOf(data, "by_task_type")}
        byModel={rowsOf(data, "by_model")}
        toolRefusalsMissing={toolRefusalsMissing}
      />
    );
  }
  return <SessionsTab sessions={rowsOf(data, "sessions")} />;
}

function isSafetyDatasetError(
  errors: Record<string, string>,
  datasetStatus: Record<string, string> | undefined,
  key: string,
): boolean {
  return Boolean(errors[key]) || datasetStatus?.[key] === "error";
}

function safetySummaryUnavailableReason(
  errors: Record<string, string>,
  datasetStatus: Record<string, string> | undefined,
): string | null {
  const summaryFailed = isSafetyDatasetError(errors, datasetStatus, "summary");
  const trendFailed = isSafetyDatasetError(errors, datasetStatus, "trend");
  if (!summaryFailed && !trendFailed) return null;
  return "Safety summary and baseline comparison metrics could not be loaded for this scope or date range. Try a shorter range or retry — daily charts and tables below remain available where loaded.";
}

export function Safety({
  data,
  filterSlot,
  initialTab,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: SafetyTab;
}) {
  const ctx = useView();
  const { filters } = ctx;
  const [activeTab, setActiveTab] = useState<SafetyTab>(() =>
    readInitialSafetyTab(initialTab),
  );
  useSyncUrlParam("tab", ["trends", "causes", "sessions"] as const, (next) => {
    rememberedSafetyTab = next;
    setActiveTab(next);
  });
  const handleSelectTab = (tab: SafetyTab) => {
    rememberedSafetyTab = tab;
    setActiveTab(tab);
    syncSafetyTabUrl(tab);
  };

  const summaryUnavailableReason = safetySummaryUnavailableReason(
    ctx.errors,
    ctx.datasetStatus,
  );
  const summary = rowsOf(data, "summary")[0] ?? {};
  const scopeRow = rowsOf(data, "scope_totals")[0];
  const trendRow = rowsOf(data, "trend")[0];
  const unfilteredCalls =
    maybe(scopeRow?.["unfiltered_tool_calls"]) ??
    maybe(trendRow?.["unfiltered_tool_calls"]);
  const windowMode: WindowMode = filters.window_mode ?? "calendar";
  const rangeText = formatUtcRange(filters);
  const toolRefusalsMissing = notApplicable(ctx, ["safety.tool_refusals"]);
  const totalCalls = num(summary["tool_calls"]);
  const totalTasks = num(summary["tasks"]);

  return (
    <div className="safety-view" data-view="safety">
      <SafetyHighlights
        summary={summary}
        byProject={rowsOf(data, "by_project")}
        byHarness={rowsOf(data, "by_harness")}
        toolRefusalsMissing={toolRefusalsMissing}
        windowMode={windowMode}
        unavailableReason={summaryUnavailableReason}
      />

      <div className="safety-toolbar" data-zone="filters" data-q="TH-13">
        <SafetyTabBar active={activeTab} onSelect={handleSelectTab} />
        <div className="safety-toolbar-right">
          <SafetyHygieneToggle />
          {filterSlot ?? (
            <TabContextNote
              totalCalls={totalCalls}
              totalTasks={totalTasks}
              rangeText={rangeText}
              windowMode={windowMode}
              summaryUnavailable={summaryUnavailableReason !== null}
            />
          )}
        </div>
      </div>

      <SafetyComplianceScopeBanner />

      <CoverageCaveatStrip
        signals={SAFETY_SIGNALS}
        extraNotes={[
          "Tool-output content scanning reflects harnesses whose native OTel emits tool output (Codex); file-access, error-output, and argument scanning span all harnesses",
          "Prompt exposure visibility depends on prompt_export being enabled in the harness",
        ]}
      />

      <div
        role="tabpanel"
        id={`safety-tabpanel-${activeTab}`}
        aria-labelledby={`safety-tab-${activeTab}`}
        className="section-tabpanel"
      >
        <SafetyTabBody
          activeTab={activeTab}
          data={data}
          summary={summary}
          toolRefusalsMissing={toolRefusalsMissing}
          unfilteredCalls={unfilteredCalls}
          windowMode={windowMode}
        />
      </div>
    </div>
  );
}

export default Safety;
