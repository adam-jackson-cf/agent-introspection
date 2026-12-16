import { useMemo, useState } from "react";
import type { Row } from "../../contracts";
import { HoverTip, Panel, Section } from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  maybe,
  num,
  plural,
  sentenceCase,
} from "../../format";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  buildModelUsageRows,
  buildTokenKindSlices,
  callOutcomeVisual,
  cleanOptionalText,
  compareNumbersNullable,
  compareStringsEmptyLast,
  nextSortState,
  sortAria,
  sortMark,
  type ModelUsageRow,
  type SessionSummary,
  type SortDir,
  type TokenSlice,
  type UsageGrouping,
} from "./model";

type KindSortKey = "label" | "sharePct" | "tokens" | "basisNote";
type ModelSortKey =
  | "label"
  | "sharePct"
  | "operations"
  | "input"
  | "cached"
  | "output"
  | "reasoning";
type ModelCallSortKey = "outcome" | "error_class" | "n" | "ttft_p50" | "p50";

const USAGE_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>100% session token composition:</strong> hover any donut slice or
      ranked table row to cross-highlight exact token volume and share.
    </li>
    <li>
      <strong>Switch grouping:</strong> toggle between{" "}
      <strong>By token kind</strong> (mutually exclusive cached input, uncached
      input, visible output, and reasoning) and{" "}
      <strong>By model &amp; effort</strong> in the panel header.
    </li>
    <li>
      <strong>Sortable columns:</strong> click any column header to sort; click
      a third time to restore default share order.
    </li>
  </ul>
);

const USAGE_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Full-session grain:</strong> aggregated across all usage events in
      this session (not filtered by individual turn).
    </li>
    <li>
      <strong>Subset relationships:</strong> Cached input is a subset of Input
      tokens; Reasoning output is a subset of Output tokens. Default effort
      means no explicit reasoning-effort tier was reported.
    </li>
  </ul>
);

const MODEL_CALLS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Calibrated share bars:</strong> each row shows its percentage
      share of all session model calls on a shared 0–100% track alongside exact
      call counts.
    </li>
    <li>
      <strong>Latency polarity:</strong> Median TTFT (time to first token) and
      Median duration are 50th-percentile (P50) values — lower is better ↓.
    </li>
  </ul>
);

const MODEL_CALLS_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Model-call grain:</strong> separate from usage events; covers all
      provider requests across the full session (not filtered by turn).
    </li>
    <li>
      <strong>Blank cells:</strong> Error class is blank on succeeded rows;
      latency cells are blank when the harness does not emit TTFT or duration
      timing.
    </li>
  </ul>
);

type DonutSliceDatum = {
  key: string;
  label: string;
  color: string;
  tokens: number;
  sharePct: number;
};

function UsageDonutSvg({
  slices,
  totalTokens,
  subtitle,
  activeKey,
  onHover,
}: {
  slices: DonutSliceDatum[];
  totalTokens: number;
  subtitle: string;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = slices.find((s) => s.key === activeKey);
  const centerTop = active ? fmtTokens(active.tokens) : fmtTokens(totalTokens);
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.sharePct, 1)}`
    : subtitle;

  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Session token composition (${centerTop} total tokens)`}
      >
        <circle
          cx={106}
          cy={106}
          r={radius}
          fill="none"
          stroke="var(--color-raised)"
          strokeWidth={stroke}
        />
        {slices.map((s) => {
          const frac = s.sharePct / 100;
          const dash = Math.max(1.5, frac * circ - 1.4);
          const dashOffset = -offset;
          offset += frac * circ;
          const dimmed = activeKey !== null && activeKey !== s.key;
          return (
            <circle
              key={s.key}
              cx={106}
              cy={106}
              r={radius}
              fill="none"
              stroke={s.color}
              strokeWidth={activeKey === s.key ? stroke + 4 : stroke}
              strokeDasharray={`${dash} ${circ}`}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 106 106)"
              opacity={dimmed ? 0.28 : 1}
              className="aa-donut-slice"
              onMouseEnter={() => onHover(s.key)}
              onMouseLeave={() => onHover(null)}
            />
          );
        })}
      </svg>
      <div className="aa-donut-center" aria-live="polite">
        <strong>{centerTop}</strong>
        <span>{centerSub}</span>
      </div>
    </div>
  );
}

