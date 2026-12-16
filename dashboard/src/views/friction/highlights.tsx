import type { ReactNode } from "react";
import {
  TREND_STATE_LABELS,
  type Harness,
  type Row,
  type SignalSupport,
  type TrendState,
} from "../../contracts";
import {
  HighlightsStrip,
  HoverTip,
  ThemeIconBadge,
  ViewLink,
} from "../../components";
import {
  fmtCount,
  fmtPct,
  maybe,
  num,
  plural,
  type WindowBaselineLabels,
} from "../../format";
import {
  HeroDelta,
  splitDailyRateDelta,
  splitDailyVolumeDelta,
} from "../../visualizations/hero-delta";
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

function NotApplicableTag({ note }: { note: string }) {
  return (
    <HoverTip align="right" tip={note}>
      <span className="highlight-tag" tabIndex={0}>
        <span
          className="highlight-dot highlight-dot-neutral"
          aria-hidden="true"
        />
        Not applicable
      </span>
    </HoverTip>
  );
}

function NotApplicableText({ note }: { note: string }) {
  return (
    <HoverTip align="right" underline tip={note}>
      <span tabIndex={0}>Not applicable</span>
    </HoverTip>
  );
}

function firstNote(missing: SignalSupport[] | null, fallback: string): string {
  return missing?.[0]?.note || fallback;
}

function fmtTrendPair(recent: number | null, prior: number | null): string {
  if (recent === null && prior === null) return "—";
  if (prior === null) return `${fmtPct(recent)} (no prior)`;
  if (recent === null) return `— vs ${fmtPct(prior)}`;
  return `${fmtPct(recent)} vs ${fmtPct(prior)}`;
}

function HighlightHeroValue({
  isNa,
  value,
  delta,
}: {
  isNa: boolean;
  value: ReactNode;
  delta?: ReactNode;
}) {
  return (
    <div className={isNa ? "highlight-hero muted-rate" : "highlight-hero"}>
      {isNa ? (
        <span className="highlight-hero-unit">Not applicable</span>
      ) : (
        <>
          {value}
          {delta}
        </>
      )}
    </div>
  );
}

function naOr(isNa: boolean, note: string, content: ReactNode): ReactNode {
  return isNa ? <NotApplicableText note={note} /> : content;
}

function AssistantCardBadge({
  isNa,
  naNote,
  state,
  tip,
}: {
  isNa: boolean;
  naNote: string;
  state: TrendState;
  tip: ReactNode;
}) {
  if (isNa) return <NotApplicableTag note={naNote} />;
  return <StateBadge state={state} tip={tip} />;
}

