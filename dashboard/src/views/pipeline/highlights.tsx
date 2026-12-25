import type { KeyboardEvent, ReactNode } from "react";
import type { Row } from "../../contracts";
import {
  HighlightsStrip,
  HoverTip,
  isPlainClick,
  ThemeIconBadge,
  useView,
} from "../../components";
import { clampFiltersForView } from "../../app-state";
import { allRow, fmtCount, fmtPct, maybe, num, plural } from "../../format";
import {
  displayHarnessName,
  EXCLUDED_COVERAGE_STATES,
  firstRow,
  fmtCompactUtcRange,
  fmtLag,
  fmtShortIsoDay,
  PIPELINE_TABS,
  rowsOf,
  sanitizationSummaryRow,
  summarizeDailyIngest,
  summarizeLoaderIssues,
  summarizeSpools,
  type LookupSubTab,
  type PipelineData,
  type PipelineTab,
} from "./model";
import { coverageHref } from "./coverage-model";

export function StatusBadge({
  tone,
  mark,
  label,
}: {
  tone: "good" | "warning" | "stray" | "critical" | "neutral";
  mark?: string | undefined;
  label: string;
}) {
  return (
    <span className={`pl-badge pl-badge-${tone}`}>
      {mark && (
        <span className="pl-badge-glyph" aria-hidden="true">
          {mark}
        </span>
      )}
      <span>{label}</span>
    </span>
  );
}

export type HighlightDotTone =
  "ok" | "warn" | "bad" | "context" | "models" | "neutral";

export function HighlightTag({
  dot,
  label,
  onClick,
  title,
}: {
  dot: HighlightDotTone;
  label: string;
  onClick?: (() => void) | undefined;
  title?: string | undefined;
}) {
  if (onClick) {
    return (
      <button
        type="button"
        className="highlight-tag highlight-tag-btn"
        title={title}
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
      >
        <span
          className={`highlight-dot highlight-dot-${dot}`}
          aria-hidden="true"
        />
        {label}
      </button>
    );
  }
  return (
    <span className="highlight-tag" title={title}>
      <span
        className={`highlight-dot highlight-dot-${dot}`}
        aria-hidden="true"
      />
      {label}
    </span>
  );
}

function CardRow({
  label,
  value,
  tone,
  tip,
  tipAlign = "left",
}: {
  label: string;
  value: ReactNode;
  tone?: "good" | "warn" | "bad" | undefined;
  tip?: ReactNode;
  tipAlign?: "left" | "right";
}) {
  const cls = tone ? `highlight-meta-dd pl-dd-${tone}` : "highlight-meta-dd";
  return (
    <div className="highlight-dl-row">
      <dt className="highlight-meta-dt">
        {tip ? (
          <HoverTip align={tipAlign} underline tip={tip}>
            <span tabIndex={0}>{label}</span>
          </HoverTip>
        ) : (
          label
        )}
      </dt>
      <dd className={cls}>{value}</dd>
    </div>
  );
}

function lagDisplay(missingFacts: number, maxLag: number | null) {
  if (missingFacts > 0) {
    return { text: `${fmtCount(missingFacts)} missing`, tone: "bad" as const };
  }
  if (maxLag === null) return { text: "—", tone: undefined };
  return {
    text: `${fmtLag(maxLag)} (≤ 1 h ok)`,
    tone: maxLag > 3600 ? ("warn" as const) : undefined,
  };
}

function loadersFreshnessTagSpec(
  failingLoaders: number,
  spoolExceptions: number,
  missingFacts: number,
  maxLag: number | null,
): { dot: HighlightDotTone; label: string; clickable: boolean } {
  if (
    failingLoaders > 0 ||
    spoolExceptions > 0 ||
    missingFacts > 0 ||
    (maxLag !== null && maxLag > 21600)
  ) {
    return { dot: "bad", label: "Inspect", clickable: true };
  }
  if (maxLag !== null && maxLag > 3600) {
    return { dot: "warn", label: "Delayed", clickable: true };
  }
  return { dot: "ok", label: "Healthy", clickable: false };
}

