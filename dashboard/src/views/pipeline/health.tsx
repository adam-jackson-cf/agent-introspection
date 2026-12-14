import { Fragment, useState, type ReactNode } from "react";
import type { Harness, Row } from "../../contracts";
import {
  HoverTip,
  Panel,
  Section,
  useSelectedHarnesses,
  ViewLink,
} from "../../components";
import {
  compareNullableNumber,
  fmtCount,
  fmtPct,
  fmtSeconds,
  maybe,
  num,
  sanitizationSourceLabel,
} from "../../format";
import {
  buildCoverageByHarness,
  buildFreshnessByHarness,
  buildParityByHarness,
  displayHarnessName,
  firstRow,
  fmtLag,
  fmtPreciseTokens,
  HOST_PARITY_GOOD_PCT,
  HOST_PARITY_WARN_PCT,
  hostParityTone,
  resolveLagSeverity,
  rowsOf,
  sanitizationSummaryRow,
  type HarnessCoverageStat,
  type HarnessFreshnessStat,
  type LagSeverity,
  type PipelineData,
} from "./model";

type MatrixCheckId =
  "coverage" | "parity" | "freshness" | "host_parity" | "hook_otel";

type MatrixMarkKind = "good" | "warning" | "critical" | "no-events" | "na";
type MatrixSelection = { check: MatrixCheckId; harness: Harness } | null;

const MATRIX_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Five trust dimensions</strong> per enabled harness in one matrix:
      capture coverage, 7-day raw-vs-facts source parity, 24-hour fact lag,
      tool-call host attribution, and hook-vs-OTel session overlap.
    </li>
    <li>
      <strong>Click any active cell</strong> to open its recessed detail drawer
      with exact numerator, denominator, delta, and threshold rules below the
      row.
    </li>
    <li>
      <strong>Idle &amp; N/A cells:</strong> Idle means no activity arrived in
      that check&apos;s window (trailing 7d or 24h); N/A on Hook-OTel parity
      means the harness does not emit activity hooks.
    </li>
  </ul>
);

const SANITIZATION_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Lower is better:</strong> audits stored tables in the selected
      date range for dropped forbidden keys, status strings exceeding 160
      characters, or unsanitized home-directory paths.
    </li>
    <li>
      <strong>Bar scale:</strong> shows each table&apos;s violation rate (total
      violations divided by stored rows in that table) on a shared dynamic
      scale.
    </li>
  </ul>
);

const LAG_SPEC: Record<
  LagSeverity,
  { kind: MatrixMarkKind; mark: string; desc: string }
> = {
  missing: { kind: "critical", mark: "✕", desc: "Missing facts" },
  critical: { kind: "critical", mark: "✕", desc: "Critical (> 6 h lag)" },
  warning: { kind: "warning", mark: "!", desc: "Delayed (> 1 h lag)" },
  healthy: { kind: "good", mark: "✓", desc: "Healthy (<= 1 h lag)" },
};

function MarkDisc({ kind, glyph }: { kind: MatrixMarkKind; glyph: string }) {
  return (
    <span className={`pl-mark-disc pl-mark-${kind}`} aria-hidden="true">
      {glyph}
    </span>
  );
}

