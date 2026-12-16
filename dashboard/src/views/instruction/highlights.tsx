import type { ReactNode } from "react";
import {
  TREND_STATE_LABELS,
  type Row,
  type TrendState,
  type WindowMode,
} from "../../contracts";
import {
  HighlightsStrip,
  HoverTip,
  ThemeIconBadge,
  ViewLink,
} from "../../components";
import {
  fmtCount,
  fmtDecimal,
  fmtPct,
  maybe,
  num,
  plural,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import {
  HeroDelta,
  splitDailyVolumeDelta,
} from "../../visualizations/hero-delta";
import {
  COMPACT_STATE_LABELS,
  fmtPriorWithDelta,
  fmtShortIsoDay,
  formatRatioText,
  INSTR_COLORS,
  missedContextState,
  pickHeaviestLoadBucket,
  pickIgnoredPockets,
  pickPeakCompactionDay,
  pickTopCompactionBucket,
  pickTopLoadBucket,
  resolveInstructionTrendState,
} from "./model";

function StateBadge({ state, tip }: { state: TrendState; tip?: ReactNode }) {
  const full = TREND_STATE_LABELS[state];
  const badge = (
    <span
      className={`trend-chip trend-chip-compact trend-${state}`}
      data-state={state}
      aria-label={full}
      tabIndex={tip ? 0 : undefined}
    >
      <span className="trend-dot" aria-hidden="true" />
      {COMPACT_STATE_LABELS[state]}
    </span>
  );
  return tip ? (
    <HoverTip align="right" tip={tip}>
      {badge}
    </HoverTip>
  ) : (
    badge
  );
}

function MetaRows({
  rows,
}: {
  rows: { label: ReactNode; key: string; value: ReactNode }[];
}) {
  return (
    <dl className="highlight-meta-dl">
      {rows.map((row) => (
        <div key={row.key} className="highlight-dl-row">
          <dt className="highlight-meta-dt">{row.label}</dt>
          <dd className="highlight-meta-dd">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function IgnoredCardFooter({
  byBucket,
  scopedBucket,
  activeDays,
  minRateN,
}: {
  byBucket: Row[];
  scopedBucket: string;
  activeDays: number;
  minRateN: number;
}) {
  if (scopedBucket) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Scope</dt>
          <dd>
            <span className="highlight-dl-rate">{scopedBucket}</span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">History</dt>
          <dd>
            <span className="highlight-dl-rate">
              {plural(activeDays, "active day")}
            </span>
          </dd>
        </div>
      </dl>
    );
  }
  const { best, worst, qualifying, lowSampleFallback } = pickIgnoredPockets(
    byBucket,
    minRateN,
  );
  if (!best) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-best">Best</dt>
          <dd>
            <HoverTip
              align="right"
              underline
              tip={`Projects with ≥ ${minRateN} labelled prompts in the selected range.`}
            >
              <span className="highlight-dl-rate" tabIndex={0}>
                —
              </span>
            </HoverTip>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-worst">Worst</dt>
          <dd>
            <span className="highlight-dl-rate">—</span>
          </dd>
        </div>
      </dl>
    );
  }
  const lowMark = lowSampleFallback ? "◇ " : "";
  const floorNote = lowSampleFallback
    ? `low sample (< ${minRateN} prompts, ≥ 10 prompt fallback)`
    : `projects with ≥ ${minRateN} prompts`;
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-best">Best</dt>
        <dd>
          <HoverTip
            align="right"
            tip={`${best.bucket}: ${fmtPct(best.rate)} (${fmtCount(best.num)} / ${fmtCount(best.den)} prompts in selected range; ranked across ${floorNote}). Click to filter.`}
          >
            <ViewLink
              view="instruction"
              filterPatch={{ project_bucket: best.bucket }}
              ariaLabel={`Filter Instruction to ${best.bucket} (${fmtPct(best.rate)})`}
            >
              {best.bucket}
            </ViewLink>
          </HoverTip>
          <span className="highlight-dl-rate">
            {lowMark}
            {fmtPct(best.rate)}
          </span>
        </dd>
      </div>
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-worst">Worst</dt>
        <dd>
          {worst ? (
            <>
              <HoverTip
                align="right"
                tip={`${worst.bucket}: ${fmtPct(worst.rate)} (${fmtCount(worst.num)} / ${fmtCount(worst.den)} prompts in selected range; ranked across ${floorNote}). Click to filter.`}
              >
                <ViewLink
                  view="instruction"
                  filterPatch={{ project_bucket: worst.bucket }}
                  ariaLabel={`Filter Instruction to ${worst.bucket} (${fmtPct(worst.rate)})`}
                >
                  {worst.bucket}
                </ViewLink>
              </HoverTip>
              <span className="highlight-dl-rate">
                {lowMark}
                {fmtPct(worst.rate)}
              </span>
            </>
          ) : (
            <HoverTip
              align="right"
              underline
              tip={
                qualifying > 1
                  ? `All ${fmtCount(qualifying)} qualifying projects (≥ ${minRateN} prompts) tied at ${fmtPct(best.rate)}.`
                  : `Only 1 project reached the ${minRateN}-prompt minimum sample.`
              }
            >
              <span className="highlight-dl-rate" tabIndex={0}>
                —
              </span>
            </HoverTip>
          )}
        </dd>
      </div>
    </dl>
  );
}

function fmtTrendPair(recent: number | null, prior: number | null): string {
  if (recent === null && prior === null) return "—";
  if (prior === null) return `${fmtPct(recent)} (no prior)`;
  if (recent === null) return `— vs ${fmtPct(prior)}`;
  return `${fmtPct(recent)} vs ${fmtPct(prior)}`;
}

function IgnoredHighlightCard({
  trend,
  kpi,
  byBucket,
  scopedBucket,
  comparatorText,
  wl,
  minRateN,
}: {
  trend: Row | undefined;
  kpi: Row;
  byBucket: Row[];
  scopedBucket: string;
  comparatorText: string;
  wl: WindowBaselineLabels;
  minRateN: number;
}) {
  const state = resolveInstructionTrendState(trend);
  const labelledDen = num(kpi["corrected_next_den"]);
  const ignoredCount = num(kpi["ignored_instruction_tasks"]);
  const selectedRate =
    labelledDen > 0 ? maybe(kpi["ignored_instruction_rate"]) : null;
  const prior = maybe(trend?.["prior_rate"]);
  const trendRecent = maybe(trend?.["recent_rate"]);
  const trendDen = num(trend?.["recent_den"]);
  const activeDays = num(trend?.["active_days"]);
  const gateTip = (
    <>
      <strong>{TREND_STATE_LABELS[state]}</strong> ({comparatorText}:{" "}
      {fmtPct(trendRecent)} across {plural(trendDen, "prompt")} vs.{" "}
      {fmtPct(prior)} prior, ratio {formatRatioText(trend)}). Lower is better.
    </>
  );
  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Compliance trend</span>
        <StateBadge state={state} tip={gateTip} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Share of labelled follow-up prompts in the selected range where the agent ignored an explicit rule or skill step. Lower is better."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <ThemeIconBadge theme="instruction" label="Instruction" />
            <span>Ignored instructions</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtPct(selectedRate)}
        <HeroDelta
          current={trendRecent ?? selectedRate}
          prior={prior}
          direction="lower"
          windowLabel={wl.compareShort}
        />
      </div>
      <MetaRows
        rows={[
          {
            key: "prior",
            label: (
              <HoverTip
                align="left"
                underline
                tip={`Non-overlapping trend comparison (${comparatorText}): ${fmtPct(trendRecent)} recent vs. ${fmtPriorWithDelta(trendRecent, prior)} prior. The badge above reflects this ${wl.compareShort} window.`}
              >
                <span tabIndex={0}>{wl.compareShort}</span>
              </HoverTip>
            ),
            value: fmtTrendPair(trendRecent, prior),
          },
          {
            key: "selected",
            label: "Selected",
            value:
              labelledDen > 0
                ? `${fmtCount(ignoredCount)} / ${fmtCount(labelledDen)} prompts`
                : "No labelled prompts",
          },
        ]}
      />
      <IgnoredCardFooter
        byBucket={byBucket}
        scopedBucket={scopedBucket}
        activeDays={activeDays}
        minRateN={minRateN}
      />
    </article>
  );
}