function LoadersHighlightCard({
  data,
  onOpenLookup,
}: {
  data: PipelineData;
  onOpenLookup: (sub: LookupSubTab) => void;
}) {
  const loaderSummary = firstRow(data, "loader_summary");
  const ok = num(loaderSummary["ok"]);
  const total = num(loaderSummary["total"]);
  const loaderIssues = summarizeLoaderIssues(data);
  const spools = summarizeSpools(data);
  const freshSummary = firstRow(data, "freshness_summary");
  const missingFacts = num(freshSummary["missing_facts"]);
  const maxLag = maybe(freshSummary["max_lag_seconds"]);
  const lag = lagDisplay(missingFacts, maxLag);
  const tagSpec = loadersFreshnessTagSpec(
    loaderIssues.failing,
    spools.exceptions,
    missingFacts,
    maxLag,
  );
  const spoolText =
    spools.reporting > 0
      ? `${fmtCount(spools.reporting)} spool hosts`
      : "No reporting hosts";
  const heartbeatText =
    spools.maxAge === null
      ? "—"
      : `${fmtLag(spools.maxAge)} (${fmtCount(spools.pending)} queued)`;
  const lookupTarget: LookupSubTab =
    loaderIssues.failing > 0 || missingFacts > 0 ? "loaders" : "spools";

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Loaders &amp; freshness</span>
        <HighlightTag
          dot={tagSpec.dot}
          label={tagSpec.label}
          title={
            tagSpec.clickable
              ? "Open Telemetry lookup to inspect loader or spool health"
              : undefined
          }
          onClick={
            tagSpec.clickable ? () => onOpenLookup(lookupTarget) : undefined
          }
        />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme="pipeline" />
          <HoverTip
            align="left"
            tip="Scheduled telemetry loaders meeting their freshness threshold out of all monitored loaders. Higher is better ↑."
          >
            <span tabIndex={0}>Scheduled refresh</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {total > 0 ? `${fmtCount(ok)} / ${fmtCount(total)}` : "—"}
        <span className="highlight-hero-unit">loaders on schedule</span>
      </div>
      <dl className="highlight-meta-dl">
        <CardRow
          label="Hook spools"
          value={spoolText}
          tone={spools.healthy ? undefined : "bad"}
          tip="Reporting hosts streaming activity hooks into SigNoz and the facts store (not harness-filtered)."
        />
        <CardRow
          label="Max fact lag (24h)"
          value={lag.text}
          tone={lag.tone}
          tip="Maximum timestamp gap between raw SigNoz telemetry and loaded facts across active streams in the last 24h (lower is better; <= 1 h healthy, > 6 h critical)."
        />
      </dl>
      <dl className="highlight-dl">
        <CardRow
          label="Spool heartbeat"
          value={heartbeatText}
          tip="Age of the oldest reporting hook-spool host heartbeat (lower is fresher; 0 queued events is healthy)."
        />
        <CardRow
          label="Lookup"
          value={
            <button
              type="button"
              className="view-link pl-card-action"
              onClick={() => onOpenLookup("loaders")}
            >
              {loaderIssues.actionLabel}
            </button>
          }
        />
      </dl>
    </article>
  );
}

function parityTagSpec(
  total: number,
  sourceMismatches: number,
  hasHookGap: boolean,
): { dot: HighlightDotTone; label: string } {
  if (total === 0) {
    return { dot: "neutral", label: "Idle" };
  }
  if (sourceMismatches > 0) {
    return { dot: "warn", label: "Mismatch" };
  }
  if (hasHookGap) {
    return { dot: "warn", label: "Hook gap" };
  }
  return { dot: "ok", label: "Aligned" };
}

function findHookOtelGap(data: PipelineData): string | null {
  const rows = rowsOf(data, "hook_otel_parity").filter(
    (r) =>
      String(r["harness"] ?? "") !== "" &&
      r["parity_applicability"] === "applicable" &&
      maybe(r["parity_rate"]) !== null &&
      (maybe(r["parity_rate"]) as number) < 90,
  );
  if (rows.length === 0) return null;
  const worst = rows.toSorted(
    (a, b) =>
      (maybe(a["parity_rate"]) ?? 100) - (maybe(b["parity_rate"]) ?? 100),
  )[0]!;
  return `${displayHarnessName(worst["harness"])} ${fmtPct(maybe(worst["parity_rate"]))}`;
}

function renderMismatchSummary(mismatches: Row[]): ReactNode {
  if (mismatches.length === 0) return "None";
  const fullNames = mismatches
    .map((r) => displayHarnessName(r["harness"]))
    .join(", ");
  const compact =
    mismatches.length === 1
      ? fullNames
      : `${displayHarnessName(mismatches[0]!["harness"])} +${fmtCount(mismatches.length - 1)}`;
  return (
    <HoverTip align="right" underline={false} tip={fullNames}>
      <span className="pl-truncate" tabIndex={0}>
        {compact}
      </span>
    </HoverTip>
  );
}

