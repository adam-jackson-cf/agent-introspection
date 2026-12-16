import { Fragment, useState, type ReactNode } from "react";
import type { Row, Scalar } from "../contracts";
import { HoverTip } from "../components";
import { sortRows, type Column, type Sort } from "../charts";
import { ExpandChevron } from "./expand-chevron";

export type RichColumn = Column & {
  headerTip?: ReactNode | string | undefined;
};

const cell = (value: Scalar | Scalar[] | undefined): ReactNode =>
  value === null || value === undefined
    ? "—"
    : Array.isArray(value)
      ? value.join(", ")
      : typeof value === "number"
        ? new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(
            value,
          )
        : String(value);

const isBlank = (value: Scalar | Scalar[] | undefined) =>
  value === null || value === undefined;

function HeaderLabel({ column }: { column: RichColumn }) {
  if (!column.headerTip) return <>{column.label}</>;
  return (
    <HoverTip
      align={column.numeric ? "right" : "left"}
      underline
      tip={column.headerTip}
    >
      <span>{column.label}</span>
    </HoverTip>
  );
}

function RichSortHeader({
  column,
  sort,
  onSort,
}: {
  column: RichColumn;
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
}) {
  const active = sort?.key === column.key;
  const firstDescending = Boolean(column.numeric);
  const toggle = () =>
    onSort(
      !active
        ? { key: column.key, descending: firstDescending }
        : sort.descending === firstDescending
          ? { key: column.key, descending: !firstDescending }
          : null,
    );
  return (
    <th
      scope="col"
      className={column.numeric ? "num" : undefined}
      title={column.title}
      aria-sort={
        active ? (sort.descending ? "descending" : "ascending") : "none"
      }
    >
      <button type="button" className="sort" onClick={toggle}>
        <HeaderLabel column={column} />
        <span
          className={active ? "sort-mark" : "sort-mark sort-mark-idle"}
          aria-hidden="true"
        >
          {active ? (sort.descending ? "▼" : "▲") : "⇅"}
        </span>
      </button>
    </th>
  );
}

function ExpandToggleCell({
  expandable,
  isOpen,
  ariaLabel,
  onToggle,
}: {
  expandable: boolean;
  isOpen: boolean;
  ariaLabel: string;
  onToggle: () => void;
}) {
  return (
    <td className="exp-col-td">
      {expandable ? (
        <button
          type="button"
          className="spark-expand-btn"
          aria-expanded={isOpen}
          aria-label={ariaLabel}
          onClick={onToggle}
        >
          <ExpandChevron open={isOpen} />
        </button>
      ) : null}
    </td>
  );
}

function ExpandableTableRow({
  row,
  rowId,
  columns,
  hasExpand,
  expandable,
  isOpen,
  onToggle,
  renderExpanded,
  expandAriaLabel,
}: {
  row: Row;
  rowId: string;
  columns: RichColumn[];
  hasExpand: boolean;
  expandable: boolean;
  isOpen: boolean;
  onToggle: (key: string) => void;
  renderExpanded?: ((row: Row) => ReactNode) | undefined;
  expandAriaLabel?: ((row: Row) => string) | undefined;
}) {
  const ariaLabel = expandAriaLabel
    ? expandAriaLabel(row)
    : `${isOpen ? "Collapse" : "Expand"} row details`;
  return (
    <Fragment>
      <tr className={isOpen ? "exp-row-open" : undefined}>
        {hasExpand && (
          <ExpandToggleCell
            expandable={expandable}
            isOpen={isOpen}
            ariaLabel={ariaLabel}
            onToggle={() => onToggle(rowId)}
          />
        )}
        {columns.map((column) => (
          <td key={column.key} className={column.numeric ? "num" : undefined}>
            {column.render ? column.render(row) : cell(row[column.key])}
          </td>
        ))}
      </tr>
      {isOpen && renderExpanded && (
        <tr className="exp-drawer-row">
          <td colSpan={columns.length + 1}>{renderExpanded(row)}</td>
        </tr>
      )}
    </Fragment>
  );
}

export function ExpandableDataTable({
  columns,
  rows,
  empty = "No rows for the selected range.",
  label,
  rowKey,
  canExpand,
  expandedKey,
  onToggleExpand,
  renderExpanded,
  expandAriaLabel,
}: {
  columns: RichColumn[];
  rows: Row[];
  empty?: string;
  label?: string;
  rowKey?: ((row: Row, index: number) => string) | undefined;
  canExpand?: ((row: Row) => boolean) | undefined;
  expandedKey?: string | null | undefined;
  onToggleExpand?: ((key: string) => void) | undefined;
  renderExpanded?: ((row: Row) => ReactNode) | undefined;
  expandAriaLabel?: ((row: Row) => string) | undefined;
}) {
  const [sort, setSort] = useState<Sort | null>(null);
  const [localExpanded, setLocalExpanded] = useState<string | null>(null);
  if (rows.length === 0) return <p className="empty">{empty}</p>;

  const hasExpand = Boolean(renderExpanded);
  const activeExpanded =
    onToggleExpand !== undefined ? (expandedKey ?? null) : localExpanded;
  const toggleRow = (key: string) => {
    if (onToggleExpand) onToggleExpand(key);
    else setLocalExpanded((cur) => (cur === key ? null : key));
  };
  const sortable = (column: RichColumn) =>
    rows.length > 1 && rows.some((row) => !isBlank(row[column.key]));
  const sorted = sortRows(rows, sort, columns);

  return (
    <div
      className="table-wrap"
      tabIndex={0}
      role={label ? "region" : undefined}
      aria-label={label || undefined}
    >
      <table>
        <thead>
          <tr>
            {hasExpand && (
              <th scope="col" className="exp-col-th" aria-label="Expand row" />
            )}
            {columns.map((column) =>
              sortable(column) ? (
                <RichSortHeader
                  key={column.key}
                  column={column}
                  sort={sort}
                  onSort={setSort}
                />
              ) : (
                <th
                  key={column.key}
                  scope="col"
                  className={column.numeric ? "num" : undefined}
                  title={column.title}
                >
                  <HeaderLabel column={column} />
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, index) => {
            const key = rowKey ? rowKey(row, index) : String(index);
            const expandable = hasExpand && (canExpand ? canExpand(row) : true);
            return (
              <ExpandableTableRow
                key={key}
                row={row}
                rowId={key}
                columns={columns}
                hasExpand={hasExpand}
                expandable={expandable}
                isOpen={expandable && activeExpanded === key}
                onToggle={toggleRow}
                renderExpanded={renderExpanded}
                expandAriaLabel={expandAriaLabel}
              />
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
