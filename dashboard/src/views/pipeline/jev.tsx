import { Fragment, useState } from "react";
import { DataTable, type Column } from "../../charts";
import type { Row } from "../../contracts";
import { HoverTip, Panel, Section } from "../../components";
import {
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtUsd,
  jevJudgmentLabel,
  jevPrimitiveLabel,
  maybe,
  num,
  plural,
  sentenceCase,
  shortTime,
} from "../../format";
import { PipelineJevDonut } from "../../visualizations/theme-donuts";
import { CHART_GUIDES } from "../chart-guides";
import { fmtLatencyMs, rowsOf, type PipelineData } from "./model";

const CORRECTION_SCOPED_JUDGMENTS = new Set([
  "correction_kind",
  "rework_severity",
]);

const JEV_FIRED_COLOR = "var(--color-cat-5)";
const JEV_POPULATED_COLOR = "var(--color-cat-2)";

const JUDGMENT_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Fired % (Binary only):</strong> share of evaluated prompts where a
      Binary flag fired at probability &gt;= 0.5. Shows — for Choice and Score
      judgments.
    </li>
    <li>
      <strong>Populated % (Choice &amp; Score only):</strong> share of evaluated
      items returning a non-empty label or non-zero rubric score. Shows — for
      Binary flags.
    </li>
    <li>
      <strong>Mean value scale:</strong> Binary reports 0–1 probability, Choice
      and Sentiment report 0–1 confidence when emitted, and rubric Scores report
      0–2 averages. A dash (—) means the rubric emits no numeric mean.
    </li>
    <li>
      <strong>Expand any row (&gt;)</strong> to inspect exact fired or populated
      counts, classification attempts, modern v2 cases, and failed cases.
    </li>
  </ul>
);

const AUDIT_INFO = (
  <ul className="popover-bullets">
    <li>
      <strong>Decision throughput:</strong> total classification calls, retry
      attempts, median (P50) and tail (P95) latency, and spend in the selected
      window.
    </li>
    <li>
      <strong>Rubric continuity:</strong> lists every active rubric version ID,
      judge model, and cutover date range (first seen → last seen UTC) so
      mid-window rubric changes are never mistaken for behavioral shifts.
    </li>
  </ul>
);

