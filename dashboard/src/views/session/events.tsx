import { Fragment, useEffect, useMemo, useState } from "react";
import type { Row } from "../../contracts";
import {
  CopyIdButton,
  HoverTip,
  Panel,
  Section,
  ViewLink,
} from "../../components";
import { columnTipFor } from "../../visualizations/column-tips";
import {
  errorCategoryLabel,
  fmtCount,
  fmtMs,
  humanLabel,
  maybe,
  sentenceCase,
  shortUuid7,
  toolNameLabel,
} from "../../format";
import {
  callOutcomeVisual,
  cleanOptionalText,
  compareNumbersNullable,
  compareStringsEmptyLast,
  matchesTextQuery,
  nextSortState,
  SESSION_PAGE_SIZE,
  sortAria,
  sortMark,
  splitTargetsList,
  type PaginatedState,
  type SortDir,
} from "./model";

type CallSortKey =
  | "at"
  | "tool"
  | "outcome"
  | "error_category"
  | "command"
  | "duration_ms"
  | "exit_code";

type SignalSortKey = "at" | "signal" | "detail" | "source" | "tool";

const CALLS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Expand any row (▸)</strong> to inspect full file targets, failure
      signatures, action kind, and linked task ID without wrapping table rows.
    </li>
    <li>
      <strong>Filter &amp; page:</strong> filter by outcome in the panel header
      (covers all session outcomes, even past page 1), scope to a turn in the
      top toolbar, or search visible page rows by tool, command, or target.
    </li>
  </ul>
);

const CALLS_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Server-side pagination:</strong> loads 100 tool calls per page
      ordered chronologically (UTC) while preserving full-session outcome
      filters and turn scoping.
    </li>
    <li>
      <strong>Blank cells:</strong> Error category, Command, and Exit code are
      intentionally blank when not applicable to a call.
    </li>
  </ul>
);

const SIGNALS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>User &amp; harness signals:</strong> lists interrupts, steers,
      tool approval decisions, and sandbox events aligned chronologically (UTC)
      with the session.
    </li>
    <li>
      <strong>Filter &amp; sort:</strong> filter by signal type in the panel
      header, scope to a turn in the top toolbar, or sort any column.
    </li>
  </ul>
);

const SIGNALS_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Server-side pagination:</strong> loads 100 signal events per page
      excluding normal user prompt entries.
    </li>
    <li>
      <strong>Turn alignment:</strong> signals link to turns by turn ID when
      present or by timestamp window fallback.
    </li>
  </ul>
);

function ExpandChevron({ open }: { open: boolean }) {
  return (
    <svg
      className={open ? "spark-expand-icon is-open" : "spark-expand-icon"}
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.2 2.5L7.8 6L4.2 9.5" />
    </svg>
  );
}

export function PaginationControls({
  label,
  offset,
  pageLength,
  total,
  loading,
  error,
  onChangeOffset,
}: {
  label: string;
  offset: number;
  pageLength: number;
  total: number;
  loading: boolean;
  error: string | null;
  onChangeOffset: (next: number) => void;
}) {
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + pageLength, total);
  const needsPager = total > SESSION_PAGE_SIZE || offset > 0;
  const hasPrev = offset > 0;
  const hasNext = offset + SESSION_PAGE_SIZE < total;
  const summaryText = loading
    ? `Loading ${label.toLowerCase()}…`
    : total === 0
      ? `0 ${label.toLowerCase()}`
      : `Showing ${fmtCount(start)}–${fmtCount(end)} of ${fmtCount(total)} ${label.toLowerCase()}`;
  return (
    <div className="ses-pager" aria-label={`${label} pagination`}>
      <span className="ses-scope-note">{summaryText}</span>
      {needsPager && (
        <>
          <button
            type="button"
            className="ses-pager-btn"
            disabled={!hasPrev || loading}
            onClick={() =>
              onChangeOffset(Math.max(0, offset - SESSION_PAGE_SIZE))
            }
          >
            ← Previous
          </button>
          <button
            type="button"
            className="ses-pager-btn"
            disabled={!hasNext || loading}
            onClick={() => onChangeOffset(offset + SESSION_PAGE_SIZE)}
          >
            Next →
          </button>
        </>
      )}
      {error && (
        <span className="ses-scope-note">Page load error: {error}</span>
      )}
    </div>
  );
}

const EVENT_CHUNK_SIZE = 20;

