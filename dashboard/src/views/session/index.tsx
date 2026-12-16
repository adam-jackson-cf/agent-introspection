import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  isHarness,
  type Registry,
  type Row,
  type SessionPageResponse,
  type SessionResponse,
  type ViewId,
} from "../../contracts";
import { displayHarnessLabel, HoverTip, ViewLink } from "../../components";
import { enabledHarnesses } from "../../harness-scope";
import {
  buildSessionPageUrl,
  computeSessionSummary,
  matchesCallFilters,
  matchesSignalFilters,
  readInitialCallOutcome,
  readInitialFromView,
  readInitialSelectedTurn,
  readInitialSessionTab,
  resolvePaginatedView,
  SESSION_TABS,
  sessionRows,
  sessionTurnCoverage,
  signalTypeOf,
  syncSessionUrlState,
  turnTimeBounds,
  VIEW_TITLES,
  type PaginatedState,
  type SessionTab,
} from "./model";
import { SessionHighlights, SessionIdentityStrip } from "./highlights";
import { SessionTrajectoryTab } from "./trajectory";
import { SessionUsageTab } from "./usage";
import { SessionCallsTab, SessionSignalsTab } from "./events";
import { findTurnForTimestamp, SessionSafetyTab } from "./safety";
import "./styles.css";

export type { SessionTab };

function isInitialPageScope(
  needsServer: boolean,
  offset: number,
  filters: readonly string[],
): boolean {
  return !needsServer || (offset === 0 && filters.every((val) => val === ""));
}

function matchesSafetyTier(row: Row, tierFilter: string): boolean {
  if (!tierFilter) return true;
  const tier =
    String(row["exposure_tier"] ?? "") === "test_fixture_warning"
      ? "test_fixture_warning"
      : "compromise";
  return tier === tierFilter;
}

function matchesSafetyRow(
  row: Row,
  familyFilter: string,
  tierFilter: string,
  afterTs: string,
  beforeTs: string,
): boolean {
  if (familyFilter && String(row["event_family"] ?? "") !== familyFilter) {
    return false;
  }
  if (!matchesSafetyTier(row, tierFilter)) return false;
  if (!afterTs) return true;
  const ts = String(row["at"] ?? "").slice(0, 19);
  if (!ts) return true;
  if (ts < afterTs) return false;
  return !beforeTs || ts < beforeTs;
}

function useSessionPage(args: {
  kind: "calls" | "signals" | "safety";
  harness: string;
  session: string;
  initialRows: Row[];
  initialTotal: number;
  taskId: string;
  afterTs: string;
  beforeTs: string;
  outcome?: string;
  signalType?: string;
  eventFamily?: string;
  exposureTier?: string;
  clientFiltered: Row[];
}): PaginatedState {
  const {
    kind,
    harness,
    session,
    initialRows,
    initialTotal,
    taskId,
    afterTs,
    beforeTs,
    outcome = "",
    signalType = "",
    eventFamily = "",
    exposureTier = "",
    clientFiltered,
  } = args;
  const needsServer = initialTotal > initialRows.length;
  const [offset, setOffset] = useState(0);
  const [serverData, setServerData] = useState<{
    rows: Row[];
    total: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOffset(0);
  }, [
    harness,
    session,
    taskId,
    afterTs,
    beforeTs,
    outcome,
    signalType,
    eventFamily,
    exposureTier,
  ]);

  const useInitial = isInitialPageScope(needsServer, offset, [
    taskId,
    afterTs,
    beforeTs,
    outcome,
    signalType,
    eventFamily,
    exposureTier,
  ]);

  useEffect(() => {
    if (useInitial) {
      setServerData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const url = buildSessionPageUrl(kind, {
      harness,
      session,
      offset,
      taskId,
      afterTs,
      beforeTs,
      outcome,
      signalType,
      eventFamily,
      exposureTier,
    });
    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as SessionPageResponse;
      })
      .then((payload) => {
        setServerData({ rows: payload.rows, total: payload.total });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load page");
        setLoading(false);
      });
    return () => controller.abort();
  }, [
    useInitial,
    kind,
    harness,
    session,
    offset,
    taskId,
    afterTs,
    beforeTs,
    outcome,
    signalType,
    eventFamily,
    exposureTier,
  ]);

  return resolvePaginatedView({
    needsServer,
    useInitial,
    initialRows,
    initialTotal,
    clientFiltered,
    serverData,
    offset,
    loading,
    error,
    setOffset,
  });
}

const TAB_LABELS: { id: SessionTab; label: string }[] = [
  { id: "trajectory", label: "Turn trajectory" },
  { id: "usage", label: "Usage & models" },
  { id: "calls", label: "Tool calls" },
  { id: "signals", label: "User signals" },
  { id: "safety", label: "Safety" },
];

