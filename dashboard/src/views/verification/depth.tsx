import { useState, type ReactNode } from "react";
import { DEFAULT_CEILING_MIN_N, stableRateCeiling } from "../../charts";
import type { Row } from "../../contracts";
import {
  failedSources,
  HoverTip,
  Panel,
  Section,
  unavailableDataset,
  useView,
} from "../../components";
import { fmtCount, fmtPct, maybe, num, plural } from "../../format";
import { buildDepthTierRows, type DepthTierRow } from "./model";
import {
  buildDiffCohorts,
  compareDepthRows,
  CorrectedReadoutBar,
  DepthTierRowItem,
  DiffCohortRowItem,
  type DepthSortKey,
} from "./depth-parts";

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

function DepthTiersPanel({
  rows,
  totalAbandonedRed,
  filteredTasks,
  unfilteredTasks,
}: {
  rows: Row[];
  totalAbandonedRed: number;
  filteredTasks: number;
  unfilteredTasks: number | null;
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
      scope={
        hideScopeBadge
          ? false
          : { filtered: filteredTasks, unfiltered: unfilteredTasks }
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
            <CorrectedReadoutBar
              item={activeTier}
              total={totalEdited}
              emptyHint="Hover or click any tier to inspect"
            />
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
              {sorted.map((tier) => (
                <DepthTierRowItem
                  key={tier.depth}
                  tier={tier}
                  totalEdited={totalEdited}
                  minRateN={minRateN}
                  isHot={activeDepth === tier.depth}
                  onHover={setActiveDepth}
                />
              ))}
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
  filteredTasks,
  unfilteredTasks,
}: {
  rows: Row[];
  totalAbandonedRed: number;
  filteredTasks: number;
  unfilteredTasks: number | null;
}) {
  const view = useView();
  const { minRateN } = view;
  const hideScopeBadge =
    unavailableDataset(view, "vcs_diff") !== null ||
    failedSources(view.errors, "vcs_diff").length > 0;
  const [activeCohortFlag, setActiveCohortFlag] = useState<number | null>(null);
  const { cohorts, total } = buildDiffCohorts(rows);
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
      scope={
        hideScopeBadge
          ? false
          : { filtered: filteredTasks, unfiltered: unfilteredTasks }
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
            <CorrectedReadoutBar
              item={activeCohort}
              total={total}
              emptyHint="Hover or click any cohort to inspect"
            />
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
              {cohorts.map((c) => (
                <DiffCohortRowItem
                  key={c.flag}
                  cohort={c}
                  corrMax={corrMax}
                  minRateN={minRateN}
                  onHover={setActiveCohortFlag}
                />
              ))}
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
  const filteredTasks = num(kpi["tasks"]);
  const unfilteredTasks = maybe(scopeRow?.["unfiltered_tasks"]);
  return (
    <Section zone="breakdown" dataQ="Q5" hideContributors>
      <DepthTiersPanel
        rows={data["verify_depth"] ?? []}
        totalAbandonedRed={totalAbandonedRed}
        filteredTasks={filteredTasks}
        unfilteredTasks={unfilteredTasks}
      />
      <DiffAdoptionPanel
        rows={data["vcs_diff"] ?? []}
        totalAbandonedRed={totalAbandonedRed}
        filteredTasks={filteredTasks}
        unfilteredTasks={unfilteredTasks}
      />
    </Section>
  );
}
