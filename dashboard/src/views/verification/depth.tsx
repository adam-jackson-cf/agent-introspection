import { useState, type ReactNode } from "react";
import {
  ChartScopeBadge,
  DEFAULT_CEILING_MIN_N,
  formatChartScope,
  stableRateCeiling,
} from "../../charts";
import type { Row } from "../../contracts";
import {
  failedSources,
  HoverTip,
  Panel,
  Section,
  unavailableDataset,
  useView,
} from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  maybe,
  num,
  plural,
} from "../../format";
import { buildDepthTierRows, type DepthTierRow } from "./model";

type DepthSortKey = "label" | "sharePct" | "correctedRate";

const DEPTH_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Hover-linked donut:</strong> ring segments show 100% of
      source-editing tasks by highest verification tier reached after the final
      edit; hover any slice or row to cross-highlight.
    </li>
    <li>
      <strong>Corrected (labelled):</strong> observed share of Jev-labelled
      follow-up prompts that corrected the agent (lower is better ↓). Hollow ◇
      marks tiers with fewer than 20 labelled follow-ups; blank cells have zero
      labelled prompts.
    </li>
    <li>
      <strong>Click headers to sort</strong> by verification tier, cohort share,
      or observed correction rate.
    </li>
  </ul>
);

const DEPTH_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Cohort:</strong> root tasks (excluding delegated subagents) that
      edited source code in the selected UTC range.
    </li>
    <li>
      <strong>Verified green total:</strong> Full gate green + Unit tests green
      + Type check green matches the Verified after edit highlight figure.
    </li>
    <li>
      <strong>Observational association:</strong> correction rates are
      correlational (harder tasks often trigger deeper test suites and more
      follow-ups), not causal proof.
    </li>
  </ul>
);

const DIFF_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Top stacked bar:</strong> shows 100% adoption share across
      source-editing tasks (Diff checked vs. No diff check; higher adoption is
      better ↑).
    </li>
    <li>
      <strong>Comparison bars below:</strong> compare observed follow-up
      correction rates between diff-checked and unchecked tasks on a shared
      scale (lower is better ↓; hollow ◇ marks fewer than 20 labelled
      follow-ups).
    </li>
  </ul>
);

const CORRECTED_HEADER_TIP = (
  <>
    <strong>Observed correction rate (lower is better ↓):</strong> share of
    tasks with a Jev-labelled follow-up prompt that triggered a correction.
    Hollow ◇ marks fewer than 20 labelled follow-ups; blank = zero labelled
    follow-ups.
  </>
);

