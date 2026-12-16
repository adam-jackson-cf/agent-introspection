import type { ReactNode } from "react";
import {
  TREND_STATE_LABELS,
  type Harness,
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
  fmtPct,
  maybe,
  num,
  plural,
  windowBaselineLabels,
} from "../../format";
import {
  HeroDelta,
  splitDailyVolumeDelta,
} from "../../visualizations/hero-delta";
import {
  cacheHitShiftState,
  COMPACT_STATE_LABELS,
  CTX_COLORS,
  fmtPriorWithDelta,
  fmtShortIsoDay,
  fmtTokensPrecise,
  formatRatioText,
  humanHarnessName,
  pickHarnessPockets,
  pickPeakCompactionDay,
  pickTopRereadHarness,
  resolveContextTrendState,
  type HarnessPocket,
  type HarnessPocketPair,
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
  activeDays,
  minTasks,
  unit,
}: {
  pockets: HarnessPocketPair;
  activeHarness: Harness | "";
  activeDays?: number;
  minTasks: number;
  unit: string;
}) {
  if (activeHarness) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Scope</dt>
          <dd>
            <span className="highlight-dl-rate">
              {humanHarnessName(activeHarness)}
            </span>
          </dd>
        </div>
        {activeDays !== undefined && (
          <div className="highlight-dl-row">
            <dt className="pocket-tag pocket-tag-only">History</dt>
            <dd>
              <span className="highlight-dl-rate">
                {plural(activeDays, "active day")}
              </span>
            </dd>
          </div>
        )}
      </dl>
    );
  }
  const floorScope = `harnesses with ≥ ${minTasks} tasks`;
  if (!pockets.best) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-best">Best</dt>
          <dd>
            <HoverTip
              align="right"
              underline={false}
              tip={`Requires at least ${minTasks} root tasks per harness in the selected range.`}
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
  const formatPocketDetail = (pocket: HarnessPocket): string =>
    unit === "tokens"
      ? `${fmtTokensPrecise(pocket.numerator)} / ${fmtTokensPrecise(pocket.denominator)} input tokens, ${plural(pocket.tasks, "task")}`
      : `${fmtCount(pocket.numerator)} / ${fmtCount(pocket.denominator)} ${unit}`;
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-best">Best</dt>
        <dd>
          <HoverTip
            align="right"
            underline={false}
            tip={`${pockets.best.label}: ${fmtPct(pockets.best.rate)} (${formatPocketDetail(pockets.best)}). Ranked among ${floorScope}. Click to filter.`}
          >
            <ViewLink
              view="context"
              filterPatch={{ harness: pockets.best.harness }}
              ariaLabel={`Filter Context to ${pockets.best.label} (${fmtPct(pockets.best.rate)})`}
            >
              {pockets.best.label}
            </ViewLink>
          </HoverTip>
          <span className="highlight-dl-rate">{fmtPct(pockets.best.rate)}</span>
        </dd>
      </div>
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-worst">Worst</dt>
        <dd>
          {pockets.worst ? (
            <>
              <HoverTip
                align="right"
                underline={false}
                tip={`${pockets.worst.label}: ${fmtPct(pockets.worst.rate)} (${formatPocketDetail(pockets.worst)}). Ranked among ${floorScope}. Click to filter.`}
              >
                <ViewLink
                  view="context"
                  filterPatch={{ harness: pockets.worst.harness }}
                  ariaLabel={`Filter Context to ${pockets.worst.label} (${fmtPct(pockets.worst.rate)})`}
                >
                  {pockets.worst.label}
                </ViewLink>
              </HoverTip>
              <span className="highlight-dl-rate">
                {fmtPct(pockets.worst.rate)}
              </span>
            </>
          ) : (
            <HoverTip
              align="right"
              underline={false}
              tip={
                pockets.qualifying > 1
                  ? `All ${fmtCount(pockets.qualifying)} qualifying harnesses tied at ${fmtPct(pockets.best.rate)} (${floorScope}).`
                  : `Only 1 harness reached the ${minTasks}-task minimum sample.`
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

function CacheCliffCard({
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
  const state = resolveContextTrendState(trend);
  const tasks = num(kpi["tasks"]);
  const cliffTasks = num(kpi["cache_cliff_tasks"]);
  const selectedRate =
    tasks > 0 ? maybe(kpi["cache_cliff_rate"]) : maybe(trend?.["recent_rate"]);
  const prior = maybe(trend?.["prior_rate"]);
  const trendRecent = maybe(trend?.["recent_rate"]);
  const trendDen = num(trend?.["recent_tasks"]);
  const activeDays = num(trend?.["active_days"]);
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "cache_cliff_rate",
    numKey: "cache_cliff_tasks",
    denKey: "tasks",
    minTasks: minRateN,
    higherIsBetter: false,
  });
  const gateTip = (
    <>
      <strong>{TREND_STATE_LABELS[state]}</strong> ({comparatorText}:{" "}
      {fmtPct(trendRecent)} across {plural(trendDen, "root task")} vs.{" "}
      {fmtPct(prior)} prior, ratio {formatRatioText(trend)}). Lower is better ↓.
    </>
  );
  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Cache stability</span>
        <StateBadge state={state} tip={gateTip} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Share of root tasks experiencing a sharp mid-session drop in prompt cache reuse across the selected UTC range. Lower is better ↓."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <ThemeIconBadge theme="context" label="Context" />
            <span>Cache cliff rate</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtPct(selectedRate)}
        <HeroDelta
          current={trendRecent ?? selectedRate}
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
            key: "selected",
            label: "Cliff tasks",
            value:
              tasks > 0
                ? `${fmtCount(cliffTasks)} / ${fmtCount(tasks)} tasks`
                : "No root tasks",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        activeHarness={activeHarness}
        activeDays={activeDays}
        minTasks={minRateN}
        unit="tasks"
      />
    </article>
  );
}

