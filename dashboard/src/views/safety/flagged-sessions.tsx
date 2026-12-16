import { useEffect, useMemo, useState } from "react";
import type { Row } from "../../contracts";
import { Panel, Section, SessionLink, ViewLink } from "../../components";
import { fmtCount, num } from "../../format";
import { useArrivalFocus } from "../../navigation/arrival-focus";
import {
  ExpandableDataTable,
  type RichColumn,
} from "../../visualizations/expandable-table";
import { CHART_GUIDES } from "../chart-guides";
import {
  formatShortTimestamp,
  humanHarness,
  humanSafetyKind,
  humanTaskType,
  parseKindTags,
  type SafetyFamily,
} from "./model";
import {
  matchesSessionToolFilter,
  normalizeSessionDrillFilter,
  SafetyTriggerLegend,
  SafetyTriggerSwatches,
  type SessionDrillFilter,
} from "./trigger-legend";

export { normalizeSessionDrillFilter, type SessionDrillFilter };

export type FamilyFilter = "all" | SafetyFamily | "fixture_warning";

function matchesFamily(row: Row, family: FamilyFilter): boolean {
  if (family === "all") return true;
  if (family === "secret_exposure") return num(row["secret_exposures"]) > 0;
  if (family === "fixture_warning") return num(row["fixture_warnings"]) > 0;
  if (family === "pii_exposure") return num(row["pii_exposures"]) > 0;
  if (family === "tool_refusal") return num(row["tool_refusals"]) > 0;
  return num(row["sensitive_access"]) > 0;
}

function renderSessionContextFlags(row: Row) {
  const flags: { label: string; kind: "friction" | "fixture" }[] = [];
  const fixtures = num(row["fixture_warnings"]);
  if (fixtures > 0) {
    flags.push({ label: `${fmtCount(fixtures)} fixture`, kind: "fixture" });
  }
  if (num(row["had_ignored_instruction"]) > 0) {
    flags.push({ label: "Ignored rule", kind: "friction" });
  } else if (num(row["had_correction"]) > 0) {
    flags.push({ label: "Corrected", kind: "friction" });
  }
  if (flags.length === 0) return "—";
  return (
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
  );
}