const JEV_FAILURE_COLUMNS: Column[] = [
  {
    key: "reason",
    label: "Reason",
    render: (row) => sentenceCase(String(row["reason"] ?? "")),
  },
  {
    key: "status",
    label: "Status",
    render: (row) => sentenceCase(String(row["status"] ?? "")),
  },
  {
    key: "failures",
    label: "Failures",
    numeric: true,
    render: (row) => fmtCount(num(row["failures"])),
  },
  {
    key: "attempts",
    label: "Attempts",
    numeric: true,
    render: (row) => fmtCount(num(row["attempts"])),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

const JEV_RUBRIC_VERSION_COLUMNS: Column[] = [
  {
    key: "question_version",
    label: "Rubric version",
    render: (row) => (
      <span className="pl-prim-tag">
        {String(row["question_version"] ?? "—")}
      </span>
    ),
  },
  {
    key: "judge_model",
    label: "Judge model",
    render: (row) => String(row["judge_model"] ?? "—") || "—",
  },
  {
    key: "first_seen",
    label: "First seen (UTC)",
    render: (row) => shortTime(row["first_seen"]),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
  {
    key: "prompts",
    label: "Prompts",
    numeric: true,
    render: (row) => fmtCount(num(row["prompts"])),
  },
  {
    key: "decisions",
    label: "Decisions",
    numeric: true,
    render: (row) => fmtCount(num(row["decisions"])),
  },
];

const isBinaryPrimitive = (row: Row): boolean =>
  String(row["primitive"] ?? "") === "noul";

const firedRateOf = (row: Row): number | null =>
  isBinaryPrimitive(row) ? maybe(row["trigger_rate"]) : null;

const populatedRateOf = (row: Row): number | null =>
  isBinaryPrimitive(row) ? null : maybe(row["trigger_rate"]);

const clampPct = (value: number | null): number =>
  value === null ? 0 : Math.max(0, Math.min(100, value));

function formatJudgmentMean(row: Row): string {
  const avg = maybe(row["avg_confidence_or_score"]);
  if (avg === null) return "—";
  const primitive = String(row["primitive"] ?? "");
  const judgment = String(row["judgment"] ?? "");
  if (primitive === "noul") return `${fmtDecimal(avg)} (0–1 prob)`;
  if (primitive === "choice" || judgment === "sentiment") {
    return `${fmtDecimal(avg)} (0–1 conf)`;
  }
  return `${fmtDecimal(avg)} / 2 score`;
}

function ExpandIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={open ? "spark-expand-icon is-open" : "spark-expand-icon"}
      width="12"
      height="12"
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

function coverageBarColor(pct: number | null): string {
  if (pct === null) return "var(--color-muted)";
  if (pct >= 95) return "var(--color-status-healthy)";
  if (pct >= 80) return "var(--color-status-possible-break)";
  return "var(--color-status-stray-unexplained)";
}

function fallbackCoveragePct(
  eligible: number | null,
  labelled: number,
): number | null {
  if (eligible === null || eligible <= 0) return null;
  return Math.min(100, (100 * labelled) / eligible);
}

function firstMaybe(row: Row, keys: readonly string[]): number | null {
  for (const key of keys) {
    const val = maybe(row[key]);
    if (val !== null) return val;
  }
  return null;
}

function resolveCoverageMetrics(jev: Row) {
  const eligible = firstMaybe(jev, ["eligible_prompts", "prompt_logs"]);
  const labelled = firstMaybe(jev, ["labelled_prompts", "labelled"]) ?? 0;
  const unlabelled =
    maybe(jev["unlabelled_prompts"]) ??
    (eligible !== null ? Math.max(0, eligible - labelled) : null);
  const coveragePct =
    firstMaybe(jev, ["coverage_pct", "label_coverage_rate"]) ??
    fallbackCoveragePct(eligible, labelled);
  return {
    eligible,
    labelled,
    unlabelled,
    coveragePct,
    rootTasks: maybe(jev["root_tasks"]),
    labelledTasks: maybe(jev["labelled_tasks"]),
    taskCoveragePct: maybe(jev["task_label_coverage_rate"]),
  };
}

function JevCoverageStrip({ jev }: { jev: Row }) {
  const m = resolveCoverageMetrics(jev);
  const widthPct = clampPct(m.coveragePct);
  return (
    <div
      className="pl-jev-coverage"
      role="region"
      aria-label="Eligible prompt coverage"
    >
      <div className="pl-jev-cov-bar-block">
        <HoverTip
          align="left"
          underline
          tip="Share of eligible user prompts in the selected window that received a completed Jev label (labelled prompts / eligible user prompts)."
        >
          <span className="pl-jev-cov-label" tabIndex={0}>
            Eligible prompt coverage
          </span>
        </HoverTip>
        <div className="pl-bar-cell pl-bar-cell-compact">
          <div className="pl-bar-track" aria-hidden="true">
            {widthPct > 0 && (
              <div
                className="pl-bar-fill"
                style={{
                  width: `${widthPct}%`,
                  background: coverageBarColor(m.coveragePct),
                }}
              />
            )}
          </div>
          <span className="pl-bar-value">{fmtPct(m.coveragePct)}</span>
        </div>
      </div>
      <dl className="pl-jev-cov-dl">
        <div className="pl-jev-cov-item">
          <dt>Labelled prompts</dt>
          <dd>{fmtCount(m.labelled)}</dd>
        </div>
        <div className="pl-jev-cov-item">
          <dt>Eligible prompts</dt>
          <dd>{m.eligible === null ? "—" : fmtCount(m.eligible)}</dd>
        </div>
        <div className="pl-jev-cov-item">
          <dt>Unlabelled prompts</dt>
          <dd>{m.unlabelled === null ? "—" : fmtCount(m.unlabelled)}</dd>
        </div>
        {m.rootTasks !== null && m.rootTasks > 0 && (
          <div className="pl-jev-cov-item">
            <dt>Root tasks labelled</dt>
            <dd>
              {fmtCount(m.labelledTasks ?? 0)} / {fmtCount(m.rootTasks)} (
              {fmtPct(m.taskCoveragePct)})
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

type JevSortKey =
  "judgment" | "primitive" | "fired_rate" | "populated_rate" | "cases" | "mean";

function compareNullableNum(
  a: number | null,
  b: number | null,
  dir: number,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a - b) * dir;
}

function compareRatePair(
  a: Row,
  b: Row,
  primary: (row: Row) => number | null,
  secondary: (row: Row) => number | null,
  dir: number,
): number {
  return (
    compareNullableNum(primary(a), primary(b), dir) ||
    compareNullableNum(secondary(a), secondary(b), dir)
  );
}

function compareJevMetric(
  a: Row,
  b: Row,
  key: JevSortKey,
  dir: number,
): number {
  if (key === "fired_rate") {
    return compareRatePair(a, b, firedRateOf, populatedRateOf, dir);
  }
  if (key === "populated_rate") {
    return compareRatePair(a, b, populatedRateOf, firedRateOf, dir);
  }
  if (key === "mean") {
    return compareNullableNum(
      maybe(a["avg_confidence_or_score"]),
      maybe(b["avg_confidence_or_score"]),
      dir,
    );
  }
  return (num(a["cases"]) - num(b["cases"])) * dir;
}

function compareJevRows(
  a: Row,
  b: Row,
  sort: { key: JevSortKey; desc: boolean },
): number {
  const dir = sort.desc ? -1 : 1;
  if (sort.key === "judgment") {
    return (
      jevJudgmentLabel(a["judgment"]).localeCompare(
        jevJudgmentLabel(b["judgment"]),
      ) * dir
    );
  }
  if (sort.key === "primitive") {
    return (
      jevPrimitiveLabel(a["primitive"]).localeCompare(
        jevPrimitiveLabel(b["primitive"]),
      ) * dir
    );
  }
  return (
    compareJevMetric(a, b, sort.key, dir) ||
    jevJudgmentLabel(a["judgment"]).localeCompare(
      jevJudgmentLabel(b["judgment"]),
    )
  );
}

function RateBarCell({
  rate,
  color,
  naTitle,
}: {
  rate: number | null;
  color: string;
  naTitle: string;
}) {
  if (rate === null) {
    return (
      <span className="pl-cell-na" title={naTitle}>
        —
      </span>
    );
  }
  return (
    <div className="pl-bar-cell pl-bar-cell-compact">
      <div className="pl-bar-track" aria-hidden="true">
        <div
          className="pl-bar-fill"
          style={{ width: `${clampPct(rate)}%`, background: color }}
        />
      </div>
      <span className="pl-bar-value">{fmtPct(rate)}</span>
    </div>
  );
}

function JevSortTipHeader({
  label,
  tip,
  align = "left",
  numeric = false,
  sortKey,
  sort,
  onToggle,
}: {
  label: string;
  tip: string;
  align?: "left" | "right";
  numeric?: boolean;
  sortKey: JevSortKey;
  sort: { key: JevSortKey; desc: boolean };
  onToggle: (key: JevSortKey) => void;
}) {
  const ariaSort =
    sort.key === sortKey ? (sort.desc ? "descending" : "ascending") : "none";
  const glyph = sort.key === sortKey ? (sort.desc ? "▼" : "▲") : "⇅";
  return (
    <th
      scope="col"
      className={numeric ? "pl-th-num" : undefined}
      aria-sort={ariaSort}
    >
      <span className="pl-th-wrap">
        <HoverTip align={align} underline tip={tip}>
          <span tabIndex={0}>{label}</span>
        </HoverTip>
        <button
          type="button"
          className="pl-sort-btn"
          aria-label={`Sort by ${label}`}
          onClick={() => onToggle(sortKey)}
        >
          <span className="pl-sort-mark" aria-hidden="true">
            {glyph}
          </span>
        </button>
      </span>
    </th>
  );
}

function JevJudgmentRow({
  row,
  isOpen,
  onToggle,
}: {
  row: Row;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const key = String(row["judgment"] ?? "");
  const label = jevJudgmentLabel(key);
  const binary = isBinaryPrimitive(row);
  const cases = num(row["cases"]);
  const triggered = num(row["triggered_or_populated"]);
  const baseUnit = CORRECTION_SCOPED_JUDGMENTS.has(key)
    ? "corrections"
    : "prompts";
  return (
    <Fragment>
      <tr className={isOpen ? "pl-row is-expanded" : "pl-row"}>
        <td>
          <span className="pl-row-label">
            <button
              type="button"
              className="pl-expand-btn"
              aria-expanded={isOpen}
              aria-label={`${isOpen ? "Collapse" : "Expand"} ${label} details`}
              onClick={onToggle}
            >
              <ExpandIcon open={isOpen} />
            </button>
            <span>{label}</span>
          </span>
        </td>
        <td>
          <span className="pl-prim-tag">
            {jevPrimitiveLabel(row["primitive"])}
          </span>
        </td>
        <td>
          <RateBarCell
            rate={firedRateOf(row)}
            color={JEV_FIRED_COLOR}
            naTitle="Not applicable to Choice or Score judgments"
          />
        </td>
        <td>
          <RateBarCell
            rate={populatedRateOf(row)}
            color={JEV_POPULATED_COLOR}
            naTitle="Not applicable to Binary judgments"
          />
        </td>
        <td className="pl-td-num">
          {fmtCount(cases)} {baseUnit}
        </td>
        <td className="pl-td-num">{formatJudgmentMean(row)}</td>
      </tr>
      {isOpen && (
        <tr className="pl-drawer-row">
          <td className="pl-drawer-cell" colSpan={6}>
            <div className="pl-drawer">
              <dl className="pl-drawer-dl">
                <div className="pl-drawer-dl-item">
                  <dt>{binary ? "Fired count" : "Populated count"}</dt>
                  <dd>{fmtCount(triggered)}</dd>
                </div>
                <div className="pl-drawer-dl-item">
                  <dt>Classification attempts</dt>
                  <dd>{fmtCount(num(row["attempts"]))}</dd>
                </div>
                <div className="pl-drawer-dl-item">
                  <dt>Modern rubric (v2) cases</dt>
                  <dd>{fmtCount(num(row["v2_cases"]))}</dd>
                </div>
                <div className="pl-drawer-dl-item">
                  <dt>Failed cases</dt>
                  <dd>{fmtCount(num(row["failed_cases"]))}</dd>
                </div>
              </dl>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function JevJudgmentPanel({ data }: { data: PipelineData }) {
  const [sort, setSort] = useState<{ key: JevSortKey; desc: boolean }>({
    key: "fired_rate",
    desc: true,
  });
  const [expanded, setExpanded] = useState<string | null>(null);

  const jev = rowsOf(data, "jev_decisions")[0] ?? {};
  const rows = rowsOf(data, "jev_judgments").toSorted((a, b) =>
    compareJevRows(a, b, sort),
  );

  const toggleSort = (key: JevSortKey) =>
    setSort((cur) =>
      cur.key === key
        ? { key, desc: !cur.desc }
        : {
            key,
            desc: key !== "judgment" && key !== "primitive",
          },
    );

  const ariaSort = (key: JevSortKey): "ascending" | "descending" | "none" =>
    sort.key === key ? (sort.desc ? "descending" : "ascending") : "none";
  const glyph = (key: JevSortKey) =>
    sort.key === key ? (sort.desc ? "▼" : "▲") : "⇅";

  return (
    <Panel
      id="jev-judgments"
      title="Jev judgment breakdown"
      signals={["pipeline.jev_decisions"]}
      source={["jev_judgments", "jev_decisions"]}
      span={12}
      zone="jev-judgments"
      dataQ="Q26"
      hideContributors
      chartGuide={JUDGMENT_GUIDE}
    >
      <JevCoverageStrip jev={jev} />

      <div className="pl-key-bar">
        <div className="pl-key-items">
          <span className="pl-key-item">
            <i
              className="pl-key-swatch"
              style={{ background: JEV_FIRED_COLOR }}
            />
            Fired % — Binary flags (p &gt;= 0.5)
          </span>
          <span className="pl-key-item">
            <i
              className="pl-key-swatch"
              style={{ background: JEV_POPULATED_COLOR }}
            />
            Populated % — Choice &amp; Score coverage
          </span>
          <span className="pl-key-item">
            <i className="pl-key-track" />
            0–100% scale
          </span>
          <span className="pl-key-item">
            <strong>—</strong> Not applicable / no numeric mean
          </span>
        </div>
        <span className="pl-key-meta">{rows.length} prompt judgments</span>
      </div>

      {rows.length === 0 ? (
        <p className="empty">
          No Jev judgment evaluations in the selected range.
        </p>
      ) : (
        <>
          <PipelineJevDonut rows={rows} />
          <div className="pl-table-wrap">
            <table className="pl-table" aria-label="Jev judgment breakdown">
              <thead>
                <tr>
                  <th scope="col" aria-sort={ariaSort("judgment")}>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      onClick={() => toggleSort("judgment")}
                    >
                      Judgment{" "}
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("judgment")}
                      </span>
                    </button>
                  </th>
                  <JevSortTipHeader
                    label="Primitive"
                    tip="Binary: 0–1 probability (reports Fired % at >= 0.5). Choice: categorical label (reports Populated %). Score: 0–2 rubric rating (reports Populated %)."
                    sortKey="primitive"
                    sort={sort}
                    onToggle={toggleSort}
                  />
                  <JevSortTipHeader
                    label="Fired %"
                    tip="Binary judgments only: share of evaluated prompts where probability >= 0.5. Shows — for Choice and Score primitives."
                    sortKey="fired_rate"
                    sort={sort}
                    onToggle={toggleSort}
                  />
                  <JevSortTipHeader
                    label="Populated %"
                    tip="Choice and Score judgments only: share of evaluated items returning a non-empty label or non-zero rubric score. Shows — for Binary primitives."
                    sortKey="populated_rate"
                    sort={sort}
                    onToggle={toggleSort}
                  />
                  <th
                    scope="col"
                    className="pl-th-num"
                    aria-sort={ariaSort("cases")}
                  >
                    <button
                      type="button"
                      className="pl-sort-btn"
                      onClick={() => toggleSort("cases")}
                    >
                      Base{" "}
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("cases")}
                      </span>
                    </button>
                  </th>
                  <JevSortTipHeader
                    label="Mean value"
                    tip="Mean probability (0–1), label confidence (0–1), or rubric score (0–2); — when not emitted."
                    align="right"
                    numeric
                    sortKey="mean"
                    sort={sort}
                    onToggle={toggleSort}
                  />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const key = String(row["judgment"] ?? "");
                  return (
                    <JevJudgmentRow
                      key={key}
                      row={row}
                      isOpen={expanded === key}
                      onToggle={() =>
                        setExpanded((cur) => (cur === key ? null : key))
                      }
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Panel>
  );
}

function summarizeRubricAudit(rubricVersions: Row[], versionsCount: number) {
  const distinctVersionIds = [
    ...new Set(
      rubricVersions
        .map((row) => String(row["question_version"] ?? "").trim())
        .filter(Boolean),
    ),
  ];
  const distinctModels = [
    ...new Set(
      rubricVersions
        .map((row) => String(row["judge_model"] ?? "").trim())
        .filter((model) => model !== "" && model !== "unknown"),
    ),
  ];
  const versionSummary =
    distinctVersionIds.length > 0
      ? distinctVersionIds.join(", ")
      : versionsCount > 1
        ? `${fmtCount(versionsCount)} versions`
        : fmtCount(versionsCount);
  const modelSummary =
    distinctModels.length > 0 ? distinctModels.join(", ") : "—";
  return { distinctVersionIds, distinctModels, versionSummary, modelSummary };
}

function JevAuditPanel({ data }: { data: PipelineData }) {
  const jev = rowsOf(data, "jev_decisions")[0] ?? {};
  const calls = num(jev["calls"]);
  const attempts = num(jev["attempts"]);
  const failed = num(jev["failed"]);
  const v2Rows = num(jev["v2_rows"]);
  const v1Rows = num(jev["v1_rows"]);
  const totalRubric = v2Rows + v1Rows;
  const modernShare = totalRubric > 0 ? (100 * v2Rows) / totalRubric : null;
  const versions = num(jev["question_versions"]);
  const rubricVersions = rowsOf(data, "jev_rubric_versions");
  const failures = rowsOf(data, "jev_failures");
  const { versionSummary, modelSummary } = summarizeRubricAudit(
    rubricVersions,
    versions,
  );

  return (
    <Panel
      title="Jev decisions and rubric audit"
      signals={["pipeline.jev_decisions"]}
      source={["jev_decisions", "jev_rubric_versions", "jev_failures"]}
      span={12}
      zone="summary"
      dataQ="Q26"
      hideContributors
      chartGuide={CHART_GUIDES["pipelineJev"]}
      infoExtra={AUDIT_INFO}
    >
      <div className="pl-audit-grid">
        <div className="pl-audit-col">
          <h4 className="pl-audit-heading">Jev decisions</h4>
          <dl className="pl-kv-list">
            <div className="pl-kv-row">
              <dt>Calls</dt>
              <dd>{fmtCount(calls)}</dd>
            </div>
            <div className="pl-kv-row">
              <dt>Attempts</dt>
              <dd>{fmtCount(attempts)}</dd>
            </div>
            <div className="pl-kv-row">
              <dt>Retry rate</dt>
              <dd>{fmtPct(maybe(jev["retry_rate"]))}</dd>
            </div>
            <div className="pl-kv-row">
              <dt>Decision spend</dt>
              <dd>{fmtUsd(maybe(jev["cost_usd"]))} USD</dd>
            </div>
            <div className="pl-kv-row">
              <dt>
                <HoverTip
                  align="left"
                  underline
                  tip="50th-percentile (median) end-to-end Jev classification latency (lower is better)."
                >
                  <span tabIndex={0}>Median latency (P50)</span>
                </HoverTip>
              </dt>
              <dd>{fmtLatencyMs(maybe(jev["p50_latency_ms"]))}</dd>
            </div>
            <div className="pl-kv-row">
              <dt>
                <HoverTip
                  align="left"
                  underline
                  tip="95th-percentile end-to-end Jev classification latency (lower is better)."
                >
                  <span tabIndex={0}>Tail latency (P95)</span>
                </HoverTip>
              </dt>
              <dd>{fmtLatencyMs(maybe(jev["p95_latency_ms"]))}</dd>
            </div>
          </dl>
        </div>

        <div className="pl-audit-col">
          <h4 className="pl-audit-heading">Failure and rubric audit</h4>
          <dl className="pl-kv-list">
            <div className="pl-kv-row">
              <dt>Failed rows</dt>
              <dd>{fmtCount(failed)} in scope</dd>
            </div>
            <div className="pl-kv-row">
              <dt>Rubric version mix</dt>
              <dd>
                {modernShare === null
                  ? "—"
                  : `${fmtPct(modernShare, 0)} modern (${fmtCount(v1Rows)} legacy)`}
              </dd>
            </div>
            <div className="pl-kv-row">
              <dt>
                <HoverTip
                  align="right"
                  underline
                  tip="Exact Jev prompt-rubric versions active in this window. Inspect cutover dates below before comparing trends across version boundaries."
                >
                  <span tabIndex={0}>Active rubric versions</span>
                </HoverTip>
              </dt>
              <dd>{versionSummary}</dd>
            </div>
            <div className="pl-kv-row">
              <dt>Judge model</dt>
              <dd>{modelSummary}</dd>
            </div>
            <div className="pl-kv-row">
              <dt>Labelled prompts</dt>
              <dd>{fmtCount(num(jev["labelled"]))}</dd>
            </div>
          </dl>
          {failures.length > 0 && (
            <DataTable
              columns={JEV_FAILURE_COLUMNS}
              rows={failures}
              label="Jev failure reasons"
            />
          )}
        </div>
      </div>

      {rubricVersions.length > 0 && (
        <div className="pl-subblock">
          <div className="pl-lookup-block-head">
            <h4>Rubric versions and cutover dates</h4>
            <span className="pl-lookup-note">
              {plural(rubricVersions.length, "version-model combination")} in
              window · exact UTC cutover timestamps
            </span>
          </div>
          <DataTable
            columns={JEV_RUBRIC_VERSION_COLUMNS}
            rows={rubricVersions}
            label="Jev rubric versions and cutover dates"
          />
        </div>
      )}
    </Panel>
  );
}

export function PipelineJevTab({ data }: { data: PipelineData }) {
  return (
    <Section zone="summary" dataQ="Q26" hideContributors>
      <div className="pl-panel-stack" style={{ gridColumn: "span 12" }}>
        <JevJudgmentPanel data={data} />
        <JevAuditPanel data={data} />
      </div>
    </Section>
  );
}
