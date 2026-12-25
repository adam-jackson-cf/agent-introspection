import { fmtCount, fmtPct } from "../../format";

export type WorkMetric = "tokens" | "time";
export type WorkScope = "all" | "classified";

export function workScopeSubtitle(opts: {
  scope: WorkScope;
  metric: WorkMetric;
  totalTasks: number;
  hasUnlabelled: boolean;
  classifiedPct: number | null;
}): string {
  const { scope, metric, totalTasks, hasUnlabelled, classifiedPct } = opts;
  if (scope === "all") {
    const shareNote =
      classifiedPct !== null && hasUnlabelled
        ? ` · ${fmtPct(classifiedPct)} classified, ${fmtPct(100 - classifiedPct)} unlabelled / automated`
        : "";
    return `Root tasks (${fmtCount(totalTasks)} tasks${shareNote})`;
  }
  const unit = metric === "tokens" ? "tokens" : "time";
  const shareNote =
    classifiedPct !== null ? ` · ${fmtPct(classifiedPct)} of root ${unit}` : "";
  return `Classified root tasks (${fmtCount(totalTasks)} tasks${shareNote})`;
}

export function WorkTypeControls({
  hasUnlabelled,
  scope,
  metric,
  onScope,
  onMetric,
}: {
  hasUnlabelled: boolean;
  scope: WorkScope;
  metric: WorkMetric;
  onScope: (next: WorkScope) => void;
  onMetric: (next: WorkMetric) => void;
}) {
  return (
    <>
      {hasUnlabelled && (
        <div
          className="aa-segmented"
          role="group"
          aria-label="Token volume scope"
        >
          <button
            type="button"
            className={scope === "all" ? "aa-seg-btn active" : "aa-seg-btn"}
            aria-pressed={scope === "all"}
            onClick={() => onScope("all")}
          >
            All token volume
          </button>
          <button
            type="button"
            className={
              scope === "classified" ? "aa-seg-btn active" : "aa-seg-btn"
            }
            aria-pressed={scope === "classified"}
            onClick={() => onScope("classified")}
          >
            Classified only
          </button>
        </div>
      )}
      <div className="aa-segmented" role="group" aria-label="Weight metric">
        <button
          type="button"
          className={metric === "tokens" ? "aa-seg-btn active" : "aa-seg-btn"}
          aria-pressed={metric === "tokens"}
          onClick={() => onMetric("tokens")}
        >
          By tokens
        </button>
        <button
          type="button"
          className={metric === "time" ? "aa-seg-btn active" : "aa-seg-btn"}
          aria-pressed={metric === "time"}
          onClick={() => onMetric("time")}
        >
          By time
        </button>
      </div>
    </>
  );
}
