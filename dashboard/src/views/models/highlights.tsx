import type { ReactNode } from "react";
import {
  TREND_STATE_LABELS,
  type Filters,
  type Harness,
  type Row,
  type TrendState,
} from "../../contracts";
import {
  displayHarnessLabel,
  HighlightsStrip,
  HoverTip,
  useView,
  ViewLink,
} from "../../components";
import {
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  maybe,
  num,
  plural,
  windowBaselineLabels,
} from "../../format";
import { HeroDelta } from "../../visualizations/hero-delta";
import {
  aggregateWorkloadMix,
  COMPACT_STATE_LABELS,
  fmtFinePct,
  fmtPriorWithDelta,
  isReasoningNotEmitted,
  MODEL_COLORS,
  pickHarnessPockets,
  resolveModelsTrendState,
  TREND_STATE_DESCRIPTIONS,
  type HarnessPocketPair,
} from "./metrics";

function StateBadge({ state, tip }: { state: TrendState; tip: ReactNode }) {
  const full = TREND_STATE_LABELS[state];
  return (
    <HoverTip align="right" tip={tip}>
      <span
        className={`trend-chip trend-chip-compact trend-${state}`}
        data-state={state}
        tabIndex={0}
        aria-label={full}
      >
        <span className="trend-dot" aria-hidden="true" />
        {COMPACT_STATE_LABELS[state]}
      </span>
    </HoverTip>
  );
}