function summarizeParityCard(data: PipelineData) {
  const parityRows = rowsOf(data, "parity");
  const matching = parityRows.filter((row) => num(row["ok"]) === 1).length;
  const mismatches = parityRows.filter((row) => num(row["ok"]) !== 1);
  const hostAll = allRow(data["host_parity"]);
  const hostRate = maybe(hostAll["fill_rate"]);
  const recomb = rowsOf(data, "recombination");
  const recombOk = recomb.filter((row) => Boolean(row["ok"])).length;
  const hookGap = findHookOtelGap(data);
  return {
    parityTotal: parityRows.length,
    matching,
    mismatches,
    hookGap,
    hasParityIssue: mismatches.length > 0 || hookGap !== null,
    spec: parityTagSpec(parityRows.length, mismatches.length, hookGap !== null),
    hostText:
      hostRate === null
        ? "—"
        : `${fmtPct(hostRate)} (${fmtCount(num(hostAll["distinct_hosts"]))} hosts)`,
    recombText:
      recomb.length > 0
        ? `${fmtCount(recombOk)} / ${fmtCount(recomb.length)} checks`
        : "—",
    recombBad: recombOk < recomb.length,
  };
}

function ParityHighlightCard({
  data,
  onOpenLookup,
}: {
  data: PipelineData;
  onOpenLookup: (sub: LookupSubTab) => void;
}) {
  const s = summarizeParityCard(data);
  const openParity = () => onOpenLookup("parity");

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Parity checks</span>
        <HighlightTag
          dot={s.spec.dot}
          label={s.spec.label}
          title={s.hasParityIssue ? "Open Parity lookup tables" : undefined}
          onClick={s.hasParityIssue ? openParity : undefined}
        />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme="verification" />
          <HoverTip
            align="left"
            tip="Checks whether raw telemetry row counts agree with the facts store across monitored harnesses."
          >
            <span tabIndex={0}>Raw vs. facts</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {s.parityTotal > 0
          ? `${fmtCount(s.matching)} / ${fmtCount(s.parityTotal)}`
          : "—"}
        <span className="highlight-hero-unit">harnesses match</span>
      </div>
      <dl className="highlight-meta-dl">
        <CardRow
          label="Host attribution"
          value={s.hostText}
          tip="Share of selected-window tool calls carrying a host name (populated via logs and hooks; distinct from raw OTel span host.name checks in doctor; >= 95% healthy)."
        />
        <CardRow
          label="Recombination"
          value={s.recombText}
          tone={s.recombBad ? "bad" : undefined}
          tip="Verifies direct All-harness totals equal the sum of per-harness totals across 5 fact tables (ignores harness filter)."
        />
      </dl>
      <dl className="highlight-dl">
        <CardRow
          label="Source mismatch"
          value={renderMismatchSummary(s.mismatches)}
          tone={s.mismatches.length > 0 ? "warn" : "good"}
        />
        <CardRow
          label={s.hookGap ? "Hook-OTel gap" : "Lookup"}
          value={
            <button
              type="button"
              className="view-link pl-card-action"
              onClick={openParity}
            >
              {s.hookGap ? `${s.hookGap} →` : "Parity tables →"}
            </button>
          }
        />
      </dl>
    </article>
  );
}

function coverageTagSpec(
  totalCells: number,
  unexplained: number,
): { dot: HighlightDotTone; label: string } {
  if (totalCells === 0) {
    return { dot: "neutral", label: "No data" };
  }
  if (unexplained === 0) {
    return { dot: "ok", label: "Clean" };
  }
  return {
    dot: "bad",
    label: `${fmtCount(unexplained)} unexpl.`,
  };
}

