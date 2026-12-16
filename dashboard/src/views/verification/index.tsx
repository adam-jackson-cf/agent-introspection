import { useState, type KeyboardEvent, type ReactNode } from "react";
import { DailyChart, type Series } from "../../charts";
import {
  TREND_STATE_LABELS,
  type Filters,
  type Harness,
  type Row,
  type TrendState,
  type WindowMode,
} from "../../contracts";
import {
  comparatorWindowLabels,
  CoverageCaveatStrip,
  displayHarnessLabel,
  HighlightsStrip,
  HoverTip,
  notApplicable,
  Panel,
  Section,
  useSyncUrlParam,
  useView,
  ViewLink,
} from "../../components";
import {
  allRow,
  bucketClassLabel,
  fmtCount,
  fmtPct,
  maybe,
  num,
  plural,
  windowBaselineLabels,
  type WindowBaselineLabels,
} from "../../format";
import { HeroDelta } from "../../visualizations/hero-delta";
import { VerificationDepthSection } from "./depth";
import { VerificationGuardrailsSection, type AuditSubTab } from "./guardrails";
import { VerificationProjectsSection } from "./projects";
import {
  classifySecondaryShift,
  COMPACT_STATE_LABELS,
  comparatorWindowDetail,
  computeDailyRateStat,
  computeDailyVolumeStat,
  displayedDiffPp,
  fmtRateAxis,
  fmtShortIsoDay,
  fmtSignedPp,
  formatRatioBase,
  hasDailyGap,
  hasDailyLowSample,
  niceRateMax,
  pickHarnessPockets,
  priorDeltaText,
  readInitialVerificationTab,
  resolveTrendState,
  shortRangeLabel,
  syncVerificationTabUrl,
  type HarnessPocketPair,
  type SimpleShiftBadge,
  type VerificationTab,
} from "./model";
import "./styles.css";

export type VerificationViewTab = VerificationTab;

const ALL_VERIFICATION_TABS: readonly VerificationViewTab[] = [
  "projects",
  "depth",
  "guardrails",
  "daily",
];

function readInitialTab(override?: VerificationViewTab): VerificationViewTab {
  return readInitialVerificationTab(override);
}

function syncTabUrl(tab: VerificationViewTab): void {
  syncVerificationTabUrl(tab);
}

const VERIFY_SERIES: Series[] = [
  {
    key: "verify_rate",
    label: "Verified after edit",
    color: "var(--color-theme-verification)",
  },
];

const DIFF_SERIES: Series[] = [
  {
    key: "vcs_diff_rate",
    label: "Post-edit diff",
    color: "var(--color-cat-1)",
  },
];

const ABANDONED_SERIES: Series[] = [
  {
    key: "abandoned_red_rate",
    label: "Abandoned red",
    color: "var(--color-cat-3)",
  },
];

const VERIFY_CALLS_SERIES: Series[] = [
  {
    key: "verify_calls",
    label: "Verification calls",
    color: "var(--color-theme-verification)",
  },
];

const GUARDRAIL_CALLS_SERIES: Series[] = [
  {
    key: "gate_bypasses",
    label: "Gate bypasses",
    color: "var(--color-cat-4)",
  },
  {
    key: "policy_blocked_calls",
    label: "Policy denials",
    color: "var(--color-text-2)",
  },
];

const dailyRatesGuide = (wl: WindowBaselineLabels) => (
  <ul className="popover-bullets">
    <li>
      <strong>Three independent tracks</strong> keep low-rate abandoned red
      checks legible alongside 0–100% verification and diff adoption rates.
    </li>
    <li>
      <strong>Direction hints:</strong> each track states whether higher (↑) or
      lower (↓) is better; dotted lines show the {wl.priorPhrase} when available
      (Post-edit VCS diff has no {wl.priorShort.toLowerCase()} comparator yet).
    </li>
    <li>
      <strong>Data markers:</strong> hollow diamonds (◇) flag days below 20
      denominator tasks; dashed grey segments bridge days with zero edited
      tasks.
    </li>
  </ul>
);

const DAILY_ACTIVITY_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Synchronised volume tracks:</strong> hover any UTC day on either
      chart to cross-inspect verification rates alongside verification calls and
      guardrail events.
    </li>
    <li>
      <strong>Guardrail stack:</strong> combines daily gate bypass commands
      (amber) and policy-blocked tool calls (slate) with a dotted daily average
      reference.
    </li>
  </ul>
);

const stateGateTip = (wl: WindowBaselineLabels) => (
  <>
    <strong>Trend gate ({wl.compareLong.toLowerCase()}):</strong> requires at
    least 20 tasks, 14 active days, and a non-overlapping confidence shift.{" "}
    <strong>Lower is better ↓</strong> on abandoned red checks.
  </>
);

