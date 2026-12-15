import { useState, type KeyboardEvent, type ReactNode } from "react";
import type { Row, SignalSupport } from "../../contracts";
import {
  comparatorWindowLabels,
  HoverTip,
  notApplicable,
  useSyncUrlParam,
  useView,
} from "../../components";
import {
  allRow,
  formatUtcRange,
  num,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import { expectedDaysInRange } from "./model";
import { FrictionHighlights } from "./highlights";
import { FrictionDailyTab } from "./daily";
import { FrictionAttributionTab } from "./attribution";
import { FrictionHandoffsTab } from "./handoffs";
import "./styles.css";

export type FrictionTab = "attribution" | "handoffs" | "trends";

const FRICTION_TABS: readonly FrictionTab[] = [
  "attribution",
  "handoffs",
  "trends",
];

let rememberedFrictionTab: FrictionTab = "attribution";

function readInitialFrictionTab(override?: FrictionTab): FrictionTab {
  if (override) return override;
  if (typeof window === "undefined") return "attribution";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "trends" || raw === "attribution" || raw === "handoffs") {
    rememberedFrictionTab = raw;
    return raw;
  }
  return rememberedFrictionTab;
}

function syncFrictionTabUrl(tab: FrictionTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "attribution") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function FrictionTabBar({
  active,
  onSelect,
}: {
  active: FrictionTab;
  onSelect: (tab: FrictionTab) => void;
}) {
  const moveToTab = (next: FrictionTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`friction-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = FRICTION_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(FRICTION_TABS[(idx + 1) % FRICTION_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(
        FRICTION_TABS[(idx - 1 + FRICTION_TABS.length) % FRICTION_TABS.length]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("attribution");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("trends");
    }
  };
  const tabs: { id: FrictionTab; label: string }[] = [
    { id: "attribution", label: "Attribution & regimes" },
    { id: "handoffs", label: "Handoffs & tasks" },
    { id: "trends", label: "Daily trajectories" },
  ];
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Friction views"
      data-q="Q19 Q20 Q21"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`friction-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`friction-tabpanel-${tab.id}`}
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
  activeTab: FrictionTab;
  rangeText: string;
  comparison: string;
}) {
  const copy =
    activeTab === "trends"
      ? {
          label: `Baseline: ${comparison}`,
          tip: `Selected daily range: ${rangeText}. Prior-period dashed reference uses ${comparison.toLowerCase()}.`,
        }
      : {
          label: "Scope: Task records in window",
          tip: `Task-level attribution, regimes, handoffs, and recent friction tasks across ${rangeText}.`,
        };
  return (
    <span className="toolbar-scope-note">
      <HoverTip align="right" tip={copy.tip}>
        <span tabIndex={0}>{copy.label}</span>
      </HoverTip>
    </span>
  );
}

const rowsOf = (data: Record<string, Row[]>, key: string): Row[] =>
  data[key] ?? [];

function headlessFallback(
  missing: SignalSupport[] | null,
  isHeadless: boolean,
  signal: string,
  note: string,
): SignalSupport[] | null {
  if (missing) return missing;
  if (!isHeadless) return null;
  return [
    {
      signal,
      harness: "codex_exec",
      harness_label: "Codex exec",
      alignment: "not applicable",
      route: "",
      note,
    },
  ];
}