function ChunkControls({
  shown,
  loadedTotal,
  onMore,
  onAll,
}: {
  shown: number;
  loadedTotal: number;
  onMore: () => void;
  onAll: () => void;
}) {
  if (shown >= loadedTotal) return null;
  const remaining = loadedTotal - shown;
  const step = Math.min(EVENT_CHUNK_SIZE, remaining);
  return (
    <div className="ses-chunk-bar">
      <span className="ses-scope-note">
        Showing first {fmtCount(shown)} of {fmtCount(loadedTotal)} rows on this
        page
      </span>
      <div className="ses-pager">
        <button type="button" className="ses-action-btn" onClick={onMore}>
          Show {fmtCount(step)} more
        </button>
        {remaining > EVENT_CHUNK_SIZE && (
          <button type="button" className="ses-action-btn" onClick={onAll}>
            Show all {fmtCount(loadedTotal)}
          </button>
        )}
      </div>
    </div>
  );
}

function EmptyEventsNotice({
  filtered,
  unfilteredText,
  filteredText,
  onClear,
}: {
  filtered: boolean;
  unfilteredText: string;
  filteredText: string;
  onClear: () => void;
}) {
  if (!filtered) return <p className="empty">{unfilteredText}</p>;
  return (
    <div className="ses-empty-filtered">
      <p className="empty">{filteredText}</p>
      <button type="button" className="ses-action-btn" onClick={onClear}>
        Clear filters
      </button>
    </div>
  );
}

function SortHeaderLabel({
  label,
  numeric,
  tip,
}: {
  label: string;
  numeric: boolean;
  tip?: string | undefined;
}) {
  const resolved = tip ?? columnTipFor(label);
  if (!resolved) return <>{label}</>;
  return (
    <HoverTip align={numeric ? "right" : "left"} underline tip={resolved}>
      <span>{label}</span>
    </HoverTip>
  );
}

function EventSortTh<K extends string>({
  label,
  colKey,
  className,
  sort,
  onToggle,
  numeric = false,
  tip,
}: {
  label: string;
  colKey: K;
  className?: string;
  sort: { key: K; dir: SortDir } | null;
  onToggle: (key: K, def: SortDir) => void;
  numeric?: boolean;
  tip?: string;
}) {
  const active = sort?.key === colKey;
  const cls = [className, numeric ? "num" : ""].filter(Boolean).join(" ");
  return (
    <th
      scope="col"
      className={cls || undefined}
      aria-sort={sortAria(active, sort?.dir)}
    >
      <button
        type="button"
        className={`ses-sort-btn${numeric ? " num" : ""}${active ? " active" : ""}`}
        onClick={() => onToggle(colKey, numeric ? "desc" : "asc")}
      >
        <SortHeaderLabel label={label} numeric={numeric} tip={tip} />
        <span className="ses-sort-glyph" aria-hidden="true">
          {sortMark(active, sort?.dir)}
        </span>
      </button>
    </th>
  );
}

type CallDatum = {
  key: string;
  at: string;
  tool: string;
  outcomeRaw: string;
  outcome: string;
  errorCategory: string;
  command: string;
  durationMs: number | null;
  exitCode: number | null;
  failureSignature: string;
  targets: string;
  actionKind: string;
  taskId: string;
};

const humanToolName = (raw: unknown): string => {
  const clean = cleanOptionalText(raw);
  if (!clean) return "";
  return toolNameLabel(clean.toLowerCase());
};

function toCallData(rows: Row[]): CallDatum[] {
  return rows.map((row, idx) => {
    const rawOutcome = cleanOptionalText(row["outcome"]);
    const rawErr = cleanOptionalText(row["error_category"]);
    const rawAction = cleanOptionalText(row["action_kind"]);
    return {
      key: `${String(row["at"] ?? "")}-${idx}`,
      at: String(row["at"] ?? "").slice(0, 19),
      tool: humanToolName(row["tool"]),
      outcomeRaw: rawOutcome,
      outcome: rawOutcome ? sentenceCase(rawOutcome) : "",
      errorCategory: rawErr ? errorCategoryLabel(rawErr) : "",
      command: cleanOptionalText(row["command"] ?? row["command_head"]),
      durationMs: maybe(row["duration_ms"]),
      exitCode: maybe(row["exit_code"]),
      failureSignature: cleanOptionalText(row["failure_signature"]),
      targets: cleanOptionalText(row["targets"]),
      actionKind: rawAction ? humanLabel(rawAction) : "",
      taskId: cleanOptionalText(row["task_id"]),
    };
  });
}

