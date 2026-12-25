import { useState } from "react";
import { fmtCount } from "../format";
import type { RadarSpoke } from "./radar-math";

export type RadarProjectOption = {
  id: string;
  label: string;
  count?: number | undefined;
  unit?: string | undefined;
};

function matchRadarItem<T>(
  items: readonly T[],
  getId: (item: T) => string,
  selectedId: string,
  globalProjectFilter?: string | undefined,
): T | undefined {
  return (
    items.find((i) => getId(i) === selectedId) ??
    items.find((i) => getId(i) === globalProjectFilter) ??
    items[0]
  );
}

function resolveSubjectLabel(
  isAllMode: boolean,
  bucket: string | undefined,
  globalProjectFilter: string | undefined,
): string {
  if (isAllMode) return "All projects";
  return bucket ?? globalProjectFilter ?? "Active scope";
}

export function resolveRadarProjectSelection<T>(opts: {
  items: readonly T[];
  getId: (item: T) => string;
  selectedId: string;
  globalProjectFilter?: string | undefined;
  defaultId?: string | undefined;
}): {
  defaultId: string;
  isAllMode: boolean;
  selected: T | undefined;
  anchor: T | undefined;
  selectedId: string;
  subjectLabel: string;
} {
  const { items, getId, selectedId, globalProjectFilter } = opts;
  const first = items[0];
  const defaultId = opts.defaultId || (first ? getId(first) : "");
  const isAllMode = selectedId === "" && !globalProjectFilter;
  const selected = isAllMode
    ? undefined
    : matchRadarItem(items, getId, selectedId, globalProjectFilter);
  const bucket = selected ? getId(selected) : undefined;
  return {
    defaultId,
    isAllMode,
    selected,
    anchor: selected ?? first,
    selectedId: bucket ?? "",
    subjectLabel: resolveSubjectLabel(isAllMode, bucket, globalProjectFilter),
  };
}

export function useRadarProjectSelection<T>(opts: {
  items: readonly T[];
  getId: (item: T) => string;
  globalProjectFilter?: string | undefined;
}) {
  const scope = opts.globalProjectFilter ?? "";
  const [localPick, setLocalPick] = useState<{
    scope: string;
    id: string;
  } | null>(null);
  const rawSelectedId =
    localPick && localPick.scope === scope ? localPick.id : scope;
  const validSelectedId =
    rawSelectedId !== "" &&
    opts.items.some((item) => opts.getId(item) === rawSelectedId)
      ? rawSelectedId
      : "";
  const sel = resolveRadarProjectSelection({
    items: opts.items,
    getId: opts.getId,
    selectedId: validSelectedId,
    globalProjectFilter: opts.globalProjectFilter,
  });
  const setSelectedId = (id: string) => setLocalPick({ scope, id });
  return { sel, setSelectedId };
}

export function RadarProjectSelect({
  projects,
  selectedId,
  globalProjectFilter,
  onSelectLocal,
  onClearGlobalProject,
}: {
  projects: readonly RadarProjectOption[];
  selectedId: string;
  globalProjectFilter?: string | undefined;
  onSelectLocal: (id: string) => void;
  onClearGlobalProject?: (() => void) | undefined;
}) {
  if (projects.length === 0 && !globalProjectFilter) return null;
  const hasSelected =
    selectedId !== "" && projects.some((p) => p.id === selectedId);
  return (
    <div className="pm-radar-header-pickers">
      <label className="pm-picker-inline">
        <span>Project</span>
        <select
          aria-label="Inspect project on radar"
          value={hasSelected ? selectedId : ""}
          onChange={(e) => {
            const next = e.target.value;
            if (next === "" && globalProjectFilter && onClearGlobalProject) {
              onClearGlobalProject();
              return;
            }
            onSelectLocal(next);
          }}
        >
          <option value="">
            {globalProjectFilter
              ? "All projects (clear project filter)"
              : `All projects (${projects.length})`}
          </option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.count !== undefined && p.unit
                ? `${p.label} (${fmtCount(p.count)} ${p.unit})`
                : p.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function toAllProjectsMedianSpokes(spokes: RadarSpoke[]): RadarSpoke[] {
  return spokes.map((spoke) => ({
    ...spoke,
    score: spoke.baselineScore,
    rawText:
      spoke.baselineText ??
      (spoke.baselineScore !== null
        ? `${Math.round(spoke.baselineScore)} pts`
        : "—"),
  }));
}
