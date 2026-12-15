export const TRAJECTORY_WINDOW_SIZE = 80;

export function resolveWindowStart(
  totalTurns: number,
  requestedStart: number,
  selectedTurn: number | null,
): number {
  if (totalTurns <= TRAJECTORY_WINDOW_SIZE) return 0;
  const maxStart = Math.max(0, totalTurns - TRAJECTORY_WINDOW_SIZE);
  if (
    selectedTurn !== null &&
    (selectedTurn < requestedStart ||
      selectedTurn >= requestedStart + TRAJECTORY_WINDOW_SIZE)
  ) {
    return Math.min(
      maxStart,
      Math.floor(selectedTurn / TRAJECTORY_WINDOW_SIZE) *
        TRAJECTORY_WINDOW_SIZE,
    );
  }
  return Math.max(0, Math.min(maxStart, requestedStart));
}

export function TrajectoryWindowBar({
  start,
  end,
  total,
  turnName,
  onPrev,
  onNext,
}: {
  start: number;
  end: number;
  total: number;
  turnName: string;
  onPrev: () => void;
  onNext: () => void;
}) {
  if (total <= TRAJECTORY_WINDOW_SIZE) return null;
  return (
    <div className="ses-window-bar" role="region" aria-label="Turn window">
      <span className="ses-window-range">
        Showing {turnName.toLowerCase()}s {start + 1}–{end} of {total}
      </span>
      <div className="ses-window-btns">
        <button
          type="button"
          className="panel-action-btn"
          disabled={start <= 0}
          onClick={onPrev}
        >
          ← Prev {TRAJECTORY_WINDOW_SIZE}
        </button>
        <button
          type="button"
          className="panel-action-btn"
          disabled={end >= total}
          onClick={onNext}
        >
          Next {TRAJECTORY_WINDOW_SIZE} →
        </button>
      </div>
    </div>
  );
}
