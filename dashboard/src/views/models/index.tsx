import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { Harness, Row, WindowMode } from "../../contracts";
import {
  comparatorWindowLabels,
  CoverageCaveatStrip,
  HoverTip,
  useSyncUrlParam,
  useView,
} from "../../components";
import { allRow, formatUtcRange, num } from "../../format";
import { expectedDaysInRange, MODELS_TABS, type ModelsTab } from "./metrics";
import { ModelsHighlights } from "./highlights";
import { ModelsDailyTab } from "./daily";
import { ModelsCohortsTab } from "./cohorts";
import { ModelsProviderTab, type IncidentTab } from "./provider";
import { ModelsOrchestrationTab } from "./orchestration";
import "./styles.css";

export type { ModelsTab };

let rememberedModelsTab: ModelsTab = "cohorts";

function isModelsTab(raw: string | null): raw is ModelsTab {
  return (
    raw === "daily" ||
    raw === "cohorts" ||
    raw === "provider" ||
    raw === "orchestration"
  );
}

function readInitialModelsTab(override?: ModelsTab): ModelsTab {
  if (override) return override;
  if (typeof window === "undefined") return "cohorts";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (isModelsTab(raw)) {
    rememberedModelsTab = raw;
    return raw;
  }
  return rememberedModelsTab;
}

function syncModelsTabUrl(tab: ModelsTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "cohorts") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function ModelsTabBar({
  active,
  onSelect,
}: {
  active: ModelsTab;
  onSelect: (tab: ModelsTab) => void;
}) {
  const moveToTab = (next: ModelsTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`models-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = MODELS_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(MODELS_TABS[(idx + 1) % MODELS_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(
        MODELS_TABS[(idx - 1 + MODELS_TABS.length) % MODELS_TABS.length]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("cohorts");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("daily");
    }
  };
  const tabs: { id: ModelsTab; label: string }[] = [
    { id: "cohorts", label: "Models map" },
    { id: "provider", label: "Provider & latency" },
    { id: "orchestration", label: "Subagents & probes" },
    { id: "daily", label: "Daily trajectories" },
  ];
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Models views"
      data-q="Q13 Q14 Q15"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`models-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`models-tabpanel-${tab.id}`}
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
  activeTab: ModelsTab;
  rangeText: string;
  comparison: string;
}) {
  const copy =
    activeTab === "daily"
      ? {
          label: `Baseline: ${comparison}`,
          tip: `Selected daily range: ${rangeText}. Prior-period dashed reference uses ${comparison.toLowerCase()}.`,
        }
      : activeTab === "cohorts"
        ? {
            label: "Scope: Root-task rollups",
            tip: `Task-level cohorts aggregated from root-task rollups in ${rangeText}. Filter by project bucket for matched comparisons.`,
          }
        : activeTab === "provider"
          ? {
              label: "Scope: Model calls & retries",
              tip: `Call-level latency and errors match active session filters in ${rangeText}; retry attempts track harness/model totals across the time range.`,
            }
          : {
              label: "Scope: Delegation events & probes",
              tip: `Raw multi-agent delegation events and synthetic canary probes recorded in ${rangeText}.`,
            };
  return (
    <span className="toolbar-scope-note">
      <HoverTip align="right" tip={copy.tip}>
        <span tabIndex={0}>{copy.label}</span>
      </HoverTip>
    </span>
  );
}

