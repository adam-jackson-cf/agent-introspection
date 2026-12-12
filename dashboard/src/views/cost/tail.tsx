import { Fragment, useState, type ReactNode } from "react";
import { isHarness, type Row } from "../../contracts";
import {
  displayHarnessLabel,
  HarnessName,
  HoverTip,
  Panel,
  Section,
  SessionLink,
  useView,
} from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  harnessLabel,
  num,
  orDash,
  shortTime,
} from "../../format";
import {
  ariaSortFor,
  buildTailSessionItems,
  describeTailSummary,
  formatTailThresholds,
  nextSortState,
  rangeExceedsHorizon,
  rankSearchMatch,
  sortGlyph,
  type SortDir,
  type TailSessionItem,
  type TailTriggerFilter,
} from "./model";

type TailSortKey =
  | "sessionId"
  | "harness"
  | "projectBucket"
  | "triggerLabel"
  | "tasks"
  | "durationSeconds"
  | "totalTokens"
  | "cacheHitRate";

const DEFAULT_TAIL_PAGE = 15;

const TAIL_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Concentration bar:</strong> shows what share of all
      snapshot-covered tokens was burned by long-tail sessions exceeding the
      server token or duration threshold.
    </li>
    <li>
      <strong>Trigger dots:</strong> purple = Tokens + time; emerald = Tokens
      threshold only; sky blue = Duration threshold only.
    </li>
    <li>
      <strong>Inspect sessions:</strong> click any abbreviated UUIDv7 link to
      open its turn-by-turn Session timeline, click Copy to copy the full ID, or
      expand ▸ for model, UTC start time, and input/output token splits.
    </li>
  </ul>
);

function ExpandChevron({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={open ? "spark-expand-icon is-open" : "spark-expand-icon"}
      aria-hidden="true"
    >
      <path d="M3.2 2L6.8 5L3.2 8" />
    </svg>
  );
}

