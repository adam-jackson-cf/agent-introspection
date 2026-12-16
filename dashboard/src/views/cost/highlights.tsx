import type { KeyboardEvent, ReactNode } from "react";
import { toTrendState, TREND_STATE_LABELS, type Row } from "../../contracts";
import { HighlightsStrip, HoverTip, ViewLink, useView } from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtTokens,
  maybe,
  num,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import {
  HeroDelta,
  splitDailyVolumeDelta,
} from "../../visualizations/hero-delta";
import {
  buildBucketItems,
  classifySubagentShift,
  COMPACT_STATE_LABELS,
  COST_TABS,
  findCleanEfficiencyPockets,
  findSubagentPockets,
  priorDeltaText,
  trendWindowText,
  type BucketSpendItem,
  type CostTab,
  type NeutralShift,
} from "./model";

function stateGateTip(baseline: WindowBaselineLabels): ReactNode {
  return (
    <>
      <strong>Trend gate ({baseline.compareLong.toLowerCase()}):</strong>{" "}
      requires at least 20 tasks, 14 active days, and a non-overlapping
      confidence shift. <strong>Lower is better ↓</strong> on errored token
      share.
    </>
  );
}

function CompactTrendBadge({
  state,
  baseline,
}: {
  state: unknown;
  baseline: WindowBaselineLabels;
}) {
  const resolved = toTrendState(state);
  const fullLabel = TREND_STATE_LABELS[resolved];
  return (
    <HoverTip align="right" tip={stateGateTip(baseline)}>
      <span
        className={`trend-chip trend-chip-compact trend-${resolved}`}
        data-state={resolved}
        tabIndex={0}
        aria-label={fullLabel}
      >
        <span className="trend-dot" aria-hidden="true" />
        {COMPACT_STATE_LABELS[resolved]}
      </span>
    </HoverTip>
  );
}

function NeutralShiftTag({ shift }: { shift: NeutralShift }) {
  const dotClass =
    shift.kind === "rising"
      ? "cost-dot-rising"
      : shift.kind === "falling"
        ? "cost-dot-falling"
        : "cost-dot-stable";
  return (
    <HoverTip align="right" tip={shift.tip}>
      <span className="highlight-tag" tabIndex={0}>
        <span className={`highlight-dot ${dotClass}`} aria-hidden="true" />
        {shift.label}
      </span>
    </HoverTip>
  );
}

type StatRow = { label: string; value: string; tip?: ReactNode };

