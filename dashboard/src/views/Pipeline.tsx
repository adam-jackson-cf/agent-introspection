import { useState } from "react";
import { PipelineHealthTab } from "./pipeline-health";
import {
  dailyByHarness,
  type LookupSubTab,
  type PipelineData,
  type PipelineTab,
} from "./pipeline-helpers";
import { PipelineHighlights, PipelineToolbar } from "./pipeline-highlights";
import { PipelineIngestTab } from "./pipeline-ingest";
import { PipelineJevTab } from "./pipeline-jev";
import { PipelineLookupTab } from "./pipeline-lookup";
import "./pipeline.css";

export { dailyByHarness };

const VALID_TABS = new Set<PipelineTab>(["health", "jev", "ingest", "lookup"]);
const VALID_SUBTABS = new Set<LookupSubTab>([
  "loaders",
  "spools",
  "freshness",
  "parity",
  "judges",
  "registry",
]);

function readInitialTab(override?: PipelineTab): PipelineTab {
  if (override && VALID_TABS.has(override)) return override;
  if (typeof window === "undefined") return "health";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw && VALID_TABS.has(raw as PipelineTab)) return raw as PipelineTab;
  return "health";
}

function readInitialSubTab(override?: LookupSubTab): LookupSubTab {
  if (override && VALID_SUBTABS.has(override)) return override;
  if (typeof window === "undefined") return "loaders";
  const raw = new URLSearchParams(window.location.search).get("sub");
  if (raw && VALID_SUBTABS.has(raw as LookupSubTab)) {
    return raw as LookupSubTab;
  }
  return "loaders";
}

function syncPipelineTabUrl(tab: PipelineTab, sub?: LookupSubTab) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (tab === "health") {
    url.searchParams.delete("tab");
    url.searchParams.delete("sub");
  } else {
    url.searchParams.set("tab", tab);
    if (tab === "lookup" && sub && sub !== "loaders") {
      url.searchParams.set("sub", sub);
    } else {
      url.searchParams.delete("sub");
    }
  }
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export function Pipeline({
  data,
  initialTab,
  initialLookupSubTab,
}: {
  data: PipelineData;
  initialTab?: PipelineTab | undefined;
  initialLookupSubTab?: LookupSubTab | undefined;
}) {
  const [activeTab, setActiveTab] = useState<PipelineTab>(() =>
    readInitialTab(initialTab),
  );
  const [lookupSubTab, setLookupSubTab] = useState<LookupSubTab>(() =>
    readInitialSubTab(initialLookupSubTab),
  );

  const selectTab = (tab: PipelineTab) => {
    setActiveTab(tab);
    syncPipelineTabUrl(tab, lookupSubTab);
  };

  const openLookup = (sub: LookupSubTab) => {
    setLookupSubTab(sub);
    setActiveTab("lookup");
    syncPipelineTabUrl("lookup", sub);
  };

  const selectSubTab = (sub: LookupSubTab) => {
    setLookupSubTab(sub);
    syncPipelineTabUrl("lookup", sub);
  };

  return (
    <>
      <PipelineHighlights
        data={data}
        onSelectTab={selectTab}
        onOpenLookup={openLookup}
      />

      <PipelineToolbar activeTab={activeTab} onSelectTab={selectTab} />

      <div
        id={`pipeline-tabpanel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`pipeline-tab-${activeTab}`}
        className="section-tabpanel"
      >
        {activeTab === "health" && <PipelineHealthTab data={data} />}
        {activeTab === "jev" && <PipelineJevTab data={data} />}
        {activeTab === "ingest" && <PipelineIngestTab data={data} />}
        {activeTab === "lookup" && (
          <PipelineLookupTab
            data={data}
            subTab={lookupSubTab}
            onSelectSubTab={selectSubTab}
          />
        )}
      </div>
    </>
  );
}

export default Pipeline;