function CoverageHighlightCard({ data }: { data: PipelineData }) {
  const { filters, viewHref, navigate } = useView();
  const openCoverage = (state: "unexplained" | "no events") => {
    const next = clampFiltersForView(filters, "pipeline/coverage");
    navigate(coverageHref(viewHref, next, state), next);
  };
  const rows = rowsOf(data, "coverage");
  const summary = firstRow(data, "coverage_summary");
  const totalCells = num(summary["cells"]) || rows.length;
  const unexplained = num(summary["unexplained"]);
  const healthy = rows.filter((r) => r["state"] === "healthy").length;
  const noEvents = rows.filter(
    (r) => r["state"] === "no events" || r["state"] === "idle",
  ).length;
  const applicable = rows.filter(
    (r) => !EXCLUDED_COVERAGE_STATES.has(String(r["state"] ?? "")),
  ).length;
  const excludedCount = Math.max(0, totalCells - applicable);
  const healthyPct = applicable > 0 ? (100 * healthy) / applicable : null;
  const spec = coverageTagSpec(totalCells, unexplained);

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Signal coverage</span>
        <HighlightTag dot={spec.dot} label={spec.label} />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme="tools" />
          <HoverTip
            align="left"
            tip="Share of applicable signal-by-harness pairs with healthy telemetry capture. Higher is better ↑."
          >
            <span tabIndex={0}>Route matrix</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {fmtPct(healthyPct)}
        <span className="highlight-hero-unit">applicable (higher better)</span>
      </div>
      <dl className="highlight-meta-dl">
        <CardRow
          label="Healthy cells"
          value={
            applicable > 0
              ? `${fmtCount(healthy)} / ${fmtCount(applicable)} cells`
              : "—"
          }
          tip={`${fmtCount(excludedCount)} of ${fmtCount(totalCells)} cells are not applicable, not emitted, or not in use.`}
        />
        <CardRow
          label="Unexplained"
          value={
            unexplained > 0 ? (
              <a
                className="view-link pl-link"
                href={coverageHref(viewHref, filters, "unexplained")}
                onClick={(event) => {
                  if (!isPlainClick(event)) return;
                  event.preventDefault();
                  openCoverage("unexplained");
                }}
              >
                {plural(unexplained, "cell")} →
              </a>
            ) : (
              "0 cells"
            )
          }
          tone={unexplained > 0 ? "bad" : "good"}
        />
      </dl>
      <dl className="highlight-dl">
        <CardRow
          label="No events"
          value={
            noEvents > 0 ? (
              <a
                className="view-link pl-link"
                href={coverageHref(viewHref, filters, "no events")}
                onClick={(event) => {
                  if (!isPlainClick(event)) return;
                  event.preventDefault();
                  openCoverage("no events");
                }}
              >
                {plural(noEvents, "cell")} →
              </a>
            ) : (
              "0 cells"
            )
          }
          tip="Expected routes with zero events in the selected window (normal for rare events)."
        />
        <CardRow
          label="Not applicable"
          value={`${fmtCount(excludedCount)} of ${fmtCount(totalCells)} cells`}
          tip="Cells marked not applicable, not emitted, or not in use (excluded from the applicable denominator)."
        />
      </dl>
    </article>
  );
}

function formatIngestHygiene(data: PipelineData) {
  const daily = summarizeDailyIngest(rowsOf(data, "daily_rows"));
  const sanAll = sanitizationSummaryRow(data);
  const violations = num(sanAll["violations"]);
  const storedRows = num(sanAll["rows"]);
  const unroutedSummary = firstRow(data, "unrouted_summary");
  const unroutedNames = num(unroutedSummary["names"]);
  const unroutedRows = num(unroutedSummary["rows"]);
  const violationShare =
    storedRows > 0 ? (100 * violations) / storedRows : null;
  const violationShareText =
    violationShare === null
      ? "—"
      : violations > 0 && violationShare < 0.05
        ? "<0.1%"
        : fmtPct(violationShare);
  return {
    hasAlert: violations > 0,
    hero: daily.totalRows > 0 ? fmtCount(daily.totalRows) : "—",
    sanText:
      storedRows > 0
        ? `${fmtCount(violations)} (${violationShareText})`
        : "0 violations",
    sanTip: `Selected-window check across ${fmtCount(storedRows)} stored rows: ${fmtCount(num(sanAll["forbidden_keys"]))} dropped keys, ${fmtCount(num(sanAll["long_status"]))} status > 160 chars, ${fmtCount(num(sanAll["home_paths"]))} home paths.`,
    unroutedText:
      unroutedRows > 0
        ? `${fmtCount(unroutedRows)} (${fmtCount(unroutedNames)} names)`
        : "0 rows",
    peakText: daily.peakDay
      ? `${fmtShortIsoDay(daily.peakDay)} (${fmtCount(daily.peakRows)} rows)`
      : "—",
  };
}