function DepthDonut({
  tiers,
  totalEdited,
  activeDepth,
  onHover,
}: {
  tiers: DepthTierRow[];
  totalEdited: number;
  activeDepth: string | null;
  onHover: (depth: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = tiers.find((t) => t.depth === activeDepth);
  const nonZero = tiers.filter((t) => t.tasks > 0);
  const centerTop = active ? fmtCount(active.tasks) : fmtCount(totalEdited);
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.sharePct)}`
    : "edited tasks";

  return (
    <div className="verif-donut-rail">
      <div className="aa-donut-wrap">
        <svg
          className="aa-donut-svg"
          viewBox="0 0 212 212"
          role="img"
          aria-label={`Verification depth share across ${plural(totalEdited, "edited task")}`}
        >
          <circle
            cx={106}
            cy={106}
            r={radius}
            fill="none"
            stroke="var(--color-raised)"
            strokeWidth={stroke}
          />
          {nonZero.map((tier) => {
            const frac = tier.sharePct / 100;
            const dash = Math.max(1.5, frac * circ - 1.4);
            const dashOffset = -offset;
            offset += frac * circ;
            const dimmed = activeDepth !== null && activeDepth !== tier.depth;
            return (
              <circle
                key={tier.depth}
                cx={106}
                cy={106}
                r={radius}
                fill="none"
                stroke={tier.color}
                strokeWidth={activeDepth === tier.depth ? stroke + 4 : stroke}
                strokeDasharray={`${dash} ${circ}`}
                strokeDashoffset={dashOffset}
                transform="rotate(-90 106 106)"
                opacity={dimmed ? 0.28 : 1}
                className="aa-donut-slice"
                onMouseEnter={() => onHover(tier.depth)}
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
    </div>
  );
}

function SortHeaderButton({
  label,
  active,
  dir,
  onClick,
  tip,
}: {
  label: string;
  active: boolean;
  dir: "asc" | "desc";
  onClick: () => void;
  tip?: ReactNode;
}) {
  const glyph = active ? (dir === "asc" ? "↑" : "↓") : "↕";
  const btn = (
    <button
      type="button"
      className={active ? "spark-sort-btn active" : "spark-sort-btn"}
      onClick={onClick}
    >
      <span>{label}</span>
      <span className="spark-sort-mark" aria-hidden="true">
        {glyph}
      </span>
    </button>
  );
  if (!tip) return btn;
  return (
    <HoverTip align="right" underline tip={tip}>
      {btn}
    </HoverTip>
  );
}

function CorrectedCell({
  rate,
  n,
  den,
  minRateN,
}: {
  rate: number | null;
  n: number;
  den: number;
  minRateN: number;
}) {
  if (den <= 0 || rate === null) {
    return <div className="verif-rate-cell" />;
  }
  const low = den < minRateN;
  const tip = low
    ? `${fmtCount(n)} of ${fmtCount(den)} Jev-labelled follow-ups triggered a correction (low sample: < ${minRateN}).`
    : `${fmtCount(n)} of ${fmtCount(den)} Jev-labelled follow-ups triggered a correction.`;
  return (
    <div className="verif-rate-cell">
      <HoverTip align="right" tip={tip}>
        <span className={low ? "verif-rate-main is-low" : "verif-rate-main"}>
          {fmtPct(rate)}
          {low && (
            <span className="verif-low-mark" aria-label="low sample">
              ◇
            </span>
          )}
        </span>
      </HoverTip>
      <span className="verif-rate-sub">
        {fmtCount(n)} / {fmtCount(den)} labelled
      </span>
    </div>
  );
}

function compareDepthRows(
  a: DepthTierRow,
  b: DepthTierRow,
  key: DepthSortKey,
  dir: "asc" | "desc",
): number {
  const mult = dir === "asc" ? 1 : -1;
  if (key === "label") return a.label.localeCompare(b.label) * mult;
  if (key === "correctedRate") {
    return compareNullableNumber(a.correctedRate, b.correctedRate, dir);
  }
  return (a.sharePct - b.sharePct) * mult;
}

function DepthTiersPanel({
  rows,
  totalAbandonedRed,
  totalRootTasks,
}: {
  rows: Row[];
  totalAbandonedRed: number;
  totalRootTasks: number;
}) {
  const view = useView();
  const { minRateN } = view;
  const hideScopeBadge =
    unavailableDataset(view, "verify_depth") !== null ||
    failedSources(view.errors, "verify_depth").length > 0;
  const [activeDepth, setActiveDepth] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<DepthSortKey>("sharePct");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const { tiers, totalEdited } = buildDepthTierRows(rows);
  const activeTier = tiers.find((t) => t.depth === activeDepth);
  const hasLowSample = tiers.some(
    (t) => t.correctedDen > 0 && t.correctedDen < minRateN,
  );
  const editedRedCount = tiers.reduce((sum, t) => sum + t.abandonedRed, 0);

  const toggleSort = (key: DepthSortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
      return;
    }
    setSortKey(key);
    setSortDir(key === "label" ? "asc" : "desc");
  };

  const sorted = tiers.toSorted((a, b) =>
    compareDepthRows(a, b, sortKey, sortDir),
  );
  const ariaSort = (key: DepthSortKey) =>
    sortKey === key ? (sortDir === "asc" ? "ascending" : "descending") : "none";

  return (
    <Panel
      title="Verification depth tiers"
      titleTip="Share of source-editing tasks by highest verification tier reached after the final edit, paired with observed follow-up correction rates."
      source="verify_depth"
      signals={["verification.depth"]}
      span={12}
      zone="breakdown"
      dataQ="Q5"
      hideContributors
      headerAction={
        hideScopeBadge ? undefined : (
          <ChartScopeBadge
            filteredTotal={totalEdited}
            unfilteredTotal={totalRootTasks}
            unit="edited-source tasks"
          />
        )
      }
      chartGuide={DEPTH_GUIDE}
      infoExtra={DEPTH_DATA_NOTE}
    >
      {totalEdited === 0 ? (
        <p className="empty">No source-editing tasks in the selected range.</p>
      ) : (
        <>
          <div className="pm-top-bar">
            <div className="aa-dot-legend">
              {hasLowSample && (
                <span>
                  <i className="key-hollow-diamond" aria-hidden="true" />
                  Low sample (&lt; {minRateN} labelled follow-ups)
                </span>
              )}
            </div>
            <div className="pm-readout" aria-live="polite">
              {activeTier ? (
                <span className="pm-readout-live">
                  <strong>{activeTier.label}</strong>
                  <span className="pm-sep">·</span>
                  <span>
                    {fmtPct(activeTier.sharePct)} ({fmtCount(activeTier.tasks)}{" "}
                    / {fmtCount(totalEdited)} edited)
                  </span>
                  <span className="pm-sep">·</span>
                  <span>
                    {activeTier.correctedDen > 0 &&
                    activeTier.correctedRate !== null
                      ? `${fmtPct(activeTier.correctedRate)} corrected (${fmtCount(activeTier.correctedN)} / ${fmtCount(activeTier.correctedDen)} labelled)`
                      : "0 labelled follow-ups"}
                  </span>
                </span>
              ) : (
                <span className="pm-readout-hint">
                  Scope:{" "}
                  {formatChartScope(
                    totalEdited,
                    "edited-source tasks",
                    totalRootTasks,
                  )}{" "}
                  · hover any tier to inspect
                </span>
              )}
            </div>
          </div>
          <div className="verif-depth-layout">
            <DepthDonut
              tiers={tiers}
              totalEdited={totalEdited}
              activeDepth={activeDepth}
              onHover={setActiveDepth}
            />
            <div
              className="aa-drag-table"
              role="table"
              aria-label="Verification depth tiers"
            >
              <div className="verif-tier-head" role="row">
                <div role="columnheader" aria-sort={ariaSort("label")}>
                  <SortHeaderButton
                    label="Verification tier"
                    active={sortKey === "label"}
                    dir={sortDir}
                    onClick={() => toggleSort("label")}
                  />
                </div>
                <div
                  className="num"
                  role="columnheader"
                  aria-sort={ariaSort("sharePct")}
                >
                  <SortHeaderButton
                    label="Share"
                    active={sortKey === "sharePct"}
                    dir={sortDir}
                    onClick={() => toggleSort("sharePct")}
                  />
                </div>
                <div role="columnheader">
                  <span className="aa-axis-head">
                    <span className="aa-axis-mark" style={{ left: "0%" }}>
                      0%
                    </span>
                    <span
                      className="aa-axis-mark aa-axis-mid"
                      style={{ left: "50%" }}
                    >
                      50%
                    </span>
                    <span
                      className="aa-axis-mark aa-axis-end"
                      style={{ right: "0%" }}
                    >
                      100%
                    </span>
                  </span>
                </div>
                <div
                  className="num"
                  role="columnheader"
                  aria-sort={ariaSort("correctedRate")}
                >
                  <SortHeaderButton
                    label="Corrected (labelled)"
                    active={sortKey === "correctedRate"}
                    dir={sortDir}
                    onClick={() => toggleSort("correctedRate")}
                    tip={CORRECTED_HEADER_TIP}
                  />
                </div>
              </div>
              {sorted.map((tier) => {
                const isHot = activeDepth === tier.depth;
                return (
                  <div
                    key={tier.depth}
                    role="row"
                    className={
                      isHot ? "verif-tier-row active" : "verif-tier-row"
                    }
                    onMouseEnter={() => setActiveDepth(tier.depth)}
                    onMouseLeave={() => setActiveDepth(null)}
                  >
                    <div className="verif-tier-label" role="cell">
                      <i
                        className="verif-card-swatch"
                        style={{ background: tier.color }}
                        aria-hidden="true"
                      />
                      <HoverTip align="left" underline tip={tier.desc}>
                        <span tabIndex={0}>{tier.label}</span>
                      </HoverTip>
                    </div>
                    <div className="verif-rate-cell" role="cell">
                      <span className="verif-rate-main">
                        {fmtPct(tier.sharePct)}
                      </span>
                      <span className="verif-rate-sub">
                        {plural(tier.tasks, "task")}
                      </span>
                    </div>
                    <div className="verif-tier-bar-wrap" role="cell">
                      <div
                        className="aa-scale-track"
                        title={`${tier.label}: ${fmtCount(tier.tasks)} of ${plural(totalEdited, "edited task")} (${fmtPct(tier.sharePct)})`}
                      >
                        <span
                          className="aa-scale-tick"
                          style={{ left: "50%" }}
                        />
                        <span
                          className="aa-scale-bar"
                          style={{
                            width: `${Math.min(100, Math.max(0, tier.sharePct))}%`,
                            background: tier.color,
                          }}
                        />
                      </div>
                    </div>
                    <div role="cell">
                      <CorrectedCell
                        rate={tier.correctedRate}
                        n={tier.correctedN}
                        den={tier.correctedDen}
                        minRateN={minRateN}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="verif-panel-foot">
            <span>
              {hasLowSample
                ? `◇ Low sample (< ${minRateN} labelled follow-ups) · Blank = 0 labelled · Lower correction rate is better ↓`
                : "Blank Corrected cells = 0 labelled follow-ups · Lower correction rate is better ↓"}
            </span>
            <span>
              {totalAbandonedRed > 0
                ? `${fmtCount(editedRedCount)} of ${fmtCount(totalAbandonedRed)} abandoned red root tasks edited source code`
                : `${plural(totalEdited, "edited root task")} in selected range`}
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

function DiffAdoptionPanel({
  rows,
  totalAbandonedRed,
  totalRootTasks,
}: {
  rows: Row[];
  totalAbandonedRed: number;
  totalRootTasks: number;
}) {
  const view = useView();
  const { minRateN } = view;
  const hideScopeBadge =
    unavailableDataset(view, "vcs_diff") !== null ||
    failedSources(view.errors, "vcs_diff").length > 0;
  const [activeCohortFlag, setActiveCohortFlag] = useState<number | null>(null);
  const byFlag = new Map(
    rows.map((row) => [num(row["post_edit_vcs_diff"]) === 1 ? 1 : 0, row]),
  );
  const total = rows.reduce((sum, row) => sum + num(row["tasks"]), 0);
  const cohorts = [
    {
      flag: 1,
      label: "Diff checked",
      color: "var(--color-cat-1)",
      desc: "Source-editing tasks that ran a version-control diff check after the final edit (higher adoption is better ↑).",
    },
    {
      flag: 0,
      label: "No diff check",
      color: "var(--color-axis)",
      desc: "Source-editing tasks that finished without a recorded post-edit VCS diff command.",
    },
  ].map((c) => {
    const row = byFlag.get(c.flag);
    const tasks = row ? num(row["tasks"]) : 0;
    const sharePct =
      row && maybe(row["share_rate"]) !== null
        ? maybe(row["share_rate"])!
        : total > 0
          ? (tasks / total) * 100
          : 0;
    return {
      ...c,
      tasks,
      sharePct,
      correctedRate: row ? maybe(row["corrected_rate"]) : null,
      correctedN: row ? num(row["corrected_n"]) : 0,
      correctedDen: row ? num(row["corrected_den"]) : 0,
      abandonedRed: row ? num(row["abandoned_red_verify"]) : 0,
    };
  });
  const activeCohort = cohorts.find((c) => c.flag === activeCohortFlag);
  const ceilingMinN = Math.max(DEFAULT_CEILING_MIN_N, minRateN);
  const corrMax = stableRateCeiling(
    cohorts.map((c) => ({
      corrected_rate: c.correctedRate,
      corrected_den: c.correctedDen,
    })),
    "corrected_rate",
    "corrected_den",
    { minN: ceilingMinN, minCeiling: 30 },
  );
  const hasLowSample = cohorts.some(
    (c) => c.correctedDen > 0 && c.correctedDen < minRateN,
  );

  return (
    <Panel
      title="Post-edit VCS diff adoption"
      titleTip="Share of source-editing tasks running a post-edit VCS diff check and observed follow-up correction rate comparison."
      source="vcs_diff"
      signals={["verification.post_edit_diff"]}
      span={12}
      zone="breakdown"
      dataQ="Q5"
      hideContributors
      headerAction={
        hideScopeBadge ? undefined : (
          <ChartScopeBadge
            filteredTotal={total}
            unfilteredTotal={totalRootTasks}
            unit="edited-source tasks"
          />
        )
      }
      chartGuide={DIFF_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Cohort:</strong> {plural(total, "root source-editing task")}{" "}
            in the selected UTC range.
          </li>
          <li>
            <strong>Corrected (labelled):</strong> compares Jev-labelled
            follow-up correction rates on a shared 0–{corrMax}% scale (lower is
            better ↓); hollow ◇ flags fewer than {minRateN} labelled follow-ups,
            and cohorts under {ceilingMinN} are excluded from ceiling scaling.
          </li>
        </ul>
      }
    >
      {total === 0 ? (
        <p className="empty">
          No source-editing diff data in the selected range.
        </p>
      ) : (
        <>
          <div className="pm-top-bar">
            <div className="aa-dot-legend">
              {hasLowSample && (
                <span>
                  <i className="key-hollow-diamond" aria-hidden="true" />
                  Low sample (&lt; {minRateN} labelled follow-ups)
                </span>
              )}
            </div>
            <div className="pm-readout" aria-live="polite">
              {activeCohort ? (
                <span className="pm-readout-live">
                  <strong>{activeCohort.label}</strong>
                  <span className="pm-sep">·</span>
                  <span>
                    {fmtPct(activeCohort.sharePct)} (
                    {fmtCount(activeCohort.tasks)} / {fmtCount(total)} edited)
                  </span>
                  <span className="pm-sep">·</span>
                  <span>
                    {activeCohort.correctedDen > 0 &&
                    activeCohort.correctedRate !== null
                      ? `${fmtPct(activeCohort.correctedRate)} corrected (${fmtCount(activeCohort.correctedN)} / ${fmtCount(activeCohort.correctedDen)} labelled)`
                      : "0 labelled follow-ups"}
                  </span>
                </span>
              ) : (
                <span className="pm-readout-hint">
                  Scope:{" "}
                  {formatChartScope(
                    total,
                    "edited-source tasks",
                    totalRootTasks,
                  )}{" "}
                  · hover any cohort to inspect
                </span>
              )}
            </div>
          </div>
          <div className="verif-diff-block">
            <div className="aa-whole-comp">
              <div className="aa-whole-comp-head">
                <span>
                  Adoption split · {plural(total, "edited task")} (higher diff
                  share is better ↑)
                </span>
                <span className="aa-drag-sub">
                  Diff checked {fmtPct(cohorts[0]!.sharePct)} · No diff check{" "}
                  {fmtPct(cohorts[1]!.sharePct)}
                </span>
              </div>
              <div className="aa-whole-comp-bar" aria-hidden="true">
                {cohorts.map((c) => (
                  <span
                    key={c.flag}
                    className="aa-whole-comp-seg"
                    style={{
                      width: `${Math.max(0, c.sharePct)}%`,
                      background: c.color,
                    }}
                    onMouseEnter={() => setActiveCohortFlag(c.flag)}
                    onMouseLeave={() => setActiveCohortFlag(null)}
                  />
                ))}
              </div>
            </div>

            <div
              className="aa-drag-table"
              role="table"
              aria-label="Post-edit VCS diff follow-up correction comparison"
            >
              <div className="verif-diff-head" role="row">
                <div role="columnheader">Cohort</div>
                <div className="num" role="columnheader">
                  Edited
                </div>
                <div role="columnheader">
                  <span className="aa-axis-head">
                    <span className="aa-axis-mark" style={{ left: "0%" }}>
                      0%
                    </span>
                    <span
                      className="aa-axis-mark aa-axis-mid"
                      style={{ left: "50%" }}
                    >
                      {Math.round(corrMax / 2)}%
                    </span>
                    <span
                      className="aa-axis-mark aa-axis-end"
                      style={{ right: "0%" }}
                    >
                      {corrMax}% corr. ↓
                    </span>
                  </span>
                </div>
                <div className="num" role="columnheader">
                  <HoverTip align="right" underline tip={CORRECTED_HEADER_TIP}>
                    <span tabIndex={0}>Corrected (labelled)</span>
                  </HoverTip>
                </div>
                <div className="num" role="columnheader">
                  <HoverTip
                    align="right"
                    underline
                    tip={`Source-editing tasks in this cohort that ended on a failed verification check (${fmtCount(totalAbandonedRed)} total across all root tasks).`}
                  >
                    <span tabIndex={0}>Edited red</span>
                  </HoverTip>
                </div>
              </div>
              {cohorts.map((c) => {
                const barWidth =
                  c.correctedRate !== null
                    ? Math.min(
                        100,
                        Math.max(0, (c.correctedRate / corrMax) * 100),
                      )
                    : 0;
                const low = c.correctedDen > 0 && c.correctedDen < minRateN;
                return (
                  <div
                    key={c.flag}
                    className="verif-diff-row"
                    role="row"
                    onMouseEnter={() => setActiveCohortFlag(c.flag)}
                    onMouseLeave={() => setActiveCohortFlag(null)}
                  >
                    <div className="verif-tier-label" role="cell">
                      <i
                        className="verif-card-swatch"
                        style={{ background: c.color }}
                        aria-hidden="true"
                      />
                      <HoverTip align="left" underline tip={c.desc}>
                        <span tabIndex={0}>{c.label}</span>
                      </HoverTip>
                    </div>
                    <div className="verif-rate-cell" role="cell">
                      <span className="verif-rate-main">
                        {plural(c.tasks, "task")}
                      </span>
                    </div>
                    <div role="cell">
                      <div
                        className="aa-scale-track"
                        title={`${c.label}: ${fmtPct(c.correctedRate)} corrected (${fmtCount(c.correctedN)} / ${fmtCount(c.correctedDen)} labelled follow-ups)`}
                      >
                        <span
                          className="aa-scale-tick"
                          style={{ left: "50%" }}
                        />
                        {c.correctedRate !== null && (
                          <span
                            className="aa-scale-bar"
                            style={{
                              width: `${barWidth}%`,
                              background: c.color,
                              opacity: low ? 0.55 : 0.9,
                            }}
                          />
                        )}
                      </div>
                    </div>
                    <div role="cell">
                      <CorrectedCell
                        rate={c.correctedRate}
                        n={c.correctedN}
                        den={c.correctedDen}
                        minRateN={minRateN}
                      />
                    </div>
                    <div
                      role="cell"
                      className={
                        c.abandonedRed > 0
                          ? "verif-abandoned-num is-alert"
                          : "verif-abandoned-num is-zero"
                      }
                    >
                      {c.tasks > 0 ? fmtCount(c.abandonedRed) : ""}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="verif-panel-foot">
            <span>
              {hasLowSample
                ? `◇ Low sample (< ${minRateN} labelled follow-ups) · Correction rate bar scale: 0–${corrMax}% (lower is better ↓)`
                : `Correction rate bar scale: 0–${corrMax}% (lower is better ↓)`}
            </span>
            <span>
              {totalAbandonedRed > 0
                ? `Edited red counts source-editing tasks only (of ${fmtCount(totalAbandonedRed)} total abandoned red root tasks)`
                : "Observational association across labelled follow-ups"}
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

export function VerificationDepthSection({
  data,
  kpi,
}: {
  data: Record<string, Row[]>;
  kpi: Row;
}) {
  const totalAbandonedRed = num(kpi["abandoned_red_verify"]);
  const scopeRow = data["scope_totals"]?.[0];
  const unfilteredEdited = maybe(scopeRow?.["unfiltered_edited_source_tasks"]);
  const totalRootTasks = unfilteredEdited ?? num(kpi["tasks"]);
  return (
    <Section zone="breakdown" dataQ="Q5" hideContributors>
      <DepthTiersPanel
        rows={data["verify_depth"] ?? []}
        totalAbandonedRed={totalAbandonedRed}
        totalRootTasks={totalRootTasks}
      />
      <DiffAdoptionPanel
        rows={data["vcs_diff"] ?? []}
        totalAbandonedRed={totalAbandonedRed}
        totalRootTasks={totalRootTasks}
      />
    </Section>
  );
}
