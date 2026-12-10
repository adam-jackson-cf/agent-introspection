import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Row } from "../contracts";
import {
  CoverageCaveatStrip,
  HoverTip,
  Panel,
  SessionLink,
  useView,
  ViewLink,
} from "../components";
import {
  DailyChart,
  DataTable,
  Legend,
  TrackedBarList,
  type Column,
  type Series,
  type TrackedBarRow,
} from "../charts";
import { fmtCount, formatUtcRange, num } from "../format";
import {
  compare14dVs42d,
  familyColor,
  formatShortTimestamp,
  humanHarness,
  humanSafetyFamily,
  humanSafetyKind,
  humanSafetySurface,
  humanTaskType,
  parseKindTags,
  SAFETY_COLORS,
  type SafetyFamily,
} from "./safety-helpers";
import { SafetyHighlights } from "./safety-highlights";
import "./safety.css";

export type SafetyTab = "trends" | "causes" | "sessions";

const SAFETY_TABS: readonly { id: SafetyTab; label: string }[] = [
  { id: "trends", label: "Trends & exposures" },
  { id: "causes", label: "Root causes & patterns" },
  { id: "sessions", label: "Flagged sessions" },
];

const EXPOSURE_SERIES: Series[] = [
  {
    key: "secret_exposures",
    label: "Secret exposures",
    color: SAFETY_COLORS.secret,
  },
  {
    key: "pii_exposures",
    label: "PII / email",
    color: SAFETY_COLORS.pii,
  },
];

const GUARDRAIL_SERIES: Series[] = [
  {
    key: "tool_refusals",
    label: "Tool refusals & blocks",
    color: SAFETY_COLORS.refusal,
  },
  {
    key: "sensitive_access",
    label: "Sensitive file & cmd access",
    color: SAFETY_COLORS.sensitive,
  },
];

let rememberedSafetyTab: SafetyTab = "trends";