function HighlightMetaRows({
  rows,
  tipAlign = "left",
}: {
  rows: StatRow[];
  tipAlign?: "left" | "right";
}) {
  return (
    <dl className="highlight-meta-dl">
      {rows.map((row) => (
        <div key={row.label} className="highlight-dl-row">
          <dt className="highlight-meta-dt">
            {row.tip ? (
              <HoverTip align={tipAlign} underline tip={row.tip}>
                <span tabIndex={0}>{row.label}</span>
              </HoverTip>
            ) : (
              row.label
            )}
          </dt>
          <dd className="highlight-meta-dd">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function BucketPocketLink({
  tag,
  tagClass,
  bucket,
  valueText,
  tip,
}: {
  tag: string;
  tagClass: string;
  bucket: string;
  valueText: string;
  tip: ReactNode;
}) {
  return (
    <div className="highlight-dl-row">
      <dt className={tagClass}>{tag}</dt>
      <dd>
        <HoverTip align="right" tip={tip}>
          <ViewLink
            view="cost"
            filterPatch={{ project_bucket: bucket }}
            ariaLabel={`Filter Cost to ${bucket} (${valueText})`}
          >
            {bucket}
          </ViewLink>
        </HoverTip>
        <span className="highlight-dl-rate">{valueText}</span>
      </dd>
    </div>
  );
}

function erroredBaseMeta(
  erroredTokens: number | null,
  totalTokens: number | null,
): StatRow {
  if (erroredTokens !== null && totalTokens !== null) {
    return {
      label: "Selected base",
      value: `${fmtTokens(erroredTokens)} of ${fmtTokens(totalTokens)}`,
      tip: `Selected range errored tokens (${fmtTokens(erroredTokens)}) out of total tokens (${fmtTokens(totalTokens)}).`,
    };
  }
  return {
    label: "Selected base",
    value: `${fmtTokens(totalTokens)} tokens`,
    tip: `Selected range total: ${fmtTokens(totalTokens)} tokens.`,
  };
}

function ErroredWasteCard({
  kpi,
  trend,
  buckets,
  baseline,
}: {
  kpi: Row;
  trend: Row | undefined;
  buckets: BucketSpendItem[];
  baseline: WindowBaselineLabels;
}) {
  const state = toTrendState(trend?.["trend_state"]);
  const selectedRate = maybe(kpi["errored_token_share"]);
  const trendRecent = maybe(trend?.["recent_rate"]);
  const priorRate = maybe(trend?.["prior_rate"]);
  const shownRate = selectedRate ?? trendRecent;
  const erroredTokens = num(kpi["errored_tokens"]);
  const topErrored = buckets
    .filter((b) => b.erroredTokens > 0)
    .toSorted((a, b) => b.erroredTokens - a.erroredTokens)[0];
  const baseRow = erroredBaseMeta(
    maybe(kpi["errored_tokens"]),
    maybe(kpi["total_tokens"]),
  );
  const recentTasks = num(trend?.["recent_tasks"]);

  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <HoverTip
          align="left"
          tip="Share of total tokens (input + output) burned on root tasks that ended in a model error in the selected range. Lower is better ↓."
        >
          <span className="highlight-kicker" tabIndex={0}>
            Errored waste
          </span>
        </HoverTip>
        <CompactTrendBadge state={state} baseline={baseline} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="cost-swatch"
            style={{ background: "var(--color-theme-cost)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Share of input and output tokens spent on root tasks that ended in error. Lower is better ↓."
          >
            <span tabIndex={0}>Errored token share</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(shownRate)}
        <HeroDelta
          current={trendRecent ?? shownRate}
          prior={priorRate}
          direction="lower"
          windowLabel={baseline.compareShort}
        />
      </div>
      <HighlightMetaRows
        rows={[
          {
            label: baseline.compareShort,
            value: trendWindowText(trendRecent, priorRate),
            tip: `${baseline.recentShort} rate (${fmtPct(trendRecent)} across ${fmtCount(recentTasks)} root tasks) vs. ${baseline.priorShort.toLowerCase()} baseline (${priorDeltaText(trendRecent, priorRate)}). Trend badge reflects this non-overlapping ${baseline.compareShort} comparison.`,
          },
          baseRow,
        ]}
      />
      <dl className="highlight-dl">
        {topErrored ? (
          <BucketPocketLink
            tag="Worst"
            tagClass="pocket-tag pocket-tag-worst"
            bucket={topErrored.bucket}
            valueText={fmtTokens(topErrored.erroredTokens)}
            tip={`${topErrored.bucket}: ${fmtTokens(topErrored.erroredTokens)} errored tokens in selected range. Click to filter Cost.`}
          />
        ) : (
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Errored total</dt>
            <dd className="highlight-dl-rate">
              {fmtTokens(erroredTokens)} tokens
            </dd>
          </div>
        )}
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">Direction</dt>
          <dd className="highlight-dl-rate">Lower is better ↓</dd>
        </div>
      </dl>
    </article>
  );
}

function tokenSplitText(part: number | null, total: number | null): string {
  if (part === null) return "—";
  const pct = total && total > 0 ? (part / total) * 100 : null;
  return `${fmtTokens(part)} (${fmtPct(pct)})`;
}

function TotalSpendCard({
  kpi,
  daily,
  buckets,
  scopedBucket,
}: {
  kpi: Row;
  daily: Row[];
  buckets: BucketSpendItem[];
  scopedBucket: string;
}) {
  const totalTokens = maybe(kpi["total_tokens"]);
  const tasks = num(kpi["tasks"]);
  const activeDays = num(kpi["active_days"]);
  const topBucket = scopedBucket ? undefined : buckets[0];

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <HoverTip
          align="left"
          tip="Total input + output tokens (including cached reads and cache writes) across all root tasks in the selected UTC range."
        >
          <span className="highlight-kicker" tabIndex={0}>
            Token volume
          </span>
        </HoverTip>
        <HoverTip
          align="right"
          tip={`Totals cover ${fmtCount(activeDays)} active UTC days in the selected range and filters.`}
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot cost-dot-volume"
              aria-hidden="true"
            />
            Scope total
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="cost-swatch"
            style={{ background: "var(--color-text-2)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Total input plus output tokens recorded in this scope (neutral workload volume)."
          >
            <span tabIndex={0}>Total token volume</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {totalTokens !== null ? fmtTokens(totalTokens) : "—"}
        <span className="highlight-hero-unit">tokens</span>
        <HeroDelta
          {...(() => {
            const d = splitDailyVolumeDelta(daily, "total_tokens");
            return { current: d.recent, prior: d.prior };
          })()}
          direction="neutral"
          unit="pct"
          windowLabel="Recent half vs. earlier half"
        />
      </div>
      <HighlightMetaRows
        rows={[
          {
            label: "Input",
            value: tokenSplitText(maybe(kpi["input_tokens"]), totalTokens),
          },
          {
            label: "Output",
            value: tokenSplitText(maybe(kpi["output_tokens"]), totalTokens),
          },
        ]}
      />
      <dl className="highlight-dl">
        {topBucket ? (
          <BucketPocketLink
            tag="Top"
            tagClass="pocket-tag cost-pocket-top"
            bucket={topBucket.bucket}
            valueText={fmtPct(topBucket.sharePct)}
            tip={`${topBucket.bucket}: ${fmtTokens(topBucket.totalTokens)} tokens (${fmtPct(topBucket.sharePct)} of selected token volume). Click to filter Cost.`}
          />
        ) : (
          <div className="highlight-dl-row">
            <dt className="highlight-meta-dt">Scope</dt>
            <dd className="highlight-dl-rate">
              {scopedBucket || "All projects"}
            </dd>
          </div>
        )}
        <div className="highlight-dl-row">
          <dt className="highlight-meta-dt">Root tasks</dt>
          <dd className="highlight-dl-rate">{fmtCount(tasks)} tasks</dd>
        </div>
      </dl>
    </article>
  );
}

function SubagentShareCard({
  kpi,
  trend,
  buckets,
  scopedBucket,
  minRateN,
  windowMode,
  baseline,
}: {
  kpi: Row;
  trend: Row | undefined;
  buckets: BucketSpendItem[];
  scopedBucket: string;
  minRateN: number;
  windowMode: string | undefined;
  baseline: WindowBaselineLabels;
}) {
  const kpiShare = maybe(kpi["subagent_token_share"]);
  const recentShare = maybe(trend?.["recent_subagent_token_share"]);
  const priorShare = maybe(trend?.["prior_subagent_token_share"]);
  const shownShare = kpiShare ?? recentShare;
  const shift = classifySubagentShift(recentShare, priorShare, windowMode);
  const subTokens = maybe(kpi["subagent_tokens"]);
  const rootTokens = maybe(kpi["root_tokens"]);
  const totalTokens = maybe(kpi["total_tokens"]);
  const pockets = scopedBucket
    ? { high: null, low: null }
    : findSubagentPockets(buckets, minRateN);

  const lowTiedNote =
    pockets.low && pockets.low.tiedCount > 1
      ? ` (${pockets.low.tiedCount} qualifying projects tied; showing highest-volume project)`
      : "";

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <HoverTip
          align="left"
          tip="Share of total tokens consumed by delegated subagent workers in the selected range. Neutral workload mix; neither higher nor lower is inherently better."
        >
          <span className="highlight-kicker" tabIndex={0}>
            Delegated mix
          </span>
        </HoverTip>
        <NeutralShiftTag shift={shift} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="cost-swatch"
            style={{ background: "var(--color-theme-models)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Share of total token volume consumed by delegated subagent workers."
          >
            <span tabIndex={0}>Subagent token share</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(shownShare)}
        <HeroDelta
          current={recentShare ?? shownShare}
          prior={priorShare}
          direction="neutral"
          windowLabel={baseline.compareShort}
        />
      </div>
      <HighlightMetaRows
        rows={[
          {
            label: baseline.compareShort,
            value: trendWindowText(recentShare, priorShare),
            tip: `${baseline.recentShort} subagent share (${fmtPct(recentShare)}) vs. ${baseline.priorShort.toLowerCase()} baseline (${priorDeltaText(recentShare, priorShare)}). Shift badge reflects this non-overlapping ${baseline.compareShort} comparison.`,
          },
          {
            label: "Subagent",
            value: `${fmtTokens(subTokens)} of ${fmtTokens(totalTokens)}`,
            tip: `Selected range — Subagent tokens: ${fmtTokens(subTokens)} · Root tokens: ${fmtTokens(rootTokens)}.`,
          },
        ]}
      />
      <dl className="highlight-dl">
        {pockets.high ? (
          <>
            <BucketPocketLink
              tag="High"
              tagClass="pocket-tag pocket-tag-worst"
              bucket={pockets.high.bucket}
              valueText={fmtPct(pockets.high.value)}
              tip={`Highest subagent share (>= ${minRateN} tasks): ${pockets.high.bucket} at ${fmtPct(pockets.high.value)} (${fmtCount(pockets.high.tasks)} tasks).`}
            />
            {pockets.low ? (
              <BucketPocketLink
                tag="Low"
                tagClass="pocket-tag pocket-tag-best"
                bucket={pockets.low.bucket}
                valueText={fmtPct(pockets.low.value)}
                tip={`Lowest subagent share (>= ${minRateN} tasks): ${pockets.low.bucket} at ${fmtPct(pockets.low.value)} (${fmtCount(pockets.low.tasks)} tasks)${lowTiedNote}.`}
              />
            ) : (
              <div className="highlight-dl-row">
                <dt className="highlight-meta-dt">Root tokens</dt>
                <dd className="highlight-dl-rate">{fmtTokens(rootTokens)}</dd>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="highlight-dl-row">
              <dt className="highlight-meta-dt">Root tokens</dt>
              <dd className="highlight-dl-rate">{fmtTokens(rootTokens)}</dd>
            </div>
            <div className="highlight-dl-row">
              <dt className="highlight-meta-dt">Subagent</dt>
              <dd className="highlight-dl-rate">{fmtTokens(subTokens)}</dd>
            </div>
          </>
        )}
      </dl>
    </article>
  );
}

function UnitEfficiencyCard({
  kpi,
  buckets,
  scopedBucket,
  minRateN,
}: {
  kpi: Row;
  buckets: BucketSpendItem[];
  scopedBucket: string;
  minRateN: number;
}) {
  const perClean = maybe(kpi["tokens_per_clean_task"]);
  const perVerified = maybe(kpi["tokens_per_verified_edit"]);
  const totalTasks = num(kpi["tasks"]);
  const cleanTasks = num(
    kpi["structural_clean_tasks"] ?? kpi["clean_interactive_tasks"],
  );
  const verifiedTasks = num(kpi["verified_tasks"]);
  const verifiedTokens = maybe(kpi["verified_edit_tokens"]);
  const pockets = scopedBucket
    ? { high: null, low: null }
    : findCleanEfficiencyPockets(buckets, minRateN);

  const verifiedVal =
    perVerified !== null
      ? `${fmtTokens(perVerified)} (${fmtCount(verifiedTasks)} edits)`
      : "—";

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <HoverTip
          align="right"
          tip="Average total tokens (input + output) per structural clean root task in the selected range. Project Low/High require at least 20 clean tasks."
        >
          <span className="highlight-kicker" tabIndex={0}>
            Unit token volume
          </span>
        </HoverTip>
        <HoverTip
          align="right"
          tip={`Baseline computed across ${fmtCount(cleanTasks)} structural clean root tasks of ${fmtCount(totalTasks)} total root tasks.`}
        >
          <span className="highlight-tag" tabIndex={0}>
            <span className="highlight-dot cost-dot-unit" aria-hidden="true" />
            Unit baseline
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="cost-swatch"
            style={{ background: "var(--color-cat-1)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="right"
            tip="Average input plus output tokens per structurally clean root task."
          >
            <span tabIndex={0}>Tokens / clean task</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {perClean !== null ? fmtTokens(perClean) : "—"}
        <span className="highlight-hero-unit">tokens</span>
        <HeroDelta
          current={null}
          prior={null}
          direction="lower"
          align="right"
          windowLabel="Unit token baseline"
        />
      </div>
      <HighlightMetaRows
        tipAlign="right"
        rows={[
          {
            label: "Clean base",
            value:
              totalTasks > 0
                ? `${fmtCount(cleanTasks)} of ${fmtCount(totalTasks)} tasks`
                : `${fmtCount(cleanTasks)} tasks`,
            tip: "Structural clean root tasks in the selected range.",
          },
          {
            label: "Verified edit",
            value: verifiedVal,
            tip: `${fmtTokens(perVerified)} tokens/edit (${fmtTokens(verifiedTokens)} tokens across ${fmtCount(verifiedTasks)} verified source edits).`,
          },
        ]}
      />
      <dl className="highlight-dl">
        {pockets.low && pockets.high ? (
          <>
            <BucketPocketLink
              tag="Low"
              tagClass="pocket-tag pocket-tag-best"
              bucket={pockets.low.bucket}
              valueText={`${fmtTokens(pockets.low.value)}/task`}
              tip={`Lowest tokens/clean task (>= ${minRateN} clean tasks): ${pockets.low.bucket} at ${fmtTokens(pockets.low.value)} tokens/task (${fmtCount(pockets.low.tasks)} clean tasks).`}
            />
            <BucketPocketLink
              tag="High"
              tagClass="pocket-tag pocket-tag-worst"
              bucket={pockets.high.bucket}
              valueText={`${fmtTokens(pockets.high.value)}/task`}
              tip={`Highest tokens/clean task (>= ${minRateN} clean tasks): ${pockets.high.bucket} at ${fmtTokens(pockets.high.value)} tokens/task (${fmtCount(pockets.high.tasks)} clean tasks).`}
            />
          </>
        ) : (
          <>
            <div className="highlight-dl-row">
              <dt className="highlight-meta-dt">Clean tasks</dt>
              <dd className="highlight-dl-rate">
                {fmtCount(cleanTasks)} tasks
              </dd>
            </div>
            <div className="highlight-dl-row">
              <dt className="highlight-meta-dt">Verified edits</dt>
              <dd className="highlight-dl-rate">
                {fmtCount(verifiedTasks)} edits
              </dd>
            </div>
          </>
        )}
      </dl>
    </article>
  );
}

export function CostHighlights({ data }: { data: Record<string, Row[]> }) {
  const { minRateN, filters } = useView();
  const kpi = data["kpi"]?.[0] ?? {};
  const trend = data["trend"]?.[0];
  const buckets = buildBucketItems(data["by_bucket"] ?? [], minRateN);
  const scopedBucket = filters.project_bucket ?? "";
  const baseline = windowBaselineLabels(filters.window_mode);

  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 cost-highlights"
      dataZone="head"
      dataQ="Q22 Q23 Q24"
      ariaLabel="Token volume highlights"
    >
      <ErroredWasteCard
        kpi={kpi}
        trend={trend}
        buckets={buckets}
        baseline={baseline}
      />
      <TotalSpendCard
        kpi={kpi}
        daily={data["daily"] ?? []}
        buckets={buckets}
        scopedBucket={scopedBucket}
      />
      <SubagentShareCard
        kpi={kpi}
        trend={trend}
        buckets={buckets}
        scopedBucket={scopedBucket}
        minRateN={minRateN}
        windowMode={filters.window_mode}
        baseline={baseline}
      />
      <UnitEfficiencyCard
        kpi={kpi}
        buckets={buckets}
        scopedBucket={scopedBucket}
        minRateN={minRateN}
      />
    </HighlightsStrip>
  );
}

export function CostTabBar({
  active,
  onSelect,
}: {
  active: CostTab;
  onSelect: (tab: CostTab) => void;
}) {
  const moveToTab = (next: CostTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`cost-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = COST_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(COST_TABS[(idx + 1) % COST_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(COST_TABS[(idx - 1 + COST_TABS.length) % COST_TABS.length]!);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("breakdown");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("daily");
    }
  };
  const tabs: { id: CostTab; label: string }[] = [
    { id: "breakdown", label: "Cost breakdown" },
    { id: "tail", label: "Long-tail sessions" },
    { id: "daily", label: "Daily trajectories" },
  ];
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Cost views"
      data-q="Q22 Q23 Q24"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`cost-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`cost-tabpanel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            className={selected ? "section-tab active" : "section-tab"}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}