function SortTh<K extends string>({
  label,
  colKey,
  sort,
  onToggle,
  numeric = false,
  tip,
}: {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir } | null;
  onToggle: (key: K, defaultDir: SortDir) => void;
  numeric?: boolean;
  tip?: string;
}) {
  const active = sort?.key === colKey;
  return (
    <th
      scope="col"
      className={numeric ? "num" : undefined}
      aria-sort={sortAria(active, sort?.dir)}
    >
      <HeaderWithTip label={label} tip={tip} align={numeric ? "right" : "left"}>
        <button
          type="button"
          className={`ses-sort-btn${numeric ? " num" : ""}${active ? " active" : ""}`}
          onClick={() => onToggle(colKey, numeric ? "desc" : "asc")}
        >
          {label}
          <span className="ses-sort-glyph" aria-hidden="true">
            {sortMark(active, sort?.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </th>
  );
}

function TokenKindTable({
  slices,
  activeKey,
  onHover,
}: {
  slices: TokenSlice[];
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const [sort, setSort] = useState<{ key: KindSortKey; dir: SortDir } | null>(
    null,
  );
  const rows = useMemo(() => {
    if (!sort) return slices;
    const mult = sort.dir === "asc" ? 1 : -1;
    return slices.toSorted((a, b) => {
      if (sort.key === "label") return mult * a.label.localeCompare(b.label);
      if (sort.key === "sharePct") return mult * (a.sharePct - b.sharePct);
      if (sort.key === "basisNote")
        return mult * a.basisNote.localeCompare(b.basisNote);
      return mult * (a.tokens - b.tokens);
    });
  }, [slices, sort]);

  const toggle = (key: KindSortKey, def: SortDir) =>
    setSort((cur) => nextSortState(cur, key, def));

  return (
    <div className="ses-table-wrap">
      <table className="ses-table" aria-label="Token composition by kind">
        <thead>
          <tr>
            <SortTh
              label="Token kind"
              colKey="label"
              sort={sort}
              onToggle={toggle}
            />
            <SortTh
              label="Share of total"
              colKey="sharePct"
              sort={sort}
              onToggle={toggle}
              numeric
            />
            <SortTh
              label="Tokens"
              colKey="tokens"
              sort={sort}
              onToggle={toggle}
              numeric
            />
            <SortTh
              label="Basis"
              colKey="basisNote"
              sort={sort}
              onToggle={toggle}
              numeric
              tip="Share expressed relative to the parent token pool (input, output, or total)."
            />
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr
              key={s.key}
              className={`ses-row${activeKey === s.key ? " ses-mix-row-active" : ""}`}
              onMouseEnter={() => onHover(s.key)}
              onMouseLeave={() => onHover(null)}
            >
              <td>
                <HoverTip align="left" tip={s.desc}>
                  <span className="ses-swatch-label" tabIndex={0}>
                    <span
                      className="ses-swatch"
                      style={{ background: s.color }}
                      aria-hidden="true"
                    />
                    <span>{s.label}</span>
                  </span>
                </HoverTip>
              </td>
              <td className="num">{fmtPct(s.sharePct, 1)}</td>
              <td className="num">{fmtTokens(s.tokens)}</td>
              <td className="num ses-identity-muted">{s.basisNote}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function compareModelUsage(
  a: ModelUsageRow,
  b: ModelUsageRow,
  key: ModelSortKey,
  mult: number,
): number {
  if (key === "label") return mult * a.label.localeCompare(b.label);
  if (key === "sharePct") return mult * (a.sharePct - b.sharePct);
  if (key === "operations") return mult * (a.operations - b.operations);
  if (key === "input") return mult * (a.input - b.input);
  if (key === "cached") return mult * (a.cached - b.cached);
  if (key === "output") return mult * (a.output - b.output);
  return compareNumbersNullable(a.reasoning, b.reasoning, mult);
}

function ModelUsageTable({
  rows,
  activeKey,
  onHover,
}: {
  rows: ModelUsageRow[];
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const [sort, setSort] = useState<{ key: ModelSortKey; dir: SortDir } | null>(
    null,
  );
  const hasReasoning = rows.some(
    (r) => r.reasoning !== null && r.reasoning > 0,
  );
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const mult = sort.dir === "asc" ? 1 : -1;
    return rows.toSorted((a, b) => compareModelUsage(a, b, sort.key, mult));
  }, [rows, sort]);

  const toggle = (key: ModelSortKey, def: SortDir) =>
    setSort((cur) => nextSortState(cur, key, def));

  return (
    <div className="ses-table-wrap">
      <table className="ses-table" aria-label="Usage by model and effort">
        <thead>
          <tr>
            <SortTh
              label="Model & effort"
              colKey="label"
              sort={sort}
              onToggle={toggle}
            />
            <SortTh
              label="Share of total"
              colKey="sharePct"
              sort={sort}
              onToggle={toggle}
              numeric
            />
            <SortTh
              label="Events"
              colKey="operations"
              sort={sort}
              onToggle={toggle}
              numeric
              tip="Usage-event count reported for this model and effort tier."
            />
            <SortTh
              label="Input tokens"
              colKey="input"
              sort={sort}
              onToggle={toggle}
              numeric
            />
            <SortTh
              label="Cached input"
              colKey="cached"
              sort={sort}
              onToggle={toggle}
              numeric
              tip="Prompt tokens served from cache (subset of Input tokens)."
            />
            <SortTh
              label="Output tokens"
              colKey="output"
              sort={sort}
              onToggle={toggle}
              numeric
            />
            {hasReasoning && (
              <SortTh
                label="Reasoning"
                colKey="reasoning"
                sort={sort}
                onToggle={toggle}
                numeric
                tip="Reasoning tokens (subset of Output tokens)."
              />
            )}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => (
            <tr
              key={r.key}
              className={`ses-row${activeKey === r.key ? " ses-mix-row-active" : ""}`}
              onMouseEnter={() => onHover(r.key)}
              onMouseLeave={() => onHover(null)}
            >
              <td>
                <span className="ses-swatch-label">
                  <span
                    className="ses-swatch"
                    style={{ background: r.color }}
                    aria-hidden="true"
                  />
                  <span>
                    {r.model}{" "}
                    <span className="ses-identity-muted">({r.effort})</span>
                  </span>
                </span>
              </td>
              <td className="num">{fmtPct(r.sharePct, 1)}</td>
              <td className="num">{fmtCount(r.operations)}</td>
              <td className="num">{fmtTokens(r.input)}</td>
              <td className="num">
                <HoverTip
                  align="right"
                  tip={
                    r.cacheRate !== null
                      ? `${fmtPct(r.cacheRate, 1)} of input tokens cached (${fmtTokens(r.cached)} / ${fmtTokens(r.input)}).`
                      : "No input tokens recorded."
                  }
                >
                  <span>{fmtTokens(r.cached)}</span>
                </HoverTip>
              </td>
              <td className="num">{fmtTokens(r.output)}</td>
              {hasReasoning && (
                <td className="num">
                  {r.reasoning !== null && r.reasoning > 0
                    ? fmtTokens(r.reasoning)
                    : ""}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type ModelCallDatum = {
  key: string;
  outcome: string;
  outcomeLabel: string;
  errorClass: string;
  n: number;
  sharePct: number;
  ttftP50: number | null;
  p50: number | null;
};

function buildModelCallRows(modelCalls: Row[]): ModelCallDatum[] {
  const total = modelCalls.reduce(
    (sum, r) => sum + Math.max(0, num(r["n"])),
    0,
  );
  return modelCalls.map((row, idx) => {
    const rawOutcome = String(row["outcome"] ?? "");
    const rawErr = cleanOptionalText(row["error_class"]);
    const n = Math.max(0, num(row["n"]));
    return {
      key: `${rawOutcome}-${rawErr}-${idx}`,
      outcome: rawOutcome,
      outcomeLabel: rawOutcome ? sentenceCase(rawOutcome) : "Unknown",
      errorClass: rawErr ? sentenceCase(rawErr) : "",
      n,
      sharePct: total > 0 ? (n / total) * 100 : 0,
      ttftP50: maybe(row["ttft_p50"]),
      p50: maybe(row["p50"]),
    };
  });
}

function compareModelCalls(
  a: ModelCallDatum,
  b: ModelCallDatum,
  key: ModelCallSortKey,
  mult: number,
): number {
  if (key === "outcome")
    return mult * a.outcomeLabel.localeCompare(b.outcomeLabel);
  if (key === "error_class")
    return compareStringsEmptyLast(a.errorClass, b.errorClass, mult);
  if (key === "n") return mult * (a.n - b.n);
  if (key === "ttft_p50")
    return compareNumbersNullable(a.ttftP50, b.ttftP50, mult);
  return compareNumbersNullable(a.p50, b.p50, mult);
}

function ModelCallsPanel({ modelCalls }: { modelCalls: Row[] }) {
  const [sort, setSort] = useState<{
    key: ModelCallSortKey;
    dir: SortDir;
  } | null>(null);
  const rows = useMemo(() => buildModelCallRows(modelCalls), [modelCalls]);
  const sorted = useMemo(() => {
    if (!sort) return rows;
    const mult = sort.dir === "asc" ? 1 : -1;
    return rows.toSorted((a, b) => compareModelCalls(a, b, sort.key, mult));
  }, [rows, sort]);
  const totalCalls = rows.reduce((s, r) => s + r.n, 0);
  const toggle = (key: ModelCallSortKey, def: SortDir) =>
    setSort((cur) => nextSortState(cur, key, def));

  return (
    <Panel
      title="Model calls by outcome"
      titleTip="Full-session provider request counts and median (P50) latencies grouped by outcome and error class."
      signals={[]}
      span={12}
      zone="lookup"
      dataQ="Q29"
      hideContributors
      chartGuide={MODEL_CALLS_GUIDE}
      infoExtra={MODEL_CALLS_DATA_NOTE}
    >
      {rows.length === 0 ? (
        <p className="empty">No model calls recorded in this session.</p>
      ) : (
        <>
          <div className="ses-table-wrap">
            <table className="ses-table" aria-label="Model calls by outcome">
              <thead>
                <tr>
                  <SortTh
                    label="Outcome"
                    colKey="outcome"
                    sort={sort}
                    onToggle={toggle}
                  />
                  <SortTh
                    label="Error class"
                    colKey="error_class"
                    sort={sort}
                    onToggle={toggle}
                  />
                  <SortTh
                    label="Calls (0–100%)"
                    colKey="n"
                    sort={sort}
                    onToggle={toggle}
                    numeric
                    tip="Model call count and share of all session model calls."
                  />
                  <SortTh
                    label="Median TTFT ↓"
                    colKey="ttft_p50"
                    sort={sort}
                    onToggle={toggle}
                    numeric
                    tip="50th-percentile time to first token across calls in this row. Lower is better ↓."
                  />
                  <SortTh
                    label="Median duration ↓"
                    colKey="p50"
                    sort={sort}
                    onToggle={toggle}
                    numeric
                    tip="50th-percentile total model call duration. Lower is better ↓."
                  />
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => {
                  const vis = callOutcomeVisual(r.outcome);
                  return (
                    <tr key={r.key} className="ses-row">
                      <td>
                        <span className="ses-outcome-cell">
                          <span
                            style={{ color: vis.swatch }}
                            aria-hidden="true"
                          >
                            {vis.glyph}
                          </span>
                          <span>{r.outcomeLabel}</span>
                        </span>
                      </td>
                      <td>{r.errorClass}</td>
                      <td className="num">
                        <div className="ses-bar-cell">
                          <div className="ses-bar-track" aria-hidden="true">
                            <span
                              className="ses-bar-fill"
                              style={{
                                width: `${Math.max(2, r.sharePct)}%`,
                                background: vis.swatch,
                              }}
                            />
                          </div>
                          <span className="ses-bar-val">
                            {fmtCount(r.n)} ({fmtPct(r.sharePct, 0)})
                          </span>
                        </div>
                      </td>
                      <td className="num">
                        {r.ttftP50 !== null && r.ttftP50 > 0
                          ? fmtSeconds(r.ttftP50)
                          : "—"}
                      </td>
                      <td className="num">
                        {r.p50 !== null && r.p50 > 0 ? fmtSeconds(r.p50) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="ses-panel-foot">
            <span>
              Full-session model-call totals ({plural(totalCalls, "call")}) ·
              Not filtered by turn · Latencies are P50 medians (lower is better
              ↓)
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

function UsageGroupingToggle({
  grouping,
  onSelect,
}: {
  grouping: UsageGrouping;
  onSelect: (next: UsageGrouping) => void;
}) {
  return (
    <div className="ses-seg" role="group" aria-label="Token usage grouping">
      <button
        type="button"
        className={`ses-seg-btn${grouping === "kind" ? " active" : ""}`}
        data-label="By token kind"
        aria-pressed={grouping === "kind"}
        onClick={() => onSelect("kind")}
      >
        By token kind
      </button>
      <button
        type="button"
        className={`ses-seg-btn${grouping === "model" ? " active" : ""}`}
        data-label="By model & effort"
        aria-pressed={grouping === "model"}
        onClick={() => onSelect("model")}
      >
        By model &amp; effort
      </button>
    </div>
  );
}

function resolveUsageDonutModel(
  grouping: UsageGrouping,
  kindSlices: TokenSlice[],
  modelRows: ModelUsageRow[],
  summary: SessionSummary,
) {
  if (grouping === "kind") {
    return {
      slices: kindSlices as DonutSliceDatum[],
      total: summary.usageTotal,
      subtitle:
        summary.cacheHitRate !== null
          ? `${fmtPct(summary.cacheHitRate, 1)} cache hit`
          : "Total tokens",
    };
  }
  return {
    slices: modelRows.slice(0, 8).map((r) => ({
      key: r.key,
      label: r.model,
      color: r.color,
      tokens: r.totalTokens,
      sharePct: r.sharePct,
    })),
    total: modelRows.reduce((s, r) => s + r.totalTokens, 0),
    subtitle: plural(modelRows.length, "model cohort"),
  };
}

export function SessionUsageTab({
  usage,
  modelCalls,
  summary,
  tasks = [],
}: {
  usage: Row[];
  modelCalls: Row[];
  summary: SessionSummary;
  tasks?: Row[];
}) {
  const [grouping, setGrouping] = useState<UsageGrouping>("kind");
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const kindSlices = useMemo(() => buildTokenKindSlices(summary), [summary]);
  const modelRows = useMemo(
    () => buildModelUsageRows(usage, tasks),
    [usage, tasks],
  );
  const effectiveGrouping: UsageGrouping =
    grouping === "model" && modelRows.length === 0 ? "kind" : grouping;
  const donut = resolveUsageDonutModel(
    effectiveGrouping,
    kindSlices,
    modelRows,
    summary,
  );
  const headerToggle =
    modelRows.length > 0 ? (
      <UsageGroupingToggle
        grouping={effectiveGrouping}
        onSelect={(next) => {
          setGrouping(next);
          setHoveredKey(null);
        }}
      />
    ) : undefined;

  return (
    <Section zone="board" dataQ="Q29" hideContributors>
      <Panel
        title="Token composition & model usage"
        titleTip="100% session token breakdown by cached/uncached/output kind or by model and reasoning effort tier."
        signals={[]}
        span={12}
        zone="board"
        dataQ="Q29"
        hideContributors
        headerAction={headerToggle}
        chartGuide={USAGE_GUIDE}
        infoExtra={USAGE_DATA_NOTE}
      >
        {donut.slices.length === 0 ? (
          <p className="empty">No model usage recorded in this session.</p>
        ) : (
          <>
            <div className="ses-mix-layout">
              <UsageDonutSvg
                slices={donut.slices}
                totalTokens={donut.total}
                subtitle={donut.subtitle}
                activeKey={hoveredKey}
                onHover={setHoveredKey}
              />
              {effectiveGrouping === "kind" ? (
                <TokenKindTable
                  slices={kindSlices}
                  activeKey={hoveredKey}
                  onHover={setHoveredKey}
                />
              ) : (
                <ModelUsageTable
                  rows={modelRows}
                  activeKey={hoveredKey}
                  onHover={setHoveredKey}
                />
              )}
            </div>
            <div className="ses-panel-foot">
              <span>
                {summary.hasUsageRows
                  ? `Full-session usage totals (${plural(summary.usageOperations, "event")}) · Not filtered by turn`
                  : "Derived from retained per-turn token totals (no usage-event rows)"}
              </span>
              <span>
                {summary.usageReasoning > 0
                  ? "Cached input is a subset of input tokens; reasoning is a subset of output tokens."
                  : "Cached input is a subset of input tokens."}
              </span>
            </div>
          </>
        )}
      </Panel>
      <ModelCallsPanel modelCalls={modelCalls} />
    </Section>
  );
}
