import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { Row, WindowMode } from "../../contracts";
import {
  comparatorWindowLabels,
  CoverageCaveatStrip,
  HoverTip,
  useSyncUrlParam,
  useView,
} from "../../components";
import { allRow, formatUtcRange, num } from "../../format";
import { expectedDaysInRange } from "./model";
import { InstructionHighlights } from "./highlights";
import { InstructionDailyTab } from "./daily";
import { InstructionTargetsTab } from "./targets";
import { InstructionProjectsTab } from "./projects";
import "./styles.css";

export type InstructionTab = "projects" | "targets" | "compliance";

const INSTRUCTION_TABS: readonly InstructionTab[] = [
  "projects",
  "targets",
  "compliance",
];

let rememberedInstructionTab: InstructionTab = "projects";

function readInitialInstructionTab(override?: InstructionTab): InstructionTab {
  if (override) return override;
  if (typeof window === "undefined") return "projects";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "compliance" || raw === "targets" || raw === "projects") {
    rememberedInstructionTab = raw;
    return raw;
  }
  return rememberedInstructionTab;
}

function syncInstructionTabUrl(tab: InstructionTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "projects") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function InstructionTabBar({
  active,
  onSelect,
}: {
  active: InstructionTab;
  onSelect: (tab: InstructionTab) => void;
}) {
  const moveToTab = (next: InstructionTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`instruction-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = INSTRUCTION_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(INSTRUCTION_TABS[(idx + 1) % INSTRUCTION_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(
        INSTRUCTION_TABS[
          (idx - 1 + INSTRUCTION_TABS.length) % INSTRUCTION_TABS.length
        ]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("projects");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("compliance");
    }
  };
  const tabs: { id: InstructionTab; label: string }[] = [
    { id: "projects", label: "Instruction map" },
    { id: "targets", label: "Load mix & targets" },
    { id: "compliance", label: "Daily trajectories" },
  ];
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Instruction views"
      data-q="Q7 Q8 Q9"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`instruction-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`instruction-tabpanel-${tab.id}`}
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

function InstructionActivePanel({
  activeTab,
  data,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  windowMode,
  rootLoadsTotal,
}: {
  activeTab: InstructionTab;
  data: Record<string, Row[]>;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  windowMode?: WindowMode | undefined;
  rootLoadsTotal: number;
}) {
  return (
    <div
      id={`instruction-tabpanel-${activeTab}`}
      role="tabpanel"
      aria-labelledby={`instruction-tab-${activeTab}`}
      className="section-tabpanel"
    >
      {activeTab === "compliance" && (
        <InstructionDailyTab
          daily={data["daily"] ?? []}
          trend={data["trend"]?.[0]}
          minRateN={minRateN}
          expectedDays={expectedDays}
          rangeText={rangeText}
          comparatorText={comparatorText}
          windowMode={windowMode}
        />
      )}
      {activeTab === "targets" && (
        <InstructionTargetsTab
          loadsByKind={data["loads_by_kind"] ?? []}
          topTargets={data["top_targets"] ?? []}
          rootLoadsTotal={rootLoadsTotal}
        />
      )}
      {activeTab === "projects" && (
        <InstructionProjectsTab
          byBucket={data["by_bucket"] ?? []}
          minRateN={minRateN}
        />
      )}
    </div>
  );
}

function TabContextNote({
  activeTab,
  rangeText,
  comparison,
}: {
  activeTab: InstructionTab;
  rangeText: string;
  comparison: string;
}) {
  const copy =
    activeTab === "compliance"
      ? {
          label: `Baseline: ${comparison}`,
          tip: `Selected daily range: ${rangeText}. Prior-period dashed reference uses ${comparison.toLowerCase()}.`,
        }
      : activeTab === "targets"
        ? {
            label: "Scope: All sessions (incl. subagents)",
            tip: `Raw load events across all sessions in ${rangeText}, including subagent runs.`,
          }
        : {
            label: "Scope: Root-task rollups",
            tip: `Project buckets aggregated from root-task rollups in ${rangeText}.`,
          };
  return (
    <span className="toolbar-scope-note">
      <HoverTip align="right" tip={copy.tip}>
        <span tabIndex={0}>{copy.label}</span>
      </HoverTip>
    </span>
  );
}

export default function Instruction({
  data,
  filterSlot,
  initialTab,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: InstructionTab;
}) {
  const { minRateN, filters } = useView();
  const [activeTab, setActiveTab] = useState<InstructionTab>(() =>
    readInitialInstructionTab(initialTab),
  );
  useSyncUrlParam("tab", INSTRUCTION_TABS, (next) => {
    rememberedInstructionTab = next;
    setActiveTab(next);
  });
  const selectTab = (tab: InstructionTab) => {
    rememberedInstructionTab = tab;
    syncInstructionTabUrl(tab);
    setActiveTab(tab);
  };

  const kpi = allRow(data["kpi"]);
  const trend = data["trend"]?.[0];
  const labels = comparatorWindowLabels(trend, filters.window_mode);
  const rangeText = formatUtcRange(filters);
  const expectedDays = expectedDaysInRange(filters);
  const rootLoadsTotal = num(kpi["instruction_load_calls"]);

  return (
    <>
      <InstructionHighlights
        trend={trend}
        kpi={kpi}
        daily={data["daily"] ?? []}
        byBucket={data["by_bucket"] ?? []}
        scopedBucket={filters.project_bucket ?? ""}
        comparatorText={labels.comparison}
        windowMode={filters.window_mode}
        minRateN={minRateN}
      />

      <div className="instr-toolbar" data-zone="filters" data-q="Q7 Q8 Q9">
        <InstructionTabBar active={activeTab} onSelect={selectTab} />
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
          "instruction.loads",
          "instruction.ignored",
          "context.compaction",
        ]}
        extraNotes={[
          "Context character size on instruction loads is omitted where harnesses do not emit payload lengths",
        ]}
      />

      <InstructionActivePanel
        activeTab={activeTab}
        data={data}
        minRateN={minRateN}
        expectedDays={expectedDays}
        rangeText={rangeText}
        comparatorText={labels.comparison}
        windowMode={filters.window_mode}
        rootLoadsTotal={rootLoadsTotal}
      />
    </>
  );
}