function CacheHitCard({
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
  const inputTokens = num(kpi["input_tokens"]);
  const cachedTokens = num(kpi["cached_input"]);
  const selectedRate =
    inputTokens > 0
      ? maybe(kpi["cache_hit_rate"])
      : maybe(trend?.["recent_cache_hit_rate"]);
  const prior = maybe(trend?.["prior_cache_hit_rate"]);
  const state = cacheHitShiftState(selectedRate, prior, inputTokens);
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "cache_hit_rate",
    numKey: "cached_input",
    denKey: "input_tokens",
    minTasks: minRateN,
    higherIsBetter: true,
  });
  const shiftTip = (
    <>
      Compares selected-range cache hit rate ({fmtPct(selectedRate)}) against{" "}
      {comparatorText.toLowerCase()} baseline ({fmtPct(prior)}). Higher is
      better ↑.
    </>
  );
  return (
    <article className="highlight-card" data-state={state}>
      <div className="highlight-head">
        <span className="highlight-kicker">Cache reuse</span>
        <StateBadge state={state} tip={shiftTip} />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Share of total root-task prompt input tokens served from prompt cache in the selected UTC range. Higher is better ↑."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="ctx-swatch"
              style={{ background: CTX_COLORS.cacheHit }}
              aria-hidden="true"
            />
            <span>Cache hit rate</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {fmtPct(selectedRate)}
        <HeroDelta
          current={selectedRate}
          prior={prior}
          direction="higher"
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
            label: "Cached",
            value:
              inputTokens > 0
                ? `${fmtTokensPrecise(cachedTokens)} / ${fmtTokensPrecise(inputTokens)} tokens`
                : "No input tokens",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        activeHarness={activeHarness}
        minTasks={minRateN}
        unit="tokens"
      />
    </article>
  );
}

function unsplitWritesTip(
  unsplitWrites: number,
  uncached: number,
  activeHarness: Harness | "",
): string {
  const unsplitText = fmtTokensPrecise(unsplitWrites);
  const uncachedText = fmtTokensPrecise(uncached);
  if (activeHarness === "claude-code") {
    return `${unsplitText} observed Claude Code cache-write tokens pre-date 5m vs. 1h TTL logging (historical unsplit writes). Total uncached input: ${uncachedText} tokens.`;
  }
  if (activeHarness === "oh-my-pi") {
    return `${unsplitText} observed cache-write tokens came from Oh-My-Pi, which does not split 5m vs. 1h TTLs. Total uncached input: ${uncachedText} tokens.`;
  }
  return `${unsplitText} observed cache-write tokens lack a 5m vs. 1h TTL split (harnesses such as Oh-My-Pi without TTL buckets plus historical pre-TTL Claude Code writes). Total uncached input: ${uncachedText} tokens.`;
}