const FLAGGED_SESSION_COLUMNS: RichColumn[] = [
  {
    key: "ts",
    label: "Last event (UTC)",
    headerTip:
      "Most recent safety event timestamp recorded in this session (UTC).",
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
    headerTip: "Repository or project bucket attributed to this session.",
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
    key: "task_type",
    label: "Task type",
    headerTip:
      "Primary classified workflow type for the tasks in this session.",
    sortValue: (row) => humanTaskType(row["task_type"]),
    render: (row) => {
      const label = humanTaskType(row["task_type"]);
      return <span title={label}>{label}</span>;
    },
  },
  {
    key: "kinds",
    label: "Triggers",
    headerTip:
      "Safety families detected in this session (hover any coloured square for the exact trigger kind).",
    render: (row) => (
      <SafetyTriggerSwatches
        rawKinds={row["kinds"]}
        fixtureWarnings={num(row["fixture_warnings"])}
      />
    ),
  },
  {
    key: "top_tool",
    label: "Top tool",
    headerTip:
      "The tool or shell command most frequently involved in safety events during this session.",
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
    headerTip:
      "Total safety events (exposures, refusals, and sensitive touches) recorded in this session.",
    render: (row) => fmtCount(num(row["total_events"])),
  },
  {
    key: "had_correction",
    label: "Context",
    headerTip:
      "Co-occurring session signals: user corrections, ignored instructions, or test-fixture warnings firing in the same session.",
    render: renderSessionContextFlags,
  },
  {
    key: "session_id",
    label: "Session",
    headerTip:
      "Open the session inspector on its Safety tab to review individual events and redacted context.",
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

const FAMILY_OPTIONS: readonly { id: FamilyFilter; label: string }[] = [
  { id: "all", label: "All flagged" },
  { id: "secret_exposure", label: "Secrets" },
  { id: "fixture_warning", label: "Fixture warnings" },
  { id: "pii_exposure", label: "PII / email" },
  { id: "tool_refusal", label: "Refusals & blocks" },
  { id: "sensitive_access", label: "Sensitive access" },
];

function sessionToolLabels(row: Row): string {
  const labels = row["tool_labels"];
  return Array.isArray(labels) ? labels.map(String).join(" ") : "";
}

function resolveInitialToolFilter(
  filter?: SessionDrillFilter | undefined,
): { key: string; label: string } | null {
  if (!filter?.toolKey) return null;
  return { key: filter.toolKey, label: filter.toolLabel || filter.toolKey };
}

export function SafetyFlaggedSessionsTab({
  sessions,
  initialQuery = "",
  initialFilter,
  focusTrigger = 0,
}: {
  sessions: Row[];
  initialQuery?: string;
  initialFilter?: SessionDrillFilter | undefined;
  focusTrigger?: number;
}) {
  const effectiveQuery = initialFilter ? initialFilter.query : initialQuery;
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [query, setQuery] = useState(effectiveQuery);
  const [toolFilter, setToolFilter] = useState<{
    key: string;
    label: string;
  } | null>(() => resolveInitialToolFilter(initialFilter));
  useEffect(() => {
    setQuery(effectiveQuery);
    setToolFilter(resolveInitialToolFilter(initialFilter));
  }, [effectiveQuery, initialFilter, focusTrigger]);
  useArrivalFocus(
    true,
    `${focusTrigger}:${effectiveQuery}:${initialFilter?.toolKey ?? ""}`,
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((row) => {
      if (!matchesFamily(row, family)) return false;
      if (
        toolFilter &&
        !matchesSessionToolFilter(row, toolFilter.key, toolFilter.label)
      ) {
        return false;
      }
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
        sessionToolLabels(row),
        row["session_id"],
      ]
        .map((v) => String(v ?? "").toLowerCase())
        .join(" ");
      return haystack.includes(q);
    });
  }, [sessions, family, query, toolFilter]);

  return (
    <Section zone="breakdown" dataQ="TH-13" hideContributors>
      <Panel
        id="safety-flagged-sessions"
        title="Flagged sessions"
        titleTip="Drill into individual sessions to inspect surrounding tool calls and redacted context (no raw secret values are stored)."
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
        <div className="ui-filter-bar">
          <div className="ui-filter-inputs">
            <input
              type="search"
              className="ui-filter-search"
              aria-label="Filter flagged sessions"
              placeholder="Search project, tool, model, trigger..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <select
              className={
                family !== "all"
                  ? "ui-filter-select is-active"
                  : "ui-filter-select"
              }
              aria-label="Filter by safety family"
              value={family}
              onChange={(e) => setFamily(e.target.value as FamilyFilter)}
            >
              {FAMILY_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            {toolFilter && (
              <span className="safety-tool-chip">
                <span>
                  Tool: <strong className="mono">{toolFilter.label}</strong>
                </span>
                <button
                  type="button"
                  className="safety-tool-chip-clear"
                  aria-label={`Clear tool filter ${toolFilter.label}`}
                  onClick={() => setToolFilter(null)}
                >
                  ×
                </button>
              </span>
            )}
          </div>
          <span className="safety-session-count">
            {filtered.length === sessions.length
              ? `${fmtCount(sessions.length)} sessions`
              : `${fmtCount(filtered.length)} of ${fmtCount(sessions.length)} sessions`}
          </span>
        </div>
        <SafetyTriggerLegend />
        <div className="safety-table-compact safety-sessions-table">
          <ExpandableDataTable
            rows={filtered}
            columns={FLAGGED_SESSION_COLUMNS}
            empty="No flagged sessions match the current filter."
          />
        </div>
      </Panel>
    </Section>
  );
}