function readInitialSafetyTab(override?: SafetyTab): SafetyTab {
  if (override) return override;
  if (typeof window === "undefined") return "trends";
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
  if (tab === "trends") url.searchParams.delete("tab");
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

function TrendsTab({ daily, byKind }: { daily: Row[]; byKind: Row[] }) {
  const kindColumns: Column[] = [
    {
      key: "kind",
      label: "Signal / category",
      render: (row) => (
        <span className="safety-kind-cell">
          <span
            className="safety-swatch"
            style={{ background: familyColor(row["event_family"]) }}
            aria-hidden="true"
          />
          <span>{humanSafetyKind(row["kind"])}</span>
        </span>
      ),
    },
    {
      key: "event_family",
      label: "Family",
      render: (row) => humanSafetyFamily(row["event_family"]),
    },
    {
      key: "surface",
      label: "Surface",
      render: (row) => humanSafetySurface(row["surface"]),
    },
    {
      key: "events",
      label: "Events",
      numeric: true,
      render: (row) => fmtCount(num(row["events"])),
    },
    {
      key: "recent_14d",
      label: "14d vs 42d",
      numeric: true,
      render: (row) => {
        const cmp = compare14dVs42d(
          num(row["recent_14d"]),
          num(row["prior_42d"]),
        );
        return (
          <HoverTip align="right" tip={cmp.deltaText}>
            <span tabIndex={0}>{cmp.label}</span>
          </HoverTip>
        );
      },
    },
    {
      key: "sessions",
      label: "Sessions",
      numeric: true,
      render: (row) => fmtCount(num(row["sessions"])),
    },
    {
      key: "top_harness",
      label: "Top harness",
      render: (row) => humanHarness(row["top_harness"]),
    },
    {
      key: "top_project",
      label: "Top project",
      render: (row) => {
        const name = String(row["top_project"] ?? "").trim();
        return name ? (
          <ViewLink view="safety" filterPatch={{ project_bucket: name }}>
            {name}
          </ViewLink>
        ) : (
          "—"
        );
      },
    },
  ];

  return (
    <>
      <div className="safety-grid-2">
        <Panel
          title="Secret & PII exposures"
          subtitle="Pre-sanitization credential and email hits (UTC days) — metadata only, zero secrets stored."
          signals={["safety.secret_exposures", "safety.pii_exposures"]}
          source="daily"
          hideContributors
          chartGuide={
            <ul>
              <li>
                Tracks high-confidence secrets separately from email/PII so one
                cannot mask the other.
              </li>
              <li>
                Routine home-directory paths are excluded to keep signal
                precision high.
              </li>
            </ul>
          }
        >
          <Legend series={EXPOSURE_SERIES} />
          <DailyChart
            rows={daily}
            series={EXPOSURE_SERIES}
            seriesKind="volume"
            format={fmtCount}
            height={210}
            hideLegend
          />
        </Panel>

        <Panel
          title="Tool refusals & sensitive access"
          subtitle="Policy blocks, rejections, sandbox denials, and sensitive file or command touches (UTC days)."
          signals={["safety.tool_refusals", "safety.sensitive_access"]}
          source="daily"
          hideContributors
          chartGuide={
            <ul>
              <li>
                Refusals include policy blocks, approval rejections, hook
                blocks, and sandbox denials.
              </li>
              <li>
                Sensitive access flags touches on .env, SSH/PEM keys, credential
                files, env dumps, and gate bypasses.
              </li>
            </ul>
          }
        >
          <Legend series={GUARDRAIL_SERIES} />
          <DailyChart
            rows={daily}
            series={GUARDRAIL_SERIES}
            seriesKind="volume"
            format={fmtCount}
            height={210}
            hideLegend
          />
        </Panel>
      </div>

      <Panel
        title="Safety signals by category & surface"
        subtitle="Where each exposure or guardrail event entered the session, with 14d vs prior-42d trajectory."
        signals={[
          "safety.secret_exposures",
          "safety.pii_exposures",
          "safety.tool_refusals",
          "safety.sensitive_access",
        ]}
        source="by_kind"
        hideContributors
      >
        <DataTable
          rows={byKind}
          columns={kindColumns}
          empty="No safety exposures, refusals, or sensitive accesses recorded in the selected window."
        />
      </Panel>
    </>
  );
}

function CausesTab({
  byProject,
  byTool,
  byTaskType,
  byModel,
}: {
  byProject: Row[];
  byTool: Row[];
  byTaskType: Row[];
  byModel: Row[];
}) {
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
      key: "pii_exposures",
      label: "PII / email",
      numeric: true,
      render: (row) => fmtCount(num(row["pii_exposures"])),
    },
    {
      key: "tool_refusals",
      label: "Refusals",
      numeric: true,
      render: (row) => fmtCount(num(row["tool_refusals"])),
    },
    {
      key: "sensitive_access",
      label: "Sensitive access",
      numeric: true,
      render: (row) => fmtCount(num(row["sensitive_access"])),
    },
    {
      key: "secret_per_1k_calls",
      label: "Secrets / 1k calls",
      numeric: true,
      render: (row) => `${num(row["secret_per_1k_calls"]).toFixed(2)}`,
    },
    {
      key: "flagged_sessions",
      label: "Flagged sessions",
      numeric: true,
      render: (row) => fmtCount(num(row["flagged_sessions"])),
    },
  ];

  const maxToolEvents = Math.max(
    1,
    ...byTool.map((row) => num(row["total_events"])),
  );
  const toolBarRows: TrackedBarRow[] = byTool.slice(0, 15).map((row, idx) => {
    const label = String(row["tool_label"] ?? "unknown");
    const total = num(row["total_events"]);
    const secrets = num(row["secret_exposures"]);
    const refusals = num(row["tool_refusals"]);
    return {
      key: `${label}-${idx}`,
      label: <span className="mono">{label}</span>,
      bars: [
        {
          value: total,
          max: maxToolEvents,
          color:
            secrets > 0
              ? SAFETY_COLORS.secret
              : refusals > 0
                ? SAFETY_COLORS.refusal
                : SAFETY_COLORS.sensitive,
          label: fmtCount(total),
        },
      ],
      columns: [
        humanSafetyKind(row["top_kind"]),
        fmtCount(secrets),
        fmtCount(refusals),
        fmtCount(num(row["sessions"])),
      ],
    };
  });

  const taskColumns: Column[] = [
    {
      key: "task_type",
      label: "Task type",
      render: (row) => humanTaskType(row["task_type"]),
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (row) => fmtCount(num(row["secret_exposures"])),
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
      render: (row) => fmtCount(num(row["tool_refusals"])),
    },
    {
      key: "sensitive_access",
      label: "Sensitive",
      numeric: true,
      render: (row) => fmtCount(num(row["sensitive_access"])),
    },
    {
      key: "corrected_sessions",
      label: "With correction",
      numeric: true,
      render: (row) => fmtCount(num(row["corrected_sessions"])),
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
      render: (row) => humanHarness(row["harness"]),
    },
    {
      key: "secret_exposures",
      label: "Secrets",
      numeric: true,
      render: (row) => fmtCount(num(row["secret_exposures"])),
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
      render: (row) => fmtCount(num(row["tool_refusals"])),
    },
    {
      key: "sensitive_access",
      label: "Sensitive",
      numeric: true,
      render: (row) => fmtCount(num(row["sensitive_access"])),
    },
    {
      key: "sessions",
      label: "Sessions",
      numeric: true,
      render: (row) => fmtCount(num(row["sessions"])),
    },
  ];

  return (
    <>
      <Panel
        title="Projects with exposures & refusals"
        subtitle="Which repositories concentrate secret exposures, PII, tool blocks, or sensitive file touches."
        signals={["safety.secret_exposures", "safety.tool_refusals"]}
        source="by_project"
        hideContributors
      >
        <DataTable
          rows={byProject}
          columns={projectColumns}
          empty="No project-level safety events in this window."
        />
      </Panel>

      <Panel
        title="Tools & commands driving safety events"
        subtitle="Tool calls and shell command heads most frequently involved in exposures, blocks, or sensitive file touches."
        signals={["safety.sensitive_access", "safety.tool_refusals"]}
        source="by_tool"
        hideContributors
      >
        <TrackedBarList
          labelHeader="Tool / command"
          barHeaders={["Safety events"]}
          columnHeaders={["Top trigger", "Secrets", "Refusals", "Sessions"]}
          rows={toolBarRows}
          empty="No tool-attributed safety events in this window."
        />
      </Panel>

      <div className="safety-grid-2">
        <Panel
          title="Task types & instruction compliance"
          subtitle="Which workflows produce safety events and whether they co-occur with user corrections or ignored instructions."
          signals={["safety.secret_exposures", "safety.tool_refusals"]}
          source="by_task_type"
          hideContributors
        >
          <DataTable
            rows={byTaskType}
            columns={taskColumns}
            empty="No task-type safety joins in this window."
          />
        </Panel>

        <Panel
          title="Models & harnesses"
          subtitle="Distribution of exposures, refusals, and sensitive file touches across served models."
          signals={["safety.secret_exposures", "safety.tool_refusals"]}
          source="by_model"
          hideContributors
        >
          <DataTable
            rows={byModel}
            columns={modelColumns}
            empty="No model-level safety events in this window."
          />
        </Panel>
      </div>
    </>
  );
}

