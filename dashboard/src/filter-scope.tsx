import { useEffect, useRef, useState, type ReactNode } from "react";
import { DEFAULT_BUCKET_CLASS, type Filters } from "./contracts";
import { filterQuery, popFilterHistory, pushFilterHistory } from "./app-state";
import { displayHarnessLabel, HoverTip } from "./components";
import { bucketClassLabel, fmtCount } from "./format";
import {
  extractViewTaskScope,
  type TaskScope,
} from "./visualizations/chart-scope";
import { CoverageNotice } from "./coverage-notice";

export { CoverageNotice, extractViewTaskScope, type TaskScope };

function FilterIconSvg() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 3.5H13.5L9.5 8.2V12.5L6.5 11V8.2L2.5 3.5Z" />
    </svg>
  );
}

export function formatFilterScopeRatio(scope: TaskScope): string {
  const filtered = Math.max(0, Math.round(scope.filtered));
  const unfiltered =
    scope.unfiltered !== null && scope.unfiltered !== undefined
      ? Math.max(0, Math.round(scope.unfiltered))
      : null;
  if (unfiltered !== null && unfiltered > 0) {
    return `${fmtCount(filtered)} / ${fmtCount(unfiltered)} tasks`;
  }
  return `${fmtCount(filtered)} tasks`;
}

export function scopeSharePct(scope: TaskScope): number | null {
  if (scope.unfiltered === null || scope.unfiltered <= 0) return null;
  const pct = (scope.filtered / scope.unfiltered) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function scopeSummaryHeadline(
  filtered: number,
  unfiltered: number | null,
  pct: number | null,
): string {
  const counts =
    unfiltered !== null
      ? `${fmtCount(filtered)} of ${fmtCount(unfiltered)} tasks`
      : `${fmtCount(filtered)} tasks`;
  return pct !== null ? `${counts} (${pct}%)` : counts;
}

function scopeFilterBullets(
  filters: Filters,
  supportsBuckets: boolean,
): { label: string; value: string }[] {
  const harness =
    filters.harness === ""
      ? "All harnesses"
      : displayHarnessLabel(filters.harness);
  if (!supportsBuckets) return [{ label: "Harness", value: harness }];
  return [
    {
      label: "Category",
      value: bucketClassLabel(filters.bucket_class ?? DEFAULT_BUCKET_CLASS),
    },
    {
      label: "Project",
      value: filters.project_bucket || "All projects in category",
    },
    { label: "Harness", value: harness },
    {
      label: "Unattributed",
      value: filters.include_unattributed ? "Included" : "Excluded",
    },
  ];
}

export function buildFilterScopeTip(
  filters: Filters,
  scope: TaskScope,
  supportsBuckets: boolean,
): ReactNode {
  const filtered = Math.max(0, Math.round(scope.filtered));
  const unfiltered =
    scope.unfiltered !== null && scope.unfiltered > 0
      ? Math.max(0, Math.round(scope.unfiltered))
      : null;
  const excluded = unfiltered !== null ? Math.max(0, unfiltered - filtered) : 0;
  const bullets = scopeFilterBullets(filters, supportsBuckets);
  return (
    <div className="aa-scope-tip">
      <div>
        <strong>
          {scopeSummaryHeadline(filtered, unfiltered, scopeSharePct(scope))}
        </strong>{" "}
        in the selected date range match your current filter selections.
      </div>
      <ul className="popover-bullets">
        {bullets.map((b) => (
          <li key={b.label}>
            <strong>{b.label}:</strong> {b.value}
          </li>
        ))}
      </ul>
      <div className="aa-scope-tip-foot">
        {excluded > 0
          ? `${fmtCount(excluded)} tasks excluded by active filters — click to adjust or Reset.`
          : "All tasks in the selected date range are included."}
      </div>
    </div>
  );
}

export function FilterSplitTrigger(props: {
  open: boolean;
  scopeSummary: string;
  activeCount: number;
  filters: Filters;
  supportsBuckets: boolean;
  taskScope?: TaskScope | undefined;
  onToggle: () => void;
}) {
  const { open, scopeSummary, activeCount, filters, supportsBuckets } = props;
  const { taskScope, onToggle } = props;
  const ratioText = taskScope ? formatFilterScopeRatio(taskScope) : null;
  const pct = taskScope ? scopeSharePct(taskScope) : null;
  return (
    <div className={open ? "aa-filter-split open" : "aa-filter-split"}>
      <button
        type="button"
        className={open ? "aa-filter-trigger open" : "aa-filter-trigger"}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={onToggle}
      >
        <FilterIconSvg />
        <span className="aa-filter-summary">{scopeSummary}</span>
        {activeCount > 0 && (
          <span className="aa-filter-badge">{activeCount}</span>
        )}
        <span className="aa-filter-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {taskScope && ratioText && (
        <div className="aa-filter-scope-cell">
          <HoverTip
            align="right"
            underline={false}
            tip={buildFilterScopeTip(filters, taskScope, supportsBuckets)}
          >
            <button
              type="button"
              className="aa-filter-scope-btn"
              aria-label={`Active scope: ${ratioText}. Click to change filters.`}
              onClick={onToggle}
            >
              <span className="aa-filter-scope-text hover-tip-dotted">
                {ratioText}
              </span>
              {pct !== null && (
                <span className="aa-filter-scope-meter" aria-hidden="true">
                  <span
                    className="aa-filter-scope-meter-fill"
                    style={{ width: `${pct}%` }}
                  />
                </span>
              )}
            </button>
          </HoverTip>
        </div>
      )}
    </div>
  );
}

