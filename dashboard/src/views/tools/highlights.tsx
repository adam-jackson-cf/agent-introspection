import type { KeyboardEvent, ReactNode } from "react";
import {
  isHarness,
  toTrendState,
  TREND_STATE_LABELS,
  type Row,
} from "../../contracts";
import { HighlightsStrip, HoverTip, ViewLink, useView } from "../../components";
import {
  allRow,
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  maybe,
  num,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import {
  HeroDelta,
  splitDailyRateDelta,
  splitDailyVolumeDelta,
} from "../../visualizations/hero-delta";
import {
  classifyEnvDirection,
  compactStateLabel,
  findHarnessRatePockets,
  findTopRecoveryHarness,
  formatRangeScope,
  TOOLS_TABS,
  totalRowsOf,
  trendCompareText,
  type HarnessPocket,
  type ToolsTab,
} from "./model";

function CompactTrendBadge({
  state,
  tip,
}: {
  state: unknown;
  tip?: ReactNode;
}) {
  const resolved = toTrendState(state);
  const fullLabel = TREND_STATE_LABELS[resolved];
  const chip = (
    <span
      className={`trend-chip trend-chip-compact trend-${resolved}`}
      data-state={resolved}
      tabIndex={tip ? 0 : undefined}
      title={tip ? undefined : fullLabel}
      aria-label={fullLabel}
    >
      <span className="trend-dot" aria-hidden="true" />
      {compactStateLabel(resolved)}
    </span>
  );
  if (!tip) return chip;
  return (
    <HoverTip align="right" underline={false} tip={tip}>
      {chip}
    </HoverTip>
  );
}

type StatRowItem = { label: string; value: string; tip?: ReactNode };

function HighlightStatList({ rows }: { rows: StatRowItem[] }) {
  return (
    <dl className="highlight-meta-dl">
      {rows.map((row) => (
        <div key={row.label} className="highlight-dl-row">
          <dt className="highlight-meta-dt">
            {row.tip ? (
              <HoverTip align="left" underline tip={row.tip}>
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

function HarnessPocketRow({
  tag,
  kind,
  pocket,
}: {
  tag: "Best" | "Worst";
  kind: "best" | "worst";
  pocket: HarnessPocket;
}) {
  const tip = (
    <>
      <strong>{pocket.label}</strong> · {fmtPct(pocket.rate)} (
      {fmtCount(pocket.failed)} / {fmtCount(pocket.explicit)} explicit root
      calls across {fmtCount(pocket.tasks)} tasks). Click to filter Tools to
      this harness.
    </>
  );
  const patch = isHarness(pocket.harness)
    ? { harness: pocket.harness }
    : undefined;
  return (
    <div className="highlight-dl-row">
      <dt className={`pocket-tag pocket-tag-${kind}`}>{tag}</dt>
      <dd>
        <HoverTip align="right" tip={tip}>
          {patch ? (
            <ViewLink
              view="tools"
              filterPatch={patch}
              ariaLabel={`Filter Tools to ${pocket.label} (${fmtPct(pocket.rate)})`}
            >
              {pocket.label}
            </ViewLink>
          ) : (
            <span>{pocket.label}</span>
          )}
        </HoverTip>
        <span className="highlight-dl-rate">{fmtPct(pocket.rate)}</span>
      </dd>
    </div>
  );
}

function formatFailureSample(opts: {
  isLowSample: boolean;
  shownDen: number;
  useKpi: boolean;
  failed: number;
  explicit: number;
}): string {
  if (opts.isLowSample) return `n=${fmtCount(opts.shownDen)} explicit calls`;
  if (opts.useKpi) {
    return `${fmtCount(opts.failed)} / ${fmtCount(opts.explicit)} explicit`;
  }
  return `${fmtCount(opts.shownDen)} explicit calls`;
}

function resolveFailureCardModel(args: {
  kpi: Row;
  kpiRows: Row[];
  trend: Row | undefined;
  minRateN: number;
  singleHarness: boolean;
  baseline: WindowBaselineLabels;
}) {
  const { kpi, kpiRows, minRateN, singleHarness, baseline } = args;
  const trend: Row = args.trend ?? {};
  const recentRate = maybe(trend["recent_rate"]);
  const kpiRate = maybe(kpi["failure_rate"]);
  const explicit =
    maybe(kpi["explicit_outcome_calls"]) ?? num(kpi["tool_calls"]);
  const failed = num(kpi["failed_tool_calls"]);
  const useKpi = explicit > 0 && kpiRate !== null;
  const shownDen = useKpi ? explicit : (maybe(trend["recent_den"]) ?? explicit);
  const isLowSample = shownDen > 0 && shownDen < minRateN;
  const pockets = singleHarness
    ? { best: null, worst: null }
    : findHarnessRatePockets(kpiRows, minRateN);
  return {
    state: toTrendState(trend["trend_state"]),
    priorRate: maybe(trend["prior_rate"]),
    recentRate,
    kpiRate,
    explicit,
    failed,
    shownRate: kpiRate ?? recentRate,
    isLowSample,
    sampleLabel: useKpi ? "Selected" : baseline.recentShort,
    sampleValue: formatFailureSample({
      isLowSample,
      shownDen,
      useKpi,
      failed,
      explicit,
    }),
    pockets,
  };
}

function FailureCardFooter({
  pockets,
  kpiRate,
  failed,
  explicit,
}: {
  pockets: { best: HarnessPocket | null; worst: HarnessPocket | null };
  kpiRate: number | null;
  failed: number;
  explicit: number;
}) {
  if (pockets.best && pockets.worst) {
    return (
      <dl className="highlight-dl">
        <HarnessPocketRow tag="Best" kind="best" pocket={pockets.best} />
        <HarnessPocketRow tag="Worst" kind="worst" pocket={pockets.worst} />
      </dl>
    );
  }
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">Window rate</dt>
        <dd>
          <span className="highlight-dl-rate">
            {fmtPct(kpiRate)} ({fmtCount(failed)} failed)
          </span>
        </dd>
      </div>
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">Explicit root</dt>
        <dd>
          <span className="highlight-dl-rate">{fmtCount(explicit)} calls</span>
        </dd>
      </div>
    </dl>
  );
}

function FailureHighlightCard(props: {
  kpi: Row;
  kpiRows: Row[];
  trend: Row | undefined;
  minRateN: number;
  singleHarness: boolean;
  baseline: WindowBaselineLabels;
}) {
  const { baseline } = props;
  const m = resolveFailureCardModel(props);
  return (
    <article className="highlight-card" data-state={m.state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Tool failure rate</span>
        <CompactTrendBadge
          state={m.state}
          tip={`Hero shows selected-range explicit tool failure rate; trend badge compares ${baseline.compareLong.toLowerCase()}. Best/Worst require at least 20 tasks and 20 explicit calls. Lower is better.`}
        />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="tools-swatch"
            style={{ background: "var(--color-theme-tools)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Failed tool calls as a share of calls with a recorded success or failure outcome. Lower is better ↓."
          >
            <span tabIndex={0}>Explicit outcomes</span>
          </HoverTip>
        </span>
      </div>
      <div
        className={
          m.isLowSample ? "highlight-hero muted-rate" : "highlight-hero"
        }
      >
        {fmtPct(m.shownRate)}
        <HeroDelta
          current={m.recentRate ?? m.shownRate}
          prior={m.priorRate}
          direction="lower"
          windowLabel={baseline.compareShort}
        />
      </div>
      <HighlightStatList
        rows={[
          {
            label: baseline.compareShort,
            value: trendCompareText(
              m.recentRate,
              m.priorRate,
              baseline.noPrior,
            ),
            tip: `Non-overlapping trend comparison (${baseline.compareLong}): ${fmtPct(m.recentRate)} recent vs. ${fmtPct(m.priorRate)} prior. Hero above reflects the selected range.`,
          },
          {
            label: m.sampleLabel,
            value: m.sampleValue,
          },
        ]}
      />
      <FailureCardFooter
        pockets={m.pockets}
        kpiRate={m.kpiRate}
        failed={m.failed}
        explicit={m.explicit}
      />
    </article>
  );
}

function resolveEnvTaskRate(
  kpi: Row,
  envTasks: number,
  tasks: number,
): number | null {
  const serverRate = maybe(kpi["env_failure_task_rate"]);
  if (serverRate !== null) return serverRate;
  return tasks > 0 ? (envTasks / tasks) * 100 : null;
}

function EnvironmentHighlightCard({
  kpi,
  trend,
  baseline,
}: {
  kpi: Row;
  trend: Row | undefined;
  baseline: WindowBaselineLabels;
}) {
  const kpiEnvRate = maybe(kpi["env_failure_rate"]);
  const priorEnvRate = maybe(trend?.["prior_env_failure_rate"]);
  const recentEnvRate = maybe(trend?.["recent_env_failure_rate"]);
  const direction = classifyEnvDirection(
    recentEnvRate ?? kpiEnvRate,
    priorEnvRate,
  );
  const envCalls = num(kpi["env_failure_calls"]);
  const explicitCalls =
    maybe(kpi["explicit_outcome_calls"]) ?? num(kpi["tool_calls"]);
  const tasks = num(kpi["tasks"]);
  const envTasks = num(kpi["env_failure_tasks"]);
  const envTaskRate = resolveEnvTaskRate(kpi, envTasks, tasks);
  const buildErrors = num(kpi["build_compile_errors"]);
  const taskRateSummary =
    envTaskRate !== null
      ? `${fmtPct(envTaskRate)} of tasks (${fmtCount(envTasks)})`
      : fmtCount(envTasks);

  return (
    <article className="highlight-card" data-state={direction.state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Environment failures</span>
        <HoverTip
          align="right"
          underline={false}
          tip={`Call-level share of explicit root tool calls (excluding policy-blocked calls) failing due to permission/sandbox blocks, missing env packages, missing paths, or timeouts/OOM. Trend badge compares ${baseline.compareLong.toLowerCase()}. Task-level share below matches Overview Environment failures. Lower is better.`}
        >
          <span
            className={`trend-chip trend-chip-compact trend-${direction.state}`}
            tabIndex={0}
          >
            <span className="trend-dot" aria-hidden="true" />
            {direction.label}
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="tools-swatch"
            style={{ background: "var(--color-cat-3)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Share of explicit-outcome calls failing due to host, permission, or sandbox restrictions. Lower is better ↓."
          >
            <span tabIndex={0}>Host &amp; sandbox (calls)</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(kpiEnvRate)}
        <HeroDelta
          current={recentEnvRate ?? kpiEnvRate}
          prior={priorEnvRate}
          direction="lower"
          windowLabel={baseline.compareShort}
        />
      </div>
      <HighlightStatList
        rows={[
          {
            label: baseline.compareShort,
            value: trendCompareText(
              recentEnvRate,
              priorEnvRate,
              baseline.noPrior,
            ),
            tip: `Non-overlapping call-rate comparison (${baseline.compareLong}): ${fmtPct(recentEnvRate)} recent vs. ${fmtPct(priorEnvRate)} prior. Hero above reflects the selected range.`,
          },
          {
            label: "Explicit calls",
            value: `${fmtCount(envCalls)} / ${fmtCount(explicitCalls)}`,
            tip: "Failed environment calls divided by explicit-outcome root tool calls (excluding policy-blocked calls).",
          },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">
            <HoverTip
              align="left"
              underline
              tip={`Task-level environment failure rate (matching Overview Environment failures): ${fmtCount(envTasks)} of ${fmtCount(tasks)} clean interactive root tasks (${fmtPct(envTaskRate)}).`}
            >
              <span tabIndex={0}>Affected tasks</span>
            </HoverTip>
          </dt>
          <dd>
            <span className="highlight-dl-rate">{taskRateSummary}</span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Root build errors</dt>
          <dd>
            <span className="highlight-dl-rate">{fmtCount(buildErrors)}</span>
          </dd>
        </div>
      </dl>
    </article>
  );
}

function BurstsHighlightCard({
  kpi,
  daily,
  signaturesTotal,
  repeatedTotal,
}: {
  kpi: Row;
  daily: Row[];
  signaturesTotal: number;
  repeatedTotal: number;
}) {
  const burstRate = maybe(kpi["error_burst_rate"]);
  const burstTasks = num(kpi["error_burst_tasks"]);
  const tasks = num(kpi["tasks"]);
  const failedCalls = num(kpi["failed_tool_calls"]);

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Error bursts</span>
        <HoverTip
          align="right"
          underline={false}
          tip="Share of clean interactive root tasks hitting repeated tool failures within a single turn. Lower is better."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot tools-dot-burst"
              aria-hidden="true"
            />
            Repeat friction
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="tools-swatch"
            style={{ background: "var(--color-theme-context)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Share of root tasks containing a rapid burst of repeated tool errors. Lower is better ↓."
          >
            <span tabIndex={0}>Bursting tasks</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(burstRate)}
        <HeroDelta
          {...(() => {
            const d = splitDailyRateDelta(daily, "error_burst_tasks", "tasks");
            return { current: d.recent, prior: d.prior };
          })()}
          direction="lower"
          windowLabel="Recent half vs. earlier half"
        />
      </div>
      <HighlightStatList
        rows={[
          {
            label: "Burst tasks",
            value: `${fmtCount(burstTasks)} of ${fmtCount(tasks)} root`,
          },
          { label: "Failed root calls", value: fmtCount(failedCalls) },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">
            <HoverTip
              align="left"
              underline
              tip="Consecutive identical tool calls (longest run ≥ 2) across all calls including subagents."
            >
              <span tabIndex={0}>Repeat loops</span>
            </HoverTip>
          </dt>
          <dd>
            <span className="highlight-dl-rate">
              {fmtCount(repeatedTotal)} (all calls)
            </span>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">
            <HoverTip
              align="left"
              underline
              tip="Distinct normalized error signatures across all failed tool calls including subagents."
            >
              <span tabIndex={0}>Signatures</span>
            </HoverTip>
          </dt>
          <dd>
            <span className="highlight-dl-rate">
              {fmtCount(signaturesTotal)} (all calls)
            </span>
          </dd>
        </div>
      </dl>
    </article>
  );
}

function RecoveryHighlightCard({
  kpi,
  kpiRows,
  daily,
  rangeText,
  singleHarness,
}: {
  kpi: Row;
  kpiRows: Row[];
  daily: Row[];
  rangeText: string;
  singleHarness: boolean;
}) {
  const seconds = maybe(kpi["failure_recovery_seconds"]);
  const tokens = maybe(kpi["failure_recovery_tokens"]);
  const tasks = num(kpi["tasks"]);
  const topHarness = singleHarness ? null : findTopRecoveryHarness(kpiRows);
  const topPatch =
    topHarness && isHarness(topHarness.harness)
      ? { harness: topHarness.harness }
      : undefined;

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Recovery overhead</span>
        <HoverTip
          align="right"
          underline={false}
          tip="Cumulative elapsed wall time and tokens spent recovering after failed tool calls before normal progress resumes across the selected window. Lower is better."
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot tools-dot-recovery"
              aria-hidden="true"
            />
            Recovery cost
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <span
            className="tools-swatch"
            style={{ background: "var(--color-theme-cost)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="right"
            tip="Total recorded wall time spent recovering after failed tool calls across the active window."
          >
            <span tabIndex={0}>Post-failure total</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtSeconds(seconds)}
        <span className="highlight-hero-unit">total</span>
        <HeroDelta
          {...(() => {
            const d = splitDailyVolumeDelta(daily, "failure_recovery_seconds");
            return { current: d.recent, prior: d.prior };
          })()}
          direction="lower"
          unit="pct"
          align="right"
          windowLabel="Recent half vs. earlier half"
        />
      </div>
      <HighlightStatList
        rows={[
          { label: "Recovery tokens", value: fmtTokens(tokens) },
          {
            label: "Active window",
            value: rangeText || `${fmtCount(tasks)} root tasks`,
          },
        ]}
      />
      <dl className="highlight-dl">
        {topHarness ? (
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-worst">Top</dt>
            <dd>
              <HoverTip
                align="right"
                tip={`${topHarness.label}: ${fmtSeconds(topHarness.seconds)} total and ${fmtTokens(topHarness.tokens)} tokens spent in recovery.`}
              >
                {topPatch ? (
                  <ViewLink
                    view="tools"
                    filterPatch={topPatch}
                    ariaLabel={`Filter Tools to ${topHarness.label}`}
                  >
                    {topHarness.label}
                  </ViewLink>
                ) : (
                  <span>{topHarness.label}</span>
                )}
              </HoverTip>
              <span className="highlight-dl-rate">
                {fmtSeconds(topHarness.seconds)}
              </span>
            </dd>
          </div>
        ) : (
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-only">Root calls</dt>
            <dd>
              <span className="highlight-dl-rate">
                {fmtCount(num(kpi["tool_calls"]))}
              </span>
            </dd>
          </div>
        )}
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Root tasks</dt>
          <dd>
            <span className="highlight-dl-rate">{fmtCount(tasks)}</span>
          </dd>
        </div>
      </dl>
    </article>
  );
}

export function ToolHighlights({ data }: { data: Record<string, Row[]> }) {
  const { minRateN, filters } = useView();
  const kpiRows = data["kpi"] ?? [];
  const kpi = allRow(kpiRows);
  const trend = data["trend"]?.[0];
  const singleHarness = filters.harness !== "";
  const signaturesTotal = totalRowsOf(data["signatures"] ?? []);
  const repeatedTotal = totalRowsOf(data["repeated_calls"] ?? []);
  const rangeText = formatRangeScope(data["daily"] ?? []);

  const baseline = windowBaselineLabels(filters.window_mode);

  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4"
      dataZone="head"
      dataQ="Q10 Q11"
      ariaLabel="Tool reliability highlights"
    >
      <FailureHighlightCard
        kpi={kpi}
        kpiRows={kpiRows}
        trend={trend}
        minRateN={minRateN}
        singleHarness={singleHarness}
        baseline={baseline}
      />
      <EnvironmentHighlightCard kpi={kpi} trend={trend} baseline={baseline} />
      <BurstsHighlightCard
        kpi={kpi}
        daily={data["daily"] ?? []}
        signaturesTotal={signaturesTotal}
        repeatedTotal={repeatedTotal}
      />
      <RecoveryHighlightCard
        kpi={kpi}
        kpiRows={kpiRows}
        daily={data["daily"] ?? []}
        rangeText={rangeText}
        singleHarness={singleHarness}
      />
    </HighlightsStrip>
  );
}

export function ToolsTabBar({
  active,
  onSelect,
}: {
  active: ToolsTab;
  onSelect: (tab: ToolsTab) => void;
}) {
  const moveToTab = (next: ToolsTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`tools-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = TOOLS_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(TOOLS_TABS[(idx + 1) % TOOLS_TABS.length]!);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(TOOLS_TABS[(idx - 1 + TOOLS_TABS.length) % TOOLS_TABS.length]!);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("tools");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("daily");
    }
  };
  const tabs: { id: ToolsTab; label: string }[] = [
    { id: "tools", label: "Tools map" },
    { id: "errors", label: "Errors & harnesses" },
    { id: "lookup", label: "Signatures & hosts" },
    { id: "daily", label: "Daily trajectories" },
  ];
  return (
    <div
      className="section-tabs"
      role="tablist"
      aria-label="Tools sections"
      data-q="Q10 Q11 Q12"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = active === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tools-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`tools-tabpanel-${tab.id}`}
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
