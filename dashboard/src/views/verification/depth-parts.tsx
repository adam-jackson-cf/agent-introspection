import type { Row } from "../../contracts";
import { HoverTip } from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  maybe,
  num,
  plural,
} from "../../format";
import type { DepthTierRow } from "./model";

export type DepthSortKey = "label" | "sharePct" | "correctedRate";

export type DiffCohort = {
  flag: number;
  label: string;
  color: string;
  desc: string;
  tasks: number;
  sharePct: number;
  correctedRate: number | null;
  correctedN: number;
  correctedDen: number;
  abandonedRed: number;
};

const DIFF_COHORT_SPECS = [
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
] as const;

export function buildDiffCohorts(rows: Row[]): {
  cohorts: DiffCohort[];
  total: number;
} {
  const byFlag = new Map(
    rows.map((row) => [num(row["post_edit_vcs_diff"]) === 1 ? 1 : 0, row]),
  );
  const total = rows.reduce((sum, row) => sum + num(row["tasks"]), 0);
  const cohorts = DIFF_COHORT_SPECS.map((c) => {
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
  return { cohorts, total };
}

export function compareDepthRows(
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

export function CorrectedCell({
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

export function CorrectedReadoutBar({
  item,
  total,
  emptyHint,
}: {
  item:
    | {
        label: string;
        sharePct: number;
        tasks: number;
        correctedRate: number | null;
        correctedN: number;
        correctedDen: number;
      }
    | undefined;
  total: number;
  emptyHint: string;
}) {
  return (
    <div className="pm-readout" aria-live="polite">
      {item ? (
        <span className="pm-readout-live">
          <strong>{item.label}</strong>
          <span className="pm-sep">·</span>
          <span>
            {fmtPct(item.sharePct)} ({fmtCount(item.tasks)} / {fmtCount(total)}{" "}
            edited)
          </span>
          <span className="pm-sep">·</span>
          <span>
            {item.correctedDen > 0 && item.correctedRate !== null
              ? `${fmtPct(item.correctedRate)} corrected (${fmtCount(item.correctedN)} / ${fmtCount(item.correctedDen)} labelled)`
              : "0 labelled follow-ups"}
          </span>
        </span>
      ) : (
        <span className="pm-readout-hint">{emptyHint}</span>
      )}
    </div>
  );
}

export function DepthTierRowItem({
  tier,
  totalEdited,
  minRateN,
  isHot,
  onHover,
}: {
  tier: DepthTierRow;
  totalEdited: number;
  minRateN: number;
  isHot: boolean;
  onHover: (depth: string | null) => void;
}) {
  return (
    <div
      role="row"
      className={isHot ? "verif-tier-row active" : "verif-tier-row"}
      onMouseEnter={() => onHover(tier.depth)}
      onMouseLeave={() => onHover(null)}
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
        <span className="verif-rate-main">{fmtPct(tier.sharePct)}</span>
        <span className="verif-rate-sub">{plural(tier.tasks, "task")}</span>
      </div>
      <div className="verif-tier-bar-wrap" role="cell">
        <div
          className="aa-scale-track"
          title={`${tier.label}: ${fmtCount(tier.tasks)} of ${plural(totalEdited, "edited task")} (${fmtPct(tier.sharePct)})`}
        >
          <span className="aa-scale-tick" style={{ left: "50%" }} />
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
}

export function DiffCohortRowItem({
  cohort,
  corrMax,
  minRateN,
  onHover,
}: {
  cohort: DiffCohort;
  corrMax: number;
  minRateN: number;
  onHover: (flag: number | null) => void;
}) {
  const barWidth =
    cohort.correctedRate !== null
      ? Math.min(100, Math.max(0, (cohort.correctedRate / corrMax) * 100))
      : 0;
  const low = cohort.correctedDen > 0 && cohort.correctedDen < minRateN;
  return (
    <div
      className="verif-diff-row"
      role="row"
      onMouseEnter={() => onHover(cohort.flag)}
      onMouseLeave={() => onHover(null)}
    >
      <div className="verif-tier-label" role="cell">
        <i
          className="verif-card-swatch"
          style={{ background: cohort.color }}
          aria-hidden="true"
        />
        <HoverTip align="left" underline tip={cohort.desc}>
          <span tabIndex={0}>{cohort.label}</span>
        </HoverTip>
      </div>
      <div className="verif-rate-cell" role="cell">
        <span className="verif-rate-main">{plural(cohort.tasks, "task")}</span>
      </div>
      <div role="cell">
        <div
          className="aa-scale-track"
          title={`${cohort.label}: ${fmtPct(cohort.correctedRate)} corrected (${fmtCount(cohort.correctedN)} / ${fmtCount(cohort.correctedDen)} labelled follow-ups)`}
        >
          <span className="aa-scale-tick" style={{ left: "50%" }} />
          {cohort.correctedRate !== null && (
            <span
              className="aa-scale-bar"
              style={{
                width: `${barWidth}%`,
                background: cohort.color,
                opacity: low ? 0.55 : 0.9,
              }}
            />
          )}
        </div>
      </div>
      <div role="cell">
        <CorrectedCell
          rate={cohort.correctedRate}
          n={cohort.correctedN}
          den={cohort.correctedDen}
          minRateN={minRateN}
        />
      </div>
      <div
        role="cell"
        className={
          cohort.abandonedRed > 0
            ? "verif-abandoned-num is-alert"
            : "verif-abandoned-num is-zero"
        }
      >
        {cohort.tasks > 0 ? fmtCount(cohort.abandonedRed) : ""}
      </div>
    </div>
  );
}