export function FilterPopoverScopeBanner({
  taskScope,
}: {
  taskScope?: TaskScope | undefined;
}) {
  if (!taskScope) return null;
  const filtered = Math.max(0, Math.round(taskScope.filtered));
  const unfiltered =
    taskScope.unfiltered !== null && taskScope.unfiltered > 0
      ? Math.max(0, Math.round(taskScope.unfiltered))
      : null;
  const pct = scopeSharePct(taskScope);
  const excluded =
    unfiltered !== null ? Math.max(0, unfiltered - filtered) : null;
  return (
    <div className="aa-filter-popover-scope">
      <div className="aa-filter-popover-scope-row">
        <span>
          Showing{" "}
          <strong>
            {unfiltered !== null
              ? `${fmtCount(filtered)} of ${fmtCount(unfiltered)} tasks`
              : `${fmtCount(filtered)} tasks`}
          </strong>
          {pct !== null ? ` (${pct}%)` : ""}
        </span>
        {excluded !== null && excluded > 0 && (
          <span className="aa-filter-popover-excluded">
            {fmtCount(excluded)} excluded
          </span>
        )}
      </div>
      {pct !== null && (
        <div className="aa-filter-popover-bar" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

export function useFilterUndo(
  activeFilters: Filters,
  onRestore: (next: Filters) => void,
) {
  const [history, setHistory] = useState<Filters[]>([]);
  const lastRef = useRef<Filters>(activeFilters);
  const undoingRef = useRef(false);

  useEffect(() => {
    const prev = lastRef.current;
    if (
      filterQuery(prev).toString() === filterQuery(activeFilters).toString()
    ) {
      return;
    }
    lastRef.current = activeFilters;
    if (undoingRef.current) {
      undoingRef.current = false;
      return;
    }
    setHistory((stack) => pushFilterHistory(stack, prev, activeFilters));
  }, [activeFilters]);

  const undo = () => {
    const { restored, remaining } = popFilterHistory(history);
    if (!restored) return;
    undoingRef.current = true;
    setHistory(remaining);
    onRestore(restored);
  };

  return { canUndo: history.length > 0, undo };
}

function UndoIconSvg() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5.5 4.5L2.5 7.5L5.5 10.5" />
      <path d="M3 7.5H9.5C11.7 7.5 13.5 9.1 13.5 11.2C13.5 12 13.2 12.8 12.7 13.3" />
    </svg>
  );
}

export function FilterActions(props: {
  isDirty: boolean;
  canUndo?: boolean;
  unbucketed: boolean;
  facetsError: string;
  onUndo?: (() => void) | undefined;
  onClear: () => void;
}) {
  return (
    <div className="filter-actions">
      {props.onUndo && (
        <button
          type="button"
          className="filter-clear aa-bar-reset aa-bar-undo"
          disabled={!props.canUndo}
          onClick={props.onUndo}
          aria-label="Undo last filter change"
          title="Undo last filter change"
        >
          <UndoIconSvg />
        </button>
      )}
      <button
        type="button"
        className="filter-clear aa-bar-reset"
        disabled={!props.isDirty}
        onClick={props.onClear}
      >
        Reset
      </button>
      {props.unbucketed && (
        <p className="scope" data-scope="unbucketed">
          All projects: this view is not filtered by project
        </p>
      )}
      {!props.unbucketed && props.facetsError && (
        <p className="scope" role="status" data-facets-error="1">
          {props.facetsError}
        </p>
      )}
    </div>
  );
}
