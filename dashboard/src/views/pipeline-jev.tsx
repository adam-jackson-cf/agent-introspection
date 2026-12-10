import { Fragment, useState } from "react";
import { DataTable, type Column } from "../charts";
import type { Row } from "../contracts";
import { HoverTip, Panel, Section } from "../components";
import {
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtUsd,
  jevJudgmentLabel,
  jevPrimitiveLabel,
  maybe,
  num,
  sentenceCase,
  shortTime,
} from "../format";
import { fmtLatencyMs, rowsOf, type PipelineData } from "./pipeline-helpers";

const CORRECTION_SCOPED_JUDGMENTS = new Set([
  "correction_kind",
  "rework_severity",
]);

const JEV_BAR_COLOR = "var(--color-cat-5)";

const JUDGMENT_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Fired or populated rate (0–100%):</strong> Binary judgments fire
      at probability &gt;= 0.5; Choice and Score judgments show the share of
      evaluated items returning a non-empty label or score.
    </li>
    <li>
      <strong>Mean value scale:</strong> Binary reports 0–1 probability, Choice
      and Sentiment report 0–1 confidence when emitted, and rubric Scores report
      0–2 averages. A dash (—) means the rubric emits no numeric mean.
    </li>
    <li>
      <strong>Expand any row (&gt;)</strong> to inspect exact triggered counts,
      classification attempts, modern v2 cases, and failed cases.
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
      <strong>Rubric continuity:</strong> tracks modern v2 vs. legacy v1
      classifications and distinct rubric versions so mid-window version
      transitions are not mistaken for behavioral shifts.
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

type JevSortKey = "judgment" | "trigger_rate" | "primitive" | "cases" | "mean";

