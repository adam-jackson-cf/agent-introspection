import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { Row, WindowMode } from "../../contracts";
import {
  comparatorWindowLabels,
  CoverageCaveatStrip,
  HoverTip,
  useSyncUrlParam,
  useView,
} from "../../components";
import { allRow, formatUtcRange } from "../../format";
import {
  CONTEXT_TABS,
  expectedDaysInRange,
  harnessStartCaveats,
  isCacheWritesUnsupportedByRegistry,
  isRowCacheWritesObserved,
  readInitialContextTab,
  syncContextTabUrl,
  type ContextTab,
} from "./model";
import { ContextHighlights } from "./highlights";
import { ContextDailyTab } from "./daily";
import { ContextModelsTab } from "./models";
import { ContextSessionsTab } from "./sessions";
import "./styles.css";

export type { ContextTab };

function ContextTabBar({
  active,
  onSelect,
}: {
  active: ContextTab;
  onSelect: (tab: ContextTab) => void;
}) {
  const moveToTab = (next: ContextTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`context-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = CONTEXT_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(CONTEXT_TABS[(idx + 1) % CONTEXT_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(
        CONTEXT_TABS[(idx - 1 + CONTEXT_TABS.length) % CONTEXT_TABS.length]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("models");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("daily");
    }
  };
  const tabs: { id: ContextTab; label: string }[] = [
    { id: "models", label: "Context & cache mix" },
    { id: "sessions", label: "Uncached sessions" },
    { id: "daily", label: "Daily trajectories" },
  ];
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Context views"
      data-q="Q16 Q17 Q18"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`context-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`context-tabpanel-${tab.id}`}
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

function TabContextNote({
  activeTab,
  rangeText,
  comparison,
}: {
  activeTab: ContextTab;
  rangeText: string;
  comparison: string;
}) {
  const copy =
    activeTab === "daily"
      ? {
          label: `Baseline: ${comparison}`,
          tip: `Selected daily range: ${rangeText}. Prior-period dotted references use ${comparison.toLowerCase()}.`,
        }
      : activeTab === "models"
        ? {
            label: "Scope: Root-task rollups",
            tip: `Model and harness cache cohorts aggregated from root-task rollups in ${rangeText}.`,
          }
        : {
            label: "Scope: Filtered usage sessions (incl. subagents)",
            tip: `Top 20 sessions matching active filters by uncached input tokens in ${rangeText} (including delegated subagents).`,
          };
  return (
    <span className="toolbar-scope-note">
      <HoverTip align="right" tip={copy.tip}>
        <span tabIndex={0}>{copy.label}</span>
      </HoverTip>
    </span>
  );
}

function ContextActivePanel({
  activeTab,
  data,
  cacheWritesObserved,
  registryUnsupported,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  windowMode,
  caveats,
}: {
  activeTab: ContextTab;
  data: Record<string, Row[]>;
  cacheWritesObserved: boolean;
  registryUnsupported: boolean;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  windowMode: WindowMode;
  caveats: string[];
}) {
  return (
    <div
      id={`context-tabpanel-${activeTab}`}
      role="tabpanel"
      aria-labelledby={`context-tab-${activeTab}`}
      className="section-tabpanel"
    >
      {activeTab === "daily" && (
        <ContextDailyTab
          daily={data["daily"] ?? []}
          trend={data["trend"]?.[0]}
          cacheWritesObserved={cacheWritesObserved}
          registryUnsupported={registryUnsupported}
          minRateN={minRateN}
          expectedDays={expectedDays}
          rangeText={rangeText}
          comparatorText={comparatorText}
          windowMode={windowMode}
          caveats={caveats}
        />
      )}
      {activeTab === "models" && (
        <ContextModelsTab
          kpiRows={data["kpi"] ?? []}
          byModel={data["by_model"] ?? []}
          registryUnsupported={registryUnsupported}
          minRateN={minRateN}
        />
      )}
      {activeTab === "sessions" && (
        <ContextSessionsTab
          uncachedSessions={data["uncached_sessions"] ?? []}
          rangeText={rangeText}
        />
      )}
    </div>
  );
}

export function Context({
  data,
  filterSlot,
  initialTab,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: ContextTab;
}) {
  const view = useView();
  const { filters, minRateN } = view;
  const [activeTab, setActiveTab] = useState<ContextTab>(() =>
    readInitialContextTab(initialTab),
  );
  useSyncUrlParam("tab", CONTEXT_TABS, setActiveTab);
  const selectTab = (tab: ContextTab) => {
    syncContextTabUrl(tab);
    setActiveTab(tab);
  };

  const kpiRows = data["kpi"] ?? [];
  const kpi = allRow(kpiRows);
  const trend = data["trend"]?.[0];
  const daily = data["daily"] ?? [];
  const registryUnsupported = isCacheWritesUnsupportedByRegistry(view);
  const cacheWritesObserved = isRowCacheWritesObserved(
    kpi,
    registryUnsupported,
  );
  const labels = comparatorWindowLabels(trend, filters.window_mode);
  const rangeText = formatUtcRange(filters);
  const expectedDays = expectedDaysInRange(filters);
  const caveats = harnessStartCaveats(view.contributions, [
    "context.cache_cliff",
    "usage.cache_utilization",
    "usage.input_tokens",
  ]);

  return (
    <>
      <ContextHighlights
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        daily={daily}
        activeHarness={filters.harness}
        cacheWritesObserved={cacheWritesObserved}
        comparatorText={labels.comparison}
        windowMode={filters.window_mode ?? "calendar"}
        minRateN={minRateN}
      />

      <CoverageCaveatStrip
        signals={[
          "usage.cache_creation",
          "context.cache_ttl",
          "context.compaction",
        ]}
      />

      <div className="ctx-toolbar" data-zone="filters" data-q="Q16 Q17 Q18">
        <ContextTabBar active={activeTab} onSelect={selectTab} />
        {filterSlot ?? (
          <TabContextNote
            activeTab={activeTab}
            rangeText={rangeText}
            comparison={labels.comparison}
          />
        )}
      </div>

      <ContextActivePanel
        activeTab={activeTab}
        data={data}
        cacheWritesObserved={cacheWritesObserved}
        registryUnsupported={registryUnsupported}
        minRateN={minRateN}
        expectedDays={expectedDays}
        rangeText={rangeText}
        comparatorText={labels.comparison}
        windowMode={filters.window_mode ?? "calendar"}
        caveats={caveats}
      />
    </>
  );
}

export default Context;
