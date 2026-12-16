import type { ReactNode } from "react";
import { HoverTip } from "../../components";
import { columnTipFor } from "../../visualizations/column-tips";
import type { SortDir } from "./model";

function sortMeta(active: boolean, dir: SortDir) {
  if (!active) return { ariaSort: "none" as const, glyph: "↕" };
  return dir === "asc"
    ? { ariaSort: "ascending" as const, glyph: "▲" }
    : { ariaSort: "descending" as const, glyph: "▼" };
}

type SortHeaderProps<K extends string> = {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir };
  onSort: (key: K, defaultDir?: SortDir) => void;
  defaultDir?: SortDir;
  align?: "left" | "right";
  tip?: ReactNode;
};

function SortButtonContent<K extends string>({
  label,
  colKey,
  sort,
  onSort,
  defaultDir = "desc",
  align = "left",
  tip,
}: SortHeaderProps<K>) {
  const active = sort.key === colKey;
  const { glyph } = sortMeta(active, sort.dir);
  const rightClass = align === "right" ? "tools-sort-btn-right" : "";
  const activeClass = active ? "active" : "";
  const btnClass = `tools-sort-btn ${rightClass} ${activeClass}`.trim();

  const button = (
    <button
      type="button"
      className={btnClass}
      onClick={() => onSort(colKey, defaultDir)}
    >
      {label}
      <span className="tools-sort-glyph" aria-hidden="true">
        {glyph}
      </span>
    </button>
  );

  const resolvedTip = tip ?? columnTipFor(label);
  if (!resolvedTip) return button;
  return (
    <HoverTip align={align} underline tip={resolvedTip}>
      {button}
    </HoverTip>
  );
}

export function SortHeader<K extends string>(props: SortHeaderProps<K>) {
  const { colKey, sort, align = "left" } = props;
  const { ariaSort } = sortMeta(sort.key === colKey, sort.dir);
  return (
    <div
      className={align === "right" ? "tools-num" : undefined}
      role="columnheader"
      aria-sort={ariaSort}
    >
      <SortButtonContent {...props} />
    </div>
  );
}

export function SortTh<K extends string>(props: SortHeaderProps<K>) {
  const { colKey, sort, align = "left" } = props;
  const { ariaSort } = sortMeta(sort.key === colKey, sort.dir);
  return (
    <th
      scope="col"
      className={align === "right" ? "tools-num" : undefined}
      aria-sort={ariaSort}
    >
      <SortButtonContent {...props} />
    </th>
  );
}