function JevJudgmentPanel({ data }: { data: PipelineData }) {
  const [sort, setSort] = useState<{ key: JevSortKey; desc: boolean }>({
    key: "trigger_rate",
    desc: true,
  });
  const [expanded, setExpanded] = useState<string | null>(null);

  const rawRows = rowsOf(data, "jev_judgments");

  const toggleSort = (key: JevSortKey) =>
    setSort((cur) =>
      cur.key === key
        ? { key, desc: !cur.desc }
        : {
            key,
            desc: key === "trigger_rate" || key === "cases" || key === "mean",
          },
    );

  const rows = rawRows.toSorted((a, b) => {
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
    if (sort.key === "mean") {
      return (
        ((maybe(a["avg_confidence_or_score"]) ?? -1) -
          (maybe(b["avg_confidence_or_score"]) ?? -1)) *
        dir
      );
    }
    const diff = (num(a[sort.key]) - num(b[sort.key])) * dir;
    if (diff !== 0) return diff;
    return jevJudgmentLabel(a["judgment"]).localeCompare(
      jevJudgmentLabel(b["judgment"]),
    );
  });

  const ariaSort = (key: JevSortKey): "ascending" | "descending" | "none" =>
    sort.key === key ? (sort.desc ? "descending" : "ascending") : "none";
  const glyph = (key: JevSortKey) =>
    sort.key === key ? (sort.desc ? "▼" : "▲") : "⇅";

  return (
    <Panel
      id="jev-judgments"
      title="Jev judgment breakdown"
      signals={["pipeline.jev_decisions"]}
      source="jev_judgments"
      span={12}
      zone="jev-judgments"
      dataQ="Q26"
      hideContributors
      chartGuide={JUDGMENT_GUIDE}
    >
      <div className="pl-key-bar">
        <div className="pl-key-items">
          <span className="pl-key-item">
            <i
              className="pl-key-swatch"
              style={{ background: JEV_BAR_COLOR }}
            />
            Fired or populated rate (0–100% track)
          </span>
          <span className="pl-key-item">
            <i className="pl-key-track" />
            Unfilled track (0–100%)
          </span>
          <span className="pl-key-item">
            <strong>—</strong> No numeric mean emitted
          </span>
        </div>
        <span className="pl-key-meta">{rows.length} prompt judgments</span>
      </div>

      {rows.length === 0 ? (
        <p className="empty">
          No Jev judgment evaluations in the selected range.
        </p>
      ) : (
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
                <th scope="col" aria-sort={ariaSort("trigger_rate")}>
                  <button
                    type="button"
                    className="pl-sort-btn"
                    onClick={() => toggleSort("trigger_rate")}
                  >
                    Fired or populated (0–100%){" "}
                    <span className="pl-sort-mark" aria-hidden="true">
                      {glyph("trigger_rate")}
                    </span>
                  </button>
                </th>
                <th scope="col" aria-sort={ariaSort("primitive")}>
                  <span className="pl-th-wrap">
                    <HoverTip
                      align="left"
                      underline
                      tip="Binary: 0–1 probability (fires >= 0.5). Choice: categorical label. Score: 0–2 rubric rating."
                    >
                      <span tabIndex={0}>Primitive</span>
                    </HoverTip>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      aria-label="Sort by Primitive"
                      onClick={() => toggleSort("primitive")}
                    >
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("primitive")}
                      </span>
                    </button>
                  </span>
                </th>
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
                <th
                  scope="col"
                  className="pl-th-num"
                  aria-sort={ariaSort("mean")}
                >
                  <span className="pl-th-wrap">
                    <HoverTip
                      align="right"
                      underline
                      tip="Mean probability (0–1), label confidence (0–1), or rubric score (0–2); — when not emitted."
                    >
                      <span tabIndex={0}>Mean value</span>
                    </HoverTip>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      aria-label="Sort by Mean value"
                      onClick={() => toggleSort("mean")}
                    >
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("mean")}
                      </span>
                    </button>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const key = String(row["judgment"] ?? "");
                const label = jevJudgmentLabel(key);
                const rate = maybe(row["trigger_rate"]);
                const cases = num(row["cases"]);
                const triggered = num(row["triggered_or_populated"]);
                const baseUnit = CORRECTION_SCOPED_JUDGMENTS.has(key)
                  ? "corrections"
                  : "prompts";
                const isOpen = expanded === key;
                const widthPct =
                  rate === null ? 0 : Math.max(0, Math.min(100, rate));
                return (
                  <Fragment key={key}>
                    <tr className={isOpen ? "pl-row is-expanded" : "pl-row"}>
                      <td>
                        <span className="pl-row-label">
                          <button
                            type="button"
                            className="pl-expand-btn"
                            aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Collapse" : "Expand"} ${label} details`}
                            onClick={() =>
                              setExpanded((cur) => (cur === key ? null : key))
                            }
                          >
                            <ExpandIcon open={isOpen} />
                          </button>
                          <span>{label}</span>
                        </span>
                      </td>
                      <td>
                        <div className="pl-bar-cell">
                          <div className="pl-bar-track" aria-hidden="true">
                            <div
                              className="pl-bar-fill"
                              style={{
                                width: `${widthPct}%`,
                                background: JEV_BAR_COLOR,
                              }}
                            />
                          </div>
                          <span className="pl-bar-value">{fmtPct(rate)}</span>
                        </div>
                      </td>
                      <td>
                        <span className="pl-prim-tag">
                          {jevPrimitiveLabel(row["primitive"])}
                        </span>
                      </td>
                      <td className="pl-td-num">
                        {fmtCount(cases)} {baseUnit}
                      </td>
                      <td className="pl-td-num">{formatJudgmentMean(row)}</td>
                    </tr>
                    {isOpen && (
                      <tr className="pl-drawer-row">
                        <td className="pl-drawer-cell" colSpan={5}>
                          <div className="pl-drawer">
                            <dl className="pl-drawer-dl">
                              <div className="pl-drawer-dl-item">
                                <dt>Triggered count</dt>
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
              })}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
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
  const failures = rowsOf(data, "jev_failures");

  return (
    <Panel
      title="Jev decisions and rubric audit"
      signals={["pipeline.jev_decisions"]}
      source={["jev_decisions", "jev_failures"]}
      span={12}
      zone="summary"
      dataQ="Q26"
      hideContributors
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
                  tip="Number of distinct Jev prompt-rubric versions active in this window. Multiple versions indicate a rubric transition; compare trends across version boundaries cautiously."
                >
                  <span tabIndex={0}>Distinct rubric versions</span>
                </HoverTip>
              </dt>
              <dd>
                {versions > 1
                  ? `${fmtCount(versions)} versions (mixed window)`
                  : fmtCount(versions)}
              </dd>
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
