import type { ReactNode } from "react";
import { HoverTip } from "../components";
import { columnTipFor } from "./column-tips";

export type SortableColumnSpec<K extends string> = {
  key: K;
  label: string;
  numeric?: boolean;
  tip?: ReactNode;
};

export function SortableTableHead<
  K extends string,
  C extends SortableColumnSpec<K> = SortableColumnSpec<K>,
>({
  columns,
  sortKey,
  sortDir,
  onToggle,
}: {
  columns: readonly C[];
  sortKey: K;
  sortDir: "asc" | "desc";
  onToggle: (col: C) => void;
}) {
  return (
    <thead>
      <tr>
        {columns.map((col) => {
          const active = sortKey === col.key;
          const glyph = active ? (sortDir === "asc" ? "↑" : "↓") : "↕";
          const ariaSort = active
            ? sortDir === "asc"
              ? "ascending"
              : "descending"
            : "none";
          const resolvedTip = col.tip ?? columnTipFor(col.label);
          return (
            <th
              key={col.key}
              scope="col"
              className={col.numeric ? "num" : undefined}
              aria-sort={ariaSort}
            >
              <button
                type="button"
                className={active ? "spark-sort-btn active" : "spark-sort-btn"}
                onClick={() => onToggle(col)}
              >
                {resolvedTip ? (
                  <HoverTip
                    align={col.numeric ? "right" : "left"}
                    underline
                    tip={resolvedTip}
                  >
                    <span>{col.label}</span>
                  </HoverTip>
                ) : (
                  <span>{col.label}</span>
                )}
                <span className="spark-sort-mark" aria-hidden="true">
                  {glyph}
                </span>
              </button>
            </th>
          );
        })}
      </tr>
    </thead>
  );
}
