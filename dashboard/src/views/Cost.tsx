import { useState, type ReactNode } from "react";
import type { Row } from "../contracts";
import {
  comparatorWindowLabels,
  CoverageCaveatStrip,
  HoverTip,
  useView,
} from "../components";
import { CostBreakdownSection } from "./cost-breakdown";
import { CostDailySection } from "./cost-daily";
import { formatRangeScope, type CostTab } from "./cost-helpers";
import { CostHighlights, CostTabBar } from "./cost-highlights";
import { CostTailSection } from "./cost-tail";
import "./cost.css";

let rememberedCostTab: CostTab = "daily";

function readInitialCostTab(override?: CostTab): CostTab {
  if (override) return override;
  if (typeof window === "undefined") return "daily";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "daily" || raw === "breakdown" || raw === "tail") {
    rememberedCostTab = raw;
    return raw;
  }
  return rememberedCostTab;
}

function syncCostTabUrl(tab: CostTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "daily") {
    url.searchParams.delete("tab");
  } else {
    url.searchParams.set("tab", tab);
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function CostScopeNote({
  rangeText,
  comparison,
}: {
  rangeText: string;
  comparison: string;
}) {
  return (
    <span className="toolbar-scope-note">
      <HoverTip
        align="right"
        tip={`Selected UTC range: ${rangeText}. AE-19 trend gate compares ${comparison.toLowerCase()}.`}
      >
        <span tabIndex={0}>{rangeText}</span>
      </HoverTip>
    </span>
  );
}

function ActiveCostPanel({
  activeTab,
  data,
}: {
  activeTab: CostTab;
  data: Record<string, Row[]>;
}) {
  return (
    <div
      id={`cost-tabpanel-${activeTab}`}
      role="tabpanel"
      aria-labelledby={`cost-tab-${activeTab}`}
      className="section-tabpanel"
    >
      {activeTab === "daily" && (
        <CostDailySection
          daily={data["daily"] ?? []}
          trend={data["trend"]?.[0]}
        />
      )}
      {activeTab === "breakdown" && <CostBreakdownSection data={data} />}
      {activeTab === "tail" && <CostTailSection data={data} />}
    </div>
  );
}

export default function Cost({
  data,
  filterSlot,
  initialTab,
}: {
  data: Record<string, Row[]>;
  filterSlot?: ReactNode;
  initialTab?: CostTab | undefined;
}) {
  const { filters } = useView();
  const [activeTab, setActiveTab] = useState<CostTab>(() =>
    readInitialCostTab(initialTab),
  );
  const selectTab = (tab: CostTab) => {
    rememberedCostTab = tab;
    syncCostTabUrl(tab);
    setActiveTab(tab);
  };

  const trend = data["trend"]?.[0];
  const labels = comparatorWindowLabels(trend, filters.window_mode);
  const rangeText = formatRangeScope(data["daily"] ?? [], filters);

  return (
    <>
      <CostHighlights data={data} />

      <div className="cost-toolbar" data-zone="filters" data-q="Q22 Q23 Q24">
        <CostTabBar active={activeTab} onSelect={selectTab} />
        {filterSlot ?? (
          <CostScopeNote rangeText={rangeText} comparison={labels.comparison} />
        )}
      </div>

      <CoverageCaveatStrip
        signals={[
          "tokens.total",
          "cost.subagent_share",
          "cost.errored_share",
          "cost.service_tier",
        ]}
        extraNotes={
          filters.harness === "" || filters.harness === "antigravity-cli"
            ? [
                "Antigravity CLI records subagent delegations without splitting subagent tokens separately from root totals",
              ]
            : []
        }
      />

      <div
        className="coverage-caveat-strip"
        role="note"
        aria-label="Why USD is omitted"
      >
        <span className="coverage-caveat-label">Why tokens, not USD</span>
        <span>
          Raw token totals mix cached input (~97%), uncached input/output, and
          subscription plans (Max/Pro/Enterprise), so dollar estimates would
          mislead. Run <code>diagnose session</code> in the CLI for per-session
          USD estimates.
        </span>
      </div>

      <ActiveCostPanel activeTab={activeTab} data={data} />
    </>
  );
}
