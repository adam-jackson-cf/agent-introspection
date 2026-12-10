import type { ReactNode } from "react";
import {
  TREND_STATE_LABELS,
  type Harness,
  type Row,
  type SignalSupport,
  type TrendState,
} from "../contracts";
import {
  HighlightsStrip,
  HoverTip,
  ThemeIconBadge,
  ViewLink,
} from "../components";
import { fmtCount, fmtPct, maybe, num, plural } from "../format";
import {
  assistantCorrectionDen,
  assistantCorrectionNum,
  COMPACT_STATE_LABELS,
  fmtPriorWithDelta,
  fmtShortIsoDay,
  formatRatioText,
  FRICTION_COLORS,
  humanHarnessName,
  pickHarnessCorrectionPockets,
  pickPeakSignalDay,
  resolveFrictionTrendState,
} from "./friction-helpers";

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

function CorrectionCardFooter({
  kpiRows,
  scopedHarness,
  activeDays,
  minRateN,
}: {
  kpiRows: Row[];
  scopedHarness: string;
  activeDays: number;
  minRateN: number;
}) {
  if (scopedHarness) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Scope</dt>
          <dd>
            <span className="highlight-dl-rate">
              {humanHarnessName(scopedHarness)}
            </span>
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
  const { best, worst, qualifying, lowSampleFallback } =
    pickHarnessCorrectionPockets(kpiRows, minRateN);
  if (!best) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-best">Best</dt>
          <dd>
            <HoverTip
              align="right"
              underline
              tip={`Requires at least ${minRateN} labelled follow-up prompts per harness in the selected range.`}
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
    ? `low sample (< ${minRateN} prompts)`
    : `>= ${minRateN} prompts`;
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-best">Best</dt>
        <dd>
          <HoverTip
            align="right"
            tip={`${best.label}: ${fmtPct(best.rate)} (${fmtCount(best.num)} / ${fmtCount(best.den)} prompts in selected range, ${floorNote}). Click to filter.`}
          >
            <ViewLink
              view="friction"
              filterPatch={{ harness: best.harness as Harness }}
              ariaLabel={`Filter Friction to ${best.label} (${fmtPct(best.rate)})`}
            >
              {best.label}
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
                tip={`${worst.label}: ${fmtPct(worst.rate)} (${fmtCount(worst.num)} / ${fmtCount(worst.den)} prompts in selected range, ${floorNote}). Click to filter.`}
              >
                <ViewLink
                  view="friction"
                  filterPatch={{ harness: worst.harness as Harness }}
                  ariaLabel={`Filter Friction to ${worst.label} (${fmtPct(worst.rate)})`}
                >
                  {worst.label}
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
                  ? `All ${fmtCount(qualifying)} qualifying harnesses tied at ${fmtPct(best.rate)}.`
                  : `Only 1 harness reached the ${minRateN}-prompt minimum sample.`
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

function AssistantCorrectionCard({
  trend,
  kpi,
  kpiRows,
  scopedHarness,
  comparatorText,
  minRateN,
}: {
  trend: Row | undefined;
  kpi: Row;
  kpiRows: Row[];
  scopedHarness: string;
  comparatorText: string;
  minRateN: number;
}) {
  const state = resolveFrictionTrendState(trend);
  const corrDen = assistantCorrectionDen(kpi);
  const corrNum = assistantCorrectionNum(kpi);
  const selectedRate =
    corrDen > 0
      ? maybe(kpi["assistant_correction_rate"])
      : maybe(trend?.["recent_rate"]);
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
        <span className="highlight-kicker">Correction trend</span>
        <StateBadge state={state} tip={gateTip} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          underline={false}
          tip="Share of labelled follow-up prompts with a non-environment correction (includes explicit Assistant target plus untargeted corrections; excludes environment/tooling friction). Best/Worst rank harnesses with >= 20 prompts. Lower is better."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <ThemeIconBadge theme="friction" label="Friction" />
            <span>Assistant corrections</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">{fmtPct(selectedRate)}</div>
      <MetaRows
        rows={[
          {
            key: "prior",
            label: (
              <HoverTip
                align="left"
                underline
                tip={`Non-overlapping trend comparison (${comparatorText}): ${fmtPct(trendRecent)} recent vs. ${fmtPriorWithDelta(trendRecent, prior)} prior. The badge above reflects this 14d vs. 42d window.`}
              >
                <span tabIndex={0}>14d vs 42d</span>
              </HoverTip>
            ),
            value: fmtTrendPair(trendRecent, prior),
          },
          {
            key: "selected",
            label: "Selected",
            value:
              corrDen > 0
                ? `${fmtCount(corrNum)} / ${fmtCount(corrDen)} prompts`
                : "No labelled prompts",
          },
        ]}
      />
      <CorrectionCardFooter
        kpiRows={kpiRows}
        scopedHarness={scopedHarness}
        activeDays={activeDays}
        minRateN={minRateN}
      />
    </article>
  );
}

