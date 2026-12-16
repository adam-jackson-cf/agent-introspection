import { useState, type KeyboardEvent, type ReactNode } from "react";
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
  useSyncUrlParam,
  useView,
} from "../../components";
import {
  fmtCount,
  formatUtcRange,
  maybe,
  num,
  windowBaselineLabels,
} from "../../format";
import { notifyUrlSync } from "../../navigation/arrival-focus";
import { SafetyCausesTab } from "./causes-tab";
import { SafetyDailyTab } from "./daily";
import {
  SafetyFlaggedSessionsTab,
  normalizeSessionDrillFilter,
  type SessionDrillFilter,
} from "./flagged-sessions";
import { SafetyHighlights } from "./highlights";
import { describeActiveSafetyScope, isSafetyScopeNarrowed } from "./model";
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

function syncSafetyTabUrl(tab: SafetyTab, focusId?: string) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "causes") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  if (focusId) url.searchParams.set("focus", focusId);
  else url.searchParams.delete("focus");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  if (focusId) notifyUrlSync();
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
    <HoverTip align="right" underline={false} tip={HYGIENE_TIP}>
      <div
        className="safety-seg safety-toolbar-seg"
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
  sessionFilter,
  focusTrigger,
  onOpenSessions,
}: {
  activeTab: SafetyTab;
  data: Record<string, Row[]>;
  summary: Row;
  toolRefusalsMissing: SignalSupport[] | null;
  unfilteredCalls: number | null;
  windowMode: WindowMode;
  sessionFilter: SessionDrillFilter;
  focusTrigger: number;
  onOpenSessions: (filter: string | SessionDrillFilter) => void;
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
      <SafetyCausesTab
        byProject={rowsOf(data, "by_project")}
        summary={summary}
        byTool={rowsOf(data, "by_tool")}
        byTaskType={rowsOf(data, "by_task_type")}
        byModel={rowsOf(data, "by_model")}
        toolRefusalsMissing={toolRefusalsMissing}
        onOpenSessions={onOpenSessions}
      />
    );
  }
  return (
    <SafetyFlaggedSessionsTab
      sessions={rowsOf(data, "sessions")}
      initialFilter={sessionFilter}
      focusTrigger={focusTrigger}
    />
  );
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
  const [sessionFilter, setSessionFilter] = useState<SessionDrillFilter>({
    query: "",
  });
  const [focusTrigger, setFocusTrigger] = useState(0);
  useSyncUrlParam("tab", ["trends", "causes", "sessions"] as const, (next) => {
    rememberedSafetyTab = next;
    setActiveTab(next);
  });
  const handleSelectTab = (tab: SafetyTab) => {
    rememberedSafetyTab = tab;
    setActiveTab(tab);
    syncSafetyTabUrl(tab);
  };
  const handleOpenSessions = (next: string | SessionDrillFilter) => {
    setSessionFilter(normalizeSessionDrillFilter(next));
    setFocusTrigger((n) => n + 1);
    rememberedSafetyTab = "sessions";
    setActiveTab("sessions");
    syncSafetyTabUrl("sessions", "safety-flagged-sessions");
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
          {filterSlot ?? (
            <TabContextNote
              totalCalls={totalCalls}
              totalTasks={totalTasks}
              rangeText={rangeText}
              windowMode={windowMode}
              summaryUnavailable={summaryUnavailableReason !== null}
            />
          )}
          <SafetyHygieneToggle />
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
          sessionFilter={sessionFilter}
          focusTrigger={focusTrigger}
          onOpenSessions={handleOpenSessions}
        />
      </div>
    </div>
  );
}

export default Safety;
