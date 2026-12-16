import type { ReactNode } from "react";
import type { Row } from "../contracts";

export type DailyZoomSeries = { key: string };

function numOrNull(row: Row, key: string): number | null {
  const raw = row[key];
  if (raw === null || raw === undefined || Array.isArray(raw)) return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

export function dailyDataMax(
  rows: Row[],
  series: readonly DailyZoomSeries[],
  kind: "stack" | "line",
): number {
  let maxVal = 0;
  for (const row of rows) {
    const total =
      kind === "stack"
        ? series.reduce(
            (sum, s) => sum + Math.max(0, numOrNull(row, s.key) ?? 0),
            0,
          )
        : Math.max(0, ...series.map((s) => numOrNull(row, s.key) ?? 0));
    if (total > maxVal) maxVal = total;
  }
  return maxVal;
}

export function niceDailyCeiling(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((c) => c * power >= value) ?? 10;
  return step * power;
}

export const MAX_DAILY_ZOOM = 4;

export function resolveDailyZoomCeiling(opts: {
  baseTop: number;
  rawMax: number;
  zoomLevel: number;
}): {
  top: number;
  canZoomIn: boolean;
  canZoomOut: boolean;
  zoomLabel: string | null;
} {
  const { baseTop, rawMax, zoomLevel } = opts;
  const fullTop = niceDailyCeiling(Math.max(baseTop, rawMax));
  const hasOffscaleBase = rawMax > baseTop * 1.01;
  const minLevel = hasOffscaleBase ? -1 : 0;
  const clamped = Math.max(minLevel, Math.min(MAX_DAILY_ZOOM, zoomLevel));
  const top =
    clamped < 0
      ? fullTop
      : clamped === 0
        ? baseTop
        : Math.max(1e-3, niceDailyCeiling(baseTop / 2 ** clamped));
  const zoomLabel =
    clamped < 0 ? "Full" : clamped > 0 ? `${2 ** clamped}×` : null;
  return {
    top,
    canZoomIn: baseTop > 0 && clamped < MAX_DAILY_ZOOM,
    canZoomOut: clamped > minLevel,
    zoomLabel,
  };
}

export function buildDailyZoomProps(opts: {
  baseTop: number;
  rawMax: number;
  height: number;
  zoomLevel: number;
}) {
  const { baseTop, rawMax, height, zoomLevel } = opts;
  const resolved = resolveDailyZoomCeiling({ baseTop, rawMax, zoomLevel });
  const visible = rawMax > 0 && height > 124;
  return {
    top: resolved.top,
    headerZoom: visible
      ? { ...resolved, isZoomed: zoomLevel !== 0 }
      : undefined,
  };
}

type DailyZoomState = {
  zoomLabel: string | null;
  canZoomIn: boolean;
  canZoomOut: boolean;
  isZoomed: boolean;
};

function DailyZoomButtons({
  zoom,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  zoom: DailyZoomState;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
}) {
  return (
    <span
      className="qs-controls daily-zoom-controls"
      role="group"
      aria-label="Y-axis zoom controls"
    >
      {zoom.zoomLabel && (
        <span className="qs-zoom-badge">{zoom.zoomLabel}</span>
      )}
      <button
        type="button"
        className="qs-zoom-btn"
        aria-label="Zoom out Y-axis"
        title="Zoom out Y-axis"
        disabled={!zoom.canZoomOut}
        onClick={onZoomOut}
      >
        −
      </button>
      <button
        type="button"
        className="qs-zoom-btn"
        aria-label="Zoom in Y-axis"
        title="Zoom in Y-axis"
        disabled={!zoom.canZoomIn}
        onClick={onZoomIn}
      >
        +
      </button>
      {zoom.isZoomed && (
        <button
          type="button"
          className="qs-pill-btn"
          aria-label="Reset Y-axis zoom"
          onClick={onReset}
        >
          Reset
        </button>
      )}
    </span>
  );
}

function hasAllZoomHandlers(
  zoom?: DailyZoomState | undefined,
  onZoomIn?: (() => void) | undefined,
  onZoomOut?: (() => void) | undefined,
  onReset?: (() => void) | undefined,
): boolean {
  return Boolean(zoom && onZoomIn && onZoomOut && onReset);
}

export function ChartTrackHeader({
  title,
  swatch,
  stat,
  hint,
  zoom,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  title?: string | undefined;
  swatch?: string | undefined;
  stat?: ReactNode;
  hint?: string | undefined;
  zoom?: DailyZoomState | undefined;
  onZoomIn?: (() => void) | undefined;
  onZoomOut?: (() => void) | undefined;
  onReset?: (() => void) | undefined;
}) {
  const showZoom = hasAllZoomHandlers(zoom, onZoomIn, onZoomOut, onReset);
  const hasContent =
    Boolean(title) || Boolean(hint) || Boolean(stat) || showZoom;
  if (!hasContent) return null;
  return (
    <div className="chart-track-head">
      <div className="chart-track-left">
        {swatch && (
          <i
            className="chart-track-swatch"
            style={{ background: swatch }}
            aria-hidden="true"
          />
        )}
        <span className="chart-track-title">{title ?? ""}</span>
        {stat && <span className="chart-track-stat">{stat}</span>}
      </div>
      <div className="chart-track-right">
        {hint && <span className="chart-track-hint">{hint}</span>}
        {showZoom && (
          <DailyZoomButtons
            zoom={zoom!}
            onZoomIn={onZoomIn!}
            onZoomOut={onZoomOut!}
            onReset={onReset!}
          />
        )}
      </div>
    </div>
  );
}