function CoverageValue({
  coveragePct,
  labelledDen,
  tasks,
}: {
  coveragePct: number | null;
  labelledDen: number;
  tasks: number;
}) {
  const tip =
    tasks > 0
      ? `Share of root tasks with a labelled follow-up prompt (${fmtCount(labelledDen)} / ${fmtCount(tasks)} tasks). Single-turn or headless tasks do not generate follow-up prompt labels.`
      : "Share of root tasks in scope with a labelled follow-up prompt.";
  return (
    <HoverTip align="right" underline={false} tip={tip}>
      <span
        className="highlight-dl-rate"
        tabIndex={coveragePct !== null ? 0 : undefined}
      >
        {coveragePct !== null ? fmtPct(coveragePct) : "—"}
      </span>
    </HoverTip>
  );
}

function proactiveGapTag(
  recentGap: number | null,
  priorGap: number | null,
): { label: string; dotClass: string; tip: string } {
  if (recentGap === null || priorGap === null) {
    return {
      label: "Follow-through",
      dotClass: "highlight-dot-neutral",
      tip: "Share of labelled follow-up prompts where the user nudged the assistant to finish obvious next steps.",
    };
  }
  const delta = recentGap - priorGap;
  const absPp = Math.abs(delta).toFixed(1);
  if (delta <= -2) {
    return {
      label: `Drop −${absPp} pp`,
      dotClass: "highlight-dot-ok",
      tip: `Trailing 14d proactive-gap rate fell ${absPp} pp vs. the prior 42-day baseline (${fmtPct(priorGap)} → ${fmtPct(recentGap)}). Lower is better.`,
    };
  }
  if (delta >= 2) {
    return {
      label: `Up +${absPp} pp`,
      dotClass: "highlight-dot-bad",
      tip: `Trailing 14d proactive-gap rate rose ${absPp} pp vs. the prior 42-day baseline (${fmtPct(priorGap)} → ${fmtPct(recentGap)}). Lower is better.`,
    };
  }
  return {
    label: "Stable",
    dotClass: "highlight-dot-neutral",
    tip: `Trailing 14d proactive-gap rate is within 2 pp of the prior 42-day baseline (${fmtPct(priorGap)} → ${fmtPct(recentGap)}). Lower is better.`,
  };
}

