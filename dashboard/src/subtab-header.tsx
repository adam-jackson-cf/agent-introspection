import type { KeyboardEvent, ReactNode } from "react";

export type SubTabItem<T extends string> = {
  id: T;
  label: string;
};

export function SubTabBar<T extends string>({
  tabs,
  active,
  ariaLabel,
  idPrefix,
  onSelect,
  right,
}: {
  tabs: readonly SubTabItem<T>[];
  active: T;
  ariaLabel: string;
  idPrefix?: string | undefined;
  onSelect: (next: T) => void;
  right?: ReactNode;
}) {
  const moveTo = (next: T) => {
    onSelect(next);
    if (idPrefix && typeof document !== "undefined") {
      document.getElementById(`${idPrefix}-subtab-${next}`)?.focus();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.findIndex((t) => t.id === active);
    if (idx < 0 || tabs.length === 0) return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveTo(tabs[(idx + 1) % tabs.length]!.id);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveTo(tabs[(idx - 1 + tabs.length) % tabs.length]!.id);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveTo(tabs[0]!.id);
    } else if (event.key === "End") {
      event.preventDefault();
      moveTo(tabs[tabs.length - 1]!.id);
    }
  };

  return (
    <div className="subtab-rail">
      <div
        className="aa-subtabs"
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={onKeyDown}
      >
        {tabs.map((tab) => {
          const isActive = active === tab.id;
          return (
            <button
              key={tab.id}
              id={idPrefix ? `${idPrefix}-subtab-${tab.id}` : undefined}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls={
                idPrefix ? `${idPrefix}-subpanel-${tab.id}` : undefined
              }
              tabIndex={isActive ? 0 : -1}
              data-label={tab.label}
              className={isActive ? "aa-subtab active" : "aa-subtab"}
              onClick={() => onSelect(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {right && <div className="subtab-rail-right">{right}</div>}
    </div>
  );
}

export function SubTabContextBar({
  summary,
  controls,
}: {
  summary: ReactNode;
  controls?: ReactNode;
}) {
  return (
    <div className="subtab-ctx-bar">
      <div className="subtab-ctx-summary">{summary}</div>
      {controls && <div className="subtab-ctx-controls">{controls}</div>}
    </div>
  );
}