function FrictionActivePanel({
  activeTab,
  data,
  minRateN,
  expectedDays,
  rangeText,
  comparatorText,
  baseline,
  rollupTasksTotal,
  rollupLabelledDen,
  steerMissing,
  followUpMissing,
}: {
  activeTab: FrictionTab;
  data: Record<string, Row[]>;
  minRateN: number;
  expectedDays: number;
  rangeText: string;
  comparatorText: string;
  baseline: WindowBaselineLabels;
  rollupTasksTotal: number;
  rollupLabelledDen: number;
  steerMissing: SignalSupport[] | null;
  followUpMissing: SignalSupport[] | null;
}) {
  return (
    <div
      id={`friction-tabpanel-${activeTab}`}
      role="tabpanel"
      aria-labelledby={`friction-tab-${activeTab}`}
      className="section-tabpanel"
    >
      {activeTab === "trends" && (
        <FrictionDailyTab
          daily={rowsOf(data, "daily")}
          trend={rowsOf(data, "trend")[0]}
          minRateN={minRateN}
          expectedDays={expectedDays}
          rangeText={rangeText}
          comparatorText={comparatorText}
          baseline={baseline}
          steerMissing={steerMissing}
        />
      )}
      {activeTab === "attribution" && (
        <FrictionAttributionTab
          frictionTargets={rowsOf(data, "friction_targets")}
          correctionKinds={rowsOf(data, "correction_kinds")}
          regimes={rowsOf(data, "regimes")}
          rollupTasksTotal={rollupTasksTotal}
          rollupLabelledDen={rollupLabelledDen}
          minRateN={minRateN}
          followUpMissing={followUpMissing}
        />
      )}
      {activeTab === "handoffs" && (
        <FrictionHandoffsTab
          handoffRows={rowsOf(data, "handoff_and_specificity")}
          frictionTasks={rowsOf(data, "tasks")}
          rollupLabelledDen={rollupLabelledDen}
          minRateN={minRateN}
        />
      )}
    </div>
  );
}

export function Friction({
  data,
  filterSlot,
  initialTab,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: FrictionTab;
}) {
  const ctx = useView();
  const { minRateN, filters } = ctx;
  const [activeTab, setActiveTab] = useState<FrictionTab>(() =>
    readInitialFrictionTab(initialTab),
  );
  useSyncUrlParam("tab", FRICTION_TABS, (next) => {
    rememberedFrictionTab = next;
    setActiveTab(next);
  });
  const selectTab = (tab: FrictionTab) => {
    rememberedFrictionTab = tab;
    syncFrictionTabUrl(tab);
    setActiveTab(tab);
  };

  const kpiRows = data["kpi"] ?? [];
  const kpi = allRow(kpiRows);
  const trend = data["trend"]?.[0];
  const labels = comparatorWindowLabels(trend, filters.window_mode);
  const baseline = windowBaselineLabels(filters.window_mode);
  const rangeText = formatUtcRange(filters);
  const expectedDays = expectedDaysInRange(filters);
  const isHeadless = filters.harness === "codex_exec";
  const interruptMissing = headlessFallback(
    notApplicable(ctx, ["friction.interrupt"]),
    isHeadless,
    "friction.interrupt",
    "Headless: no user can interrupt.",
  );
  const steerMissing = headlessFallback(
    notApplicable(ctx, ["friction.steer"]),
    isHeadless,
    "friction.steer",
    "Headless: no user can steer.",
  );
  const followUpMissing = headlessFallback(
    notApplicable(ctx, ["intent.corrected"]),
    isHeadless,
    "intent.corrected",
    "Headless one-shot runs have no next prompt.",
  );
  const rollupTasksTotal = num(kpi["tasks"]);
  const rollupLabelledDen = num(kpi["corrected_next_den"]);

  return (
    <div className="fric-view">
      <FrictionHighlights
        trend={trend}
        kpi={kpi}
        kpiRows={kpiRows}
        daily={data["daily"] ?? []}
        frictionTargets={data["friction_targets"] ?? []}
        scopedHarness={filters.harness}
        comparatorText={labels.comparison}
        baseline={baseline}
        minRateN={minRateN}
        interruptMissing={interruptMissing}
        steerMissing={steerMissing}
        followUpMissing={followUpMissing}
      />

      <div className="fric-toolbar" data-zone="filters" data-q="Q19 Q20 Q21">
        <FrictionTabBar active={activeTab} onSelect={selectTab} />
        {filterSlot ?? (
          <TabContextNote
            activeTab={activeTab}
            rangeText={rangeText}
            comparison={labels.comparison}
          />
        )}
      </div>

      <FrictionActivePanel
        activeTab={activeTab}
        data={data}
        minRateN={minRateN}
        expectedDays={expectedDays}
        rangeText={rangeText}
        comparatorText={labels.comparison}
        baseline={baseline}
        rollupTasksTotal={rollupTasksTotal}
        rollupLabelledDen={rollupLabelledDen}
        steerMissing={steerMissing}
        followUpMissing={followUpMissing}
      />
    </div>
  );
}

export default Friction;
