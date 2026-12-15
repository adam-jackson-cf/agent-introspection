import { useState, type ReactNode } from "react";
import type { Row } from "../../contracts";
import {
  comparatorWindowLabels,
  HoverTip,
  useSyncUrlParam,
  useView,
} from "../../components";
import { formatUtcRange } from "../../format";
import { ToolsBreakdownSection } from "./breakdown";
import { ToolsDailySection } from "./daily";
import { formatRangeScope, type ToolsTab } from "./model";
import { ToolHighlights, ToolsTabBar } from "./highlights";
import { ToolsLookupSection, type LookupSubTab } from "./lookup";
import { ToolsRankingSection } from "./ranking";
import "./styles.css";

let rememberedToolsTab: ToolsTab = "tools";

function readInitialToolsTab(override?: ToolsTab): ToolsTab {
  if (override) return override;
  if (typeof window === "undefined") return "tools";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (
    raw === "daily" ||
    raw === "errors" ||
    raw === "tools" ||
    raw === "lookup"
  ) {
    rememberedToolsTab = raw;
    return raw;
  }
  return rememberedToolsTab;
}

function syncToolsTabUrl(tab: ToolsTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "tools") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function ActiveToolsPanel({
  activeTab,
  initialLookupSubTab,
  data,
}: {
  activeTab: ToolsTab;
  initialLookupSubTab?: LookupSubTab | undefined;
  data: Record<string, Row[]>;
}) {
  const daily = data["daily"] ?? [];
  const trend = data["trend"]?.[0];
  return (
    <div
      id={`tools-tabpanel-${activeTab}`}
      role="tabpanel"
      aria-labelledby={`tools-tab-${activeTab}`}
      className="section-tabpanel"
    >
      {activeTab === "daily" && (
        <ToolsDailySection daily={daily} trend={trend} />
      )}
      {activeTab === "errors" && (
        <ToolsBreakdownSection
          errorCategories={data["error_categories"] ?? []}
          errorClusters={data["error_clusters"] ?? []}
          kpiRows={data["kpi"] ?? []}
        />
      )}
      {activeTab === "tools" && <ToolsRankingSection data={data} />}
      {activeTab === "lookup" && (
        <ToolsLookupSection data={data} initialSubTab={initialLookupSubTab} />
      )}
    </div>
  );
}

export default function Tools({
  data,
  filterSlot,
  initialTab,
  initialLookupSubTab,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: ToolsTab | undefined;
  initialLookupSubTab?: LookupSubTab | undefined;
}) {
  const { filters } = useView();
  const [activeTab, setActiveTab] = useState<ToolsTab>(() =>
    readInitialToolsTab(initialTab),
  );
  useSyncUrlParam(
    "tab",
    ["daily", "errors", "tools", "lookup"] as const,
    (next) => {
      rememberedToolsTab = next;
      setActiveTab(next);
    },
  );
  const selectTab = (tab: ToolsTab) => {
    rememberedToolsTab = tab;
    syncToolsTabUrl(tab);
    setActiveTab(tab);
  };
  const trend = data["trend"]?.[0];
  const comparator = comparatorWindowLabels(trend, filters.window_mode);
  const recentUnit =
    comparator.mode === "active"
      ? `${comparator.recentDays} active d`
      : `${comparator.recentDays}d`;
  const priorUnit =
    comparator.mode === "active"
      ? `${comparator.priorDays} active d`
      : `${comparator.priorDays}d`;
  const rangeText =
    formatRangeScope(data["daily"] ?? []) || formatUtcRange(filters);

  return (
    <>
      <ToolHighlights data={data} />

      <div className="tools-toolbar">
        <ToolsTabBar active={activeTab} onSelect={selectTab} />
        {filterSlot ?? (
          <span className="toolbar-scope-note">
            <HoverTip
              align="right"
              tip={
                <>
                  <strong>
                    Fixed {recentUnit} vs. {priorUnit} baseline:
                  </strong>{" "}
                  {comparator.comparison}
                  {rangeText ? ` · Daily window: ${rangeText}` : ""}. Trend
                  states stay fixed to this baseline; top range pills update
                  daily trends, breakdowns, and lookup tables.
                </>
              }
            >
              <span tabIndex={0}>
                Baseline: {recentUnit} vs. prior {priorUnit}
              </span>
            </HoverTip>
          </span>
        )}
      </div>

      <ActiveToolsPanel
        activeTab={activeTab}
        initialLookupSubTab={initialLookupSubTab}
        data={data}
      />
    </>
  );
}