function CacheWritesFooter({
  tasks,
  observedTasks,
  unsplitWrites,
  uncached,
  activeHarness,
}: {
  tasks: number;
  observedTasks: number;
  unsplitWrites: number;
  uncached: number;
  activeHarness: Harness | "";
}) {
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">Observed</dt>
        <dd>
          <span className="highlight-dl-rate">
            {tasks > 0
              ? `${fmtCount(observedTasks)} / ${fmtCount(tasks)} tasks`
              : "—"}
          </span>
        </dd>
      </div>
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-only">
          {unsplitWrites > 0 ? "No TTL split" : "Uncached"}
        </dt>
        <dd>
          {unsplitWrites > 0 ? (
            <HoverTip
              align="right"
              underline={false}
              tip={unsplitWritesTip(unsplitWrites, uncached, activeHarness)}
            >
              <span className="highlight-dl-rate" tabIndex={0}>
                {fmtTokensPrecise(unsplitWrites)} tokens
              </span>
            </HoverTip>
          ) : (
            <span className="highlight-dl-rate">
              {fmtTokensPrecise(uncached)} tokens
            </span>
          )}
        </dd>
      </div>
    </dl>
  );
}

function WriteTelemetryTag({
  observed,
  observedTasks,
  tasks,
}: {
  observed: boolean;
  observedTasks: number;
  tasks: number;
}) {
  const share = tasks > 0 ? Math.round((observedTasks / tasks) * 100) : 0;
  const tip = observed
    ? `${fmtCount(observedTasks)} of ${plural(tasks, "root task")} (${share}%) ran on harnesses that emit cache-creation tokens.`
    : "Selected harness or cohort does not emit cache-creation token counts.";
  const dotClass = observed
    ? "highlight-dot highlight-dot-context"
    : "highlight-dot highlight-dot-neutral";
  return (
    <HoverTip align="right" underline={false} tip={tip}>
      <span className="highlight-tag" tabIndex={0}>
        <span className={dotClass} aria-hidden="true" />
        {observed ? `${share}% observed` : "Not emitted"}
      </span>
    </HoverTip>
  );
}

function CacheWritesCard({
  kpi,
  daily,
  cacheWritesObserved,
  activeHarness,
}: {
  kpi: Row;
  daily: Row[];
  cacheWritesObserved: boolean;
  activeHarness: Harness | "";
}) {
  const tasks = num(kpi["tasks"]);
  const observedTasks = num(kpi["cache_write_observed_tasks"]);
  const writesTotal = num(kpi["cache_creation_input"]);
  const writes5m = num(kpi["cache_creation_5m_tokens"]);
  const writes1h = num(kpi["cache_creation_1h_tokens"]);
  const uncached = num(kpi["uncached_input"]);
  const ttlEmitted = cacheWritesObserved && (writes5m > 0 || writes1h > 0);
  const unsplitWrites = ttlEmitted
    ? Math.max(0, writesTotal - writes5m - writes1h)
    : 0;

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Write telemetry</span>
        <WriteTelemetryTag
          observed={cacheWritesObserved}
          observedTasks={observedTasks}
          tasks={tasks}
        />
      </div>
      <div className="highlight-title">
        <HoverTip
          align="left"
          tip="Prompt cache creation tokens recorded across emitting harnesses in the selected UTC range. Non-emitting harnesses are excluded rather than counted as zero. Lower repeated cache-write churn reduces prompt rebuild cost."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span
              className="ctx-swatch"
              style={{ background: CTX_COLORS.writes }}
              aria-hidden="true"
            />
            <span>Cache writes</span>
          </span>
        </HoverTip>
      </div>
      <div className="highlight-hero">
        {cacheWritesObserved ? (
          <>
            {fmtTokensPrecise(writesTotal)}{" "}
            <span className="highlight-hero-unit">tokens</span>
            <HeroDelta
              {...(() => {
                const d = splitDailyVolumeDelta(daily, "cache_creation_input");
                return { current: d.recent, prior: d.prior };
              })()}
              direction="lower"
              unit="pct"
              windowLabel="Recent half vs. earlier half"
            />
          </>
        ) : (
          "Unmeasured"
        )}
      </div>
      <MetaRows
        rows={[
          {
            key: "ttl5m",
            label: (
              <HoverTip
                align="left"
                underline
                tip="Prompt cache-write tokens billed on a 5-minute time-to-live (TTL) retention window."
              >
                <span tabIndex={0}>5m TTL</span>
              </HoverTip>
            ),
            value: ttlEmitted
              ? `${fmtTokensPrecise(writes5m)} tokens`
              : "Not emitted",
          },
          {
            key: "ttl1h",
            label: (
              <HoverTip
                align="left"
                underline
                tip="Prompt cache-write tokens billed on a 1-hour time-to-live (TTL) retention window."
              >
                <span tabIndex={0}>1h TTL</span>
              </HoverTip>
            ),
            value: ttlEmitted
              ? `${fmtTokensPrecise(writes1h)} tokens`
              : "Not emitted",
          },
        ]}
      />
      <CacheWritesFooter
        tasks={tasks}
        observedTasks={observedTasks}
        unsplitWrites={unsplitWrites}
        uncached={uncached}
        activeHarness={activeHarness}
      />
    </article>
  );
}

