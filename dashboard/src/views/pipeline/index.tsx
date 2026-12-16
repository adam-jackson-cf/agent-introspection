import { useContext, useState } from "react";
import { useSyncUrlParam, ViewContext } from "../../components";
import type { DatasetStatus } from "../../contracts";
import { fmtCount, maybe, num } from "../../format";
import { PipelineHealthTab } from "./health";
import {
  dailyByHarness,
  firstRow,
  fmtLag,
  rowsOf,
  sanitizationSummaryRow,
  summarizeLoaderIssues,
  type LookupSubTab,
  type PipelineData,
  type PipelineTab,
} from "./model";
import { PipelineHighlights, PipelineToolbar } from "./highlights";
import { PipelineIngestTab } from "./ingest";
import { PipelineJevTab } from "./jev";
import { PipelineLookupTab } from "./lookup";
import "./styles.css";

export { dailyByHarness };

function sanitizationTrustNote(
  data: PipelineData,
  errors: Record<string, string>,
  datasetStatus: Record<string, DatasetStatus>,
): string {
  const sanitizationRows = rowsOf(data, "sanitization");
  const unavailable =
    Boolean(errors["sanitization"]) ||
    datasetStatus["sanitization"] === "error" ||
    sanitizationRows.length === 0;
  if (unavailable) return "sanitization check unavailable";
  const violations = num(sanitizationSummaryRow(data)["violations"]);
  return violations === 0
    ? "0 sanitization violations in window"
    : `${fmtCount(violations)} sanitization violations in window`;
}

function trustWarningNotes(data: PipelineData): string[] {
  const warnings: string[] = [];
  const hookGapCount = rowsOf(data, "hook_otel_parity").filter((r) => {
    const rate = maybe(r["parity_rate"]);
    return String(r["harness"] ?? "") !== "" && rate !== null && rate < 90;
  }).length;
  if (hookGapCount > 0) {
    warnings.push(
      `${fmtCount(hookGapCount)} harness hook-OTel parity gap${hookGapCount === 1 ? "" : "s"}`,
    );
  }
  const unexplainedCells = num(
    rowsOf(data, "coverage_states").find((r) => r["state"] === "unexplained")?.[
      "cells"
    ],
  );
  if (unexplainedCells > 0) {
    warnings.push(`${fmtCount(unexplainedCells)} unexplained coverage cells`);
  }
  return warnings;
}

function buildTrustSummary(
  data: PipelineData,
  errors: Record<string, string> = {},
  datasetStatus: Record<string, DatasetStatus> = {},
): string {
  const loaderSummary = firstRow(data, "loader_summary");
  const ok = num(loaderSummary["ok"]);
  const total = num(loaderSummary["total"]);
  const failing = summarizeLoaderIssues(data).failing;
  const freshSummary = firstRow(data, "freshness_summary");
  const maxLag = maybe(freshSummary["max_lag_seconds"]);
  const parityRows = rowsOf(data, "parity");
  const mismatches = parityRows.filter((row) => num(row["ok"]) !== 1).length;

  const parts: string[] = [];
  if (total > 0) {
    parts.push(
      failing > 0
        ? `${fmtCount(ok)}/${fmtCount(total)} loaders on schedule (${fmtCount(failing)} failing)`
        : `${fmtCount(ok)}/${fmtCount(total)} loaders on schedule`,
    );
  }
  if (maxLag !== null) {
    parts.push(`max fact lag ${fmtLag(maxLag)}`);
  }
  if (parityRows.length > 0) {
    parts.push(
      mismatches === 0
        ? `${fmtCount(parityRows.length)}/${fmtCount(parityRows.length)} harness parity checks aligned`
        : `${fmtCount(mismatches)} of ${fmtCount(parityRows.length)} harness parity checks mismatched`,
    );
  }
  parts.push(...trustWarningNotes(data));
  parts.push(sanitizationTrustNote(data, errors, datasetStatus));
  return `Data trust summary: ${parts.join(" · ")}.`;
}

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
    if (tab === "lookup" && sub) {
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
  const ctx = useContext(ViewContext);
  const errors = ctx?.errors ?? {};
  const datasetStatus = ctx?.datasetStatus ?? {};
  const [activeTab, setActiveTab] = useState<PipelineTab>(() =>
    readInitialTab(initialTab),
  );
  const [lookupSubTab, setLookupSubTab] = useState<LookupSubTab>(() =>
    readInitialSubTab(initialLookupSubTab),
  );
  useSyncUrlParam("tab", [...VALID_TABS], setActiveTab);
  useSyncUrlParam("sub", [...VALID_SUBTABS], setLookupSubTab);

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
      <p className="pl-trust-summary" role="status">
        {buildTrustSummary(data, errors, datasetStatus)}
      </p>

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