function IngestHygieneHighlightCard({
  data,
  onSelectTab,
}: {
  data: PipelineData;
  onSelectTab: (tab: PipelineTab) => void;
}) {
  const info = formatIngestHygiene(data);

  const inspectHygiene = () => {
    onSelectTab("health");
    if (typeof document !== "undefined") {
      requestAnimationFrame(() => {
        document
          .getElementById("sanitization-audit")
          ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  };

  return (
    <article className="highlight-card">
      <div className="highlight-head">
        <span className="highlight-kicker">Ingest &amp; hygiene</span>
        <HighlightTag
          dot={info.hasAlert ? "bad" : "ok"}
          label={info.hasAlert ? "Hygiene alert" : "Clean"}
          title={info.hasAlert ? "Jump to sanitization audit" : undefined}
          onClick={info.hasAlert ? inspectHygiene : undefined}
        />
      </div>
      <div className="highlight-title">
        <span className="theme-label-inline">
          <ThemeIconBadge theme="context" />
          <HoverTip
            align="right"
            tip="Telemetry rows ingested during the selected window alongside sanitization and routing checks."
          >
            <span tabIndex={0}>Window ingest</span>
          </HoverTip>
        </span>
      </div>
      <div className="highlight-hero">
        {info.hero}
        <span className="highlight-hero-unit">rows ingested</span>
      </div>
      <dl className="highlight-meta-dl">
        <CardRow
          label="Sanitization (window)"
          value={info.sanText}
          tone={info.hasAlert ? "bad" : "good"}
          tip={info.sanTip}
          tipAlign="right"
        />
        <CardRow
          label="Unrouted rows"
          value={info.unroutedText}
          tip="Selected-window telemetry rows not claimed by a registered capture route or stray rule."
          tipAlign="right"
        />
      </dl>
      <dl className="highlight-dl">
        <CardRow label="Peak UTC day" value={info.peakText} />
        <CardRow
          label={info.hasAlert ? "Hygiene" : "Trend"}
          value={
            info.hasAlert ? (
              <button
                type="button"
                className="view-link pl-card-action"
                onClick={inspectHygiene}
              >
                Inspect hygiene →
              </button>
            ) : (
              <button
                type="button"
                className="view-link pl-card-action"
                onClick={() => onSelectTab("ingest")}
              >
                Daily ingest →
              </button>
            )
          }
        />
      </dl>
    </article>
  );
}

export function PipelineHighlights({
  data,
  onSelectTab,
  onOpenLookup,
}: {
  data: PipelineData;
  onSelectTab: (tab: PipelineTab) => void;
  onOpenLookup: (sub: LookupSubTab) => void;
}) {
  return (
    <HighlightsStrip
      className="highlights-strip highlights-strip-4 pl-highlights"
      dataZone="head"
      dataQ="Q25 Q26"
      ariaLabel="Pipeline health summary"
    >
      <LoadersHighlightCard data={data} onOpenLookup={onOpenLookup} />
      <ParityHighlightCard data={data} onOpenLookup={onOpenLookup} />
      <CoverageHighlightCard data={data} />
      <IngestHygieneHighlightCard data={data} onSelectTab={onSelectTab} />
    </HighlightsStrip>
  );
}

export function PipelineToolbar({
  activeTab,
  onSelectTab,
}: {
  activeTab: PipelineTab;
  onSelectTab: (tab: PipelineTab) => void;
}) {
  const { filters } = useView();
  const moveTab = (next: PipelineTab) => {
    onSelectTab(next);
    if (typeof document !== "undefined") {
      document.getElementById(`pipeline-tab-${next}`)?.focus();
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = PIPELINE_TABS.findIndex((t) => t.id === activeTab);
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveTab(PIPELINE_TABS[(idx + 1) % PIPELINE_TABS.length]!.id);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveTab(
        PIPELINE_TABS[(idx - 1 + PIPELINE_TABS.length) % PIPELINE_TABS.length]!
          .id,
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      moveTab(PIPELINE_TABS[0]!.id);
    } else if (event.key === "End") {
      event.preventDefault();
      moveTab(PIPELINE_TABS[PIPELINE_TABS.length - 1]!.id);
    }
  };

  const rangeLabel = fmtCompactUtcRange(filters.start, filters.end);

  return (
    <div
      className="pl-toolbar"
      data-zone="filters"
      data-q="Q25 Q26 Q27"
      role="region"
      aria-label="Pipeline sections"
    >
      <div
        className="section-tabs"
        role="tablist"
        aria-label="Pipeline views"
        onKeyDown={onKeyDown}
      >
        {PIPELINE_TABS.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`pipeline-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`pipeline-tabpanel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className={selected ? "section-tab active" : "section-tab"}
              onClick={() => onSelectTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="pl-toolbar-right">
        <span className="toolbar-scope-note">{rangeLabel}</span>
      </div>
    </div>
  );
}