function ModelsActivePanel({
  activeTab,
  data,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  windowMode,
  activeHarness,
  bucketFiltered,
  totalRootTasks,
  rollupDelegations,
  delegatedTasksTotal,
  initialIncidentTab,
  initialExpandedModel,
}: {
  activeTab: ModelsTab;
  data: Record<string, Row[]>;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  windowMode: WindowMode;
  activeHarness: Harness | "";
  bucketFiltered: boolean;
  totalRootTasks: number;
  rollupDelegations: number;
  delegatedTasksTotal: number;
  initialIncidentTab?: IncidentTab | undefined;
  initialExpandedModel?: string | null | undefined;
}) {
  const rows = (key: string): Row[] => data[key] ?? [];
  const renderTab = (): ReactNode => {
    switch (activeTab) {
      case "daily":
        return (
          <ModelsDailyTab
            daily={rows("daily")}
            trend={rows("trend")[0]}
            minRateN={minRateN}
            expectedDays={expectedDays}
            rangeText={rangeText}
            comparatorText={comparatorText}
            windowMode={windowMode}
            activeHarness={activeHarness}
          />
        );
      case "cohorts":
        return (
          <ModelsCohortsTab
            byModelEffort={rows("by_model_effort")}
            modelDrift={rows("model_drift")}
            windowMode={windowMode}
            totalRootTasks={totalRootTasks}
            minRateN={minRateN}
            bucketFiltered={bucketFiltered}
          />
        );
      case "provider":
        return (
          <ModelsProviderTab
            providerLatency={rows("provider_latency")}
            providerRetries={rows("provider_retries")}
            providerErrors={rows("provider_errors")}
            minRateN={minRateN}
            initialIncidentTab={initialIncidentTab}
            initialExpandedModel={initialExpandedModel}
          />
        );
      case "orchestration":
        return (
          <ModelsOrchestrationTab
            delegationSummary={rows("delegation_summary")}
            probeSummary={rows("probe_summary")}
            kpiRows={rows("kpi")}
            rollupDelegations={rollupDelegations}
            delegatedTasksTotal={delegatedTasksTotal}
            minRateN={minRateN}
          />
        );
    }
  };
  return (
    <div
      id={`models-tabpanel-${activeTab}`}
      role="tabpanel"
      aria-labelledby={`models-tab-${activeTab}`}
      className="section-tabpanel"
    >
      {renderTab()}
    </div>
  );
}

export function Models({
  data,
  filterSlot,
  initialTab,
  initialIncidentTab,
  initialExpandedModel,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: ModelsTab | undefined;
  initialIncidentTab?: IncidentTab | undefined;
  initialExpandedModel?: string | null | undefined;
}) {
  const { filters, minRateN } = useView();
  const [activeTab, setActiveTab] = useState<ModelsTab>(() =>
    readInitialModelsTab(initialTab),
  );
  useSyncUrlParam("tab", MODELS_TABS, (next) => {
    rememberedModelsTab = next;
    setActiveTab(next);
  });
  const selectTab = (tab: ModelsTab) => {
    rememberedModelsTab = tab;
    syncModelsTabUrl(tab);
    setActiveTab(tab);
  };

  const kpiRows = data["kpi"] ?? [];
  const kpi = allRow(kpiRows);
  const trend = data["trend"]?.[0];
  const labels = comparatorWindowLabels(trend, filters.window_mode);
  const rangeText = formatUtcRange(filters);
  const expectedDays = expectedDaysInRange(filters);
  const bucketFiltered = Boolean(
    filters.project_bucket ||
    (filters.bucket_class && filters.bucket_class !== "all"),
  );
  const totalRootTasks = num(kpi["tasks"]);
  const rollupDelegations = num(kpi["delegations"]);
  const delegatedTasksTotal = num(kpi["delegated_tasks"]);

  return (
    <>
      <ModelsHighlights
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        byModelEffort={data["by_model_effort"] ?? []}
        filters={filters}
        comparatorText={labels.comparison}
        minRateN={minRateN}
      />

      <div className="models-toolbar" data-zone="filters" data-q="Q13 Q14 Q15">
        <ModelsTabBar active={activeTab} onSelect={selectTab} />
        {filterSlot ?? (
          <TabContextNote
            activeTab={activeTab}
            rangeText={rangeText}
            comparison={labels.comparison}
          />
        )}
      </div>

      <CoverageCaveatStrip
        signals={[
          "provider.ttft",
          "provider.retries",
          "provider.throughput",
          "models.delegation",
          "task.delegations",
        ]}
        extraNotes={
          !filters.harness || filters.harness === "antigravity-cli"
            ? [
                "TTFT & retry events depend on harness emission",
                "Antigravity CLI: ~96% of chat spans record <0.1s duration, skewing aggregate output tok/s",
              ]
            : ["TTFT & retry events depend on harness emission"]
        }
      />

      <ModelsActivePanel
        activeTab={activeTab}
        data={data}
        minRateN={minRateN}
        expectedDays={expectedDays}
        rangeText={rangeText}
        comparatorText={labels.comparison}
        windowMode={filters.window_mode ?? "calendar"}
        activeHarness={filters.harness}
        bucketFiltered={bucketFiltered}
        totalRootTasks={totalRootTasks}
        rollupDelegations={rollupDelegations}
        delegatedTasksTotal={delegatedTasksTotal}
        initialIncidentTab={initialIncidentTab}
        initialExpandedModel={initialExpandedModel}
      />
    </>
  );
}

export default Models;
