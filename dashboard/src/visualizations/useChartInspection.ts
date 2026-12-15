import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import type { Row } from "../contracts";

export const DAY_KEY_MOVES: Record<
  string,
  (current: number | null, last: number) => number
> = {
  ArrowLeft: (current) => (current === null ? 0 : Math.max(0, current - 1)),
  ArrowRight: (current, last) =>
    current === null ? 0 : Math.min(last, current + 1),
  Home: () => 0,
  End: (_current, last) => last,
};

export function toggleInspectionPin<K extends string | number>(
  current: K | null,
  target: K,
): K | null {
  return current === target ? null : target;
}

export function resolveInspectionKey<K extends string | number>(opts: {
  hovered: K | null;
  pinned: K | null;
  keyboard: K | null;
  synced?: K | null | undefined;
}): K | null {
  return opts.hovered ?? opts.keyboard ?? opts.pinned ?? opts.synced ?? null;
}

export type ChartInspection<K extends string | number> = {
  hovered: K | null;
  pinned: K | null;
  keyboard: K | null;
  active: K | null;
  setHovered: (key: K | null) => void;
  setKeyboard: (key: K | null) => void;
  togglePin: (key: K) => void;
  clearPin: () => void;
  clearAll: () => void;
  markPointerDown: () => void;
  consumePointerFocus: () => boolean;
};

export function useChartInspection<K extends string | number>(opts?: {
  pinned?: K | null | undefined;
  onPinChange?: ((key: K | null) => void) | undefined;
  synced?: K | null | undefined;
}): ChartInspection<K> {
  const [hovered, setHovered] = useState<K | null>(null);
  const [localPinned, setLocalPinned] = useState<K | null>(null);
  const [keyboard, setKeyboard] = useState<K | null>(null);
  const pointerDownRef = useRef(false);

  const controlled = opts?.onPinChange !== undefined;
  const pinned = controlled ? (opts.pinned ?? null) : localPinned;
  const onPinChange = opts?.onPinChange;

  const setPinnedValue = useCallback(
    (next: K | null) => {
      if (!controlled) setLocalPinned(next);
      onPinChange?.(next);
    },
    [controlled, onPinChange],
  );

  const togglePin = useCallback(
    (key: K) => {
      setPinnedValue(toggleInspectionPin(pinned, key));
      setKeyboard(null);
    },
    [pinned, setPinnedValue],
  );

  const clearPin = useCallback(() => setPinnedValue(null), [setPinnedValue]);
  const clearAll = useCallback(() => {
    setHovered(null);
    setKeyboard(null);
    setPinnedValue(null);
  }, [setPinnedValue]);

  const markPointerDown = useCallback(() => {
    pointerDownRef.current = true;
  }, []);

  const consumePointerFocus = useCallback(() => {
    if (!pointerDownRef.current) return false;
    pointerDownRef.current = false;
    return true;
  }, []);

  return {
    hovered,
    pinned,
    keyboard,
    active: resolveInspectionKey({
      hovered,
      pinned,
      keyboard,
      synced: opts?.synced,
    }),
    setHovered,
    setKeyboard,
    togglePin,
    clearPin,
    clearAll,
    markPointerDown,
    consumePointerFocus,
  };
}

const dayOf = (rows: Row[], idx: number | null): string | null =>
  idx === null ? null : String(rows[idx]?.["day"] ?? "") || null;

const indexOfDay = (rows: Row[], day: string | null): number | null => {
  if (!day) return null;
  const idx = rows.findIndex((r) => String(r["day"] ?? "") === day);
  return idx >= 0 ? idx : null;
};

export function useDayInteraction(opts: {
  rows: Row[];
  onHoverDay?: ((day: string | null) => void) | undefined;
  pinnedDay?: string | null | undefined;
  onPinDay?: ((day: string | null) => void) | undefined;
}) {
  const { rows, onHoverDay, pinnedDay, onPinDay } = opts;
  const insp = useChartInspection<string>({
    pinned: pinnedDay,
    onPinChange: onPinDay,
  });
  const keyboardIdx = indexOfDay(rows, insp.keyboard);
  const pinnedIdx = indexOfDay(rows, insp.pinned);
  const hoverIdx = indexOfDay(rows, insp.hovered);

  const setHoverIndex = (index: number | null) => {
    const day = dayOf(rows, index);
    insp.setHovered(day);
    onHoverDay?.(day ?? insp.pinned);
  };

  const selectIndex = (index: number) => {
    const day = dayOf(rows, index);
    if (!day) return;
    const next = toggleInspectionPin(insp.pinned, day);
    insp.togglePin(day);
    onHoverDay?.(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      insp.clearAll();
      onHoverDay?.(null);
      return;
    }
    if ((event.key === "Enter" || event.key === " ") && keyboardIdx !== null) {
      event.preventDefault();
      selectIndex(keyboardIdx);
      return;
    }
    const move = DAY_KEY_MOVES[event.key];
    if (!move || rows.length === 0) return;
    event.preventDefault();
    const day = dayOf(rows, move(keyboardIdx ?? pinnedIdx, rows.length - 1));
    insp.setKeyboard(day);
    onHoverDay?.(day);
  };

  return {
    hoverIdx,
    activeIdx: keyboardIdx ?? pinnedIdx,
    setHoverIndex,
    selectIndex,
    handlers: {
      tabIndex: rows.length > 0 ? 0 : undefined,
      onPointerDown: insp.markPointerDown,
      onKeyDown,
      onFocus: () => {
        if (insp.consumePointerFocus() || rows.length === 0) return;
        const nextDay = insp.keyboard ?? insp.pinned ?? dayOf(rows, 0);
        if (nextDay && nextDay !== insp.keyboard) {
          insp.setKeyboard(nextDay);
          onHoverDay?.(nextDay);
        }
      },
      onBlur: () => insp.setKeyboard(null),
    },
  };
}