function fmtPartWithShare(count: number, total: number): string {
  if (total <= 0) return fmtCount(count);
  return `${fmtCount(count)} (${Math.round((count / total) * 100)}%)`;
}

function CompactionsCard({
  kpiRows,
  kpi,
  daily,
}: {
  kpiRows: Row[];
  kpi: Row;
  daily: Row[];
}) {
  const total = num(kpi["total_compactions"]);
  const explicit = num(kpi["explicit_compactions"]);
  const inferred = num(kpi["inferred_compactions"]);
  const rereads = num(kpi["duplicate_exact_rereads"]);
  const peak = pickPeakCompactionDay(daily);
  const topReread = pickTopRereadHarness(kpiRows);

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Context pressure</span>
        <HoverTip
          align="right"
          underline={false}
          tip="Combines explicit harness compaction hooks with inferred mid-session prompt-size drops. Lower is better ↓."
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
          tip="Total explicit harness compaction events and inferred mid-session prompt-size drops across root tasks in the selected UTC range. Lower is better ↓."
        >
          <span className="theme-label-inline" tabIndex={0}>
            <span className="ctx-swatch ctx-swatch-split" aria-hidden="true" />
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
              <span className="ctx-meta-label">
                <span
                  className="ctx-swatch ctx-swatch-sm"
                  style={{ background: CTX_COLORS.explicitCompaction }}
                  aria-hidden="true"
                />
                Explicit
              </span>
            ),
            value: fmtPartWithShare(explicit, total),
          },
          {
            key: "inferred",
            label: (
              <span className="ctx-meta-label">
                <span
                  className="ctx-swatch ctx-swatch-sm"
                  style={{ background: CTX_COLORS.inferredCompaction }}
                  aria-hidden="true"
                />
                Inferred
              </span>
            ),
            value: fmtPartWithShare(inferred, total),
          },
        ]}
      />
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Re-reads</dt>
          <dd>
            <HoverTip
              align="right"
              underline={false}
              tip={
                topReread
                  ? `Repeated identical file reads within the same task (${fmtCount(rereads)} total; highest in ${topReread.label} with ${fmtCount(topReread.count)}).`
                  : "Count of repeated identical file reads within the same task."
              }
            >
              <span
                className="highlight-dl-rate"
                tabIndex={rereads > 0 ? 0 : undefined}
              >
                {plural(rereads, "file read")}
              </span>
            </HoverTip>
          </dd>
        </div>
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Peak day</dt>
          <dd>
            {peak ? (
              <HoverTip
                align="right"
                underline={false}
                tip={`${fmtShortIsoDay(peak.day)}: ${fmtCount(peak.explicit)} explicit, ${fmtCount(peak.inferred)} inferred compactions.`}
              >
                <span className="highlight-dl-rate" tabIndex={0}>
                  {fmtShortIsoDay(peak.day)} · {plural(peak.total, "event")}
                </span>
              </HoverTip>
            ) : (
              <span className="highlight-dl-rate">—</span>
            )}
          </dd>
        </div>
      </dl>
    </article>
  );
}

export function ContextHighlights({
  kpiRows,
  kpi,
  trend,
  daily,
  activeHarness,
  cacheWritesObserved,
  comparatorText,
  windowMode,
  minRateN,
}: {
  kpiRows: Row[];
  kpi: Row;
  trend: Row | undefined;
  daily: Row[];
  activeHarness: Harness | "";
  cacheWritesObserved: boolean;
  comparatorText: string;
  windowMode: WindowMode;
  minRateN: number;
}) {
  const baseline = windowBaselineLabels(windowMode);
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 ctx-highlights"
      dataZone="head"
      dataQ="Q16 Q17 Q18"
      ariaLabel="Context highlights"
    >
      <CacheCliffCard
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        activeHarness={activeHarness}
        comparatorText={comparatorText}
        priorLabel={baseline.priorShort}
        minRateN={minRateN}
      />
      <CacheHitCard
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        activeHarness={activeHarness}
        comparatorText={comparatorText}
        priorLabel={baseline.priorShort}
        minRateN={minRateN}
      />
      <CacheWritesCard
        kpi={kpi}
        daily={daily}
        cacheWritesObserved={cacheWritesObserved}
        activeHarness={activeHarness}
      />
      <CompactionsCard kpiRows={kpiRows} kpi={kpi} daily={daily} />
    </HighlightsStrip>
  );
}