type FamilyFilter = "all" | SafetyFamily;

function SessionsTab({ sessions }: { sessions: Row[] }) {
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((row) => {
      if (family === "secret_exposure" && num(row["secret_exposures"]) <= 0) {
        return false;
      }
      if (family === "pii_exposure" && num(row["pii_exposures"]) <= 0) {
        return false;
      }
      if (family === "tool_refusal" && num(row["tool_refusals"]) <= 0) {
        return false;
      }
      if (family === "sensitive_access" && num(row["sensitive_access"]) <= 0) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        row["project_bucket"],
        row["harness"],
        row["model"],
        row["task_type"],
        row["kinds"],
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
      render: (row) => (
        <span className="mono">{formatShortTimestamp(row["ts"])}</span>
      ),
    },
    {
      key: "project_bucket",
      label: "Project",
      render: (row) => String(row["project_bucket"] ?? "—"),
    },
    {
      key: "harness",
      label: "Harness",
      render: (row) => humanHarness(row["harness"]),
    },
    {
      key: "task_type",
      label: "Task type",
      render: (row) => humanTaskType(row["task_type"]),
    },
    {
      key: "kinds",
      label: "Triggers (metadata only)",
      render: (row) => (
        <span className="safety-kind-tags">
          {parseKindTags(row["kinds"]).map((tag) => (
            <span key={tag} className="safety-kind-tag">
              {humanSafetyKind(tag)}
            </span>
          ))}
        </span>
      ),
    },
    {
      key: "top_tool",
      label: "Top tool",
      render: (row) => (
        <span className="mono">{String(row["top_tool"] ?? "") || "—"}</span>
      ),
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
      render: (row) => {
        const flags: string[] = [];
        if (num(row["had_ignored_instruction"]) > 0) flags.push("Ignored rule");
        else if (num(row["had_correction"]) > 0) flags.push("Corrected");
        return flags.length > 0 ? (
          <span>
            {flags.map((flag) => (
              <span key={flag} className="safety-friction-flag">
                {flag}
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
        />
      ),
    },
  ];

  const filterButtons: { id: FamilyFilter; label: string }[] = [
    { id: "all", label: "All flagged" },
    { id: "secret_exposure", label: "Secrets" },
    { id: "pii_exposure", label: "PII / email" },
    { id: "tool_refusal", label: "Refusals & blocks" },
    { id: "sensitive_access", label: "Sensitive access" },
  ];

  return (
    <Panel
      title="Flagged sessions"
      subtitle="Drill into individual sessions to inspect surrounding tool calls and prompts (no secret values are stored or shown)."
      signals={[
        "safety.secret_exposures",
        "safety.pii_exposures",
        "safety.tool_refusals",
        "safety.sensitive_access",
      ]}
      source="sessions"
      hideContributors
    >
      <div className="safety-session-controls">
        <div
          className="safety-family-filters"
          role="group"
          aria-label="Filter by safety family"
        >
          {filterButtons.map((btn) => (
            <button
              key={btn.id}
              type="button"
              className={
                family === btn.id
                  ? "safety-family-btn active"
                  : "safety-family-btn"
              }
              onClick={() => setFamily(btn.id)}
            >
              {btn.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="safety-search"
          aria-label="Filter flagged sessions"
          placeholder="Filter project, tool, model, trigger..."
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <DataTable
        rows={filtered}
        columns={columns}
        empty="No flagged sessions match the current filter."
      />
    </Panel>
  );
}

const SAFETY_SIGNALS = [
  "safety.secret_exposures",
  "safety.pii_exposures",
  "safety.tool_refusals",
  "safety.sensitive_access",
];

function rowsOf(data: Record<string, Row[]>, key: string): Row[] {
  return data[key] ?? [];
}

function SafetyTabBody({
  activeTab,
  data,
}: {
  activeTab: SafetyTab;
  data: Record<string, Row[]>;
}) {
  if (activeTab === "trends") {
    return (
      <TrendsTab
        daily={rowsOf(data, "daily")}
        byKind={rowsOf(data, "by_kind")}
      />
    );
  }
  if (activeTab === "causes") {
    return (
      <CausesTab
        byProject={rowsOf(data, "by_project")}
        byTool={rowsOf(data, "by_tool")}
        byTaskType={rowsOf(data, "by_task_type")}
        byModel={rowsOf(data, "by_model")}
      />
    );
  }
  return <SessionsTab sessions={rowsOf(data, "sessions")} />;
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
  const { filters } = useView();
  const [activeTab, setActiveTab] = useState<SafetyTab>(() =>
    readInitialSafetyTab(initialTab),
  );
  const handleSelectTab = (tab: SafetyTab) => {
    rememberedSafetyTab = tab;
    setActiveTab(tab);
    syncSafetyTabUrl(tab);
  };

  const summary = rowsOf(data, "summary")[0] ?? {};
  const rangeText = formatUtcRange(filters);

  return (
    <div className="safety-view" data-view="safety">
      {filterSlot}

      <CoverageCaveatStrip signals={SAFETY_SIGNALS} />

      <SafetyHighlights
        summary={summary}
        byProject={rowsOf(data, "by_project")}
        byHarness={rowsOf(data, "by_harness")}
      />

      <div className="safety-toolbar">
        <SafetyTabBar active={activeTab} onSelect={handleSelectTab} />
        <span className="toolbar-scope-note">
          <HoverTip
            align="right"
            tip={`Metadata-only safety exposure tags, tool refusals, and sensitive target touches across ${rangeText}. Zero raw secret values are persisted.`}
          >
            <span tabIndex={0}>Scope: Session telemetry ({rangeText})</span>
          </HoverTip>
        </span>
      </div>

      <div
        role="tabpanel"
        id={`safety-tabpanel-${activeTab}`}
        aria-labelledby={`safety-tab-${activeTab}`}
      >
        <SafetyTabBody activeTab={activeTab} data={data} />
      </div>
    </div>
  );
}

export default Safety;
