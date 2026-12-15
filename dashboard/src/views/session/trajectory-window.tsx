import { useState } from "react";

export const TRAJECTORY_WINDOW_SIZE = 80;

export type TrajectoryWindowState = {
  start: number;
  lastTotal: number;
  lastSelected: number | null;
};

export function clampWindowStart(
  totalTurns: number,
  requestedStart: number,
): number {
  if (totalTurns <= TRAJECTORY_WINDOW_SIZE) return 0;
  const maxStart = Math.max(0, totalTurns - TRAJECTORY_WINDOW_SIZE);
  return Math.max(0, Math.min(maxStart, requestedStart));
}

function windowStartForTurn(totalTurns: number, turnIdx: number): number {
  const pageStart =
    Math.floor(Math.max(0, turnIdx) / TRAJECTORY_WINDOW_SIZE) *
    TRAJECTORY_WINDOW_SIZE;
  return clampWindowStart(totalTurns, pageStart);
}

export function syncTrajectoryWindow(
  state: TrajectoryWindowState,
  totalTurns: number,
  selectedTurn: number | null,
): TrajectoryWindowState {
  const clamped = clampWindowStart(totalTurns, state.start);
  const changed =
    selectedTurn !== state.lastSelected || totalTurns !== state.lastTotal;
  const outsideWindow =
    selectedTurn !== null &&
    (selectedTurn < clamped ||
      selectedTurn >= clamped + TRAJECTORY_WINDOW_SIZE);
  const nextStart =
    changed && outsideWindow
      ? windowStartForTurn(totalTurns, selectedTurn)
      : clamped;
  return {
    start: nextStart,
    lastTotal: totalTurns,
    lastSelected: selectedTurn,
  };
}

export function useTrajectoryWindow(
  totalTurns: number,
  selectedTurn: number | null,
) {
  const [state, setState] = useState<TrajectoryWindowState>(() =>
    syncTrajectoryWindow(
      { start: 0, lastTotal: -1, lastSelected: null },
      totalTurns,
      selectedTurn,
    ),
  );
  const synced = syncTrajectoryWindow(state, totalTurns, selectedTurn);
  if (
    synced.start !== state.start ||
    synced.lastTotal !== state.lastTotal ||
    synced.lastSelected !== state.lastSelected
  ) {
    setState(synced);
  }
  const onPrev = () =>
    setState({
      start: clampWindowStart(
        totalTurns,
        synced.start - TRAJECTORY_WINDOW_SIZE,
      ),
      lastTotal: totalTurns,
      lastSelected: selectedTurn,
    });
  const onNext = () =>
    setState({
      start: clampWindowStart(
        totalTurns,
        synced.start + TRAJECTORY_WINDOW_SIZE,
      ),
      lastTotal: totalTurns,
      lastSelected: selectedTurn,
    });
  return { start: synced.start, onPrev, onNext };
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