function ProactiveGapCard({
  trend,
  kpi,
}: {
  trend: Row | undefined;
  kpi: Row;
}) {
  const tasks = num(kpi["tasks"]);
  const labelledDen = num(kpi["corrected_next_den"]);
  const gapDen = maybe(kpi["proactive_gap_next_den"]) ?? labelledDen;
  const gapCount = num(kpi["proactive_gap_next_tasks"]);
  const gapRate = gapDen > 0 ? maybe(kpi["proactive_gap_rate"]) : null;
  const recentGap = maybe(trend?.["recent_proactive_gap_rate"]);
  const priorGap = maybe(trend?.["prior_proactive_gap_rate"]);
  const coveragePct = tasks > 0 ? (labelledDen / tasks) * 100 : null;
  const tag = proactiveGapTag(recentGap, priorGap);
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Follow-through</span>
        <HoverTip align="right" tip={tag.tip}>
          <span className="highlight-tag" tabIndex={0}>
            <span
              className={`highlight-dot ${tag.dotClass}`}
              aria-hidden="true"
            />
            {tag.label}
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          underline={false}
          tip="Share of labelled follow-up prompts where the user had to nudge the assistant to finish obvious next steps (such as running checks or completing edits). Lower is better."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="fric-swatch"
              style={{ background: FRICTION_COLORS.proactiveGap }}
              aria-hidden="true"
            />
            <span>Proactive gaps</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">{fmtPct(gapRate)}</div>
      <MetaRows
        rows={[
          {
            key: "prior",
            label: (
              <HoverTip
                align="left"
                underline
                tip={`Trailing 14d proactive-gap rate (${fmtPct(recentGap)}) vs. prior 42d baseline (${fmtPriorWithDelta(recentGap, priorGap)}). The badge above reflects this non-overlapping 14d vs. 42d window.`}
              >
                <span tabIndex={0}>14d vs 42d</span>
              </HoverTip>
            ),
            value: fmtTrendPair(recentGap, priorGap),
          },
          {
            key: "selected",
            label: "Selected",
            value:
              gapDen > 0
                ? `${fmtCount(gapCount)} / ${fmtCount(gapDen)} prompts`
                : "No labelled prompts",
          },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Labelled</dt>
          <dd>
            <span className="highlight-dl-rate">
              {tasks > 0
                ? `${fmtCount(labelledDen)} / ${fmtCount(tasks)} tasks`
                : plural(labelledDen, "prompt")}
            </span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Coverage</dt>
          <dd>
            <CoverageValue
              coveragePct={coveragePct}
              labelledDen={labelledDen}
              tasks={tasks}
            />
          </dd>
        </div>
      </dl>
    </article>
  );
}

function fmtCompactDen(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return fmtCount(value);
}

function SignalMetricValue({
  rate,
  count,
  observed,
  totalTasks,
  signalWord,
}: {
  rate: number | null;
  count: number;
  observed: number;
  totalTasks: number;
  signalWord: string;
}) {
  if (observed <= 0 || rate === null) return <>—</>;
  const text = `${fmtPct(rate)} · ${fmtCount(count)}/${fmtCompactDen(observed)}`;
  const tip = `${fmtPct(rate)} (${fmtCount(count)} / ${fmtCount(observed)} tracked tasks). Only harnesses that emit ${signalWord} signals enter this ${fmtCount(observed)}-task tracked denominator (out of ${fmtCount(totalTasks)} total root tasks in range).`;
  return (
    <HoverTip align="right" underline={false} tip={tip}>
      <span tabIndex={0}>{text}</span>
    </HoverTip>
  );
}

function PeakSignalValue({
  peak,
  steerMissing,
}: {
  peak: {
    day: string;
    total: number;
    interrupts: number;
    steers: number;
  } | null;
  steerMissing: boolean;
}) {
  if (!peak) return <span className="highlight-dl-rate">—</span>;
  const tip = steerMissing
    ? `${fmtShortIsoDay(peak.day)}: ${plural(peak.interrupts, "interrupted task")}.`
    : `${fmtShortIsoDay(peak.day)}: ${plural(peak.interrupts, "interrupt")}, ${plural(peak.steers, "steer")} (excludes silent walk-aways).`;
  return (
    <>
      <HoverTip align="right" underline={false} tip={tip}>
        <span tabIndex={0}>{fmtShortIsoDay(peak.day)}</span>
      </HoverTip>
      <span className="highlight-dl-rate">
        {fmtCount(peak.total)} {steerMissing ? "int." : "mid-turn"}
      </span>
    </>
  );
}

function SteeredValue({
  kpi,
  tasks,
  steerMissing,
}: {
  kpi: Row;
  tasks: number;
  steerMissing: SignalSupport[] | null;
}) {
  if (steerMissing) {
    const note = steerMissing[0]?.note || "Signal not emitted.";
    return (
      <HoverTip align="right" underline tip={note}>
        <span tabIndex={0}>Not applicable</span>
      </HoverTip>
    );
  }
  const steerObs = maybe(kpi["steer_observed_tasks"]) ?? tasks;
  const steerRate = steerObs > 0 ? maybe(kpi["steered_rate"]) : null;
  return (
    <SignalMetricValue
      rate={steerRate}
      count={num(kpi["steered_tasks"])}
      observed={steerObs}
      totalTasks={tasks}
      signalWord="mid-turn steer"
    />
  );
}

function MidTurnSignalsCard({
  kpi,
  daily,
  steerMissing,
}: {
  kpi: Row;
  daily: Row[];
  steerMissing: SignalSupport[] | null;
}) {
  const tasks = num(kpi["tasks"]);
  const intCount = num(kpi["interrupted_tasks"]);
  const intObs = maybe(kpi["interrupt_observed_tasks"]) ?? tasks;
  const intRate = intObs > 0 ? maybe(kpi["interrupted_rate"]) : null;
  const totalSignals =
    intCount + (steerMissing ? 0 : num(kpi["steered_tasks"]));
  const walkAwayCount = num(kpi["ended_on_failed_tool_tasks"]);
  const walkAwayRate = maybe(kpi["ended_on_failed_tool_rate"]);
  const peak = pickPeakSignalDay(daily, !steerMissing);
  const walkAwayText =
    walkAwayRate !== null
      ? `${fmtPct(walkAwayRate)} · ${fmtCount(walkAwayCount)}/${fmtCompactDen(tasks)}`
      : fmtCount(walkAwayCount);
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Mid-turn signals</span>
        <HoverTip
          align="right"
          tip="Explicit mid-turn user interrupts and steering events across harnesses that emit each signal."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-models"
              aria-hidden="true"
            />
            Mid-turn
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          underline={false}
          tip="Explicit user interrupts and mid-turn steering messages across tasks on harnesses that emit each signal (tracked = tasks on supporting harnesses). Lower is better."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span className="fric-swatch-pair" aria-hidden="true">
              <i style={{ background: FRICTION_COLORS.interrupted }} />
              <i style={{ background: FRICTION_COLORS.steered }} />
            </span>
            <span>Interrupts &amp; steers</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtCount(totalSignals)}{" "}
        <span className="highlight-hero-unit">
          {steerMissing ? "interrupts" : "signals"}
        </span>
      </div>
      <MetaRows
        rows={[
          {
            key: "interrupted",
            label: (
              <HoverTip
                align="left"
                underline={false}
                tip={`Tasks interrupted by the user out of ${fmtCount(intObs)} observed tasks on harnesses emitting interrupt signals.`}
              >
                <span className="fric-meta-label" tabIndex={0}>
                  <span
                    className="fric-swatch fric-swatch-sm"
                    style={{ background: FRICTION_COLORS.interrupted }}
                    aria-hidden="true"
                  />
                  Interrupted
                </span>
              </HoverTip>
            ),
            value: (
              <SignalMetricValue
                rate={intRate}
                count={intCount}
                observed={intObs}
                totalTasks={tasks}
                signalWord="interrupt"
              />
            ),
          },
          {
            key: "steered",
            label: (
              <HoverTip
                align="left"
                underline={false}
                tip="Tasks steered mid-turn out of observed tasks on harnesses emitting steer signals (excludes harnesses without mid-turn steering)."
              >
                <span className="fric-meta-label" tabIndex={0}>
                  <span
                    className="fric-swatch fric-swatch-sm"
                    style={{ background: FRICTION_COLORS.steered }}
                    aria-hidden="true"
                  />
                  Steered
                </span>
              </HoverTip>
            ),
            value: (
              <SteeredValue
                kpi={kpi}
                tasks={tasks}
                steerMissing={steerMissing}
              />
            ),
          },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">
            <HoverTip
              align="left"
              underline
              tip={`Silent walk-aways: ${plural(walkAwayCount, "task")} ended on a failed tool call out of ${plural(tasks, "root task")} (${fmtPct(walkAwayRate)}).`}
            >
              <span tabIndex={0}>Walk-aways</span>
            </HoverTip>
          </dt>
          <dd>
            <span className="highlight-dl-rate">{walkAwayText}</span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Peak day</dt>
          <dd>
            <PeakSignalValue peak={peak} steerMissing={steerMissing !== null} />
          </dd>
        </div>
      </dl>
    </article>
  );
}

function findTargetRow(rows: Row[], target: string): Row | undefined {
  return rows.find((row) => String(row["friction_target"] ?? "") === target);
}

function fmtTargetLine(row: Row | undefined, total: number): string {
  if (!row) return "—";
  const count = num(row["tasks"]);
  const share = maybe(row["share_rate"]);
  const den = total > 0 ? `/${fmtCount(total)}` : "";
  return share !== null
    ? `${fmtCount(count)}${den} (${fmtPct(share)})`
    : `${fmtCount(count)}${den}`;
}

function buildTargetTips(
  targetTotal: number,
  labelledDen: number,
  assistantRow: Row | undefined,
  noneRow: Row | undefined,
): { assistantTip: string; envTip: string } {
  const utcDeltaNote =
    targetTotal > 0 && labelledDen > 0 && targetTotal !== labelledDen
      ? ` (vs. ${fmtCount(labelledDen)} daily-rollup prompts due to UTC boundary timing)`
      : "";
  const assistantTip =
    targetTotal > 0
      ? `Explicit assistant target across ${fmtCount(targetTotal)} target-attributed follow-ups${utcDeltaNote}. Assistant corrections sums explicit Assistant (${fmtCount(num(assistantRow?.["corrected_n"]))} corrected) + No explicit target (${fmtCount(num(noneRow?.["corrected_n"]))} corrected).`
      : "No target-attributed follow-up tasks in the selected range.";
  const envTip = `Prompts explicitly attributing friction to environment or tooling across ${fmtCount(targetTotal)} target-attributed follow-ups${utcDeltaNote}.`;
  return { assistantTip, envTip };
}

function FrustrationAttributionCard({
  kpi,
  frictionTargets,
}: {
  kpi: Row;
  frictionTargets: Row[];
}) {
  const labelledDen = num(kpi["corrected_next_den"]);
  const frustratedCount = num(kpi["frustrated_next_tasks"]);
  const frustratedRate = labelledDen > 0 ? maybe(kpi["frustrated_rate"]) : null;
  const allCorrCount = num(kpi["corrected_next_tasks"]);
  const allCorrRate = labelledDen > 0 ? maybe(kpi["correction_rate"]) : null;
  const targetTotal = frictionTargets.reduce(
    (sum, row) => sum + num(row["tasks"]),
    0,
  );
  const assistantRow = findTargetRow(frictionTargets, "assistant");
  const envRow = findTargetRow(frictionTargets, "environment_or_tooling");
  const noneRow = findTargetRow(frictionTargets, "none");
  const { assistantTip, envTip } = buildTargetTips(
    targetTotal,
    labelledDen,
    assistantRow,
    noneRow,
  );
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Sentiment &amp; attribution</span>
        <HoverTip
          align="right"
          tip="User frustration sentiment and explicit friction attribution across labelled follow-up prompts."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className={`highlight-dot ${frustratedRate !== null && frustratedRate > 0 ? "highlight-dot-friction" : "highlight-dot-neutral"}`}
              aria-hidden="true"
            />
            Sentiment
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <HoverTip
          align="right"
          underline={false}
          tip="Share of labelled follow-up prompts expressing user frustration in the selected UTC range. Lower is better."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="fric-swatch"
              style={{ background: FRICTION_COLORS.frustrated }}
              aria-hidden="true"
            />
            <span>Frustrated follow-ups</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">{fmtPct(frustratedRate)}</div>
      <MetaRows
        rows={[
          {
            key: "affected",
            label: "Selected",
            value:
              labelledDen > 0
                ? `${fmtCount(frustratedCount)} / ${fmtCount(labelledDen)} prompts`
                : "No labelled prompts",
          },
          {
            key: "all-cause",
            label: "All corrections",
            value:
              allCorrRate !== null
                ? `${fmtPct(allCorrRate)} (${fmtCount(allCorrCount)}/${fmtCount(labelledDen)})`
                : "—",
          },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">
            <HoverTip align="right" underline={false} tip={assistantTip}>
              <span tabIndex={0}>Explicit assistant</span>
            </HoverTip>
          </dt>
          <dd>
            <span className="highlight-dl-rate">
              {fmtTargetLine(assistantRow, targetTotal)}
            </span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">
            <HoverTip align="right" underline={false} tip={envTip}>
              <span tabIndex={0}>Env / tooling</span>
            </HoverTip>
          </dt>
          <dd>
            <span className="highlight-dl-rate">
              {fmtTargetLine(envRow, targetTotal)}
            </span>
          </dd>
        </div>
      </dl>
    </article>
  );
}

export function FrictionHighlights({
  trend,
  kpi,
  kpiRows,
  daily,
  frictionTargets,
  scopedHarness,
  comparatorText,
  minRateN,
  steerMissing,
}: {
  trend: Row | undefined;
  kpi: Row;
  kpiRows: Row[];
  daily: Row[];
  frictionTargets: Row[];
  scopedHarness: string;
  comparatorText: string;
  minRateN: number;
  steerMissing: SignalSupport[] | null;
}) {
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 fric-highlights"
      dataZone="head"
      dataQ="Q19 Q20 Q21"
      ariaLabel="Friction highlights"
    >
      <AssistantCorrectionCard
        trend={trend}
        kpi={kpi}
        kpiRows={kpiRows}
        scopedHarness={scopedHarness}
        comparatorText={comparatorText}
        minRateN={minRateN}
      />
      <ProactiveGapCard trend={trend} kpi={kpi} />
      <MidTurnSignalsCard kpi={kpi} daily={daily} steerMissing={steerMissing} />
      <FrustrationAttributionCard kpi={kpi} frictionTargets={frictionTargets} />
    </HighlightsStrip>
  );
}