function MissedContextCoverage({
  coveragePct,
}: {
  coveragePct: number | null;
}) {
  const lowCoverage = coveragePct !== null && coveragePct < 20;
  const tip = lowCoverage
    ? "Low label coverage (< 20% of root tasks). Automated or headless runs do not generate follow-up prompt labels."
    : "Share of root tasks in scope with a follow-up prompt label.";
  const label =
    coveragePct !== null
      ? `${fmtPct(coveragePct)}${lowCoverage ? " (low)" : ""}`
      : "—";
  return (
    <HoverTip align="right" underline={lowCoverage} tip={tip}>
      <span
        className="highlight-dl-rate"
        tabIndex={lowCoverage ? 0 : undefined}
      >
        {label}
      </span>
    </HoverTip>
  );
}

function MissedContextHighlightCard({
  trend,
  kpi,
  wl,
}: {
  trend: Row | undefined;
  kpi: Row;
  wl: WindowBaselineLabels;
}) {
  const tasks = num(kpi["tasks"]);
  const labelledDen = num(kpi["corrected_next_den"]);
  const missedRate = labelledDen > 0 ? maybe(kpi["missed_context_rate"]) : null;
  const missedCount = num(kpi["missed_context_tasks"]);
  const recentMissed = maybe(trend?.["recent_missed_context_rate"]);
  const priorMissed = maybe(trend?.["prior_missed_context_rate"]);
  const recentDen = num(trend?.["recent_den"]);
  const state = missedContextState(
    recentMissed,
    priorMissed,
    recentDen || labelledDen,
  );
  const coveragePct = tasks > 0 ? (labelledDen / tasks) * 100 : null;
  const labelledValue =
    tasks > 0
      ? `${fmtCount(labelledDen)} of ${fmtCount(tasks)} tasks`
      : plural(labelledDen, "prompt");
  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Context recall</span>
        <StateBadge
          state={state}
          tip={`Compares ${wl.recentShort.toLowerCase()} missed-context rate (${fmtPct(recentMissed)}) against the ${wl.priorShort.toLowerCase()} baseline (${fmtPriorWithDelta(recentMissed, priorMissed)}). Lower is better.`}
        />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Share of labelled follow-up prompts where the agent missed context already available in repo files or earlier turns. Lower is better."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="instr-swatch"
              style={{ background: INSTR_COLORS.missed }}
              aria-hidden="true"
            />
            <span>Missed context</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtPct(missedRate)}
        <HeroDelta
          current={recentMissed ?? missedRate}
          prior={priorMissed}
          direction="lower"
          windowLabel={wl.compareShort}
        />
      </div>
      <MetaRows
        rows={[
          {
            key: "prior",
            label: (
              <HoverTip
                align="left"
                underline
                tip={`${wl.recentShort} missed-context rate (${fmtPct(recentMissed)}) vs. ${wl.priorShort.toLowerCase()} baseline (${fmtPriorWithDelta(recentMissed, priorMissed)}). The badge above reflects this non-overlapping ${wl.compareShort} window.`}
              >
                <span tabIndex={0}>{wl.compareShort}</span>
              </HoverTip>
            ),
            value: fmtTrendPair(recentMissed, priorMissed),
          },
          { key: "labelled", label: "Labelled", value: labelledValue },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Affected</dt>
          <dd>
            <span className="highlight-dl-rate">
              {plural(missedCount, "prompt")}
            </span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Coverage</dt>
          <dd>
            <MissedContextCoverage coveragePct={coveragePct} />
          </dd>
        </div>
      </dl>
    </article>
  );
}