function TargetsList({ raw }: { raw: string }) {
  const [showAll, setShowAll] = useState(false);
  const items = splitTargetsList(raw);
  if (items.length === 0) return null;
  const visible = showAll ? items : items.slice(0, 5);
  const remaining = items.length - visible.length;
  return (
    <div>
      <ul className="ses-target-list">
        {visible.map((path, idx) => (
          <li key={`${path}-${idx}`}>{path}</li>
        ))}
      </ul>
      {items.length > 5 && (
        <button
          type="button"
          className="ses-target-more"
          onClick={() => setShowAll((prev) => !prev)}
        >
          {showAll ? "Show fewer" : `+${fmtCount(remaining)} more targets`}
        </button>
      )}
    </div>
  );
}

function CallDetailDrawer({ call }: { call: CallDatum }) {
  return (
    <div className="ses-drawer">
      <dl className="ses-drawer-wide">
        {call.actionKind && (
          <>
            <dt>Action kind</dt>
            <dd>{call.actionKind}</dd>
          </>
        )}
        {call.failureSignature && (
          <>
            <dt>Failure signature</dt>
            <dd>{call.failureSignature}</dd>
          </>
        )}
        {call.targets && (
          <>
            <dt>Targets</dt>
            <dd>
              <TargetsList raw={call.targets} />
            </dd>
          </>
        )}
        {call.taskId && (
          <>
            <dt>Task ID</dt>
            <dd data-kind="id">
              <code>{shortUuid7(call.taskId)}</code>{" "}
              <CopyIdButton value={call.taskId} />
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}

function CallTableRow({
  call,
  open,
  onToggle,
}: {
  call: CallDatum;
  open: boolean;
  onToggle: () => void;
}) {
  const vis = callOutcomeVisual(call.outcomeRaw);
  const exitFailed = call.exitCode !== null && call.exitCode !== 0;
  return (
    <Fragment>
      <tr className={`ses-row${open ? " is-expanded" : ""}`}>
        <td className="ses-mono">
          <span className="ses-turn-cell">
            <button
              type="button"
              className="ses-expand-btn"
              aria-expanded={open}
              aria-label={`${open ? "Collapse" : "Expand"} ${call.tool} call at ${call.at}`}
              onClick={onToggle}
            >
              <ExpandChevron open={open} />
            </button>
            <span title={call.at}>{call.at}</span>
          </span>
        </td>
        <td title={call.tool}>{call.tool}</td>
        <td>
          {call.outcome && (
            <span className="ses-outcome-cell">
              <span style={{ color: vis.swatch }} aria-hidden="true">
                {vis.glyph}
              </span>
              <span>{call.outcome}</span>
            </span>
          )}
        </td>
        <td title={call.errorCategory}>{call.errorCategory}</td>
        <td className="ses-mono" title={call.command}>
          {call.command}
        </td>
        <td className="num ses-hide-narrow">
          {call.durationMs !== null ? fmtMs(call.durationMs) : ""}
        </td>
        <td className={`num${exitFailed ? " ses-cell-fail" : ""}`}>
          {call.exitCode !== null ? fmtCount(call.exitCode) : ""}
        </td>
      </tr>
      {open && (
        <tr className="ses-drawer-row">
          <td colSpan={7} className="ses-drawer-cell">
            <CallDetailDrawer call={call} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}
function compareCalls(
  a: CallDatum,
  b: CallDatum,
  key: CallSortKey,
  mult: number,
): number {
  if (key === "at") return compareStringsEmptyLast(a.at, b.at, mult);
  if (key === "tool") return compareStringsEmptyLast(a.tool, b.tool, mult);
  if (key === "outcome")
    return compareStringsEmptyLast(a.outcome, b.outcome, mult);
  if (key === "error_category")
    return compareStringsEmptyLast(a.errorCategory, b.errorCategory, mult);
  if (key === "command")
    return compareStringsEmptyLast(a.command, b.command, mult);
  if (key === "duration_ms")
    return compareNumbersNullable(a.durationMs, b.durationMs, mult);
  return compareNumbersNullable(a.exitCode, b.exitCode, mult);
}

export function SessionCallsTab({
  callsPage,
  callOutcomes,
  outcomeFilter,
  onOutcomeChange,
  selectedTurnLabel,
  onClearTurn,
}: {
  callsPage: PaginatedState;
  callOutcomes: string[];
  outcomeFilter: string;
  onOutcomeChange: (value: string) => void;
  selectedTurnLabel: string | null;
  onClearTurn: () => void;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: CallSortKey; dir: SortDir } | null>(
    null,
  );
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(EVENT_CHUNK_SIZE);

  useEffect(() => {
    setVisibleLimit(EVENT_CHUNK_SIZE);
  }, [callsPage.offset, outcomeFilter, selectedTurnLabel, search]);

  const callData = useMemo(() => toCallData(callsPage.rows), [callsPage.rows]);
  const searched = useMemo(
    () =>
      callData.filter((c) =>
        matchesTextQuery(
          [
            c.tool,
            c.outcome,
            c.errorCategory,
            c.command,
            c.failureSignature,
            c.targets,
          ],
          search,
        ),
      ),
    [callData, search],
  );
  const sorted = useMemo(() => {
    if (!sort) return searched;
    const mult = sort.dir === "asc" ? 1 : -1;
    return searched.toSorted((a, b) => compareCalls(a, b, sort.key, mult));
  }, [searched, sort]);
  const visibleCalls = sorted.slice(0, visibleLimit);

  const toggleSort = (key: CallSortKey, def: SortDir) =>
    setSort((cur) => nextSortState(cur, key, def));

  const hasFilter = Boolean(
    outcomeFilter || selectedTurnLabel || search.trim(),
  );
  const showControls = callsPage.total > 0 || hasFilter;
  const outcomeSelect =
    showControls && callOutcomes.length > 0 ? (
      <select
        className="ui-filter-select"
        aria-label="Filter tool calls by outcome"
        value={outcomeFilter}
        onChange={(event) => onOutcomeChange(event.target.value)}
      >
        <option value="">All outcomes ({callOutcomes.length})</option>
        {callOutcomes.map((outcome) => (
          <option key={outcome} value={outcome}>
            {sentenceCase(outcome)}
          </option>
        ))}
      </select>
    ) : undefined;

  return (
    <Section zone="lookup" dataQ="Q29" hideContributors>
      <Panel
        title="Tool calls"
        titleTip="Chronological tool invocations in this session with server-side pagination and expandable command/target detail."
        signals={[]}
        span={12}
        zone="lookup"
        dataQ="Q29"
        hideContributors
        chartGuide={CALLS_GUIDE}
        infoExtra={CALLS_DATA_NOTE}
      >
        {showControls && (
          <div className="ses-list-bar">
            <div className="ses-list-inputs">
              <input
                type="search"
                className="ses-search"
                aria-label="Search tool calls on current page"
                placeholder="Search tool, command, target…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {outcomeSelect}
              {selectedTurnLabel && (
                <span className="ses-scope-note">
                  Scoped to {selectedTurnLabel}
                </span>
              )}
            </div>
          </div>
        )}

        {sorted.length === 0 ? (
          <EmptyEventsNotice
            filtered={hasFilter}
            unfilteredText="No tool calls recorded for this session."
            filteredText="No tool calls match the active turn, outcome, or search filter."
            onClear={() => {
              setSearch("");
              onOutcomeChange("");
              onClearTurn();
            }}
          />
        ) : (
          <>
            <div className="ses-table-wrap">
              <table
                className="ses-table ses-table-fixed"
                aria-label="Tool calls"
              >
                <thead>
                  <tr>
                    <EventSortTh
                      label="At (UTC)"
                      colKey="at"
                      className="ses-call-at"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Tool"
                      colKey="tool"
                      className="ses-call-tool"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Outcome"
                      colKey="outcome"
                      className="ses-call-outcome"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Error category"
                      colKey="error_category"
                      className="ses-call-err"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Command"
                      colKey="command"
                      className="ses-call-cmd"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Duration"
                      colKey="duration_ms"
                      className="ses-call-dur ses-hide-narrow"
                      sort={sort}
                      onToggle={toggleSort}
                      numeric
                    />
                    <EventSortTh
                      label="Exit code"
                      colKey="exit_code"
                      className="ses-call-exit"
                      sort={sort}
                      onToggle={toggleSort}
                      numeric
                    />
                  </tr>
                </thead>
                <tbody>
                  {visibleCalls.map((call) => (
                    <CallTableRow
                      key={call.key}
                      call={call}
                      open={expandedKey === call.key}
                      onToggle={() =>
                        setExpandedKey(
                          expandedKey === call.key ? null : call.key,
                        )
                      }
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <ChunkControls
              shown={visibleCalls.length}
              loadedTotal={sorted.length}
              onMore={() => setVisibleLimit((n) => n + EVENT_CHUNK_SIZE)}
              onAll={() => setVisibleLimit(sorted.length)}
            />
          </>
        )}

        <div className="ses-panel-foot">
          <PaginationControls
            label="Tool calls"
            offset={callsPage.offset}
            pageLength={callsPage.rows.length}
            total={callsPage.total}
            loading={callsPage.loading}
            error={callsPage.error}
            onChangeOffset={callsPage.setOffset}
          />
          <ViewLink view="tools" query={{ tab: "lookup" }}>
            Open Tools →
          </ViewLink>
        </div>
      </Panel>
    </Section>
  );
}

type SignalDatum = {
  key: string;
  at: string;
  signal: string;
  detail: string;
  source: string;
  tool: string;
};

function toSignalData(rows: Row[]): SignalDatum[] {
  return rows.map((row, idx) => {
    const rawSig = cleanOptionalText(row["signal"] ?? row["signal_type"]);
    const rawDet = cleanOptionalText(row["detail"]);
    const rawSrc = cleanOptionalText(row["source"]);
    const rawTool = cleanOptionalText(row["tool"]);
    return {
      key: `${String(row["at"] ?? "")}-${idx}`,
      at: String(row["at"] ?? "").slice(0, 19),
      signal: rawSig ? humanLabel(rawSig) : "",
      detail: rawDet ? humanLabel(rawDet) : "",
      source: rawSrc ? sentenceCase(rawSrc) : "",
      tool: rawTool ? humanToolName(rawTool) : "",
    };
  });
}

function compareSignals(
  a: SignalDatum,
  b: SignalDatum,
  key: SignalSortKey,
  mult: number,
): number {
  return compareStringsEmptyLast(a[key], b[key], mult);
}

type FollowUpLabelItem = {
  key: string;
  turnNum: number;
  started: string;
  corrected: boolean;
  target: string;
  correctionKind: string;
  handoffIntent: string;
  proactiveGap: boolean | null;
};

const trimField = (row: Row, key: string): string =>
  String(row[key] ?? "").trim();

const labelOrDash = (value: string): string =>
  value ? humanLabel(value) : "—";

const PROACTIVE_GAP_THRESHOLD = 0.5;

function parseProactiveGap(raw: unknown): boolean | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const score = Number(raw);
  return Number.isFinite(score) ? score >= PROACTIVE_GAP_THRESHOLD : null;
}

function taskToFollowUpLabel(task: Row, idx: number): FollowUpLabelItem | null {
  const target = trimField(task, "friction_target_next");
  const correctionKind = trimField(task, "correction_kind");
  const handoffIntent = trimField(task, "handoff_intent_next");
  const corrected = Number(task["corrected_next"] ?? 0) === 1;
  const proactiveGap = parseProactiveGap(task["proactive_gap_next"]);
  const hasAny =
    corrected ||
    proactiveGap === true ||
    Boolean(target || correctionKind || handoffIntent);
  if (!hasAny) return null;
  return {
    key: `${String(task["task_id"] ?? idx)}-${idx}`,
    turnNum: idx + 1,
    started: String(task["started"] ?? "").slice(0, 19),
    corrected,
    target: labelOrDash(target),
    correctionKind: labelOrDash(correctionKind),
    handoffIntent: labelOrDash(handoffIntent),
    proactiveGap,
  };
}

function toFollowUpLabelItems(
  tasks: Row[],
  selectedTurn: number | null,
): FollowUpLabelItem[] {
  const out: FollowUpLabelItem[] = [];
  for (let i = 0; i < tasks.length; i += 1) {
    if (selectedTurn !== null && selectedTurn !== i) continue;
    const item = taskToFollowUpLabel(tasks[i]!, i);
    if (item) out.push(item);
  }
  return out;
}

function FollowUpPromptLabelsPanel({
  items,
  selectedTurnLabel,
}: {
  items: FollowUpLabelItem[];
  selectedTurnLabel: string | null;
}) {
  if (items.length === 0) return null;
  return (
    <Panel
      title="Follow-up prompt labels"
      titleTip="Per-turn Jev follow-up prompt classifications (corrections, friction attribution, proactive gaps, and handoff intent) recorded for this session."
      signals={[]}
      span={12}
      zone="lookup"
      dataQ="Q29"
      hideContributors
    >
      {selectedTurnLabel && (
        <p className="ses-scope-note">Scoped to {selectedTurnLabel}</p>
      )}
      <div className="ses-table-wrap">
        <table
          className="ses-table ses-table-fixed"
          aria-label="Follow-up prompt labels"
        >
          <thead>
            <tr>
              <th className="ses-fl-turn">Turn</th>
              <th className="ses-fl-started">Started (UTC)</th>
              <th className="ses-fl-bool">Corrected</th>
              <th className="ses-fl-target">Friction target</th>
              <th className="ses-fl-kind">Correction kind</th>
              <th className="ses-fl-intent">Handoff intent</th>
              <th className="ses-fl-gap">Proactive gap</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.key} className="ses-row">
                <td className="ses-mono">#{item.turnNum}</td>
                <td
                  className="ses-mono ses-fl-started-cell"
                  title={item.started ? `${item.started} UTC` : undefined}
                >
                  {item.started}
                </td>
                <td>{item.corrected ? "Yes" : "No"}</td>
                <td title={item.target !== "—" ? item.target : undefined}>
                  {item.target}
                </td>
                <td
                  title={
                    item.correctionKind !== "—"
                      ? item.correctionKind
                      : undefined
                  }
                >
                  {item.correctionKind}
                </td>
                <td
                  title={
                    item.handoffIntent !== "—" ? item.handoffIntent : undefined
                  }
                >
                  {item.handoffIntent}
                </td>
                <td>
                  {item.proactiveGap === null
                    ? "—"
                    : item.proactiveGap
                      ? "Yes"
                      : "No"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function SignalsEmptyNotice({
  hasFilter,
  hasFollowUpLabels,
  onClear,
  onJumpCalls,
}: {
  hasFilter: boolean;
  hasFollowUpLabels: boolean;
  onClear: () => void;
  onJumpCalls?: (() => void) | undefined;
}) {
  const unfilteredText = hasFollowUpLabels
    ? "0 mid-turn interrupts, steers, or approval events recorded in this session — see Follow-up prompt labels below for post-turn friction signals."
    : "No mid-turn user interrupts, steers, or approval signals recorded for this session.";
  return (
    <div className="ses-empty-stack">
      <EmptyEventsNotice
        filtered={hasFilter}
        unfilteredText={unfilteredText}
        filteredText="No user signals match the active turn, type, or search filter."
        onClear={onClear}
      />
      {!hasFilter && onJumpCalls && (
        <button
          type="button"
          className="view-link ses-empty-jump"
          onClick={onJumpCalls}
        >
          Inspect tool calls →
        </button>
      )}
    </div>
  );
}

function SignalTypeSelect({
  showControls,
  signalTypes,
  value,
  onChange,
}: {
  showControls: boolean;
  signalTypes: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  if (!showControls || signalTypes.length === 0) return null;
  return (
    <select
      className="ui-filter-select"
      aria-label="Filter user signals by type"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">All signal types ({signalTypes.length})</option>
      {signalTypes.map((sigType) => (
        <option key={sigType} value={sigType}>
          {humanLabel(sigType)}
        </option>
      ))}
    </select>
  );
}

export function SessionSignalsTab({
  signalsPage,
  signalTypes,
  signalTypeFilter,
  onSignalTypeChange,
  selectedTurnLabel,
  onClearTurn,
  tasks = [],
  selectedTurn = null,
  onJumpCalls,
}: {
  signalsPage: PaginatedState;
  signalTypes: string[];
  signalTypeFilter: string;
  onSignalTypeChange: (value: string) => void;
  selectedTurnLabel: string | null;
  onClearTurn: () => void;
  tasks?: Row[];
  selectedTurn?: number | null;
  onJumpCalls?: () => void;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: SignalSortKey; dir: SortDir } | null>(
    null,
  );
  const [visibleLimit, setVisibleLimit] = useState(EVENT_CHUNK_SIZE);

  useEffect(() => {
    setVisibleLimit(EVENT_CHUNK_SIZE);
  }, [signalsPage.offset, signalTypeFilter, selectedTurnLabel, search]);

  const signalData = useMemo(
    () => toSignalData(signalsPage.rows),
    [signalsPage.rows],
  );
  const followUpLabels = useMemo(
    () => toFollowUpLabelItems(tasks, selectedTurn),
    [tasks, selectedTurn],
  );
  const searched = useMemo(
    () =>
      signalData.filter((s) =>
        matchesTextQuery([s.signal, s.detail, s.source, s.tool], search),
      ),
    [signalData, search],
  );
  const sorted = useMemo(() => {
    if (!sort) return searched;
    const mult = sort.dir === "asc" ? 1 : -1;
    return searched.toSorted((a, b) => compareSignals(a, b, sort.key, mult));
  }, [searched, sort]);
  const visibleSignals = sorted.slice(0, visibleLimit);

  const toggleSort = (key: SignalSortKey, def: SortDir) =>
    setSort((cur) => nextSortState(cur, key, def));

  const hasFilter = Boolean(
    signalTypeFilter || selectedTurnLabel || search.trim(),
  );
  const showControls = signalsPage.total > 0 || hasFilter;
  const typeSelect = (
    <SignalTypeSelect
      showControls={showControls}
      signalTypes={signalTypes}
      value={signalTypeFilter}
      onChange={onSignalTypeChange}
    />
  );

  return (
    <Section zone="lookup" dataQ="Q29" hideContributors>
      <Panel
        title="User signals"
        titleTip="Chronological interrupts, steers, tool approvals, and sandbox events recorded in this session."
        signals={[]}
        span={12}
        zone="lookup"
        dataQ="Q29"
        hideContributors
        chartGuide={SIGNALS_GUIDE}
        infoExtra={SIGNALS_DATA_NOTE}
      >
        {showControls && (
          <div className="ses-list-bar">
            <div className="ses-list-inputs">
              <input
                type="search"
                className="ses-search"
                aria-label="Search user signals on current page"
                placeholder="Search signal, detail, tool…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {typeSelect}
              {selectedTurnLabel && (
                <span className="ses-scope-note">
                  Scoped to {selectedTurnLabel}
                </span>
              )}
            </div>
          </div>
        )}

        {sorted.length === 0 ? (
          <SignalsEmptyNotice
            hasFilter={hasFilter}
            hasFollowUpLabels={followUpLabels.length > 0}
            onClear={() => {
              setSearch("");
              onSignalTypeChange("");
              onClearTurn();
            }}
            onJumpCalls={onJumpCalls}
          />
        ) : (
          <>
            <div className="ses-table-wrap">
              <table
                className="ses-table ses-table-fixed"
                aria-label="User signals"
              >
                <thead>
                  <tr>
                    <EventSortTh
                      label="At (UTC)"
                      colKey="at"
                      className="ses-sig-at"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Signal"
                      colKey="signal"
                      className="ses-sig-name"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Detail"
                      colKey="detail"
                      className="ses-sig-detail"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <EventSortTh
                      label="Source"
                      colKey="source"
                      className="ses-sig-source"
                      sort={sort}
                      onToggle={toggleSort}
                      tip="Signal origin: User = interactive prompt or approval; Config = rule or harness auto-approval; System = runtime interrupt or sandbox event."
                    />
                    <EventSortTh
                      label="Tool"
                      colKey="tool"
                      className="ses-sig-tool"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                  </tr>
                </thead>
                <tbody>
                  {visibleSignals.map((sig) => (
                    <tr key={sig.key} className="ses-row">
                      <td className="ses-mono">{sig.at}</td>
                      <td title={sig.signal}>{sig.signal}</td>
                      <td title={sig.detail}>{sig.detail}</td>
                      <td title={sig.source}>{sig.source}</td>
                      <td title={sig.tool}>{sig.tool}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ChunkControls
              shown={visibleSignals.length}
              loadedTotal={sorted.length}
              onMore={() => setVisibleLimit((n) => n + EVENT_CHUNK_SIZE)}
              onAll={() => setVisibleLimit(sorted.length)}
            />
          </>
        )}

        <div className="ses-panel-foot">
          <PaginationControls
            label="User signals"
            offset={signalsPage.offset}
            pageLength={signalsPage.rows.length}
            total={signalsPage.total}
            loading={signalsPage.loading}
            error={signalsPage.error}
            onChangeOffset={signalsPage.setOffset}
          />
          <ViewLink view="friction" query={{ tab: "handoffs" }}>
            Open Friction →
          </ViewLink>
        </div>
      </Panel>
      <FollowUpPromptLabelsPanel
        items={followUpLabels}
        selectedTurnLabel={selectedTurnLabel}
      />
    </Section>
  );
}