function TailSortTh({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
  tip,
}: {
  label: string;
  colKey: TailSortKey;
  sort: { key: TailSortKey; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
  tip?: ReactNode;
}) {
  const active = sort.key === colKey;
  const cls = [
    "cost-sort-btn",
    numeric ? "cost-sort-btn-right" : "",
    active ? "active" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const button = (
    <button type="button" className={cls} onClick={onClick}>
      <span>{label}</span>
      <span className="cost-sort-glyph" aria-hidden="true">
        {sortGlyph(active, sort.dir)}
      </span>
    </button>
  );
  return (
    <th
      scope="col"
      className={numeric ? "cost-num" : undefined}
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      {tip ? (
        <HoverTip align={numeric ? "right" : "left"} underline tip={tip}>
          {button}
        </HoverTip>
      ) : (
        button
      )}
    </th>
  );
}

export function compareTailSessions(
  a: TailSessionItem,
  b: TailSessionItem,
  sort: { key: TailSortKey; dir: SortDir },
): number {
  if (
    sort.key === "sessionId" ||
    sort.key === "harness" ||
    sort.key === "projectBucket" ||
    sort.key === "triggerLabel"
  ) {
    const mult = sort.dir === "asc" ? 1 : -1;
    return a[sort.key].localeCompare(b[sort.key]) * mult;
  }
  return compareNullableNumber(a[sort.key], b[sort.key], sort.dir);
}

function TailSummaryHeader({
  tail,
  thresholds,
  desc,
}: {
  tail: Row;
  thresholds: ReturnType<typeof formatTailThresholds>;
  desc: ReturnType<typeof describeTailSummary>;
}) {
  const tailPct = Math.min(100, Math.max(0, desc.tailSharePct ?? 0));
  const normalPct = Math.max(0, 100 - tailPct);
  const tailSessionsCount = num(tail["tail_sessions"]);
  const totalSessionsCount = num(tail["sessions"]);
  const normalSessionsCount = Math.max(
    0,
    totalSessionsCount - tailSessionsCount,
  );

  return (
    <div
      className="aa-whole-comp cost-tail-summary"
      data-zone="breakdown"
      data-q="Q24"
    >
      <div className="aa-whole-comp-head">
        <span>Tail concentration</span>
        <div className="aa-dot-legend">
          <span>
            <i style={{ background: "var(--color-primary)" }} />
            Tail {desc.tailSessionsValue} ({desc.tailShareValue})
          </span>
          <span>
            <i style={{ background: "var(--color-axis)" }} />
            Normal {fmtCount(normalSessionsCount)} sessions ({fmtPct(normalPct)}{" "}
            tokens)
          </span>
        </div>
      </div>
      <div className="aa-whole-comp-bar" aria-hidden="true">
        <span
          className="aa-whole-comp-seg"
          style={{
            width: `${tailPct}%`,
            background: "var(--color-primary)",
          }}
        />
        <span
          className="aa-whole-comp-seg"
          style={{
            width: `${normalPct}%`,
            background: "var(--color-axis)",
          }}
        />
      </div>
      <dl className="cost-tail-submeta">
        <div className="cost-tail-submeta-item">
          <dt>Threshold</dt>
          <dd>{thresholds.thresholdText}</dd>
        </div>
        <div className="cost-tail-submeta-item">
          <dt>Token trigger</dt>
          <dd>
            {fmtCount(num(tail["tokens_ge_threshold_sessions"]))} sessions
          </dd>
        </div>
        <div className="cost-tail-submeta-item">
          <dt>Duration trigger</dt>
          <dd>
            {fmtCount(num(tail["duration_ge_threshold_sessions"]))} sessions
          </dd>
        </div>
      </dl>
    </div>
  );
}

function TailSessionRow({
  item,
  open,
  onToggle,
}: {
  item: TailSessionItem;
  open: boolean;
  onToggle: () => void;
}) {
  const perTask =
    item.tasks > 0 ? Math.round(item.totalTokens / item.tasks) : null;
  const triggerDot =
    item.trigger === "both"
      ? "cost-trigger-both"
      : item.trigger === "duration"
        ? "cost-trigger-duration"
        : "cost-trigger-tokens";

  return (
    <Fragment>
      <tr className="cost-tail-row">
        <td>
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={open}
            aria-label={`Toggle token details for session ${item.sessionId}`}
            onClick={onToggle}
          >
            <ExpandChevron open={open} />
          </button>
        </td>
        <td>
          <SessionLink
            harness={item.harness}
            session={item.sessionId}
            showCopy
          />
        </td>
        <td>
          <HarnessName value={item.harness} />
        </td>
        <td>
          <span className="bucket-key cost-tail-project">
            {orDash(item.projectBucket)}
          </span>
        </td>
        <td>
          <span className="cost-trigger-badge">
            <span
              className={`cost-trigger-dot ${triggerDot}`}
              aria-hidden="true"
            />
            {item.triggerLabel}
          </span>
        </td>
        <td className="cost-num">{fmtCount(item.tasks)}</td>
        <td className="cost-num">{fmtSeconds(item.durationSeconds)}</td>
        <td className="cost-num cost-num-strong">
          {fmtTokens(item.totalTokens)}
        </td>
        <td className="cost-num">
          <HoverTip
            align="right"
            tip={`Cache hit across ${fmtTokens(item.inputTokens)} input tokens in this session.`}
          >
            <span>{fmtPct(item.cacheHitRate)}</span>
          </HoverTip>
        </td>
      </tr>
      {open && (
        <tr className="cost-tail-drawer-row">
          <td colSpan={9}>
            <div className="cost-drawer">
              <dl className="cost-drawer-dl cost-drawer-dl-tail">
                <div className="cost-drawer-item">
                  <dt>Model</dt>
                  <dd>{orDash(item.model)}</dd>
                </div>
                <div className="cost-drawer-item">
                  <dt>Started (UTC)</dt>
                  <dd>{shortTime(item.started)}</dd>
                </div>
                <div className="cost-drawer-item">
                  <dt>Bucket class</dt>
                  <dd>{item.bucketClassLabel}</dd>
                </div>
                <div className="cost-drawer-item">
                  <dt>Input tokens</dt>
                  <dd>{fmtTokens(item.inputTokens)}</dd>
                </div>
                <div className="cost-drawer-item">
                  <dt>Output tokens</dt>
                  <dd>{fmtTokens(item.outputTokens)}</dd>
                </div>
                <div className="cost-drawer-item">
                  <dt>Tokens / task</dt>
                  <dd>{perTask !== null ? fmtTokens(perTask) : ""}</dd>
                </div>
              </dl>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

const TRIGGER_OPTIONS: {
  id: TailTriggerFilter;
  label: string;
  dotClass?: string;
}[] = [
  { id: "all", label: "All" },
  { id: "both", label: "Tokens + time", dotClass: "cost-trigger-both" },
  { id: "tokens", label: "Tokens", dotClass: "cost-trigger-tokens" },
  { id: "duration", label: "Duration", dotClass: "cost-trigger-duration" },
];

export function filterTailSessions(
  sessions: TailSessionItem[],
  triggerFilter: TailTriggerFilter,
  query: string,
  sort: { key: TailSortKey; dir: SortDir },
): TailSessionItem[] {
  const byTrigger =
    triggerFilter === "all"
      ? sessions
      : sessions.filter((s) => s.trigger === triggerFilter);
  if (!query.trim()) {
    return byTrigger.toSorted((a, b) => compareTailSessions(a, b, sort));
  }
  return byTrigger
    .map((item) => ({
      item,
      score: rankSearchMatch(query, item.projectBucket, [
        item.sessionId,
        item.model,
        item.harness,
        harnessLabel(item.harness),
        isHarness(item.harness) ? displayHarnessLabel(item.harness) : "",
      ]),
    }))
    .filter((entry) => entry.score > 0)
    .toSorted(
      (a, b) => b.score - a.score || compareTailSessions(a.item, b.item, sort),
    )
    .map((entry) => entry.item);
}

function TailTableControls({
  query,
  triggerFilter,
  visibleCount,
  filteredCount,
  serverNote,
  onQuery,
  onTrigger,
}: {
  query: string;
  triggerFilter: TailTriggerFilter;
  visibleCount: number;
  filteredCount: number;
  serverNote: string;
  onQuery: (v: string) => void;
  onTrigger: (t: TailTriggerFilter) => void;
}) {
  return (
    <div className="cost-panel-controls">
      <div className="cost-panel-inputs">
        <input
          type="search"
          className="cost-search-input"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search project, harness, model, or session..."
          aria-label="Search long-tail sessions"
        />
        <div
          className="cost-seg"
          role="group"
          aria-label="Filter by tail trigger"
        >
          {TRIGGER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={
                triggerFilter === opt.id
                  ? "cost-seg-btn active"
                  : "cost-seg-btn"
              }
              data-label={opt.label}
              data-has-dot={opt.dotClass ? "true" : undefined}
              aria-pressed={triggerFilter === opt.id}
              onClick={() => onTrigger(opt.id)}
            >
              <span className="cost-seg-inner">
                {opt.dotClass && (
                  <span
                    className={`cost-trigger-dot ${opt.dotClass}`}
                    aria-hidden="true"
                  />
                )}
                {opt.label}
              </span>
            </button>
          ))}
        </div>
      </div>
      <span className="cost-scope-count">
        Showing {fmtCount(visibleCount)} of {fmtCount(filteredCount)} loaded
        {serverNote}
      </span>
    </div>
  );
}

function TailTableFooter({
  footNote,
  showToggle,
  showAll,
  totalFiltered,
  onToggle,
}: {
  footNote: string;
  showToggle: boolean;
  showAll: boolean;
  totalFiltered: number;
  onToggle: () => void;
}) {
  return (
    <div className="cost-panel-foot">
      <span>{footNote}</span>
      {showToggle && (
        <button type="button" className="cost-more-btn" onClick={onToggle}>
          {showAll
            ? `Show top ${DEFAULT_TAIL_PAGE}`
            : `Show all ${fmtCount(totalFiltered)} loaded`}
        </button>
      )}
    </div>
  );
}

function TailSessionsTable({
  sessions,
  desc,
  horizonDays,
}: {
  sessions: TailSessionItem[];
  desc: ReturnType<typeof describeTailSummary>;
  horizonDays: number;
}) {
  const [query, setQuery] = useState("");
  const [triggerFilter, setTriggerFilter] = useState<TailTriggerFilter>("all");
  const [showAll, setShowAll] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: TailSortKey; dir: SortDir }>({
    key: "totalTokens",
    dir: "desc",
  });

  const filtered = filterTailSessions(sessions, triggerFilter, query, sort);
  const hasQuery = query.trim().length > 0;
  const visible =
    showAll || hasQuery ? filtered : filtered.slice(0, DEFAULT_TAIL_PAGE);
  const serverTotal = sessions[0]?.totalRows ?? sessions.length;
  const serverNote =
    serverTotal > sessions.length
      ? ` (${fmtCount(serverTotal)} total in range)`
      : "";
  const footNote =
    desc.tailPartial && desc.coveredStart
      ? `Snapshot horizon covers ${desc.coveredStart} onward only (last ${horizonDays}d) · Expand ▸ for model, start time, and input/output split`
      : `Snapshot horizon: last ${horizonDays}d · Expand ▸ for model, UTC start time, and input/output token split`;
  const onSort = (key: TailSortKey, defaultDir: SortDir = "desc") =>
    setSort((cur) => nextSortState(cur, key, defaultDir));

  return (
    <>
      <TailTableControls
        query={query}
        triggerFilter={triggerFilter}
        visibleCount={visible.length}
        filteredCount={filtered.length}
        serverNote={serverNote}
        onQuery={setQuery}
        onTrigger={setTriggerFilter}
      />

      <div
        className="cost-table-wrap"
        tabIndex={0}
        aria-label="Long-tail sessions table"
      >
        <table className="cost-tail-table">
          <thead>
            <tr>
              <th scope="col" aria-label="Expand" />
              <TailSortTh
                label="Session"
                colKey="sessionId"
                sort={sort}
                onClick={() => onSort("sessionId", "asc")}
              />
              <TailSortTh
                label="Harness"
                colKey="harness"
                sort={sort}
                onClick={() => onSort("harness", "asc")}
              />
              <TailSortTh
                label="Project"
                colKey="projectBucket"
                sort={sort}
                onClick={() => onSort("projectBucket", "asc")}
              />
              <TailSortTh
                label="Trigger"
                colKey="triggerLabel"
                sort={sort}
                onClick={() => onSort("triggerLabel", "asc")}
              />
              <TailSortTh
                label="Tasks"
                colKey="tasks"
                sort={sort}
                numeric
                onClick={() => onSort("tasks")}
              />
              <TailSortTh
                label="Duration"
                colKey="durationSeconds"
                sort={sort}
                numeric
                onClick={() => onSort("durationSeconds")}
              />
              <TailSortTh
                label="Tokens"
                colKey="totalTokens"
                sort={sort}
                numeric
                onClick={() => onSort("totalTokens")}
              />
              <TailSortTh
                label="Cache hit"
                colKey="cacheHitRate"
                sort={sort}
                numeric
                onClick={() => onSort("cacheHitRate")}
                tip="Cached input tokens divided by total input tokens for this session. Higher is better ↑."
              />
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td colSpan={9} className="empty">
                  No loaded long-tail sessions match the current filter.
                </td>
              </tr>
            ) : (
              visible.map((item) => (
                <TailSessionRow
                  key={item.key}
                  item={item}
                  open={openKey === item.key}
                  onToggle={() =>
                    setOpenKey((cur) => (cur === item.key ? null : item.key))
                  }
                />
              ))
            )}
          </tbody>
        </table>
      </div>

      <TailTableFooter
        footNote={footNote}
        showToggle={!hasQuery && filtered.length > DEFAULT_TAIL_PAGE}
        showAll={showAll}
        totalFiltered={filtered.length}
        onToggle={() => setShowAll((prev) => !prev)}
      />
    </>
  );
}

export function CostTailSection({ data }: { data: Record<string, Row[]> }) {
  const { filters, errors, coverage } = useView();
  const tail = data["tail_summary"]?.[0] ?? {};
  const sessions = buildTailSessionItems(data["tail_sessions"] ?? []);
  const thresholds = formatTailThresholds(tail);
  const horizonDays = coverage?.horizonDays ?? 90;
  const desc = describeTailSummary({
    tail,
    tailFailed: "tail_summary" in errors,
    thresholds,
    snapshotBounded:
      coverage !== undefined || rangeExceedsHorizon(filters, horizonDays),
    horizonDays,
  });

  return (
    <Section zone="breakdown" dataQ="Q24" hideContributors>
      <Panel
        title="Long-tail sessions"
        titleTip="High-token or long-duration sessions from the 90-day task diagnostics snapshot; click any session link to inspect turns and calls."
        source={["tail_sessions", "tail_summary"]}
        signals={["cost.trace_spend"]}
        span={12}
        zone="breakdown"
        dataQ="Q24"
        hideContributors
        chartGuide={TAIL_GUIDE}
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Snapshot horizon:</strong> session-level tail queries use
              the rolling {horizonDays}-day task diagnostics snapshot. Ranges
              extending earlier disclose covered dates explicitly.
            </li>
            <li>
              <strong>Threshold:</strong> {thresholds.thresholdText}. Up to 30
              highest-token tail sessions are loaded per query.
            </li>
          </ul>
        }
      >
        {desc.tailUnavailable ? (
          <div className="not-applicable" role="status">
            <b>Tail sessions unavailable</b>
            <p>{desc.tailEmpty}</p>
            <p>Threshold: {thresholds.thresholdText}.</p>
          </div>
        ) : (
          <div className="cost-comp-block">
            <TailSummaryHeader
              tail={tail}
              thresholds={thresholds}
              desc={desc}
            />
            {sessions.length === 0 ? (
              <p className="empty">{desc.tailEmpty}</p>
            ) : (
              <TailSessionsTable
                sessions={sessions}
                desc={desc}
                horizonDays={horizonDays}
              />
            )}
          </div>
        )}
      </Panel>
    </Section>
  );
}