function MatrixCellButton({
  selected,
  ariaLabel,
  onClick,
  children,
}: {
  selected: boolean;
  ariaLabel: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={selected ? "pl-cell-btn is-selected" : "pl-cell-btn"}
      aria-expanded={selected}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function IdleCell({ label }: { label: string }) {
  return (
    <span className="pl-cell-static">
      <MarkDisc kind="na" glyph="·" />
      <span className="pl-cell-val">{label}</span>
    </span>
  );
}

type MatrixLookupMaps = {
  coverageByHarness: Map<Harness, HarnessCoverageStat>;
  parityByHarness: Map<Harness, Row>;
  freshnessByHarness: Map<Harness, HarnessFreshnessStat>;
  hostByHarness: Map<Harness, Row>;
  hookOtelByHarness: Map<Harness, Row>;
  parityWindow: string;
};

function isHookOtelNotApplicable(row: Row): boolean {
  return (
    num(row["not_applicable"]) === 1 ||
    row["status"] === "not_applicable" ||
    row["parity_applicability"] === "not_applicable" ||
    maybe(row["parity_rate"]) === null
  );
}

function hostMarkKind(host: Row | undefined): MatrixMarkKind {
  if (!host || num(host["calls"]) <= 0) return "na";
  const tone = hostParityTone(maybe(host["fill_rate"]), host["parity_status"]);
  return tone === "healthy"
    ? "good"
    : tone === "warning"
      ? "warning"
      : "critical";
}

function hookOtelMarkKind(hook: Row | undefined): MatrixMarkKind {
  if (!hook || isHookOtelNotApplicable(hook)) return "na";
  return (maybe(hook["parity_rate"]) as number) >= 90 ? "good" : "warning";
}

function markKindForHarness(
  h: Harness,
  maps: MatrixLookupMaps,
): MatrixMarkKind[] {
  const cov = maps.coverageByHarness.get(h);
  const par = maps.parityByHarness.get(h);
  const fresh = maps.freshnessByHarness.get(h);
  return [
    !cov || cov.total === 0 ? "na" : cov.unexplained > 0 ? "critical" : "good",
    !par ? "na" : num(par["ok"]) === 1 ? "good" : "warning",
    !fresh ? "na" : LAG_SPEC[resolveLagSeverity(fresh)].kind,
    hostMarkKind(maps.hostByHarness.get(h)),
    hookOtelMarkKind(maps.hookOtelByHarness.get(h)),
  ];
}

function collectPresentMatrixMarks(
  selected: readonly Harness[],
  maps: MatrixLookupMaps,
): Set<MatrixMarkKind> {
  const seen = new Set<MatrixMarkKind>();
  for (const h of selected) {
    for (const k of markKindForHarness(h, maps)) seen.add(k);
  }
  return seen;
}

function renderCoverageCell(args: {
  harness: Harness;
  stat: HarnessCoverageStat | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { harness, stat, selected, onToggle } = args;
  if (!stat || stat.total === 0) return <IdleCell label="Idle" />;
  const bad = stat.unexplained > 0;
  const label = displayHarnessName(harness);
  return (
    <MatrixCellButton
      selected={selected}
      ariaLabel={`${label} coverage: ${bad ? `${stat.unexplained} unexplained` : `${stat.healthy} of ${stat.applicable} applicable healthy`}`}
      onClick={onToggle}
    >
      <MarkDisc kind={bad ? "critical" : "good"} glyph={bad ? "✕" : "✓"} />
      <span className="pl-cell-val">
        {bad
          ? `${fmtCount(stat.unexplained)} unexpl.`
          : `${fmtCount(stat.healthy)}/${fmtCount(stat.applicable)}`}
      </span>
    </MatrixCellButton>
  );
}

function renderParityCell(args: {
  harness: Harness;
  row: Row | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { harness, row, selected, onToggle } = args;
  if (!row) return <IdleCell label="Idle" />;
  const ok = num(row["ok"]) === 1;
  const label = displayHarnessName(harness);
  return (
    <MatrixCellButton
      selected={selected}
      ariaLabel={`${label} source parity: ${ok ? "aligned" : "mismatch"}`}
      onClick={onToggle}
    >
      <MarkDisc kind={ok ? "good" : "warning"} glyph={ok ? "✓" : "!"} />
      <span className="pl-cell-val">{ok ? "Match" : "Differs"}</span>
    </MatrixCellButton>
  );
}

function renderFreshnessCell(args: {
  harness: Harness;
  entry: HarnessFreshnessStat | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { harness, entry, selected, onToggle } = args;
  if (!entry) return <IdleCell label="Idle" />;
  const severity = resolveLagSeverity(entry);
  const spec = LAG_SPEC[severity];
  const lagText = entry.missing > 0 ? "No facts" : fmtLag(entry.maxLag);
  const label = displayHarnessName(harness);
  return (
    <MatrixCellButton
      selected={selected}
      ariaLabel={`${label} fact lag: ${lagText} (${spec.desc})`}
      onClick={onToggle}
    >
      <MarkDisc kind={spec.kind} glyph={spec.mark} />
      <span className="pl-cell-val">{lagText}</span>
    </MatrixCellButton>
  );
}

function renderHostParityCell(args: {
  harness: Harness;
  row: Row | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { harness, row, selected, onToggle } = args;
  if (!row || num(row["calls"]) <= 0) return <IdleCell label="Idle" />;
  const rate = maybe(row["fill_rate"]);
  const tone = hostParityTone(rate, row["parity_status"]);
  const kind: MatrixMarkKind =
    tone === "healthy" ? "good" : tone === "warning" ? "warning" : "critical";
  const glyph = tone === "healthy" ? "✓" : tone === "warning" ? "!" : "✕";
  return (
    <MatrixCellButton
      selected={selected}
      ariaLabel={`${displayHarnessName(harness)} host attribution: ${fmtPct(rate)}`}
      onClick={onToggle}
    >
      <MarkDisc kind={kind} glyph={glyph} />
      <span className="pl-cell-val">{fmtPct(rate)}</span>
    </MatrixCellButton>
  );
}

function renderHookOtelCell(args: {
  harness: Harness;
  row: Row | undefined;
  selected: boolean;
  onToggle: () => void;
}) {
  const { harness, row, selected, onToggle } = args;
  if (!row) return <IdleCell label="Idle" />;
  if (isHookOtelNotApplicable(row)) {
    return <IdleCell label="N/A" />;
  }
  const rate = maybe(row["parity_rate"])!;
  const aligned = rate >= 90;
  return (
    <MatrixCellButton
      selected={selected}
      ariaLabel={`${displayHarnessName(harness)} hook vs OpenTelemetry parity: ${fmtPct(rate)}`}
      onClick={onToggle}
    >
      <MarkDisc
        kind={aligned ? "good" : "warning"}
        glyph={aligned ? "✓" : "!"}
      />
      <span className="pl-cell-val">{fmtPct(rate)}</span>
    </MatrixCellButton>
  );
}

function CoverageDrawerBody({
  label,
  harness,
  stat,
}: {
  label: string;
  harness: Harness;
  stat: HarnessCoverageStat | undefined;
}) {
  if (!stat) return null;
  return (
    <div className="pl-drawer">
      <div className="pl-drawer-head">
        <strong>{label} · Coverage cells (selected window)</strong>
        <ViewLink view="pipeline/coverage" filterPatch={{ harness }}>
          Open {label} Coverage grid →
        </ViewLink>
      </div>
      <dl className="pl-drawer-dl">
        <div className="pl-drawer-dl-item">
          <dt>Healthy / applicable</dt>
          <dd>
            {fmtCount(stat.healthy)} / {fmtCount(stat.applicable)}
          </dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Unexplained</dt>
          <dd>{fmtCount(stat.unexplained)}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>No events</dt>
          <dd>{fmtCount(stat.noEvents)}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Total grid cells</dt>
          <dd>{fmtCount(stat.total)}</dd>
        </div>
      </dl>
    </div>
  );
}

function ParityDrawerBody({
  label,
  row,
  parityWindow,
}: {
  label: string;
  row: Row | undefined;
  parityWindow: string;
}) {
  if (!row) return null;
  const ok = num(row["ok"]) === 1;
  const rawInput = num(row["raw_input"]);
  const factInput = num(row["fact_input"]);
  const diffTokens = factInput - rawInput;
  const deltaPct = rawInput > 0 ? (diffTokens / rawInput) * 100 : 0;
  const signedDelta =
    diffTokens === 0
      ? "0 (0.00%)"
      : `${diffTokens > 0 ? "+" : ""}${fmtPreciseTokens(diffTokens)} (${deltaPct >= 0 ? "+" : ""}${deltaPct.toFixed(2)}%)`;
  const factOps = num(row["fact_operations"]).toLocaleString("en-US");
  const rawOps = num(row["raw_operations"]).toLocaleString("en-US");
  return (
    <div className="pl-drawer">
      <div className="pl-drawer-head">
        <strong>
          {label} · Source parity ({parityWindow})
        </strong>
      </div>
      <dl className="pl-drawer-dl">
        <div className="pl-drawer-dl-item">
          <dt>State</dt>
          <dd>
            {ok
              ? "Healthy (exact match)"
              : "Mismatch (source and facts counts differ)"}
          </dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Operations (facts / raw)</dt>
          <dd>
            {factOps} / {rawOps}
          </dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Input token delta</dt>
          <dd>{signedDelta}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Cached tokens (facts / raw)</dt>
          <dd>
            {fmtPreciseTokens(num(row["fact_cached"]))} /{" "}
            {fmtPreciseTokens(num(row["raw_cached"]))}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function FreshnessDrawerBody({
  label,
  entry,
}: {
  label: string;
  entry: HarnessFreshnessStat | undefined;
}) {
  if (!entry) return null;
  const severity = resolveLagSeverity(entry);
  const lastAge =
    entry.rows.length > 0
      ? `${fmtSeconds(Math.min(...entry.rows.map((r) => num(r["source_age_seconds"]))))} ago`
      : "—";
  const lagDisplay =
    entry.missing > 0
      ? "Missing facts"
      : entry.maxLag < 60
        ? fmtLag(entry.maxLag)
        : `${fmtCount(entry.maxLag)} s (${fmtLag(entry.maxLag)})`;
  return (
    <div className="pl-drawer">
      <div className="pl-drawer-head">
        <strong>{label} · Fact lag (last 24h)</strong>
        <span>Healthy &lt;= 1 h · Delayed &gt; 1 h · Critical &gt; 6 h</span>
      </div>
      <dl className="pl-drawer-dl">
        <div className="pl-drawer-dl-item">
          <dt>Status</dt>
          <dd>{LAG_SPEC[severity].desc}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Max lag</dt>
          <dd>{lagDisplay}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Active streams</dt>
          <dd>{entry.sources.join(", ")}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Last activity</dt>
          <dd>{lastAge}</dd>
        </div>
      </dl>
    </div>
  );
}

function HostDrawerBody({
  label,
  row,
}: {
  label: string;
  row: Row | undefined;
}) {
  if (!row) return null;
  return (
    <div className="pl-drawer">
      <div className="pl-drawer-head">
        <strong>{label} · Tool-call host attribution (selected window)</strong>
        <span>
          Populated via logs and hooks (distinct from raw OTel span{" "}
          <code>host.name</code> checked by doctor) · Healthy (&gt;={" "}
          {HOST_PARITY_GOOD_PCT}%) · Degraded ({HOST_PARITY_WARN_PCT}%–
          {HOST_PARITY_GOOD_PCT}%) · Critical (&lt; {HOST_PARITY_WARN_PCT}%)
        </span>
      </div>
      <dl className="pl-drawer-dl">
        <div className="pl-drawer-dl-item">
          <dt>Fill rate</dt>
          <dd>{fmtPct(maybe(row["fill_rate"]))}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Calls with host</dt>
          <dd>{fmtCount(num(row["with_host"]))}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Total tool calls</dt>
          <dd>{fmtCount(num(row["calls"]))}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Distinct hosts</dt>
          <dd>{fmtCount(num(row["distinct_hosts"]))}</dd>
        </div>
      </dl>
    </div>
  );
}

function HookOtelDrawerBody({
  label,
  hookRow,
}: {
  label: string;
  hookRow: Row | undefined;
}) {
  if (!hookRow) return null;
  const notApp = isHookOtelNotApplicable(hookRow);
  return (
    <div className="pl-drawer">
      <div className="pl-drawer-head">
        <strong>{label} · Hook vs OpenTelemetry session parity</strong>
        <span>
          {notApp
            ? "Activity hooks are not configured for this harness."
            : "Matched / eligible sessions (>= 90% aligned, < 90% gap)."}
        </span>
      </div>
      <dl className="pl-drawer-dl">
        <div className="pl-drawer-dl-item">
          <dt>Hook sessions</dt>
          <dd>{fmtCount(num(hookRow["hook_sessions"]))}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>OpenTelemetry sessions</dt>
          <dd>{fmtCount(num(hookRow["otel_sessions"]))}</dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Eligible sessions</dt>
          <dd>
            {hookRow["eligible_sessions"] == null
              ? "—"
              : fmtCount(num(hookRow["eligible_sessions"]))}
          </dd>
        </div>
        <div className="pl-drawer-dl-item">
          <dt>Matched / parity</dt>
          <dd>
            {notApp
              ? "N/A"
              : `${fmtCount(num(hookRow["matched_sessions"]))} (${fmtPct(maybe(hookRow["parity_rate"]))})`}
          </dd>
        </div>
        {!notApp && hookRow["hook_only_sessions"] != null && (
          <div className="pl-drawer-dl-item">
            <dt>Hook-only (missing OTel)</dt>
            <dd>
              {fmtCount(num(hookRow["hook_only_sessions"]))}
              {num(hookRow["hook_only_events"]) > 0
                ? ` (${fmtCount(num(hookRow["hook_only_events"]))} hook events)`
                : ""}
            </dd>
          </div>
        )}
        {!notApp && hookRow["otel_only_sessions"] != null && (
          <div className="pl-drawer-dl-item">
            <dt>OTel-only (no hooks)</dt>
            <dd>{fmtCount(num(hookRow["otel_only_sessions"]))}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function MatrixDetailDrawer({
  selection,
  maps,
}: {
  selection: NonNullable<MatrixSelection>;
  maps: MatrixLookupMaps;
}) {
  const { check, harness } = selection;
  const label = displayHarnessName(harness);
  if (check === "coverage") {
    return (
      <CoverageDrawerBody
        label={label}
        harness={harness}
        stat={maps.coverageByHarness.get(harness)}
      />
    );
  }
  if (check === "parity") {
    return (
      <ParityDrawerBody
        label={label}
        row={maps.parityByHarness.get(harness)}
        parityWindow={maps.parityWindow}
      />
    );
  }
  if (check === "freshness") {
    return (
      <FreshnessDrawerBody
        label={label}
        entry={maps.freshnessByHarness.get(harness)}
      />
    );
  }
  if (check === "host_parity") {
    return (
      <HostDrawerBody label={label} row={maps.hostByHarness.get(harness)} />
    );
  }
  return (
    <HookOtelDrawerBody
      label={label}
      hookRow={maps.hookOtelByHarness.get(harness)}
    />
  );
}

function buildMatrixLookupMaps(
  selected: readonly Harness[],
  data: PipelineData,
): MatrixLookupMaps {
  const hostByHarness = new Map<Harness, Row>();
  for (const row of rowsOf(data, "host_parity")) {
    const h = String(row["harness"] ?? "");
    if (h) hostByHarness.set(h as Harness, row);
  }
  const hookOtelByHarness = new Map<Harness, Row>();
  for (const row of rowsOf(data, "hook_otel_parity")) {
    const h = String(row["harness"] ?? "");
    if (h) hookOtelByHarness.set(h as Harness, row);
  }
  return {
    coverageByHarness: buildCoverageByHarness(
      selected,
      rowsOf(data, "coverage"),
    ),
    parityByHarness: buildParityByHarness(rowsOf(data, "parity")),
    freshnessByHarness: buildFreshnessByHarness(
      selected,
      rowsOf(data, "freshness"),
    ),
    hostByHarness,
    hookOtelByHarness,
    parityWindow: String(
      firstRow(data, "parity_summary")["window_label"] ?? "Trailing 7d",
    ),
  };
}

function renderMatrixCell(args: {
  check: MatrixCheckId;
  harness: Harness;
  maps: MatrixLookupMaps;
  selected: boolean;
  onToggle: () => void;
}) {
  const { check, harness, maps, selected, onToggle } = args;
  if (check === "coverage") {
    return renderCoverageCell({
      harness,
      stat: maps.coverageByHarness.get(harness),
      selected,
      onToggle,
    });
  }
  if (check === "parity") {
    return renderParityCell({
      harness,
      row: maps.parityByHarness.get(harness),
      selected,
      onToggle,
    });
  }
  if (check === "freshness") {
    return renderFreshnessCell({
      harness,
      entry: maps.freshnessByHarness.get(harness),
      selected,
      onToggle,
    });
  }
  if (check === "host_parity") {
    return renderHostParityCell({
      harness,
      row: maps.hostByHarness.get(harness),
      selected,
      onToggle,
    });
  }
  return renderHookOtelCell({
    harness,
    row: maps.hookOtelByHarness.get(harness),
    selected,
    onToggle,
  });
}

function MatrixKeyBar({ presentMarks }: { presentMarks: Set<MatrixMarkKind> }) {
  return (
    <div className="pl-key-bar">
      <div className="pl-key-items">
        {presentMarks.has("good") && (
          <span className="pl-key-item">
            <MarkDisc kind="good" glyph="✓" />
            Healthy / matched
          </span>
        )}
        {presentMarks.has("warning") && (
          <span className="pl-key-item">
            <MarkDisc kind="warning" glyph="!" />
            Mismatch or gap
          </span>
        )}
        {presentMarks.has("critical") && (
          <span className="pl-key-item">
            <MarkDisc kind="critical" glyph="✕" />
            Critical or unexplained
          </span>
        )}
        {presentMarks.has("na") && (
          <span className="pl-key-item">
            <MarkDisc kind="na" glyph="·" />
            Idle or N/A
          </span>
        )}
      </div>
      <span className="pl-key-meta">
        Click any active cell for exact counts
      </span>
    </div>
  );
}

function PerHarnessHealthMatrix({ data }: { data: PipelineData }) {
  const selected = useSelectedHarnesses();
  const [selection, setSelection] = useState<MatrixSelection>(null);

  const maps = buildMatrixLookupMaps(selected, data);
  const presentMarks = collectPresentMatrixMarks(selected, maps);

  const toggle = (check: MatrixCheckId, harness: Harness) =>
    setSelection((cur) =>
      cur && cur.check === check && cur.harness === harness
        ? null
        : { check, harness },
    );

  const checkDefs: {
    id: MatrixCheckId;
    label: string;
    tip: string;
  }[] = [
    {
      id: "coverage",
      label: "Coverage cells (applicable)",
      tip: "Healthy applicable routes vs. unexplained foreign rows in the selected window. Green ✓ indicates 0 unexplained foreign rows.",
    },
    {
      id: "parity",
      label: "Source parity (7d)",
      tip: `Exact match of operations and input/cached/output tokens between raw SigNoz telemetry and loaded facts (${maps.parityWindow}).`,
    },
    {
      id: "freshness",
      label: "Fact lag (24h)",
      tip: "Max timestamp lag from raw SigNoz to loaded facts across active streams in the last 24h (<= 1 h healthy, > 1 h delayed, > 6 h critical).",
    },
    {
      id: "host_parity",
      label: "Host attribution (selected)",
      tip: "Share of tool calls carrying a non-empty host name (populated via logs and hooks; distinct from raw OTel span host.name checked by doctor): Healthy (>= 95%), Degraded (50%–95%), Critical (< 50%).",
    },
    {
      id: "hook_otel",
      label: "Hook-OTel parity (selected)",
      tip: "Share of hook-eligible sessions captured by both activity hooks and OpenTelemetry (>= 90% aligned, < 90% gap; N/A for harnesses without hooks).",
    },
  ];

  const colCount = selected.length + 1;

  return (
    <Panel
      title="Per-harness health matrix"
      signals={[
        "pipeline.coverage",
        "pipeline.parity",
        "pipeline.freshness",
        "pipeline.host_parity",
      ]}
      source={[
        "coverage",
        "parity",
        "freshness",
        "host_parity",
        "hook_otel_parity",
      ]}
      span={12}
      zone="map"
      dataQ="Q25"
      hideContributors
      chartGuide={MATRIX_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Windows:</strong> Coverage, Host attribution, and Hook-OTel
            parity follow the selected range; Source parity uses trailing 7d (
            {maps.parityWindow}); Fact lag uses the last 24h.
          </li>
          <li>
            <strong>Thresholds:</strong> Fact lag healthy &lt;= 1 h, delayed
            &gt; 1 h, critical &gt; 6 h; Host attribution measures tool-call
            rows (populated via logs and hooks, distinct from raw OTel span{" "}
            <code>host.name</code> checks in <code>doctor</code>) — Healthy
            (&gt;= 95%), Degraded (50%–95%), Critical (&lt; 50%); Hook-OTel
            &gt;= 90% aligned.
          </li>
        </ul>
      }
    >
      <MatrixKeyBar presentMarks={presentMarks} />

      <div className="pl-table-wrap">
        <table
          className="pl-table"
          role="grid"
          aria-label="Per-harness pipeline health matrix"
        >
          <thead>
            <tr>
              <th scope="col">Check</th>
              {selected.map((harness) => (
                <th scope="col" className="pl-th-center" key={harness}>
                  {displayHarnessName(harness)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {checkDefs.map((check) => {
              const rowOpen = selection?.check === check.id;
              return (
                <Fragment key={check.id}>
                  <tr className={rowOpen ? "pl-row is-expanded" : "pl-row"}>
                    <td>
                      <HoverTip align="left" underline tip={check.tip}>
                        <span className="pl-row-label" tabIndex={0}>
                          {check.label}
                        </span>
                      </HoverTip>
                    </td>
                    {selected.map((harness) => (
                      <td className="pl-td-center" key={harness}>
                        {renderMatrixCell({
                          check: check.id,
                          harness,
                          maps,
                          selected: rowOpen && selection?.harness === harness,
                          onToggle: () => toggle(check.id, harness),
                        })}
                      </td>
                    ))}
                  </tr>
                  {rowOpen && selection && (
                    <tr className="pl-drawer-row">
                      <td className="pl-drawer-cell" colSpan={colCount}>
                        <MatrixDetailDrawer selection={selection} maps={maps} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

type SanHarnessSortKey =
  | "harness"
  | "clean_rate"
  | "rows"
  | "forbidden_keys"
  | "long_status"
  | "home_paths";

interface SanHarnessEntry {
  harness: string;
  label: string;
  rows: number;
  cleanRows: number;
  forbidden: number;
  longStatus: number;
  homePaths: number;
  violations: number;
  cleanRate: number | null;
}

function toSanHarnessEntry(row: Row): SanHarnessEntry {
  const rows = num(row["rows"]);
  const forbidden = num(row["forbidden_keys"]);
  const longStatus = maybe(row["status_over_limit"]) ?? num(row["long_status"]);
  const homePaths = num(row["home_paths"]);
  const violations =
    maybe(row["violations"]) ?? forbidden + longStatus + homePaths;
  const cleanRows = maybe(row["clean_rows"]) ?? Math.max(0, rows - violations);
  const cleanRate =
    rows > 0
      ? Math.max(0, Math.min(100, (100 * cleanRows) / rows))
      : maybe(row["clean_rate"]);
  const harness = String(row["harness"] ?? "");
  return {
    harness,
    label: displayHarnessName(harness),
    rows,
    cleanRows,
    forbidden,
    longStatus,
    homePaths,
    violations,
    cleanRate,
  };
}

const SAN_HARNESS_NUM_FIELD: Partial<
  Record<SanHarnessSortKey, "rows" | "forbidden" | "longStatus" | "homePaths">
> = {
  rows: "rows",
  forbidden_keys: "forbidden",
  long_status: "longStatus",
  home_paths: "homePaths",
};

function compareSanHarness(
  a: SanHarnessEntry,
  b: SanHarnessEntry,
  sort: { key: SanHarnessSortKey; desc: boolean },
): number {
  const dir = sort.desc ? -1 : 1;
  if (sort.key === "harness") return a.label.localeCompare(b.label) * dir;
  if (sort.key === "clean_rate") {
    const d = compareNullableNumber(
      a.cleanRate,
      b.cleanRate,
      sort.desc ? "desc" : "asc",
    );
    return d || b.rows - a.rows || a.label.localeCompare(b.label);
  }
  const field = SAN_HARNESS_NUM_FIELD[sort.key] ?? "rows";
  return (a[field] - b[field]) * dir;
}

function SanHarnessSortBtn({
  label,
  sortKey,
  sort,
  onToggle,
}: {
  label: string;
  sortKey: SanHarnessSortKey;
  sort: { key: SanHarnessSortKey; desc: boolean };
  onToggle: (key: SanHarnessSortKey) => void;
}) {
  const glyph = sort.key === sortKey ? (sort.desc ? "▼" : "▲") : "⇅";
  return (
    <button
      type="button"
      className="pl-sort-btn"
      onClick={() => onToggle(sortKey)}
    >
      {label}{" "}
      <span className="pl-sort-mark" aria-hidden="true">
        {glyph}
      </span>
    </button>
  );
}

function formatCleanRateText(
  cleanRate: number | null,
  violations: number,
): string {
  if (cleanRate === null) return "—";
  if (violations > 0 && cleanRate >= 99.95) return ">99.9%";
  return fmtPct(cleanRate);
}

function cleanBarSegments(item: SanHarnessEntry): {
  cleanPct: number;
  violationPct: number;
  tip: string | undefined;
} {
  if (item.cleanRate === null) {
    return { cleanPct: 0, violationPct: 0, tip: undefined };
  }
  const clamped = Math.max(0, Math.min(100, item.cleanRate));
  if (item.violations === 0) {
    return {
      cleanPct: clamped,
      violationPct: 0,
      tip: `100.0% clean (${fmtCount(item.rows)} rows, 0 violations)`,
    };
  }
  const cleanPct = Math.min(97, clamped);
  const violationPct = Math.max(3, 100 - cleanPct);
  const vioRate = item.rows > 0 ? (100 * item.violations) / item.rows : 0;
  const vioLabel = vioRate < 0.05 ? "<0.1%" : fmtPct(vioRate);
  return {
    cleanPct,
    violationPct,
    tip: `${fmtCount(item.violations)} violations (${vioLabel}) across ${fmtCount(item.rows)} rows`,
  };
}

function SanitizationHarnessBreakdown({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState<{ key: SanHarnessSortKey; desc: boolean }>({
    key: "clean_rate",
    desc: false,
  });

  if (rows.length === 0) return null;

  const entries = rows
    .map(toSanHarnessEntry)
    .toSorted((a, b) => compareSanHarness(a, b, sort));

  const toggleSort = (key: SanHarnessSortKey) =>
    setSort((cur) =>
      cur.key === key
        ? { key, desc: !cur.desc }
        : { key, desc: key !== "harness" && key !== "clean_rate" },
    );

  const ariaSort = (
    key: SanHarnessSortKey,
  ): "ascending" | "descending" | "none" =>
    sort.key === key ? (sort.desc ? "descending" : "ascending") : "none";

  return (
    <div className="pl-subblock">
      <div className="pl-lookup-block-head">
        <h4>Per-harness breakdown</h4>
        <span className="pl-lookup-note">
          Stored facts tables (spans, logs, hook events) · clean rows vs.
          sanitization violations by harness
        </span>
      </div>
      <div className="pl-table-wrap">
        <table className="pl-table" aria-label="Sanitization audit by harness">
          <thead>
            <tr>
              <th scope="col" aria-sort={ariaSort("harness")}>
                <SanHarnessSortBtn
                  label="Harness"
                  sortKey="harness"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </th>
              <th scope="col" aria-sort={ariaSort("clean_rate")}>
                <SanHarnessSortBtn
                  label="Clean rate"
                  sortKey="clean_rate"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </th>
              <th
                scope="col"
                className="pl-th-num"
                aria-sort={ariaSort("rows")}
              >
                <SanHarnessSortBtn
                  label="Clean / total rows"
                  sortKey="rows"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </th>
              <th
                scope="col"
                className="pl-th-num"
                aria-sort={ariaSort("forbidden_keys")}
              >
                <SanHarnessSortBtn
                  label="Dropped keys"
                  sortKey="forbidden_keys"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </th>
              <th
                scope="col"
                className="pl-th-num"
                aria-sort={ariaSort("long_status")}
              >
                <SanHarnessSortBtn
                  label="Status > 160 chars"
                  sortKey="long_status"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </th>
              <th
                scope="col"
                className="pl-th-num"
                aria-sort={ariaSort("home_paths")}
              >
                <SanHarnessSortBtn
                  label="Home paths"
                  sortKey="home_paths"
                  sort={sort}
                  onToggle={toggleSort}
                />
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((item) => {
              const bar = cleanBarSegments(item);
              const rateText = formatCleanRateText(
                item.cleanRate,
                item.violations,
              );
              return (
                <tr className="pl-row" key={item.harness}>
                  <td>
                    <span className="pl-row-label">{item.label}</span>
                  </td>
                  <td>
                    <div
                      className="pl-bar-cell pl-bar-cell-compact"
                      title={bar.tip}
                    >
                      <div className="pl-bar-track" aria-hidden="true">
                        {bar.cleanPct > 0 && (
                          <div
                            className="pl-bar-fill"
                            style={{
                              width: `${bar.cleanPct}%`,
                              background: "var(--color-status-healthy)",
                            }}
                          />
                        )}
                        {bar.violationPct > 0 && (
                          <div
                            className="pl-bar-fill pl-bar-fill-end"
                            style={{
                              width: `${bar.violationPct}%`,
                              background:
                                "var(--color-status-stray-unexplained)",
                            }}
                          />
                        )}
                      </div>
                      <span
                        className={
                          item.violations > 0
                            ? "pl-bar-value pl-bar-value-warn"
                            : "pl-bar-value"
                        }
                      >
                        {rateText}
                      </span>
                    </div>
                  </td>
                  <td className="pl-td-num">
                    {fmtCount(item.cleanRows)} / {fmtCount(item.rows)}
                  </td>
                  <td className="pl-td-num">{fmtCount(item.forbidden)}</td>
                  <td className="pl-td-num">{fmtCount(item.longStatus)}</td>
                  <td className="pl-td-num">{fmtCount(item.homePaths)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type SanSortKey =
  | "source"
  | "rows"
  | "violations"
  | "forbidden_keys"
  | "long_status"
  | "home_paths"
  | "rate";

function SanitizationPanel({ data }: { data: PipelineData }) {
  const [sort, setSort] = useState<{ key: SanSortKey; desc: boolean }>({
    key: "rate",
    desc: true,
  });
  const all = sanitizationSummaryRow(data);
  const tables = rowsOf(data, "sanitization")
    .filter((row) => row["source"] !== "")
    .map((row) => {
      const rows = num(row["rows"]);
      const violations = num(row["violations"]);
      return {
        row,
        source: String(row["source"]),
        label: sanitizationSourceLabel(row["source"]),
        rows,
        violations,
        forbidden: num(row["forbidden_keys"]),
        longStatus: num(row["long_status"]),
        homePaths: num(row["home_paths"]),
        rate: rows > 0 ? (100 * violations) / rows : 0,
      };
    });

  const maxRate = Math.max(
    1,
    Math.ceil(Math.max(...tables.map((t) => t.rate), 0) / 5) * 5,
  );
  const toggleSort = (key: SanSortKey) =>
    setSort((cur) =>
      cur.key === key
        ? { key, desc: !cur.desc }
        : { key, desc: key !== "source" },
    );
  const sorted = tables.toSorted((a, b) => {
    const dir = sort.desc ? -1 : 1;
    if (sort.key === "source") return a.label.localeCompare(b.label) * dir;
    if (sort.key === "forbidden_keys") return (a.forbidden - b.forbidden) * dir;
    if (sort.key === "long_status") return (a.longStatus - b.longStatus) * dir;
    if (sort.key === "home_paths") return (a.homePaths - b.homePaths) * dir;
    return (a[sort.key] - b[sort.key]) * dir;
  });

  const ariaSort = (key: SanSortKey): "ascending" | "descending" | "none" =>
    sort.key === key ? (sort.desc ? "descending" : "ascending") : "none";
  const glyph = (key: SanSortKey) =>
    sort.key === key ? (sort.desc ? "▼" : "▲") : "⇅";

  const totalViolations = num(all["violations"]);
  const totalRows = num(all["rows"]);
  const hasClean = sorted.some((t) => t.violations === 0);
  const hasViolations = sorted.some((t) => t.violations > 0);

  return (
    <Panel
      id="sanitization-audit"
      title="Sanitization audit (selected range)"
      signals={["pipeline.sanitization"]}
      source={["sanitization", "sanitization_by_harness"]}
      span={12}
      zone="map"
      dataQ="Q25"
      hideContributors
      chartGuide={SANITIZATION_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Selected-range scope:</strong> audits stored facts tables
            and raw SigNoz hook logs within the active UTC date window across
            all harnesses and projects.
          </li>
          <li>
            <strong>Rule definitions:</strong> Dropped keys = forbidden
            attributes that slipped past sanitization; Status &gt; 160 chars =
            untruncated status messages; Home paths = raw local user paths.
          </li>
        </ul>
      }
    >
      <div className="pl-key-bar">
        <div className="pl-key-items">
          {hasViolations && (
            <span className="pl-key-item">
              <i
                className="pl-key-swatch"
                style={{ background: "var(--color-status-stray-unexplained)" }}
              />
              Violation rate (0–{maxRate}% scale, lower better)
            </span>
          )}
          {hasClean && (
            <span className="pl-key-item">
              <i
                className="pl-key-swatch"
                style={{ background: "var(--color-status-healthy)" }}
              />
              0 violations (clean)
            </span>
          )}
        </div>
        {totalRows > 0 && (
          <span className="pl-key-meta">
            Selected-range total: {fmtCount(totalViolations)} violations across{" "}
            {fmtCount(totalRows)} stored rows
          </span>
        )}
      </div>

      {sorted.length === 0 ? (
        <p className="empty">No sanitization rows reported.</p>
      ) : (
        <div className="pl-table-wrap">
          <table className="pl-table" aria-label="Sanitization audit by table">
            <thead>
              <tr>
                <th scope="col" aria-sort={ariaSort("source")}>
                  <button
                    type="button"
                    className="pl-sort-btn"
                    onClick={() => toggleSort("source")}
                  >
                    Stored table{" "}
                    <span className="pl-sort-mark" aria-hidden="true">
                      {glyph("source")}
                    </span>
                  </button>
                </th>
                <th scope="col" aria-sort={ariaSort("rate")}>
                  <button
                    type="button"
                    className="pl-sort-btn"
                    onClick={() => toggleSort("rate")}
                  >
                    Violation rate{" "}
                    <span className="pl-sort-mark" aria-hidden="true">
                      {glyph("rate")}
                    </span>
                  </button>
                </th>
                <th
                  scope="col"
                  className="pl-th-num"
                  aria-sort={ariaSort("rows")}
                >
                  <button
                    type="button"
                    className="pl-sort-btn"
                    onClick={() => toggleSort("rows")}
                  >
                    Rows{" "}
                    <span className="pl-sort-mark" aria-hidden="true">
                      {glyph("rows")}
                    </span>
                  </button>
                </th>
                <th
                  scope="col"
                  className="pl-th-num"
                  aria-sort={ariaSort("forbidden_keys")}
                >
                  <span className="pl-th-wrap">
                    <HoverTip
                      align="right"
                      underline
                      tip="Rows carrying forbidden raw attribute keys that should be dropped before storage."
                    >
                      <span tabIndex={0}>Dropped keys</span>
                    </HoverTip>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      aria-label="Sort by Dropped keys"
                      onClick={() => toggleSort("forbidden_keys")}
                    >
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("forbidden_keys")}
                      </span>
                    </button>
                  </span>
                </th>
                <th
                  scope="col"
                  className="pl-th-num"
                  aria-sort={ariaSort("long_status")}
                >
                  <span className="pl-th-wrap">
                    <HoverTip
                      align="right"
                      underline
                      tip="Rows with status text exceeding 160 characters (may retain raw error payloads)."
                    >
                      <span tabIndex={0}>Status &gt; 160 chars</span>
                    </HoverTip>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      aria-label="Sort by Status over 160 chars"
                      onClick={() => toggleSort("long_status")}
                    >
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("long_status")}
                      </span>
                    </button>
                  </span>
                </th>
                <th
                  scope="col"
                  className="pl-th-num"
                  aria-sort={ariaSort("home_paths")}
                >
                  <span className="pl-th-wrap">
                    <HoverTip
                      align="right"
                      underline
                      tip="Rows containing unsanitized local user home directory paths."
                    >
                      <span tabIndex={0}>Home paths</span>
                    </HoverTip>
                    <button
                      type="button"
                      className="pl-sort-btn"
                      aria-label="Sort by Home paths"
                      onClick={() => toggleSort("home_paths")}
                    >
                      <span className="pl-sort-mark" aria-hidden="true">
                        {glyph("home_paths")}
                      </span>
                    </button>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((item) => {
                const widthPct = Math.min(100, (item.rate / maxRate) * 100);
                const clean = item.violations === 0;
                return (
                  <tr className="pl-row" key={item.source}>
                    <td>
                      <span className="pl-row-label">{item.label}</span>
                    </td>
                    <td>
                      <div className="pl-bar-cell">
                        <div className="pl-bar-track" aria-hidden="true">
                          <div
                            className="pl-bar-fill"
                            style={{
                              width: clean
                                ? "0%"
                                : `${Math.max(1.5, widthPct)}%`,
                              background: clean
                                ? "var(--color-status-healthy)"
                                : "var(--color-status-stray-unexplained)",
                            }}
                          />
                        </div>
                        <span className="pl-bar-value">
                          {item.rate < 0.05 && item.violations > 0
                            ? "<0.1%"
                            : fmtPct(item.rate)}
                        </span>
                      </div>
                    </td>
                    <td className="pl-td-num">{fmtCount(item.rows)}</td>
                    <td className="pl-td-num">{fmtCount(item.forbidden)}</td>
                    <td className="pl-td-num">{fmtCount(item.longStatus)}</td>
                    <td className="pl-td-num">{fmtCount(item.homePaths)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <SanitizationHarnessBreakdown
        rows={rowsOf(data, "sanitization_by_harness")}
      />
    </Panel>
  );
}

export function PipelineHealthTab({ data }: { data: PipelineData }) {
  return (
    <Section zone="map" dataQ="Q25" hideContributors>
      <div className="pl-panel-stack" style={{ gridColumn: "span 12" }}>
        <PerHarnessHealthMatrix data={data} />
        <SanitizationPanel data={data} />
      </div>
    </Section>
  );
}