function LoadsHighlightCard({
  kpi,
  byBucket,
  daily,
  scopedBucket,
}: {
  kpi: Row;
  byBucket: Row[];
  daily: Row[];
  scopedBucket: string;
}) {
  const dailyCount = daily.length;
  const totalLoads = num(kpi["instruction_load_calls"]);
  const tasks = num(kpi["tasks"]);
  const intensity = tasks > 0 ? totalLoads / tasks : null;
  const topBucket = pickTopLoadBucket(byBucket);
  const heaviest = pickHeaviestLoadBucket(byBucket, 20);
  const avgPerDay = dailyCount > 0 ? totalLoads / dailyCount : null;
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Root-task volume</span>
        <HoverTip
          align="right"
          tip="Instruction, skill, and hook loads recorded on root tasks in the selected UTC range."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-ok"
              aria-hidden="true"
            />
            Load mix
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Skill, hook, and instruction file loads recorded on root tasks in the selected UTC range. Higher load volume is neutral workload context."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="instr-swatch"
              style={{ background: INSTR_COLORS.loads }}
              aria-hidden="true"
            />
            <span>Instruction loads</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtCount(totalLoads)}{" "}
        <span className="highlight-hero-unit">loads</span>
        <HeroDelta
          {...(() => {
            const d = splitDailyVolumeDelta(daily, "instruction_load_calls");
            return { current: d.recent, prior: d.prior };
          })()}
          direction="neutral"
          unit="pct"
          windowLabel="Recent half vs. earlier half"
        />
      </div>
      <MetaRows
        rows={[
          {
            key: "intensity",
            label: "Intensity",
            value:
              intensity !== null ? `${fmtDecimal(intensity, 1)} / task` : "—",
          },
          {
            key: "tasks",
            label: "Root tasks",
            value: plural(tasks, "task"),
          },
        ]}
      />
      <dl className="highlight-dl">
        {scopedBucket ? (
          <>
            <div className="highlight-dl-row">
              <dt className="pocket-tag pocket-tag-only">Scope</dt>
              <dd>
                <span className="highlight-dl-rate">{scopedBucket}</span>
              </dd>
            </div>
            <div className="highlight-dl-row">
              <dt className="pocket-tag pocket-tag-only">Daily avg</dt>
              <dd>
                <span className="highlight-dl-rate">
                  {avgPerDay !== null
                    ? `${fmtCount(Math.round(avgPerDay))}/d`
                    : "—"}
                </span>
              </dd>
            </div>
          </>
        ) : (
          <>
            <div className="highlight-dl-row">
              <dt className="pocket-tag instr-pocket-context">Top</dt>
              <dd>
                {topBucket ? (
                  <>
                    <HoverTip
                      align="right"
                      tip={`${topBucket.bucket}: highest total instruction loads in the selected range. Click to filter.`}
                    >
                      <ViewLink
                        view="instruction"
                        filterPatch={{ project_bucket: topBucket.bucket }}
                        ariaLabel={`Filter Instruction to ${topBucket.bucket}`}
                      >
                        {topBucket.bucket}
                      </ViewLink>
                    </HoverTip>
                    <span className="highlight-dl-rate">
                      {plural(topBucket.loads, "load")}
                    </span>
                  </>
                ) : (
                  <span className="highlight-dl-rate">—</span>
                )}
              </dd>
            </div>
            <div className="highlight-dl-row">
              <dt className="pocket-tag pocket-tag-only">Heaviest</dt>
              <dd>
                {heaviest ? (
                  <>
                    <HoverTip
                      align="right"
                      tip={`Highest loads per task among projects with ≥ 20 root tasks (${fmtCount(heaviest.tasks)} tasks). Click to filter.`}
                    >
                      <ViewLink
                        view="instruction"
                        filterPatch={{ project_bucket: heaviest.bucket }}
                        ariaLabel={`Filter Instruction to ${heaviest.bucket}`}
                      >
                        {heaviest.bucket}
                      </ViewLink>
                    </HoverTip>
                    <span className="highlight-dl-rate">
                      {fmtDecimal(heaviest.loadsPerTask, 1)} / task
                    </span>
                  </>
                ) : (
                  <span className="highlight-dl-rate">—</span>
                )}
              </dd>
            </div>
          </>
        )}
      </dl>
    </article>
  );
}