function MetaRows({
  rows,
}: {
  rows: { key: string; label: ReactNode; value: ReactNode }[];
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

function HarnessPocketFooter({
  pockets,
  activeHarness,
  minDen,
  floorScope,
  unit,
}: {
  pockets: HarnessPocketPair;
  activeHarness: Harness | "";
  minDen: number;
  floorScope: string;
  unit: string;
}) {
  if (activeHarness) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Scope</dt>
          <dd>
            <span className="highlight-dl-rate">
              {displayHarnessLabel(activeHarness)}
            </span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Floor</dt>
          <dd>
            <span className="highlight-dl-rate">
              ≥ {fmtCount(minDen)} {unit}
            </span>
          </dd>
        </div>
      </dl>
    );
  }
  if (!pockets.best) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-best">Best</dt>
          <dd>
            <HoverTip
              align="right"
              underline={false}
              tip={`Requires at least ${fmtCount(minDen)} ${unit} per qualifying harness (${floorScope}).`}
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
  const best = pockets.best;
  const worst = pockets.worst;
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-best">Best</dt>
        <dd>
          <HoverTip
            align="right"
            underline={false}
            tip={`${best.label}: ${fmtPct(best.rate)} (${fmtCount(best.numerator)} / ${fmtCount(best.denominator)} ${unit}). Ranked among ${floorScope}. Click to filter.`}
          >
            <ViewLink
              view="models"
              filterPatch={{ harness: best.harness }}
              ariaLabel={`Filter Models to ${best.label} (${fmtPct(best.rate)})`}
            >
              {best.label}
            </ViewLink>
          </HoverTip>
          <span className="highlight-dl-rate">{fmtPct(best.rate)}</span>
        </dd>
      </div>
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-worst">Worst</dt>
        <dd>
          {worst ? (
            <>
              <HoverTip
                align="right"
                underline={false}
                tip={`${worst.label}: ${fmtPct(worst.rate)} (${fmtCount(worst.numerator)} / ${fmtCount(worst.denominator)} ${unit}). Ranked among ${floorScope}. Click to filter.`}
              >
                <ViewLink
                  view="models"
                  filterPatch={{ harness: worst.harness }}
                  ariaLabel={`Filter Models to ${worst.label} (${fmtPct(worst.rate)})`}
                >
                  {worst.label}
                </ViewLink>
              </HoverTip>
              <span className="highlight-dl-rate">{fmtPct(worst.rate)}</span>
            </>
          ) : (
            <HoverTip
              align="right"
              underline={false}
              tip={
                pockets.qualifying > 1
                  ? `All ${fmtCount(pockets.qualifying)} qualifying harnesses tied at ${fmtPct(best.rate)} (${floorScope}).`
                  : `Only 1 harness reached the ${fmtCount(minDen)}-${unit} minimum sample (${floorScope}).`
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

function RootErrorCard({
  kpiRows,
  kpi,
  trend,
  activeHarness,
  comparatorText,
  priorLabel,
  minRateN,
}: {
  kpiRows: Row[];
  kpi: Row;
  trend: Row | undefined;
  activeHarness: Harness | "";
  comparatorText: string;
  priorLabel: string;
  minRateN: number;
}) {
  const state = resolveModelsTrendState(trend?.["trend_state"]);
  const tasks = num(kpi["tasks"]);
  const errored = num(kpi["errored_tasks"]);
  const selectedRate =
    tasks > 0 ? maybe(kpi["errored_rate"]) : maybe(trend?.["recent_rate"]);
  const prior = maybe(trend?.["prior_rate"]);
  const recentGate = maybe(trend?.["recent_rate"]);
  const recentTasks = num(trend?.["recent_tasks"]);
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "errored_rate",
    numKey: "errored_tasks",
    denKey: "tasks",
    minDen: minRateN,
    higherIsBetter: false,
  });
  const gateTip = (
    <>
      <strong>{TREND_STATE_LABELS[state]}</strong>:{" "}
      {TREND_STATE_DESCRIPTIONS[state]} across {comparatorText} (
      {fmtFinePct(recentGate)} over {plural(recentTasks, "task")} vs.{" "}
      {fmtFinePct(prior)} prior). Lower is better ↓.
    </>
  );
  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Root error · lower ↓</span>
        <StateBadge state={state} tip={gateTip} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Share of root tasks in the selected UTC range ending in an unhandled model or provider error. Lower is better ↓."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="models-swatch"
              style={{ background: MODEL_COLORS.rootError }}
              aria-hidden="true"
            />
            <span>Root task error</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtFinePct(selectedRate)}
        <HeroDelta
          current={recentGate ?? selectedRate}
          prior={prior}
          direction="lower"
          windowLabel={comparatorText}
        />
      </div>
      <MetaRows
        rows={[
          {
            key: "prior",
            label: priorLabel,
            value: fmtPriorWithDelta(selectedRate, prior),
          },
          {
            key: "base",
            label: "Selected",
            value:
              tasks > 0
                ? `${fmtCount(errored)} / ${fmtCount(tasks)} tasks`
                : "No tasks",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        activeHarness={activeHarness}
        minDen={minRateN}
        floorScope={`harnesses with ≥ ${fmtCount(minRateN)} tasks`}
        unit="tasks"
      />
    </article>
  );
}

function delegatedTokenSummary(opts: {
  activeHarness: Harness | "";
  delegatedTasks: number;
  subTokens: number | null;
  subTokShare: number | null;
}): { tip: string; display: string } {
  const { activeHarness, delegatedTasks, subTokens, subTokShare } = opts;
  const notSplit =
    activeHarness !== "" && (subTokens ?? 0) === 0 && delegatedTasks > 0;
  if (notSplit) {
    return {
      tip: `${displayHarnessLabel(activeHarness as Harness)} records delegation events without splitting subagent tokens separately from root token totals.`,
      display: "Not split",
    };
  }
  return {
    tip: `Subagent token volume: ${fmtTokens(subTokens)} (${fmtPct(subTokShare)} of total root + subagent tokens).`,
    display:
      subTokShare !== null ? `${fmtPct(subTokShare)} of total tokens` : "—",
  };
}

function DelegatedErrorCard({
  kpi,
  trend,
  activeHarness,
  comparatorText,
  priorLabel,
}: {
  kpi: Row;
  trend: Row | undefined;
  activeHarness: Harness | "";
  comparatorText: string;
  priorLabel: string;
}) {
  const state = resolveModelsTrendState(
    trend?.["delegated_error_rate_trend_state"],
  );
  const delegatedTasks = num(kpi["delegated_tasks"]);
  const delegatedErrored = num(kpi["delegated_errored_tasks"]);
  const selectedRate =
    delegatedTasks > 0
      ? maybe(kpi["delegated_error_rate"])
      : maybe(trend?.["recent_delegated_error_rate"]);
  const prior = maybe(trend?.["prior_delegated_error_rate"]);
  const delShare = maybe(kpi["delegated_task_share_rate"]);
  const delegations = num(kpi["delegations"]);
  const { tip: tokenTip, display: tokenDisplay } = delegatedTokenSummary({
    activeHarness,
    delegatedTasks,
    subTokens: maybe(kpi["subagent_tokens"]),
    subTokShare: maybe(kpi["subagent_token_share"]),
  });
  const gateTip = (
    <>
      <strong>{TREND_STATE_LABELS[state]}</strong>:{" "}
      {TREND_STATE_DESCRIPTIONS[state]} across {comparatorText} (
      {fmtFinePct(maybe(trend?.["recent_delegated_error_rate"]))} vs.{" "}
      {fmtFinePct(prior)} prior). Lower is better ↓.
    </>
  );
  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Delegated · lower ↓</span>
        <StateBadge state={state} tip={gateTip} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Share of delegated root tasks whose subagent execution errored in the selected UTC range. Lower is better ↓."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="models-swatch"
              style={{ background: MODEL_COLORS.delegatedError }}
              aria-hidden="true"
            />
            <span>Delegated error</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtFinePct(selectedRate)}
        <HeroDelta
          current={
            maybe(trend?.["recent_delegated_error_rate"]) ?? selectedRate
          }
          prior={prior}
          direction="lower"
          windowLabel={comparatorText}
        />
      </div>
      <MetaRows
        rows={[
          {
            key: "prior",
            label: priorLabel,
            value: fmtPriorWithDelta(selectedRate, prior),
          },
          {
            key: "base",
            label: "Selected",
            value:
              delegatedTasks > 0
                ? `${fmtCount(delegatedErrored)} / ${fmtCount(delegatedTasks)} delegated`
                : "No delegated tasks",
          },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Tasks</dt>
          <dd>
            <HoverTip
              align="right"
              underline={false}
              tip={`${plural(delegatedTasks, "root task")} delegated subagents (${plural(delegations, "rollup delegation call")}).`}
            >
              <span className="highlight-dl-rate" tabIndex={0}>
                {delShare !== null ? `${fmtPct(delShare)} of root tasks` : "—"}
              </span>
            </HoverTip>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Tokens</dt>
          <dd>
            <HoverTip align="right" underline={false} tip={tokenTip}>
              <span className="highlight-dl-rate" tabIndex={0}>
                {tokenDisplay}
              </span>
            </HoverTip>
          </dd>
        </div>
      </dl>
    </article>
  );
}

function StructuralCleanCard({
  kpiRows,
  kpi,
  filters,
  priorLabel,
  minRateN,
}: {
  kpiRows: Row[];
  kpi: Row;
  filters: Filters;
  priorLabel: string;
  minRateN: number;
}) {
  const isCodexExecOnly = filters.harness === "codex_exec";
  const tasks = num(kpi["structural_tasks"]);
  const cleanTasks = num(kpi["structural_clean_tasks"]);
  const cleanRate = isCodexExecOnly
    ? null
    : maybe(kpi["structural_clean_rate"]);
  const headlessRow = kpiRows.find(
    (r) => String(r["harness"]) === "codex_exec",
  );
  const headlessTasks = headlessRow ? num(headlessRow["structural_tasks"]) : 0;
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "structural_clean_rate",
    numKey: "structural_clean_tasks",
    denKey: "structural_tasks",
    minDen: minRateN,
    higherIsBetter: true,
    excludeHarnesses: ["codex_exec"],
  });
  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">All-task hygiene</span>
        <HoverTip
          align="right"
          underline={false}
          tip={`Share of all root tasks passing outcome-free interactive provenance & timing hygiene checks. Higher is better ↑; no ${priorLabel.toLowerCase()} trend gate is tracked. Headless Codex exec runs are included in the all-task denominator as unscored.`}
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-ok"
              aria-hidden="true"
            />
            Higher ↑
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="All-task structural clean rate (ignores tool errors and verification outcomes). Headless Codex exec tasks are not scored for interactive hygiene, which lowers the aggregate when batch runs are active."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="models-swatch"
              style={{ background: MODEL_COLORS.structuralClean }}
              aria-hidden="true"
            />
            <span>Structural clean</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {isCodexExecOnly ? "—" : fmtPct(cleanRate)}
        {!isCodexExecOnly && (
          <HeroDelta
            current={null}
            prior={null}
            direction="higher"
            windowLabel={priorLabel}
          />
        )}
      </div>
      <MetaRows
        rows={[
          {
            key: "selected",
            label: "Selected",
            value: isCodexExecOnly
              ? "Unscored (headless)"
              : tasks > 0
                ? `${fmtCount(cleanTasks)} / ${fmtCount(tasks)} tasks`
                : "No tasks",
          },
          {
            key: "headless",
            label: (
              <HoverTip
                align="left"
                underline
                tip="Non-interactive Codex exec runs included in the all-task denominator without interactive hygiene scoring."
              >
                <span tabIndex={0}>Headless</span>
              </HoverTip>
            ),
            value:
              headlessTasks > 0
                ? `${fmtCount(headlessTasks)} unscored`
                : "0 unscored",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        activeHarness={filters.harness}
        minDen={minRateN}
        floorScope={`interactive harnesses with ≥ ${fmtCount(minRateN)} tasks`}
        unit="tasks"
      />
    </article>
  );
}

function WorkloadCard({
  kpi,
  byModelEffort,
  activeHarness,
  reasoningNotEmitted,
}: {
  kpi: Row;
  byModelEffort: Row[];
  activeHarness: Harness | "";
  reasoningNotEmitted: boolean;
}) {
  const totalTokens = maybe(kpi["total_tokens"]);
  const modelSteps = num(kpi["model_steps"]);
  const avgDur = maybe(kpi["avg_duration_seconds"]);
  const reasoning = maybe(kpi["reasoning_tokens"]);
  const topModelSlice = aggregateWorkloadMix(byModelEffort, "model").slices[0];
  const reasoningTip = reasoningNotEmitted
    ? `${displayHarnessLabel(activeHarness as Harness)} does not emit separate reasoning or thinking token counts.`
    : "Explicit reasoning tokens reported by reasoning-capable models (harnesses that do not emit separate reasoning counts contribute zero).";
  const reasoningDisplay = reasoningNotEmitted
    ? "Not emitted"
    : reasoning !== null
      ? `${fmtTokens(reasoning)} tokens`
      : "—";

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Total workload</span>
        <HoverTip
          align="right"
          underline={false}
          tip="Includes both root and subagent input + output tokens in the selected UTC range."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-models"
              aria-hidden="true"
            />
            Root + subagent
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <HoverTip
          align="right"
          tip="Total input + output tokens (root + subagent), model request/response turns, and average root-task duration in the selected UTC range (neutral workload volume)."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="models-swatch"
              style={{ background: MODEL_COLORS.volume }}
              aria-hidden="true"
            />
            <span>Model volume</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {totalTokens !== null ? (
          <>
            {fmtTokens(totalTokens)}{" "}
            <span className="highlight-hero-unit">tokens</span>
            <HeroDelta
              current={null}
              prior={null}
              direction="neutral"
              align="right"
              windowLabel="Workload volume"
            />
          </>
        ) : (
          "—"
        )}
      </div>
      <MetaRows
        rows={[
          {
            key: "steps",
            label: (
              <HoverTip
                align="right"
                underline={false}
                tip="Total model request/response turns across root tasks in scope (includes tool-use turns; differs from call-level telemetry when retries or subagent calls are logged separately)."
              >
                <span tabIndex={0}>Model steps</span>
              </HoverTip>
            ),
            value: plural(modelSteps, "step"),
          },
          {
            key: "dur",
            label: "Avg duration",
            value: `${fmtSeconds(avgDur)} / task`,
          },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Top</dt>
          <dd className="models-top-model-dd">
            {topModelSlice ? (
              <>
                <span
                  className="models-dl-model"
                  title={`${topModelSlice.label} (${plural(topModelSlice.tasks, "task")} across all cohorts)`}
                >
                  {topModelSlice.label}
                </span>
                <span className="highlight-dl-rate">
                  {plural(topModelSlice.tasks, "task")}
                </span>
              </>
            ) : (
              <span className="highlight-dl-rate">—</span>
            )}
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Reasoning</dt>
          <dd>
            <HoverTip align="right" underline={false} tip={reasoningTip}>
              <span className="highlight-dl-rate" tabIndex={0}>
                {reasoningDisplay}
              </span>
            </HoverTip>
          </dd>
        </div>
      </dl>
    </article>
  );
}

export function ModelsHighlights({
  kpiRows,
  kpi,
  trend,
  byModelEffort,
  filters,
  comparatorText,
  minRateN,
}: {
  kpiRows: Row[];
  kpi: Row;
  trend: Row | undefined;
  byModelEffort: Row[];
  filters: Filters;
  comparatorText: string;
  minRateN: number;
}) {
  const { registry } = useView();
  const baseline = windowBaselineLabels(filters.window_mode);
  const reasoningNotEmitted = isReasoningNotEmitted(registry, filters.harness);

  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 models-highlights"
      dataZone="head"
      dataQ="Q13 Q14 Q15"
      ariaLabel="Models highlights"
    >
      <RootErrorCard
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        activeHarness={filters.harness}
        comparatorText={comparatorText}
        priorLabel={baseline.priorShort}
        minRateN={minRateN}
      />
      <DelegatedErrorCard
        kpi={kpi}
        trend={trend}
        activeHarness={filters.harness}
        comparatorText={comparatorText}
        priorLabel={baseline.priorShort}
      />
      <StructuralCleanCard
        kpiRows={kpiRows}
        kpi={kpi}
        filters={filters}
        priorLabel={baseline.priorShort}
        minRateN={minRateN}
      />
      <WorkloadCard
        kpi={kpi}
        byModelEffort={byModelEffort}
        activeHarness={filters.harness}
        reasoningNotEmitted={reasoningNotEmitted}
      />
    </HighlightsStrip>
  );
}