function AssistantCorrectionCard({
  trend,
  kpi,
  kpiRows,
  scopedHarness,
  comparatorText,
  baseline,
  minRateN,
  followUpMissing,
}: {
  trend: Row | undefined;
  kpi: Row;
  kpiRows: Row[];
  scopedHarness: string;
  comparatorText: string;
  baseline: WindowBaselineLabels;
  minRateN: number;
  followUpMissing: SignalSupport[] | null;
}) {
  const state = resolveFrictionTrendState(trend);
  const corrDen = assistantCorrectionDen(kpi);
  const corrNum = assistantCorrectionNum(kpi);
  const isNa = followUpMissing !== null;
  const naNote = firstNote(
    followUpMissing,
    "Selected harness has no follow-up prompts.",
  );
  const selectedRate =
    corrDen > 0 ? maybe(kpi["assistant_correction_rate"]) : null;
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
  const selectedSummary =
    corrDen > 0
      ? `${fmtCount(corrNum)} / ${fmtCount(corrDen)} prompts`
      : "No labelled prompts";
  const priorTip = isNa
    ? naNote
    : `Non-overlapping trend comparison (${comparatorText}): ${fmtPct(trendRecent)} recent vs. ${fmtPriorWithDelta(trendRecent, prior)} prior. The badge above reflects this ${baseline.compareShort} window.`;
  return (
    <article className="highlight-card" data-state={isNa ? undefined : state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Correction trend</span>
        <AssistantCardBadge
          isNa={isNa}
          naNote={naNote}
          state={state}
          tip={gateTip}
        />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Share of labelled follow-up prompts with a non-environment correction (includes explicit Assistant target plus untargeted corrections; excludes environment/tooling friction). Best/Worst rank harnesses with >= 20 prompts. Lower is better."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <ThemeIconBadge theme="friction" label="Friction" />
            <span>Assistant corrections</span>
          </span>
        </HoverTip>
      </div>
      <HighlightHeroValue
        isNa={isNa}
        value={fmtPct(selectedRate)}
        delta={
          <HeroDelta
            current={trendRecent ?? selectedRate}
            prior={prior}
            direction="lower"
            windowLabel={baseline.compareShort}
          />
        }
      />
      <MetaRows
        rows={[
          {
            key: "prior",
            label: (
              <HoverTip align="left" underline tip={priorTip}>
                <span tabIndex={0}>{baseline.compareShort}</span>
              </HoverTip>
            ),
            value: naOr(isNa, naNote, fmtTrendPair(trendRecent, prior)),
          },
          {
            key: "selected",
            label: "Selected",
            value: naOr(isNa, naNote, selectedSummary),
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
  baseline: WindowBaselineLabels,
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
  const priorLabel = baseline.priorBaseline;
  if (delta <= -2) {
    return {
      label: `Drop −${absPp} pp`,
      dotClass: "highlight-dot-ok",
      tip: `${baseline.recentShort} proactive-gap rate fell ${absPp} pp vs. the ${priorLabel} (${fmtPct(priorGap)} → ${fmtPct(recentGap)}). Lower is better.`,
    };
  }
  if (delta >= 2) {
    return {
      label: `Up +${absPp} pp`,
      dotClass: "highlight-dot-bad",
      tip: `${baseline.recentShort} proactive-gap rate rose ${absPp} pp vs. the ${priorLabel} (${fmtPct(priorGap)} → ${fmtPct(recentGap)}). Lower is better.`,
    };
  }
  return {
    label: "Stable",
    dotClass: "highlight-dot-neutral",
    tip: `${baseline.recentShort} proactive-gap rate is within 2 pp of the ${priorLabel} (${fmtPct(priorGap)} → ${fmtPct(recentGap)}). Lower is better.`,
  };
}

function ProactiveGapFooter({
  isNa,
  tasks,
  labelledDen,
  coveragePct,
}: {
  isNa: boolean;
  tasks: number;
  labelledDen: number;
  coveragePct: number | null;
}) {
  const labelledText =
    tasks > 0
      ? `${fmtCount(labelledDen)} / ${fmtCount(tasks)} tasks`
      : plural(labelledDen, "prompt");
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">Labelled</dt>
        <dd>
          <span className="highlight-dl-rate">
            {isNa ? "Not applicable" : labelledText}
          </span>
        </dd>
      </div>
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">Coverage</dt>
        <dd>
          {isNa ? (
            <span className="highlight-dl-rate">Not applicable</span>
          ) : (
            <CoverageValue
              coveragePct={coveragePct}
              labelledDen={labelledDen}
              tasks={tasks}
            />
          )}
        </dd>
      </div>
    </dl>
  );
}

function ProactiveGapCard({
  trend,
  kpi,
  baseline,
  followUpMissing,
}: {
  trend: Row | undefined;
  kpi: Row;
  baseline: WindowBaselineLabels;
  followUpMissing: SignalSupport[] | null;
}) {
  const isNa = followUpMissing !== null;
  const naNote = firstNote(
    followUpMissing,
    "Selected harness has no follow-up prompts.",
  );
  const tasks = num(kpi["tasks"]);
  const labelledDen = num(kpi["corrected_next_den"]);
  const gapDen = maybe(kpi["proactive_gap_next_den"]) ?? labelledDen;
  const gapCount = num(kpi["proactive_gap_next_tasks"]);
  const gapRate = gapDen > 0 ? maybe(kpi["proactive_gap_rate"]) : null;
  const recentGap = maybe(trend?.["recent_proactive_gap_rate"]);
  const priorGap = maybe(trend?.["prior_proactive_gap_rate"]);
  const coveragePct = tasks > 0 ? (labelledDen / tasks) * 100 : null;
  const tag = proactiveGapTag(recentGap, priorGap, baseline);
  const priorTip = isNa
    ? naNote
    : `${baseline.recentShort} proactive-gap rate (${fmtPct(recentGap)}) vs. ${baseline.priorShort.toLowerCase()} baseline (${fmtPriorWithDelta(recentGap, priorGap)}). The badge above reflects this non-overlapping ${baseline.compareShort} window.`;
  const selectedText =
    gapDen > 0
      ? `${fmtCount(gapCount)} / ${fmtCount(gapDen)} prompts`
      : "No labelled prompts";
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Follow-through</span>
        {isNa ? (
          <NotApplicableTag note={naNote} />
        ) : (
          <HoverTip align="right" tip={tag.tip}>
            <span className="highlight-tag" tabIndex={0}>
              <span
                className={`highlight-dot ${tag.dotClass}`}
                aria-hidden="true"
              />
              {tag.label}
            </span>
          </HoverTip>
        )}
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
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
      <HighlightHeroValue
        isNa={isNa}
        value={fmtPct(gapRate)}
        delta={
          <HeroDelta
            current={recentGap ?? gapRate}
            prior={priorGap}
            direction="lower"
            windowLabel={baseline.compareShort}
          />
        }
      />
      <MetaRows
        rows={[
          {
            key: "prior",
            label: (
              <HoverTip align="left" underline tip={priorTip}>
                <span tabIndex={0}>{baseline.compareShort}</span>
              </HoverTip>
            ),
            value: naOr(isNa, naNote, fmtTrendPair(recentGap, priorGap)),
          },
          {
            key: "selected",
            label: "Selected",
            value: naOr(isNa, naNote, selectedText),
          },
        ]}
      />
      <ProactiveGapFooter
        isNa={isNa}
        tasks={tasks}
        labelledDen={labelledDen}
        coveragePct={coveragePct}
      />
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

function InterruptedValue({
  kpi,
  tasks,
  interruptMissing,
}: {
  kpi: Row;
  tasks: number;
  interruptMissing: SignalSupport[] | null;
}) {
  if (interruptMissing) {
    return (
      <NotApplicableText
        note={firstNote(interruptMissing, "Signal not emitted.")}
      />
    );
  }
  const intObs = maybe(kpi["interrupt_observed_tasks"]) ?? tasks;
  const intRate = intObs > 0 ? maybe(kpi["interrupted_rate"]) : null;
  return (
    <SignalMetricValue
      rate={intRate}
      count={num(kpi["interrupted_tasks"])}
      observed={intObs}
      totalTasks={tasks}
      signalWord="interrupt"
    />
  );
}

function MidTurnBadge({
  bothNa,
  intNote,
}: {
  bothNa: boolean;
  intNote: string;
}) {
  if (bothNa) return <NotApplicableTag note={intNote} />;
  return (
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
  );
}

function MidTurnSignalsCard({
  kpi,
  daily,
  interruptMissing,
  steerMissing,
}: {
  kpi: Row;
  daily: Row[];
  interruptMissing: SignalSupport[] | null;
  steerMissing: SignalSupport[] | null;
}) {
  const tasks = num(kpi["tasks"]);
  const intCount = interruptMissing ? 0 : num(kpi["interrupted_tasks"]);
  const intObs = maybe(kpi["interrupt_observed_tasks"]) ?? tasks;
  const bothNa = interruptMissing !== null && steerMissing !== null;
  const intNote = firstNote(
    interruptMissing,
    "Selected harness does not emit mid-turn signals.",
  );
  const totalSignals =
    intCount + (steerMissing ? 0 : num(kpi["steered_tasks"]));
  const walkAwayCount = num(kpi["ended_on_failed_tool_tasks"]);
  const walkAwayRate = maybe(kpi["ended_on_failed_tool_rate"]);
  const peak = bothNa ? null : pickPeakSignalDay(daily, !steerMissing);
  const walkAwayText =
    walkAwayRate !== null
      ? `${fmtPct(walkAwayRate)} · ${fmtCount(walkAwayCount)}/${fmtCompactDen(tasks)}`
      : fmtCount(walkAwayCount);
  const intTip = interruptMissing
    ? intNote
    : `Tasks interrupted by the user out of ${fmtCount(intObs)} observed tasks on harnesses emitting interrupt signals.`;
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Mid-turn signals</span>
        <MidTurnBadge bothNa={bothNa} intNote={intNote} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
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
      <HighlightHeroValue
        isNa={bothNa}
        value={
          <>
            {fmtCount(totalSignals)}{" "}
            <span className="highlight-hero-unit">
              {steerMissing ? "interrupts" : "signals"}
            </span>
          </>
        }
        delta={
          <HeroDelta
            {...(() => {
              const d = splitDailyVolumeDelta(
                daily,
                steerMissing
                  ? ["interrupted_tasks"]
                  : ["interrupted_tasks", "steered_tasks"],
              );
              return { current: d.recent, prior: d.prior };
            })()}
            direction="lower"
            unit="pct"
            windowLabel="Recent half vs. earlier half"
          />
        }
      />
      <MetaRows
        rows={[
          {
            key: "interrupted",
            label: (
              <HoverTip align="left" underline={false} tip={intTip}>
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
              <InterruptedValue
                kpi={kpi}
                tasks={tasks}
                interruptMissing={interruptMissing}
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
            {bothNa ? (
              <span className="highlight-dl-rate">Not applicable</span>
            ) : (
              <PeakSignalValue
                peak={peak}
                steerMissing={steerMissing !== null}
              />
            )}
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

function SentimentBadge({
  isNa,
  naNote,
  frustratedRate,
}: {
  isNa: boolean;
  naNote: string;
  frustratedRate: number | null;
}) {
  if (isNa) return <NotApplicableTag note={naNote} />;
  const dotClass =
    frustratedRate !== null && frustratedRate > 0
      ? "highlight-dot-friction"
      : "highlight-dot-neutral";
  return (
    <HoverTip
      align="right"
      tip="User frustration sentiment and explicit friction attribution across labelled follow-up prompts."
    >
      <span className="highlight-tag" tabIndex={0}>
        <span className={`highlight-dot ${dotClass}`} aria-hidden="true" />
        Sentiment
      </span>
    </HoverTip>
  );
}

function FrustrationAttributionFooter({
  isNa,
  naNote,
  assistantTip,
  envTip,
  assistantRow,
  envRow,
  targetTotal,
}: {
  isNa: boolean;
  naNote: string;
  assistantTip: string;
  envTip: string;
  assistantRow: Row | undefined;
  envRow: Row | undefined;
  targetTotal: number;
}) {
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">
          <HoverTip align="right" tip={isNa ? naNote : assistantTip}>
            <span tabIndex={0}>Assistant</span>
          </HoverTip>
        </dt>
        <dd>
          <span className="highlight-dl-rate">
            {isNa ? "Not applicable" : fmtTargetLine(assistantRow, targetTotal)}
          </span>
        </dd>
      </div>
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">
          <HoverTip align="right" tip={isNa ? naNote : envTip}>
            <span tabIndex={0}>Env / tooling</span>
          </HoverTip>
        </dt>
        <dd>
          <span className="highlight-dl-rate">
            {isNa ? "Not applicable" : fmtTargetLine(envRow, targetTotal)}
          </span>
        </dd>
      </div>
    </dl>
  );
}

function FrustrationAttributionCard({
  kpi,
  daily,
  frictionTargets,
  followUpMissing,
}: {
  kpi: Row;
  daily: Row[];
  frictionTargets: Row[];
  followUpMissing: SignalSupport[] | null;
}) {
  const isNa = followUpMissing !== null;
  const naNote = firstNote(
    followUpMissing,
    "Selected harness has no follow-up prompts.",
  );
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
  const selectedText =
    labelledDen > 0
      ? `${fmtCount(frustratedCount)} / ${fmtCount(labelledDen)} prompts`
      : "No labelled prompts";
  const allCorrText =
    allCorrRate !== null
      ? `${fmtPct(allCorrRate)} (${fmtCount(allCorrCount)}/${fmtCount(labelledDen)})`
      : "—";
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Sentiment &amp; attribution</span>
        <SentimentBadge
          isNa={isNa}
          naNote={naNote}
          frustratedRate={frustratedRate}
        />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="right"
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
      <HighlightHeroValue
        isNa={isNa}
        value={fmtPct(frustratedRate)}
        delta={
          <HeroDelta
            {...(() => {
              const d = splitDailyRateDelta(
                daily,
                "frustrated_next_tasks",
                "corrected_next_den",
              );
              return { current: d.recent, prior: d.prior };
            })()}
            direction="lower"
            align="right"
            windowLabel="Recent half vs. earlier half"
          />
        }
      />
      <MetaRows
        rows={[
          {
            key: "affected",
            label: "Selected",
            value: naOr(isNa, naNote, selectedText),
          },
          {
            key: "all-cause",
            label: "All corrections",
            value: naOr(isNa, naNote, allCorrText),
          },
        ]}
      />
      <FrustrationAttributionFooter
        isNa={isNa}
        naNote={naNote}
        assistantTip={assistantTip}
        envTip={envTip}
        assistantRow={assistantRow}
        envRow={envRow}
        targetTotal={targetTotal}
      />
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
  baseline,
  minRateN,
  interruptMissing,
  steerMissing,
  followUpMissing,
}: {
  trend: Row | undefined;
  kpi: Row;
  kpiRows: Row[];
  daily: Row[];
  frictionTargets: Row[];
  scopedHarness: string;
  comparatorText: string;
  baseline: WindowBaselineLabels;
  minRateN: number;
  interruptMissing: SignalSupport[] | null;
  steerMissing: SignalSupport[] | null;
  followUpMissing: SignalSupport[] | null;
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
        baseline={baseline}
        minRateN={minRateN}
        followUpMissing={followUpMissing}
      />
      <ProactiveGapCard
        trend={trend}
        kpi={kpi}
        baseline={baseline}
        followUpMissing={followUpMissing}
      />
      <MidTurnSignalsCard
        kpi={kpi}
        daily={daily}
        interruptMissing={interruptMissing}
        steerMissing={steerMissing}
      />
      <FrustrationAttributionCard
        kpi={kpi}
        daily={daily}
        frictionTargets={frictionTargets}
        followUpMissing={followUpMissing}
      />
    </HighlightsStrip>
  );
}