function CompactionTopRow({
  scopedBucket,
  topBucket,
  per100,
}: {
  scopedBucket: string;
  topBucket: { bucket: string; compactions: number } | null;
  per100: number | null;
}) {
  if (scopedBucket) {
    return (
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">Rate</dt>
        <dd>
          <span className="highlight-dl-rate">
            {per100 !== null ? `${fmtPct(per100)} of tasks` : "—"}
          </span>
        </dd>
      </div>
    );
  }
  return (
    <div className="highlight-dl-row">
      <dt className="pocket-tag instr-pocket-warn">Top</dt>
      <dd>
        {topBucket ? (
          <>
            <ViewLink
              view="instruction"
              filterPatch={{ project_bucket: topBucket.bucket }}
              ariaLabel={`Filter Instruction to ${topBucket.bucket}`}
            >
              {topBucket.bucket}
            </ViewLink>
            <span className="highlight-dl-rate">
              {plural(topBucket.compactions, "event")}
            </span>
          </>
        ) : (
          <span className="highlight-dl-rate">—</span>
        )}
      </dd>
    </div>
  );
}

function fmtCompactionPart(count: number, total: number): string {
  if (total <= 0) return fmtCount(count);
  return `${fmtCount(count)} (${Math.round((count / total) * 100)}%)`;
}