function CompactStateBadge({
  state,
  wl,
}: {
  state: TrendState;
  wl: WindowBaselineLabels;
}) {
  const full = TREND_STATE_LABELS[state];
  return (
    <HoverTip align="right" tip={stateGateTip(wl)}>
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

function ShiftTagBadge({ badge }: { badge: SimpleShiftBadge }) {
  const dotClass =
    badge.tone === "positive"
      ? "verif-dot-positive"
      : badge.tone === "negative"
        ? "verif-dot-negative"
        : badge.tone === "info"
          ? "verif-dot-info"
          : "verif-dot-stable";
  return (
    <HoverTip align="right" tip={badge.tip}>
      <span className="highlight-tag" tabIndex={0}>
        <span className={`highlight-dot ${dotClass}`} aria-hidden="true" />
        {badge.label}
      </span>
    </HoverTip>
  );
}

function HighlightMetaRows({
  rows,
}: {
  rows: { label: string; value: ReactNode }[];
}) {
  return (
    <dl className="highlight-meta-dl">
      {rows.map((r) => (
        <div key={r.label} className="highlight-dl-row">
          <dt className="highlight-meta-dt">{r.label}</dt>
          <dd className="highlight-meta-dd">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function HarnessPocketFooter({
  pockets,
  unit,
  activeHarness,
  minDen,
}: {
  pockets: HarnessPocketPair;
  unit: string;
  activeHarness: Harness | "";
  minDen: number;
}) {
  if (activeHarness) {
    return (
      <dl className="highlight-dl">
        <div className="highlight-dl-row">
          <dt className="pocket-tag pocket-tag-only">Scope</dt>
          <dd>
            <span className="highlight-dl-rate">
              {displayHarnessLabel(activeHarness)} only
            </span>
          </dd>
        </div>
      </dl>
    );
  }
  if (!pockets.best) return null;
  const bestTip = `${pockets.best.label}: ${fmtCount(pockets.best.numerator)} / ${fmtCount(pockets.best.denominator)} ${unit} in selected range. Click to filter.`;
  const worstTip = pockets.worst
    ? `${pockets.worst.label}: ${fmtCount(pockets.worst.numerator)} / ${fmtCount(pockets.worst.denominator)} ${unit} in selected range. Click to filter.`
    : `All qualifying harnesses (>= ${minDen} ${unit}) match or only one qualifies.`;
  return (
    <dl className="highlight-dl">
      <div className="highlight-dl-row">
        <dt className="pocket-tag pocket-tag-best">Best</dt>
        <dd>
          <HoverTip align="right" tip={bestTip}>
            <ViewLink
              view="verification"
              filterPatch={{ harness: pockets.best.harness }}
              ariaLabel={`Filter Verification to ${pockets.best.label} (${fmtPct(pockets.best.rate)})`}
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
              <HoverTip align="right" tip={worstTip}>
                <ViewLink
                  view="verification"
                  filterPatch={{ harness: pockets.worst.harness }}
                  ariaLabel={`Filter Verification to ${pockets.worst.label} (${fmtPct(pockets.worst.rate)})`}
                >
                  {pockets.worst.label}
                </ViewLink>
              </HoverTip>
              <span className="highlight-dl-rate">
                {fmtPct(pockets.worst.rate)}
              </span>
            </>
          ) : (
            <HoverTip align="right" underline tip={worstTip}>
              <span className="pocket-empty" tabIndex={0}>
                —
              </span>
            </HoverTip>
          )}
        </dd>
      </div>
    </dl>
  );
}

const shiftCardState = (tone: SimpleShiftBadge["tone"]): TrendState => {
  if (tone === "positive") return "improving_partial";
  if (tone === "negative") return "worsening_emerging";
  return "persistent_flat";
};

function AbandonedRedCard({
  kpiRows,
  kpi,
  trend,
  activeHarness,
  minRateN,
  wl,
}: {
  kpiRows: Row[];
  kpi: Row;
  trend: Row | undefined;
  activeHarness: Harness | "";
  minRateN: number;
  wl: WindowBaselineLabels;
}) {
  const trendState = resolveTrendState(trend);
  const selectedRate = maybe(kpi["abandoned_red_rate"]);
  const gateRecent = maybe(trend?.["recent_rate"]);
  const prior = maybe(trend?.["prior_rate"]);
  const heroRate = selectedRate ?? gateRecent;
  const tasks = num(kpi["tasks"]);
  const redCount = num(kpi["abandoned_red_verify"]);
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "abandoned_red_rate",
    numKey: "abandoned_red_verify",
    denKey: "tasks",
    minDen: minRateN,
    higherIsBetter: false,
  });
  return (
    <article className="highlight-card" data-state={trendState}>
      <div className="highlight-head">
        <span className="highlight-kicker">Abandoned red</span>
        <CompactStateBadge state={trendState} wl={wl} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <i
            className="verif-card-swatch"
            style={{ background: "var(--color-cat-3)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Share of root tasks that ended while verification checks were still failing. Lower is better ↓."
          >
            <span tabIndex={0}>Ended on red checks</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(heroRate)}
        <HeroDelta
          current={gateRecent ?? heroRate}
          prior={prior}
          direction="lower"
          windowLabel={wl.compareShort}
        />
      </div>
      <HighlightMetaRows
        rows={[
          {
            label: wl.priorShort,
            value: priorDeltaText(heroRate, prior),
          },
          {
            label: "Base",
            value:
              tasks > 0 ? formatRatioBase(redCount, tasks, "root tasks") : "—",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        unit="tasks"
        activeHarness={activeHarness}
        minDen={minRateN}
      />
    </article>
  );
}

function VerifiedAfterEditCard({
  kpiRows,
  kpi,
  trend,
  activeHarness,
  minRateN,
  windowMode,
  wl,
}: {
  kpiRows: Row[];
  kpi: Row;
  trend: Row | undefined;
  activeHarness: Harness | "";
  minRateN: number;
  windowMode?: WindowMode | undefined;
  wl: WindowBaselineLabels;
}) {
  const edited = num(kpi["edited_source_tasks"]);
  const selectedRate = maybe(kpi["verified_rate"]);
  const verifyPrior = maybe(trend?.["prior_verify_rate"]);
  const shift = classifySecondaryShift({
    recent: maybe(trend?.["recent_verify_rate"]),
    prior: verifyPrior,
    higherIsBetter: true,
    metricName: "Verified after edit",
    windowMode,
  });
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "verified_rate",
    numKey: "verified_tasks",
    denKey: "edited_source_tasks",
    minDen: minRateN,
    higherIsBetter: true,
  });
  return (
    <article className="highlight-card" data-state={shiftCardState(shift.tone)}>
      <div className="highlight-head">
        <span className="highlight-kicker">Verify discipline</span>
        <ShiftTagBadge badge={shift} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <i
            className="verif-card-swatch"
            style={{ background: "var(--color-theme-verification)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Share of source-editing tasks with a passing verification check after the final edit. Higher is better ↑."
          >
            <span tabIndex={0}>Verified after edit</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(selectedRate)}
        <HeroDelta
          current={maybe(trend?.["recent_verify_rate"]) ?? selectedRate}
          prior={verifyPrior}
          direction="higher"
          windowLabel={wl.compareShort}
        />
      </div>
      <HighlightMetaRows
        rows={[
          {
            label: wl.priorShort,
            value: priorDeltaText(selectedRate, verifyPrior),
          },
          {
            label: "Base",
            value:
              edited > 0
                ? formatRatioBase(num(kpi["verified_tasks"]), edited, "edited")
                : "—",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        unit="edited tasks"
        activeHarness={activeHarness}
        minDen={minRateN}
      />
    </article>
  );
}

function PostEditDiffCard({
  kpiRows,
  kpi,
  activeHarness,
  minRateN,
  wl,
}: {
  kpiRows: Row[];
  kpi: Row;
  activeHarness: Harness | "";
  minRateN: number;
  wl: WindowBaselineLabels;
}) {
  const edited = num(kpi["edited_source_tasks"]);
  const diffChecked = num(kpi["post_edit_vcs_diff"]);
  const unchecked = Math.max(0, edited - diffChecked);
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "vcs_diff_rate",
    numKey: "post_edit_vcs_diff",
    denKey: "edited_source_tasks",
    minDen: minRateN,
    higherIsBetter: true,
  });
  return (
    <article className="highlight-card" data-tone="opportunity">
      <div className="highlight-head">
        <span className="highlight-kicker">Diff review</span>
        <HoverTip
          align="right"
          underline={false}
          tip={`Share of source-editing tasks running a post-edit VCS diff check (selected range). Higher is better ↑. No ${wl.priorShort.toLowerCase()} comparator is tracked yet.`}
        >
          <span className="highlight-tag" tabIndex={0}>
            <span
              className="highlight-dot highlight-dot-ok verif-dot-positive"
              aria-hidden="true"
            />
            Higher ↑
          </span>
        </HoverTip>
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <i
            className="verif-card-swatch"
            style={{ background: "var(--color-cat-1)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="left"
            tip="Share of source-editing tasks where the agent inspected the version-control diff after editing. Higher indicates more review activity ↑."
          >
            <span tabIndex={0}>Post-edit diff</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(maybe(kpi["vcs_diff_rate"] ?? kpi["post_edit_diff_rate"]))}
        <HeroDelta
          current={null}
          prior={null}
          direction="higher"
          windowLabel={wl.compareShort}
        />
      </div>
      <HighlightMetaRows
        rows={[
          {
            label: "Base",
            value:
              edited > 0 ? formatRatioBase(diffChecked, edited, "edited") : "—",
          },
          {
            label: "No diff",
            value: edited > 0 ? plural(unchecked, "edited task") : "—",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        unit="edited tasks"
        activeHarness={activeHarness}
        minDen={minRateN}
      />
    </article>
  );
}

function GateBypassesCard({
  kpiRows,
  kpi,
  trend,
  activeHarness,
  minRateN,
  windowMode,
  wl,
}: {
  kpiRows: Row[];
  kpi: Row;
  trend: Row | undefined;
  activeHarness: Harness | "";
  minRateN: number;
  windowMode?: WindowMode | undefined;
  wl: WindowBaselineLabels;
}) {
  const tasks = num(kpi["tasks"]);
  const selectedRate = maybe(kpi["gate_bypass_rate"]);
  const bypassPrior = maybe(trend?.["prior_gate_bypass_rate"]);
  const shift = classifySecondaryShift({
    recent: maybe(trend?.["recent_gate_bypass_rate"]),
    prior: bypassPrior,
    higherIsBetter: false,
    metricName: "Gate bypasses",
    windowMode,
  });
  const pockets = pickHarnessPockets({
    kpiRows,
    rateKey: "gate_bypass_rate",
    numKey: "gate_bypass_tasks",
    denKey: "tasks",
    minDen: minRateN,
    higherIsBetter: false,
  });
  return (
    <article className="highlight-card" data-state={shiftCardState(shift.tone)}>
      <div className="highlight-head">
        <span className="highlight-kicker">Guardrails</span>
        <ShiftTagBadge badge={shift} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <i
            className="verif-card-swatch"
            style={{ background: "var(--color-cat-4)" }}
            aria-hidden="true"
          />
          <HoverTip
            align="right"
            tip="Share of root tasks using flags (such as --no-verify) that bypass pre-commit or quality gates. Lower is better ↓."
          >
            <span tabIndex={0}>Gate bypasses</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(selectedRate)}
        <HeroDelta
          current={maybe(trend?.["recent_gate_bypass_rate"]) ?? selectedRate}
          prior={bypassPrior}
          direction="lower"
          align="right"
          windowLabel={wl.compareShort}
        />
      </div>
      <HighlightMetaRows
        rows={[
          {
            label: wl.priorShort,
            value: priorDeltaText(selectedRate, bypassPrior),
          },
          {
            label: "Base",
            value:
              tasks > 0
                ? formatRatioBase(
                    num(kpi["gate_bypass_tasks"]),
                    tasks,
                    "root tasks",
                  )
                : "—",
          },
        ]}
      />
      <HarnessPocketFooter
        pockets={pockets}
        unit="tasks"
        activeHarness={activeHarness}
        minDen={minRateN}
      />
    </article>
  );
}

function VerificationHighlights({
  kpiRows,
  kpi,
  trend,
  activeHarness,
  minRateN,
  windowMode,
  wl,
}: {
  kpiRows: Row[];
  kpi: Row;
  trend: Row | undefined;
  activeHarness: Harness | "";
  minRateN: number;
  windowMode?: WindowMode | undefined;
  wl: WindowBaselineLabels;
}) {
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4"
      dataZone="head"
      dataQ="Q4 Q5 Q6"
      ariaLabel="Verification highlights"
    >
      <AbandonedRedCard
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        activeHarness={activeHarness}
        minRateN={minRateN}
        wl={wl}
      />
      <VerifiedAfterEditCard
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        activeHarness={activeHarness}
        minRateN={minRateN}
        windowMode={windowMode}
        wl={wl}
      />
      <PostEditDiffCard
        kpiRows={kpiRows}
        kpi={kpi}
        activeHarness={activeHarness}
        minRateN={minRateN}
        wl={wl}
      />
      <GateBypassesCard
        kpiRows={kpiRows}
        kpi={kpi}
        trend={trend}
        activeHarness={activeHarness}
        minRateN={minRateN}
        windowMode={windowMode}
        wl={wl}
      />
    </HighlightsStrip>
  );
}

const dailyDeltaClass = (
  diff: number,
  higherIsBetter: boolean,
  trendState?: TrendState,
): string => {
  if (
    trendState === "persistent_flat" ||
    trendState === "insufficient_history"
  ) {
    return "daily-stat-flat";
  }
  if (Math.abs(diff) < 0.3) return "daily-stat-flat";
  const good = higherIsBetter ? diff > 0 : diff < 0;
  return good ? "daily-stat-good" : "daily-stat-bad";
};

function renderTrackRateStat(opts: {
  rows: Row[];
  valKey: string;
  nKey: string;
  prior: number | null;
  higherIsBetter: boolean;
  trendState?: TrendState;
}): ReactNode {
  const stats = computeDailyRateStat(opts.rows, opts.valKey, opts.nKey);
  if (!stats) return null;
  const diff =
    opts.prior !== null ? displayedDiffPp(stats.avg, opts.prior) : null;
  return (
    <>
      <strong className="daily-stat-val">{fmtPct(stats.avg)}</strong>
      {diff !== null && (
        <span
          className={dailyDeltaClass(
            diff,
            opts.higherIsBetter,
            opts.trendState,
          )}
        >
          {fmtSignedPp(diff)} vs prior
        </span>
      )}
      {stats.peakDay && (
        <span className="daily-stat-peak">
          · Peak {fmtPct(stats.peakVal)} ({fmtShortIsoDay(stats.peakDay)})
        </span>
      )}
    </>
  );
}

function renderTrackVolStat(
  rows: Row[],
  keys: readonly string[],
): { avg: number | null; stat: ReactNode } {
  const s = computeDailyVolumeStat(rows, keys);
  if (!s) return { avg: null, stat: null };
  return {
    avg: s.avg,
    stat: (
      <>
        <strong className="daily-stat-val">{fmtCount(s.total)} total</strong>
        <span className="daily-stat-peak">
          · {fmtCount(Math.round(s.avg))}/day avg
          {s.peakDay
            ? ` · Peak ${fmtCount(s.peakVal)} (${fmtShortIsoDay(s.peakDay)})`
            : ""}
        </span>
      </>
    ),
  };
}

function VerificationTabBar({
  active,
  onSelect,
  scopeText,
  scopeTip,
}: {
  active: VerificationViewTab;
  onSelect: (tab: VerificationViewTab) => void;
  scopeText: string;
  scopeTip: ReactNode;
}) {
  const moveToTab = (next: VerificationViewTab) => {
    onSelect(next);
    if (typeof document !== "undefined") {
      document.getElementById(`verif-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = ALL_VERIFICATION_TABS.indexOf(active);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveToTab(
        ALL_VERIFICATION_TABS[(idx + 1) % ALL_VERIFICATION_TABS.length]!,
      );
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveToTab(
        ALL_VERIFICATION_TABS[
          (idx - 1 + ALL_VERIFICATION_TABS.length) %
            ALL_VERIFICATION_TABS.length
        ]!,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveToTab("projects");
    } else if (event.key === "End") {
      event.preventDefault();
      moveToTab("daily");
    }
  };
  const tabs: { id: VerificationViewTab; label: string }[] = [
    { id: "projects", label: "Verification map" },
    { id: "depth", label: "Depth & adoption" },
    { id: "guardrails", label: "Guardrails & audits" },
    { id: "daily", label: "Daily trajectories" },
  ];
  return (
    <div className="verif-toolbar" data-zone="filters" data-q="Q4 Q5 Q6">
      <div
        className="section-tabs"
        role="tablist"
        aria-label="Verification lenses"
        onKeyDown={onKeyDown}
      >
        {tabs.map((tab) => {
          const selected = active === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`verif-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`verif-tabpanel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={selected ? "section-tab active" : "section-tab"}
              onClick={() => onSelect(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <span className="toolbar-scope-note">
        <HoverTip align="right" tip={scopeTip}>
          <span tabIndex={0}>{scopeText}</span>
        </HoverTip>
      </span>
    </div>
  );
}

function scopeDisplayText(filters: Filters) {
  return shortRangeLabel(filters);
}

function DailyRatesTopBar({
  hasBaseline,
  showLow,
  showGap,
  minRateN,
  priorAvgLabel,
  syncRow,
}: {
  hasBaseline: boolean;
  showLow: boolean;
  showGap: boolean;
  minRateN: number;
  priorAvgLabel: string;
  syncRow: Row | undefined;
}) {
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        {hasBaseline && (
          <span>
            <i className="key-line dotted daily-key-ref" aria-hidden="true" />
            {priorAvgLabel}
          </span>
        )}
        {showLow && (
          <span>
            <i className="key-hollow-diamond" aria-hidden="true" />
            Low sample (&lt; {minRateN})
          </span>
        )}
        {showGap && (
          <span>
            <i className="key-line dashed daily-key-gap" aria-hidden="true" />
            Idle bridge
          </span>
        )}
      </div>
      <div className="pm-readout" aria-live="polite">
        {syncRow ? (
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtCount(num(syncRow["edited_source_tasks"]))} edited ·{" "}
            {fmtPct(maybe(syncRow["verify_rate"]))} verified ·{" "}
            {fmtPct(maybe(syncRow["vcs_diff_rate"]))} diff ·{" "}
            {fmtPct(maybe(syncRow["abandoned_red_rate"]))} red (
            {fmtCount(num(syncRow["tasks"]))} tasks)
          </>
        ) : (
          <span className="aa-drag-sub">
            Hover any day to cross-inspect rates and guardrail activity
          </span>
        )}
      </div>
    </div>
  );
}

function DailyActivityTopBar({
  dailyRates,
  syncRow,
  policyMissing,
}: {
  dailyRates: Row[];
  syncRow: Row | undefined;
  policyMissing: boolean;
}) {
  const totalVerifyCalls = dailyRates.reduce(
    (s, r) => s + num(r["verify_calls"]),
    0,
  );
  const totalBypasses = dailyRates.reduce(
    (s, r) => s + num(r["gate_bypasses"]),
    0,
  );
  const totalDenials = dailyRates.reduce(
    (s, r) => s + num(r["policy_blocked_calls"]),
    0,
  );
  const denialSummary = policyMissing ? (
    <>Policy denials: Not applicable</>
  ) : (
    <>
      <strong>{fmtCount(totalDenials)}</strong> denials
    </>
  );
  return (
    <div className="pm-top-bar">
      <div className="aa-dot-legend">
        <span>
          <i style={{ background: "var(--color-theme-verification)" }} />
          Verification calls
        </span>
        <span>
          <i style={{ background: "var(--color-cat-4)" }} />
          Gate bypasses
        </span>
        <span>
          <i style={{ background: "var(--color-text-2)" }} />
          Policy denials
        </span>
        <span>
          <i className="key-line dotted daily-key-ref" aria-hidden="true" />
          Daily avg
        </span>
      </div>
      <div className="pm-readout" aria-live="polite">
        {syncRow ? (
          <>
            <strong>{fmtShortIsoDay(String(syncRow["day"] ?? ""))}</strong> ·{" "}
            {fmtCount(num(syncRow["verify_calls"]))} verify calls ·{" "}
            {fmtCount(num(syncRow["gate_bypasses"]))} bypass calls ·{" "}
            {policyMissing
              ? "Policy denials: Not applicable"
              : `${fmtCount(num(syncRow["policy_blocked_calls"]))} denials`}
          </>
        ) : (
          <>
            <strong>{fmtCount(totalVerifyCalls)}</strong> verify calls ·{" "}
            <strong>{fmtCount(totalBypasses)}</strong> bypass calls ·{" "}
            {denialSummary}
          </>
        )}
      </div>
    </div>
  );
}

const bucketScopeText = (filters: Filters): string => {
  if (filters.project_bucket) return filters.project_bucket;
  if (filters.bucket_class && filters.bucket_class !== "all") {
    return bucketClassLabel(filters.bucket_class);
  }
  return "All categories";
};

const priorRef = (value: number | null) =>
  value !== null ? { value, label: `Prior ${fmtPct(value)}` } : undefined;

const avgDayRef = (avg: number | null) =>
  avg !== null
    ? { value: avg, label: `Avg ${fmtCount(Math.round(avg))}/d` }
    : undefined;

function buildDailyModel(data: Record<string, Row[]>, minRateN: number) {
  const dailyRates: Row[] = (data["daily"] ?? []).map((row) => ({
    ...row,
    verify_rate_n: num(row["edited_source_tasks"]),
    vcs_diff_rate_n: num(row["edited_source_tasks"]),
    abandoned_red_rate_n: num(row["tasks"]),
  }));
  const trend = data["trend"]?.[0];
  const verifyPrior = maybe(trend?.["prior_verify_rate"]);
  const abandonedPrior = maybe(trend?.["prior_rate"]);
  const abandonedMax = niceRateMax(
    [
      ...dailyRates.map((r) => num(r["abandoned_red_rate"])),
      ...(abandonedPrior !== null ? [abandonedPrior] : []),
    ],
    5,
  );
  return {
    dailyRates,
    trend,
    verifyPrior,
    abandonedPrior,
    abandonedMax,
    showLow: hasDailyLowSample(dailyRates, minRateN),
    showGap: hasDailyGap(dailyRates),
    hasBaseline: verifyPrior !== null || abandonedPrior !== null,
    verifyVol: renderTrackVolStat(dailyRates, ["verify_calls"]),
    guardVol: renderTrackVolStat(dailyRates, [
      "gate_bypasses",
      "policy_blocked_calls",
    ]),
  };
}

function VerificationDailyPanel({
  daily,
  tasks,
  unfilteredTasks,
  minRateN,
  comparatorText,
  wl,
  abandonedTrendState,
  policyMissing,
  syncDay,
  onHoverDay,
}: {
  daily: ReturnType<typeof buildDailyModel>;
  tasks: number;
  unfilteredTasks: number | null;
  minRateN: number;
  comparatorText: string;
  wl: WindowBaselineLabels;
  abandonedTrendState: TrendState;
  policyMissing: boolean;
  syncDay: string | null;
  onHoverDay: (day: string | null) => void;
}) {
  const syncRow = syncDay
    ? daily.dailyRates.find((r) => String(r["day"] ?? "") === syncDay)
    : undefined;
  return (
    <div
      id="verif-tabpanel-daily"
      role="tabpanel"
      aria-labelledby="verif-tab-daily"
      className="section-tabpanel"
    >
      <Section zone="series" dataQ="Q4" hideContributors>
        <Panel
          title="Daily verification rates"
          titleTip={`Daily verified-after-edit, post-edit diff, and abandoned red rates with ${wl.priorShort.toLowerCase()} baselines (UTC days).`}
          source="daily"
          signals={[
            "verification.depth",
            "verification.post_edit_diff",
            "verification.abandoned_red",
          ]}
          span={12}
          zone="series"
          dataQ="Q4"
          hideContributors
          scope={{ filtered: tasks, unfiltered: unfilteredTasks }}
          chartGuide={dailyRatesGuide(wl)}
          infoExtra={
            <ul className="popover-bullets">
              <li>
                <strong>Verified &amp; diff bases:</strong> divided by daily
                root tasks that edited source code.
              </li>
              <li>
                <strong>Abandoned red base:</strong> divided by all daily root
                tasks in the active scope.
              </li>
              <li>
                <strong>Comparator baseline:</strong> {comparatorText}.
              </li>
            </ul>
          }
        >
          <DailyRatesTopBar
            hasBaseline={daily.hasBaseline}
            showLow={daily.showLow}
            showGap={daily.showGap}
            minRateN={minRateN}
            priorAvgLabel={wl.priorAvg}
            syncRow={syncRow}
          />
          <div className="daily-track-stack">
            <DailyChart
              rows={daily.dailyRates}
              series={VERIFY_SERIES}
              seriesKind="rate"
              height={148}
              max={100}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={onHoverDay}
              markers={{ minN: minRateN }}
              format={(value) => fmtPct(value, 0)}
              trackSwatch="var(--color-theme-verification)"
              trackTitle="Verified after edit (0–100%)"
              trackStat={renderTrackRateStat({
                rows: daily.dailyRates,
                valKey: "verify_rate",
                nKey: "verify_rate_n",
                prior: daily.verifyPrior,
                higherIsBetter: true,
              })}
              polarityHint="Higher is better ↑"
              baselineRef={priorRef(daily.verifyPrior)}
            />
            <DailyChart
              rows={daily.dailyRates}
              series={DIFF_SERIES}
              seriesKind="rate"
              height={148}
              max={100}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={onHoverDay}
              markers={{ minN: minRateN }}
              format={(value) => fmtPct(value, 0)}
              trackSwatch="var(--color-cat-1)"
              trackTitle="Post-edit VCS diff (0–100%)"
              trackStat={renderTrackRateStat({
                rows: daily.dailyRates,
                valKey: "vcs_diff_rate",
                nKey: "vcs_diff_rate_n",
                prior: null,
                higherIsBetter: true,
              })}
              polarityHint="Higher is better ↑"
            />
            <DailyChart
              rows={daily.dailyRates}
              series={ABANDONED_SERIES}
              seriesKind="rate"
              height={148}
              max={daily.abandonedMax}
              fixed
              areaFill
              hideLegend
              syncDay={syncDay}
              onHoverDay={onHoverDay}
              markers={{ minN: minRateN }}
              format={fmtRateAxis}
              trackSwatch="var(--color-cat-3)"
              trackTitle={`Abandoned red checks (0–${daily.abandonedMax}%)`}
              trackStat={renderTrackRateStat({
                rows: daily.dailyRates,
                valKey: "abandoned_red_rate",
                nKey: "abandoned_red_rate_n",
                prior: daily.abandonedPrior,
                higherIsBetter: false,
                trendState: abandonedTrendState,
              })}
              polarityHint="Lower is better ↓"
              baselineRef={priorRef(daily.abandonedPrior)}
            />
          </div>
        </Panel>

        <Panel
          title="Daily verification and guardrail activity"
          titleTip="Daily verification command volume and guardrail trigger counts across root tasks (UTC days)."
          source="daily"
          signals={[
            "guard.gate_bypass",
            "guard.policy_blocked",
            "verification.depth",
          ]}
          span={12}
          zone="series"
          dataQ="Q4 Q6"
          hideContributors
          chartGuide={DAILY_ACTIVITY_GUIDE}
          infoExtra={
            <ul className="popover-bullets">
              <li>
                <strong>Verification calls:</strong> shell commands classified
                as tests, linters, type checks, builds, or CI checks across root
                tasks.
              </li>
              <li>
                <strong>Guardrail events:</strong> daily sum of gate bypass
                commands and policy-blocked tool calls.
              </li>
            </ul>
          }
        >
          <DailyActivityTopBar
            dailyRates={daily.dailyRates}
            syncRow={syncRow}
            policyMissing={policyMissing}
          />
          <div className="daily-track-stack">
            <DailyChart
              rows={daily.dailyRates}
              series={VERIFY_CALLS_SERIES}
              seriesKind="volume"
              height={148}
              hideLegend
              syncDay={syncDay}
              onHoverDay={onHoverDay}
              format={fmtCount}
              trackSwatch="var(--color-theme-verification)"
              trackTitle="Daily verification calls"
              trackStat={daily.verifyVol.stat}
              baselineRef={avgDayRef(daily.verifyVol.avg)}
            />
            <DailyChart
              rows={daily.dailyRates}
              series={GUARDRAIL_CALLS_SERIES}
              seriesKind="volume"
              height={148}
              hideLegend
              syncDay={syncDay}
              onHoverDay={onHoverDay}
              format={fmtCount}
              trackSwatch="var(--color-cat-4)"
              trackTitle="Daily guardrail events (bypasses + denials)"
              trackStat={daily.guardVol.stat}
              baselineRef={avgDayRef(daily.guardVol.avg)}
            />
          </div>
        </Panel>
      </Section>
    </div>
  );
}

function VerificationActivePanel({
  activeTab,
  data,
  kpi,
  daily,
  tasks,
  unfilteredTasks,
  minRateN,
  comparatorText,
  wl,
  abandonedTrendState,
  policyMissing,
  syncDay,
  onHoverDay,
  initialSubTab,
}: {
  activeTab: VerificationViewTab;
  data: Record<string, Row[]>;
  kpi: Row;
  daily: ReturnType<typeof buildDailyModel>;
  tasks: number;
  unfilteredTasks: number | null;
  minRateN: number;
  comparatorText: string;
  wl: WindowBaselineLabels;
  abandonedTrendState: TrendState;
  policyMissing: boolean;
  syncDay: string | null;
  onHoverDay: (day: string | null) => void;
  initialSubTab?: AuditSubTab | undefined;
}) {
  if (activeTab === "daily") {
    return (
      <VerificationDailyPanel
        daily={daily}
        tasks={tasks}
        unfilteredTasks={unfilteredTasks}
        minRateN={minRateN}
        comparatorText={comparatorText}
        wl={wl}
        abandonedTrendState={abandonedTrendState}
        policyMissing={policyMissing}
        syncDay={syncDay}
        onHoverDay={onHoverDay}
      />
    );
  }
  if (activeTab === "depth") {
    return (
      <div
        id="verif-tabpanel-depth"
        role="tabpanel"
        aria-labelledby="verif-tab-depth"
        className="section-tabpanel"
      >
        <VerificationDepthSection data={data} kpi={kpi} />
      </div>
    );
  }
  if (activeTab === "projects") {
    return (
      <div
        id="verif-tabpanel-projects"
        role="tabpanel"
        aria-labelledby="verif-tab-projects"
        className="section-tabpanel"
      >
        <VerificationProjectsSection
          rows={data["by_project"] ?? []}
          policyMissing={policyMissing}
        />
      </div>
    );
  }
  return (
    <div
      id="verif-tabpanel-guardrails"
      role="tabpanel"
      aria-labelledby="verif-tab-guardrails"
      className="section-tabpanel"
    >
      <VerificationGuardrailsSection
        data={data}
        initialSubTab={initialSubTab}
      />
    </div>
  );
}

export default function Verification({
  data,
  initialTab,
  initialSubTab,
}: {
  data: Record<string, Row[]>;
  initialTab?: VerificationViewTab;
  initialSubTab?: AuditSubTab;
}) {
  const view = useView();
  const { minRateN, filters } = view;
  const [activeTab, setActiveTab] = useState<VerificationViewTab>(() =>
    readInitialTab(initialTab),
  );
  useSyncUrlParam("tab", ALL_VERIFICATION_TABS, setActiveTab);
  const [syncDay, setSyncDay] = useState<string | null>(null);
  const selectTab = (tab: VerificationViewTab) => {
    syncTabUrl(tab);
    setActiveTab(tab);
  };

  const kpiRows = data["kpi"] ?? [];
  const kpi = allRow(kpiRows);
  const tasks = num(kpi["tasks"]);
  const scopeRow = data["scope_totals"]?.[0];
  const unfilteredTasks = maybe(scopeRow?.["unfiltered_tasks"]);
  const policyMissing = notApplicable(view, ["guard.policy_blocked"]) !== null;
  const daily = buildDailyModel(data, minRateN);
  const abandonedTrendState = resolveTrendState(daily.trend);
  const comparator = comparatorWindowLabels(daily.trend, filters.window_mode);
  const wl = windowBaselineLabels(filters.window_mode);
  const comparatorText = comparatorWindowDetail(filters, comparator);
  const scopeTip = (
    <>
      <div>
        <strong>Selected range:</strong> {shortRangeLabel(filters)} ·{" "}
        {bucketScopeText(filters)} ({fmtCount(tasks)} root tasks)
      </div>
      <div>
        <strong>Trend gate:</strong> {comparatorText} (
        {fmtCount(num(daily.trend?.["recent_tasks"]))} recent tasks across{" "}
        {fmtCount(num(daily.trend?.["active_days"]))} active days)
      </div>
    </>
  );
  const showAntigravityNote =
    filters.harness === "" || filters.harness === "antigravity-cli";

  return (
    <>
      <VerificationHighlights
        kpiRows={kpiRows}
        kpi={kpi}
        trend={daily.trend}
        activeHarness={filters.harness}
        minRateN={minRateN}
        windowMode={filters.window_mode}
        wl={wl}
      />

      <VerificationTabBar
        active={activeTab}
        onSelect={selectTab}
        scopeText={scopeDisplayText(filters)}
        scopeTip={scopeTip}
      />

      <CoverageCaveatStrip
        signals={[
          "verification.depth",
          "guard.policy_blocked",
          "guard.decisions",
          "verification.hooks",
        ]}
        extraNotes={
          showAntigravityNote
            ? [
                "Antigravity CLI OTel tool logs omit raw shell exit codes (verification depth uses observed tool status)",
              ]
            : []
        }
      />

      <VerificationActivePanel
        activeTab={activeTab}
        data={data}
        kpi={kpi}
        daily={daily}
        tasks={tasks}
        unfilteredTasks={unfilteredTasks}
        minRateN={minRateN}
        comparatorText={comparatorText}
        wl={wl}
        abandonedTrendState={abandonedTrendState}
        policyMissing={policyMissing}
        syncDay={syncDay}
        onHoverDay={setSyncDay}
        initialSubTab={initialSubTab}
      />
    </>
  );
}
