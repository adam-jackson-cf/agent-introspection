import { useState } from "react";
import { Panel } from "../../components";
import { ContextModelsQuadrant } from "../../visualizations/theme-quadrants";

export type ModelCohort = "all" | "high_volume";

export function ModelCohortToggle({
  cohort,
  minRateN,
  ariaLabel,
  onChange,
}: {
  cohort: ModelCohort;
  minRateN: number;
  ariaLabel: string;
  onChange: (next: ModelCohort) => void;
}) {
  return (
    <div className="ctx-seg" role="group" aria-label={ariaLabel}>
      <button
        type="button"
        className={cohort === "all" ? "ctx-seg-btn active" : "ctx-seg-btn"}
        data-label="All models"
        aria-pressed={cohort === "all"}
        onClick={() => onChange("all")}
      >
        All models
      </button>
      <button
        type="button"
        className={
          cohort === "high_volume" ? "ctx-seg-btn active" : "ctx-seg-btn"
        }
        data-label={`≥ ${minRateN} tasks`}
        aria-pressed={cohort === "high_volume"}
        onClick={() => onChange("high_volume")}
      >
        ≥ {minRateN} tasks
      </button>
    </div>
  );
}

export type ContextCacheMapItem = {
  key: string;
  model: string;
  harnessLabel: string;
  tasks: number;
  hitRate: number | null;
  cliffRate: number | null;
};

const MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Cache efficiency quadrant:</strong> plots each model × harness
      cohort by prompt cache hit rate (higher up ↑) against cache cliff
      incidence (fewer right →).
    </li>
    <li>
      <strong>Scale &amp; labels:</strong> use <strong>Spread / Linear</strong>{" "}
      to separate clustered cohorts near 95–100% cache hit rate, toggle{" "}
      <strong>Key / All</strong> labels, or drag across the plot to zoom.
    </li>
    <li>
      <strong>≥ N tasks filter:</strong> hides thin low-sample cohorts when
      focusing on high-volume production models.
    </li>
  </ul>
);

export function ModelCacheMapPanel({
  items,
  minRateN,
}: {
  items: ContextCacheMapItem[];
  minRateN: number;
}) {
  const [cohort, setCohort] = useState<ModelCohort>("all");
  const visible =
    cohort === "high_volume"
      ? items.filter((item) => item.tasks >= minRateN)
      : items;

  return (
    <Panel
      id="context-models"
      title="Model cache comparison"
      titleTip="Visualizes how each model × harness cohort balances prompt cache hit rate against cache cliff incidence."
      source="by_model"
      signals={[]}
      span={12}
      zone="breakdown"
      dataQ="Q17"
      hideContributors
      chartGuide={MAP_GUIDE}
      headerAction={
        <ModelCohortToggle
          cohort={cohort}
          minRateN={minRateN}
          ariaLabel="Model cache map volume filter"
          onChange={setCohort}
        />
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Root-task rollup scope:</strong> compares model × harness
            cohorts within the selected UTC window and active project filter.
          </li>
          <li>
            <strong>Breakdown table below:</strong> inspect exact token volumes,
            5m/1h write TTL splits, compactions, and file re-reads per cohort in
            the dedicated table below.
          </li>
        </ul>
      }
    >
      {visible.length === 0 ? (
        <p className="empty">No model cache rows match this volume filter.</p>
      ) : (
        <ContextModelsQuadrant items={visible} minRateN={minRateN} />
      )}
    </Panel>
  );
}
