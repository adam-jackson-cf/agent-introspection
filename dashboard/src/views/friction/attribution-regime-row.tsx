import { HoverTip } from "../../components";
import { compareNullableNumber, fmtCount, fmtPct, plural } from "../../format";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { FRICTION_COLORS, outcomeDesc, rankSearchMatch } from "./model";

export type RegimeSortKey = "regime" | "sharePct" | "tasks" | "correctedRate";
export type RegimeSortDir = "asc" | "desc";

export type RegimeItem = {
  key: string;
  rawRegime: string;
  rawOutcome: string;
  regime: string;
  outcome: string;
  desc: string;
  tasks: number;
  sharePct: number;
  correctedN: number;
  correctedDen: number;
  correctedRate: number | null;
  circularOutcome: "always_100" | "always_0" | null;
};

function regimeCircularInfo(item: RegimeItem): {
  isTautological: boolean;
  note: string;
} {
  if (item.correctedRate === null) return { isTautological: false, note: "" };
  if (item.circularOutcome === "always_100") {
    return {
      isTautological: item.correctedRate >= 99.9,
      note: " · 100% by outcome definition",
    };
  }
  if (item.circularOutcome === "always_0" && item.correctedRate <= 0.01) {
    return {
      isTautological: true,
      note: " · 0% by outcome definition (non-corrected outcome tier)",
    };
  }
  return { isTautological: false, note: "" };
}

function RegimeCorrectedCell({
  item,
  minRateN,
}: {
  item: RegimeItem;
  minRateN: number;
}) {
  if (item.correctedRate === null || item.correctedDen <= 0) {
    return (
      <div
        className="fric-unmeasured"
        aria-label="Unmeasured: 0 labelled follow-ups"
      />
    );
  }
  const lowSample = item.correctedDen < minRateN;
  const width = Math.min(100, Math.max(0, item.correctedRate));
  const lowNote = lowSample ? ` · low sample (< ${minRateN})` : "";
  const { isTautological, note: circularNote } = regimeCircularInfo(item);
  const tip = `${fmtPct(item.correctedRate)} corrected (${fmtCount(item.correctedN)} / ${plural(item.correctedDen, "labelled follow-up")})${lowNote}${circularNote}`;
  const muted = lowSample || isTautological;
  return (
    <HoverTip align="right" tip={tip}>
      <div className="fric-bar-cell" style={{ width: "100%" }} tabIndex={0}>
        <div className="fric-bar-track" aria-hidden="true">
          {width > 0 && (
            <span
              className={
                lowSample
                  ? "fric-bar-fill fric-bar-fill-muted"
                  : "fric-bar-fill"
              }
              style={{
                width: `${width}%`,
                background: FRICTION_COLORS.assistantCorrection,
              }}
            />
          )}
        </div>
        <span
          className={
            muted
              ? "fric-bar-val fric-bar-val-wide fric-bar-val-muted"
              : "fric-bar-val fric-bar-val-wide"
          }
        >
          {lowSample && <i className="fric-low-diamond" aria-hidden="true" />}
          {fmtPct(item.correctedRate)} ({fmtCount(item.correctedN)}/
          {fmtCount(item.correctedDen)}){isTautological ? " by def." : ""}
        </span>
      </div>
    </HoverTip>
  );
}

function compareRegimeItems(
  a: RegimeItem,
  b: RegimeItem,
  sort: { key: RegimeSortKey; dir: RegimeSortDir },
): number {
  const mult = sort.dir === "asc" ? 1 : -1;
  if (sort.key === "regime") {
    return (
      mult *
      `${a.regime} ${a.outcome}`.localeCompare(`${b.regime} ${b.outcome}`)
    );
  }
  if (sort.key === "sharePct") return mult * (a.sharePct - b.sharePct);
  if (sort.key === "correctedRate") {
    const diff = compareNullableNumber(
      a.correctedRate,
      b.correctedRate,
      sort.dir,
    );
    return diff !== 0 ? diff : b.correctedDen - a.correctedDen;
  }
  return mult * (a.tasks - b.tasks);
}

export function filterAndSortRegimes(
  items: RegimeItem[],
  search: string,
  outcomeFilter: string,
  sort: { key: RegimeSortKey; dir: RegimeSortDir },
): RegimeItem[] {
  const trimmed = search.trim();
  return items
    .filter((i) => !outcomeFilter || i.rawOutcome === outcomeFilter)
    .map((item) => ({
      item,
      rank: rankSearchMatch(trimmed, item.regime, item.outcome),
    }))
    .filter((entry) => entry.rank >= 0)
    .toSorted((a, b) => {
      if (trimmed && b.rank !== a.rank) return b.rank - a.rank;
      return compareRegimeItems(a.item, b.item, sort);
    })
    .map((entry) => entry.item);
}

export function RegimeRowItem({
  item,
  maxShare,
  minRateN,
  expanded,
  onToggle,
}: {
  item: RegimeItem;
  maxShare: number;
  minRateN: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const shareW =
    maxShare > 0
      ? Math.min(100, Math.max(0, (item.sharePct / maxShare) * 100))
      : 0;
  return (
    <div
      className={expanded ? "fric-row-wrap is-expanded" : "fric-row-wrap"}
      role="rowgroup"
    >
      <div className="fric-regimes-row" role="row">
        <div className="fric-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} details for ${item.regime} (${item.outcome})`}
            onClick={onToggle}
          >
            <ExpandChevron open={expanded} />
          </button>
          <div className="fric-label-stack">
            <span className="fric-label-primary-text">{item.regime}</span>
            <span className="fric-label-sub">{item.outcome}</span>
          </div>
        </div>

        <div className="fric-bar-cell" role="cell">
          <div className="fric-bar-track" aria-hidden="true">
            {shareW > 0 && (
              <span
                className="fric-bar-fill"
                style={{
                  width: `${shareW}%`,
                  background: FRICTION_COLORS.regimeBar,
                }}
              />
            )}
          </div>
          <span className="fric-bar-val">{fmtPct(item.sharePct)}</span>
        </div>

        <div className="fric-num-cell" role="cell">
          {fmtCount(item.tasks)}
        </div>

        <div className="fric-bar-host" role="cell">
          <RegimeCorrectedCell item={item} minRateN={minRateN} />
        </div>
      </div>
      {expanded && (
        <div className="fric-row-drawer">
          <dl className="fric-drawer-dl">
            <div className="fric-drawer-item fric-drawer-item-prose">
              <dt>Regime meaning</dt>
              <dd>{item.desc}</dd>
            </div>
            <div className="fric-drawer-item fric-drawer-item-prose">
              <dt>Outcome meaning</dt>
              <dd>{outcomeDesc(item.rawOutcome)}</dd>
            </div>
            <div className="fric-drawer-item">
              <dt>Labelled coverage</dt>
              <dd>
                {fmtCount(item.correctedDen)} of {fmtCount(item.tasks)} tasks (
                {fmtCount(Math.max(0, item.tasks - item.correctedDen))}{" "}
                unlabelled)
              </dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}