function CompactionsHighlightCard({
  kpi,
  byBucket,
  daily,
  scopedBucket,
}: {
  kpi: Row;
  byBucket: Row[];
  daily: Row[];
  scopedBucket: string;
}) {
  const total = num(kpi["total_compactions"]);
  const explicit = num(kpi["explicit_compactions"]);
  const inferred = num(kpi["inferred_compactions"]);
  const tasks = num(kpi["tasks"]);
  const topBucket = pickTopCompactionBucket(byBucket);
  const peak = pickPeakCompactionDay(daily);
  const per100 = tasks > 0 ? (total / tasks) * 100 : null;
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Root-task pressure</span>
        <HoverTip
          align="right"
          tip="Combines explicit harness compaction events and inferred mid-session context drops."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-warn"
              aria-hidden="true"
            />
            Split events
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <HoverTip
          align="right"
          underline={false}
          tip="Total explicit harness compaction events and inferred mid-session context drops across root tasks in the selected UTC range. Lower pressure preserves instruction recall."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="instr-swatch instr-swatch-split"
              aria-hidden="true"
            />
            <span>Compactions</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtCount(total)} <span className="highlight-hero-unit">events</span>
        <HeroDelta
          {...(() => {
            const d = splitDailyVolumeDelta(daily, [
              "explicit_compactions",
              "inferred_compactions",
            ]);
            return { current: d.recent, prior: d.prior };
          })()}
          direction="lower"
          unit="pct"
          align="right"
          windowLabel="Recent half vs. earlier half"
        />
      </div>
      <MetaRows
        rows={[
          {
            key: "explicit",
            label: (
              <span className="instr-meta-label">
                <span
                  className="instr-swatch instr-swatch-sm"
                  style={{ background: INSTR_COLORS.explicitCompaction }}
                  aria-hidden="true"
                />
                Explicit
              </span>
            ),
            value: fmtCompactionPart(explicit, total),
          },
          {
            key: "inferred",
            label: (
              <span className="instr-meta-label">
                <span
                  className="instr-swatch instr-swatch-sm"
                  style={{ background: INSTR_COLORS.inferredCompaction }}
                  aria-hidden="true"
                />
                Inferred
              </span>
            ),
            value: fmtCompactionPart(inferred, total),
          },
        ]}
      />
      <dl className="highlight-dl">
        <CompactionTopRow
          scopedBucket={scopedBucket}
          topBucket={topBucket}
          per100={per100}
        />
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Peak</dt>
          <dd>
            {peak ? (
              <>
                <HoverTip
                  align="right"
                  underline={false}
                  tip={`${fmtShortIsoDay(peak.day)}: ${fmtCount(peak.explicit)} explicit, ${fmtCount(peak.inferred)} inferred compactions.`}
                >
                  <span tabIndex={0}>{fmtShortIsoDay(peak.day)}</span>
                </HoverTip>
                <span className="highlight-dl-rate">
                  {plural(peak.total, "event")}
                </span>
              </>
            ) : (
              <span className="highlight-dl-rate">—</span>
            )}
          </dd>
        </div>
      </dl>
    </article>
  );
}

export function InstructionHighlights({
  trend,
  kpi,
  daily,
  byBucket,
  scopedBucket,
  comparatorText,
  windowMode,
  minRateN,
}: {
  trend: Row | undefined;
  kpi: Row;
  daily: Row[];
  byBucket: Row[];
  scopedBucket: string;
  comparatorText: string;
  windowMode?: WindowMode | undefined;
  minRateN: number;
}) {
  const wl = windowBaselineLabels(windowMode);
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 instr-highlights"
      dataZone="head"
      dataQ="Q7 Q8 Q9"
      ariaLabel="Instruction highlights"
    >
      <IgnoredHighlightCard
        trend={trend}
        kpi={kpi}
        byBucket={byBucket}
        scopedBucket={scopedBucket}
        comparatorText={comparatorText}
        wl={wl}
        minRateN={minRateN}
      />
      <MissedContextHighlightCard trend={trend} kpi={kpi} wl={wl} />
      <LoadsHighlightCard
        kpi={kpi}
        byBucket={byBucket}
        daily={daily}
        scopedBucket={scopedBucket}
      />
      <CompactionsHighlightCard
        kpi={kpi}
        byBucket={byBucket}
        daily={daily}
        scopedBucket={scopedBucket}
      />
    </HighlightsStrip>
  );
}