function SessionToolbar({
  activeTab,
  onSelectTab,
  turnCount,
  turnName,
  selectedTurn,
  onSelectTurn,
  safetyTotal,
}: {
  activeTab: SessionTab;
  onSelectTab: (tab: SessionTab) => void;
  turnCount: number;
  turnName: string;
  selectedTurn: number | null;
  onSelectTurn: (turn: number | null) => void;
  safetyTotal: number;
}) {
  const moveToTab = (next: SessionTab) => {
    onSelectTab(next);
    if (typeof document !== "undefined") {
      document.getElementById(`session-tab-${next}`)?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = SESSION_TABS.indexOf(activeTab);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(SESSION_TABS[(idx + 1) % SESSION_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(
        SESSION_TABS[(idx - 1 + SESSION_TABS.length) % SESSION_TABS.length]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("trajectory");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("safety");
    }
  };

  return (
    <div
      className="ses-toolbar"
      data-zone="filters"
      data-q="Q29"
      role="region"
      aria-label="Session view tabs and turn scope"
    >
      <div
        className="section-tabs"
        role="tablist"
        aria-label="Session diagnostic views"
        onKeyDown={onKeyDown}
      >
        {TAB_LABELS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`session-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`session-tabpanel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={selected ? "section-tab active" : "section-tab"}
              onClick={() => onSelectTab(tab.id)}
            >
              {tab.id === "safety" && safetyTotal > 0
                ? `${tab.label} (${safetyTotal})`
                : tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === "usage" ? (
        <div className="ses-toolbar-controls">
          <HoverTip
            align="right"
            tip="Usage events and model calls aggregate across the full session; switch to Turn trajectory, Tool calls, or User signals to scope by turn."
          >
            <span className="ses-toolbar-scope-note" tabIndex={0}>
              Full-session totals · not turn-scoped
            </span>
          </HoverTip>
        </div>
      ) : (
        turnCount > 0 && (
          <div className="ses-toolbar-controls">
            <select
              className={`ses-turn-select${selectedTurn !== null ? " is-active" : ""}`}
              aria-label="Scope session details by turn"
              value={selectedTurn === null ? "" : String(selectedTurn)}
              onChange={(event) => {
                const val = event.target.value;
                onSelectTurn(val === "" ? null : Number(val));
              }}
            >
              <option value="">All turns ({turnCount})</option>
              {Array.from({ length: turnCount }, (_, idx) => (
                <option key={idx} value={String(idx)}>
                  {turnName} {idx + 1}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={`ses-clear-btn${selectedTurn !== null ? " is-active" : ""}`}
              disabled={selectedTurn === null}
              onClick={() => onSelectTurn(null)}
            >
              Clear turn
            </button>
          </div>
        )
      )}
    </div>
  );
}

function SessionBreadcrumb({ fromView }: { fromView: ViewId }) {
  return (
    <nav className="crumb" aria-label="Session breadcrumb" data-zone="nav">
      <ViewLink view={fromView}>{VIEW_TITLES[fromView]}</ViewLink>
      {" / "}
      <b>Session</b>
    </nav>
  );
}

function extractSessionHost(data: Record<string, Row[]>, tasks: Row[]): string {
  const fromCounts = sessionRows(data, "head_counts")[0]?.["host_name"];
  const raw = fromCounts ?? tasks[0]?.["host_name"] ?? "";
  return String(raw).trim();
}

export function Session({
  response,
  initialTab,
  initialExpandedTurn,
  initialOutcome,
  initialFrom,
}: {
  response: SessionResponse;
  initialTab?: SessionTab | undefined;
  initialExpandedTurn?: number | undefined;
  initialOutcome?: string | undefined;
  initialFrom?: ViewId | undefined;
}) {
  const { data } = response;
  const tasks = sessionRows(data, "tasks");
  const calls = sessionRows(data, "calls");
  const signals = sessionRows(data, "signals");
  const safetyRows = sessionRows(data, "safety");
  const safetySummaryRows = sessionRows(data, "safety_summary");
  const usage = sessionRows(data, "usage");
  const modelCalls = sessionRows(data, "model_calls");

  const fromView = readInitialFromView(initialFrom);
  const [activeTab, setActiveTab] = useState<SessionTab>(() =>
    readInitialSessionTab(initialTab),
  );
  const [selectedTurn, setSelectedTurn] = useState<number | null>(() =>
    readInitialSelectedTurn(tasks.length),
  );
  const selectedTurnRef = useRef<number | null>(selectedTurn);
  const [callOutcomeFilter, setCallOutcomeFilter] = useState<string>(() =>
    readInitialCallOutcome(initialOutcome),
  );
  const [signalTypeFilter, setSignalTypeFilter] = useState<string>("");
  const [safetyFamilyFilter, setSafetyFamilyFilter] = useState<string>("");
  const [safetyTierFilter, setSafetyTierFilter] = useState<string>("");

  const selectTab = (tab: SessionTab, turnOverride?: number | null) => {
    const nextTurn =
      turnOverride !== undefined ? turnOverride : selectedTurnRef.current;
    selectedTurnRef.current = nextTurn;
    syncSessionUrlState(tab, nextTurn, callOutcomeFilter);
    if (turnOverride !== undefined) setSelectedTurn(turnOverride);
    setActiveTab(tab);
  };

  const selectTurn = (turn: number | null) => {
    selectedTurnRef.current = turn;
    syncSessionUrlState(activeTab, turn, callOutcomeFilter);
    setSelectedTurn(turn);
  };

  const selectCallOutcome = (outcome: string) => {
    syncSessionUrlState(activeTab, selectedTurnRef.current, outcome);
    setCallOutcomeFilter(outcome);
  };

  const summary = useMemo(() => computeSessionSummary(response), [response]);
  const { historicalHorizonDays, partialTurns, turnName } = sessionTurnCoverage(
    response,
    tasks.length,
    summary.taskTotal,
  );

  const callOutcomes = useMemo(() => {
    const fromFacet = sessionRows(data, "call_outcomes")
      .map((row) => String(row["outcome"] ?? ""))
      .filter((val) => val !== "");
    const base =
      fromFacet.length > 0
        ? fromFacet
        : [
            ...new Set(
              calls
                .map((c) => String(c["outcome"] ?? ""))
                .filter((v) => v !== ""),
            ),
          ];
    return callOutcomeFilter && !base.includes(callOutcomeFilter)
      ? [...base, callOutcomeFilter]
      : base;
  }, [data, calls, callOutcomeFilter]);

  const signalTypes = useMemo(() => {
    const fromFacet = sessionRows(data, "signal_types")
      .map(signalTypeOf)
      .filter((val) => val !== "");
    if (fromFacet.length > 0) return fromFacet;
    return [...new Set(signals.map(signalTypeOf).filter((val) => val !== ""))];
  }, [data, signals]);

  const filteredCalls = useMemo(
    () =>
      calls.filter((call) =>
        matchesCallFilters(call, callOutcomeFilter, tasks, selectedTurn),
      ),
    [calls, callOutcomeFilter, selectedTurn, tasks],
  );

  const filteredSignals = useMemo(
    () =>
      signals.filter((sig) =>
        matchesSignalFilters(sig, signalTypeFilter, tasks, selectedTurn),
      ),
    [signals, signalTypeFilter, selectedTurn, tasks],
  );

  const turnBounds = useMemo(
    () => turnTimeBounds(tasks, selectedTurn),
    [tasks, selectedTurn],
  );

  const filteredSafety = useMemo(() => {
    const afterTs = selectedTurn !== null ? turnBounds.afterTs : "";
    const beforeTs = selectedTurn !== null ? turnBounds.beforeTs : "";
    return safetyRows.filter((row) =>
      matchesSafetyRow(
        row,
        safetyFamilyFilter,
        safetyTierFilter,
        afterTs,
        beforeTs,
      ),
    );
  }, [
    safetyRows,
    safetyFamilyFilter,
    safetyTierFilter,
    selectedTurn,
    turnBounds,
  ]);

  const safetyPage = useSessionPage({
    kind: "safety",
    harness: response.harness,
    session: response.session,
    initialRows: safetyRows,
    initialTotal: summary.safetyTotal,
    taskId: turnBounds.taskId,
    afterTs: turnBounds.afterTs,
    beforeTs: turnBounds.beforeTs,
    eventFamily: safetyFamilyFilter,
    exposureTier: safetyTierFilter,
    clientFiltered: filteredSafety,
  });

  const callsPage = useSessionPage({
    kind: "calls",
    harness: response.harness,
    session: response.session,
    initialRows: calls,
    initialTotal: summary.callTotal,
    taskId: turnBounds.taskId,
    afterTs: turnBounds.afterTs,
    beforeTs: turnBounds.beforeTs,
    outcome: callOutcomeFilter,
    clientFiltered: filteredCalls,
  });

  const signalsPage = useSessionPage({
    kind: "signals",
    harness: response.harness,
    session: response.session,
    initialRows: signals,
    initialTotal: summary.signalTotal,
    taskId: turnBounds.taskId,
    afterTs: turnBounds.afterTs,
    beforeTs: turnBounds.beforeTs,
    signalType: signalTypeFilter,
    clientFiltered: filteredSignals,
  });

  const selectedTurnLabel =
    selectedTurn !== null ? `${turnName} ${selectedTurn + 1}` : null;
  const hostName = extractSessionHost(data, tasks);

  return (
    <>
      <SessionBreadcrumb fromView={fromView} />

      <SessionIdentityStrip
        response={response}
        summary={summary}
        hostName={hostName}
        historicalHorizonDays={historicalHorizonDays}
        partialTurns={partialTurns}
        onSelectSafety={() => selectTab("safety")}
      />

      <SessionHighlights
        summary={summary}
        historicalHorizonDays={historicalHorizonDays}
        partialTurns={partialTurns}
      />

      <SessionToolbar
        activeTab={activeTab}
        onSelectTab={selectTab}
        turnCount={tasks.length}
        turnName={turnName}
        selectedTurn={selectedTurn}
        onSelectTurn={selectTurn}
        safetyTotal={summary.safetyTotal}
      />

      <div
        id={`session-tabpanel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`session-tab-${activeTab}`}
        className="section-tabpanel"
      >
        {activeTab === "trajectory" && (
          <SessionTrajectoryTab
            tasks={tasks}
            multiDay={summary.multiDay}
            historicalHorizonDays={historicalHorizonDays}
            partialTurns={partialTurns}
            turnName={turnName}
            selectedTurn={selectedTurn}
            onSelectTurn={selectTurn}
            onJumpTab={selectTab}
            initialExpandedTurn={initialExpandedTurn}
          />
        )}
        {activeTab === "usage" && (
          <SessionUsageTab
            usage={usage}
            modelCalls={modelCalls}
            summary={summary}
            tasks={tasks}
          />
        )}
        {activeTab === "calls" && (
          <SessionCallsTab
            callsPage={callsPage}
            callOutcomes={callOutcomes}
            outcomeFilter={callOutcomeFilter}
            onOutcomeChange={selectCallOutcome}
            selectedTurnLabel={selectedTurnLabel}
            onClearTurn={() => selectTurn(null)}
          />
        )}
        {activeTab === "signals" && (
          <SessionSignalsTab
            signalsPage={signalsPage}
            signalTypes={signalTypes}
            signalTypeFilter={signalTypeFilter}
            onSignalTypeChange={setSignalTypeFilter}
            selectedTurnLabel={selectedTurnLabel}
            onClearTurn={() => selectTurn(null)}
            tasks={tasks}
            selectedTurn={selectedTurn}
            onJumpCalls={() => selectTab("calls")}
          />
        )}
        {activeTab === "safety" && (
          <SessionSafetyTab
            safetyRows={safetyPage.rows}
            safetySummaryRows={safetySummaryRows}
            matchedTotal={safetyPage.total}
            totalSafety={summary.safetyTotal}
            familyFilter={safetyFamilyFilter}
            onFamilyFilterChange={setSafetyFamilyFilter}
            tierFilter={safetyTierFilter}
            onTierFilterChange={setSafetyTierFilter}
            offset={safetyPage.offset}
            loading={safetyPage.loading}
            error={safetyPage.error}
            onOffsetChange={safetyPage.setOffset}
            selectedTurnLabel={selectedTurnLabel}
            onClearTurn={() => selectTurn(null)}
            onJumpCalls={(row) =>
              selectTab(
                "calls",
                findTurnForTimestamp(tasks, row["at"], selectedTurnRef.current),
              )
            }
          />
        )}
      </div>
    </>
  );
}

export function SessionMissingState({
  harness,
  session,
  registry,
}: {
  harness: string;
  session: string;
  registry: Registry;
}) {
  const trimmedHarness = harness.trim();
  const trimmedSession = session.trim();
  const unknownHarness = trimmedHarness !== "" && !isHarness(trimmedHarness);
  const validLabels = enabledHarnesses(registry).map((item) =>
    displayHarnessLabel(item),
  );
  return (
    <div className="state-notice" role="status">
      <div className="state-notice-row">
        <div>
          <b>
            {unknownHarness
              ? `Unknown harness “${trimmedHarness}”`
              : "No session selected"}
          </b>
          <span>
            {unknownHarness
              ? `Expected a recognized harness${validLabels.length > 0 ? ` (${validLabels.join(", ")})` : ""}. Open a session from an analytical view to inspect its trace.`
              : !trimmedHarness && !trimmedSession
                ? "Select any session link from Verification, Friction, Context, or Cost to inspect its turn-by-turn timeline, or supply both harness and session query parameters."
                : "Both harness and session query parameters are required to load a session trace."}
          </span>
        </div>
        <ViewLink view="overview">Return to Overview →</ViewLink>
      </div>
    </div>
  );
}

export default Session;
