import { useState } from "react";
import type { Row, SignalSupport } from "../../contracts";
import {
  HoverTip,
  Panel,
  Section,
  SnapshotHorizonNote,
} from "../../components";
import {
  fmtCount,
  fmtDecimal,
  fmtPct,
  maybe,
  num,
  outcomeLabel,
  plural,
  regimeLabel,
} from "../../format";
import { FrictionKindsQuadrant } from "../../visualizations/theme-quadrants";
import {
  buildTargetSlices,
  correctionKindMeta,
  FRICTION_COLORS,
  niceRateCeiling,
  outcomeDesc,
  rankSearchMatch,
  regimeDesc,
  type TargetSlice,
} from "./model";

type TargetScope = "all" | "friction_only";
type TargetSortKey =
  "label" | "sharePct" | "tasks" | "correctedN" | "frustratedN";
type KindSortKey = "label" | "sharePct" | "severity" | "tasks";
type RegimeSortKey = "regime" | "sharePct" | "tasks" | "correctedRate";
type SortDir = "asc" | "desc";

const TARGETS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>100% attribution split:</strong> hover any donut slice or table
      row to cross-highlight exact counts, corrections, and frustrated prompts.
    </li>
    <li>
      <strong>Isolate active friction:</strong> toggle{" "}
      <strong>Friction only</strong> in the panel header to exclude{" "}
      <strong>No explicit target</strong> and compare Assistant vs. Environment
      or tooling directly.
    </li>
  </ul>
);

const KINDS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Ranked correction kinds:</strong> left bar ranks each kind&apos;s
      share of corrected tasks; right bar shows mean rework severity on a 0–2
      scale (lower is better ↓).
    </li>
    <li>
      <strong>Expand any row (▸)</strong> to read the rubric definition and
      exact rework context.
    </li>
  </ul>
);

const REGIMES_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Regime + outcome paired on the left:</strong> each row identifies
      a deterministic workflow regime and its terminal outcome together so
      repeated regimes stay distinct.
    </li>
    <li>
      <strong>Follow-up corrected:</strong> lower is better ↓; hollow diamonds
      (◇) and muted bars mark cohorts with fewer than 20 labelled follow-up
      prompts, and blank cells have zero labelled follow-ups.
    </li>
    <li>
      <strong>Filter &amp; inspect:</strong> search by regime or outcome, filter
      by terminal outcome, or expand any row (▸) for the definition and exact
      labelled fraction.
    </li>
  </ul>
);

function nextSort<K extends string>(
  current: { key: K; dir: SortDir },
  clicked: K,
  defaultDir: SortDir,
): { key: K; dir: SortDir } {
  if (current.key !== clicked) return { key: clicked, dir: defaultDir };
  return { key: clicked, dir: current.dir === "desc" ? "asc" : "desc" };
}

function sortGlyph(active: boolean, dir: SortDir): string {
  if (!active) return "↕";
  return dir === "asc" ? "▲" : "▼";
}

function ariaSortFor(
  active: boolean,
  dir: SortDir,
): "ascending" | "descending" | "none" {
  if (!active) return "none";
  return dir === "asc" ? "ascending" : "descending";
}

function SortHeadCell<K extends string>({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
}: {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
}) {
  const active = sort.key === colKey;
  const cls = ["fric-sort-btn", numeric ? "num" : "", active ? "active" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={numeric ? "fric-col-head-num" : undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <button type="button" className={cls} onClick={onClick}>
        {label}
        <span className="fric-sort-glyph" aria-hidden="true">
          {sortGlyph(active, sort.dir)}
        </span>
      </button>
    </div>
  );
}

function TargetDonut({
  slices,
  totalTasks,
  scope,
  activeKey,
  onHover,
}: {
  slices: TargetSlice[];
  totalTasks: number;
  scope: TargetScope;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = slices.find((s) => s.key === activeKey);
  const centerTop = active ? fmtCount(active.tasks) : fmtCount(totalTasks);
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.sharePct, 0)}`
    : scope === "all"
      ? "labelled follow-ups"
      : "explicit-target";

  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Friction target attribution (${centerTop} ${centerSub})`}
      >
        <circle
          cx={106}
          cy={106}
          r={radius}
          fill="none"
          stroke="var(--color-raised)"
          strokeWidth={stroke}
        />
        {slices.map((slice) => {
          const frac = slice.sharePct / 100;
          const dash = Math.max(1.5, frac * circ - 1.4);
          const dashOffset = -offset;
          offset += frac * circ;
          const dimmed = activeKey !== null && activeKey !== slice.key;
          return (
            <circle
              key={slice.key}
              cx={106}
              cy={106}
              r={radius}
              fill="none"
              stroke={slice.color}
              strokeWidth={activeKey === slice.key ? stroke + 4 : stroke}
              strokeDasharray={`${dash} ${circ}`}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 106 106)"
              opacity={dimmed ? 0.28 : 1}
              className="aa-donut-slice"
              onMouseEnter={() => onHover(slice.key)}
              onMouseLeave={() => onHover(null)}
            />
          );
        })}
      </svg>
      <div className="aa-donut-center" aria-live="polite">
        <strong>{centerTop}</strong>
        <span>{centerSub}</span>
      </div>
    </div>
  );
}

function sortTargetSlices(
  slices: TargetSlice[],
  sort: { key: TargetSortKey; dir: SortDir },
): TargetSlice[] {
  const mult = sort.dir === "asc" ? 1 : -1;
  return slices.toSorted((a, b) => {
    if (sort.key === "label") return mult * a.label.localeCompare(b.label);
    return mult * (a[sort.key] - b[sort.key]);
  });
}

function buildTargetsFooter(
  scope: TargetScope,
  totalTasks: number,
  allTasksTotal: number,
  rollupLabelledDen: number,
  slices: TargetSlice[],
): string {
  const utcBoundaryNote =
    rollupLabelledDen > 0 && allTasksTotal !== rollupLabelledDen
      ? ` (vs. ${fmtCount(rollupLabelledDen)} in daily rollups due to UTC boundary timing)`
      : "";
  if (scope !== "all") {
    const scopeDetail =
      rollupLabelledDen > 0 && allTasksTotal !== rollupLabelledDen
        ? `excluding No explicit target; ${fmtCount(rollupLabelledDen)} in daily rollups due to UTC boundary timing`
        : "excluding No explicit target";
    return `${fmtCount(totalTasks)} explicit-target friction tasks of ${fmtCount(allTasksTotal)} labelled follow-ups (${scopeDetail}).`;
  }
  const assistantSlice = slices.find((s) => s.key === "assistant");
  const noneSlice = slices.find((s) => s.key === "none");
  const envSlice = slices.find((s) => s.key === "environment_or_tooling");
  const reconcileNote =
    assistantSlice && noneSlice
      ? ` Assistant corrections includes both explicit Assistant (${fmtCount(assistantSlice.correctedN)} corrected) and No explicit target (${fmtCount(noneSlice.correctedN)} corrected), excluding environment/tooling (${fmtCount(envSlice?.correctedN ?? 0)} corrected).`
      : "";
  return `${fmtCount(allTasksTotal)} target-attributed follow-ups${utcBoundaryNote}.${reconcileNote}`;
}

function FrictionTargetsPanel({
  frictionTargets,
  rollupLabelledDen,
  followUpMissing,
}: {
  frictionTargets: Row[];
  rollupLabelledDen: number;
  followUpMissing?: SignalSupport[] | null | undefined;
}) {
  const [scope, setScope] = useState<TargetScope>("all");
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: TargetSortKey; dir: SortDir }>({
    key: "tasks",
    dir: "desc",
  });
  const { slices, totalTasks, allTasksTotal } = buildTargetSlices(
    frictionTargets,
    scope,
  );
  const sorted = sortTargetSlices(slices, sort);
  const switchScope = (next: TargetScope) => {
    setScope(next);
    setHoverKey(null);
  };

  const footerText = buildTargetsFooter(
    scope,
    totalTasks,
    allTasksTotal,
    rollupLabelledDen,
    slices,
  );

  return (
    <Panel
      id="friction-targets"
      title="Friction targets"
      titleTip="Separates explicit assistant-targeted friction from environment/tooling or external causes across labelled follow-up tasks."
      source="friction_targets"
      signals={["intent.friction_target", "intent.frustration"]}
      span={12}
      zone="breakdown"
      dataQ="Q20"
      hideContributors
      chartGuide={TARGETS_GUIDE}
      headerAction={
        <div
          className="fric-seg"
          role="group"
          aria-label="Friction target scope"
        >
          <button
            type="button"
            className={scope === "all" ? "fric-seg-btn active" : "fric-seg-btn"}
            data-label="All follow-ups"
            aria-pressed={scope === "all"}
            onClick={() => switchScope("all")}
          >
            All follow-ups
          </button>
          <button
            type="button"
            className={
              scope === "friction_only" ? "fric-seg-btn active" : "fric-seg-btn"
            }
            data-label="Friction only"
            aria-pressed={scope === "friction_only"}
            onClick={() => switchScope("friction_only")}
          >
            Friction only
          </button>
        </div>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Target attribution base:</strong> counts{" "}
            <strong>{fmtCount(allTasksTotal)}</strong> target-attributed
            follow-up tasks (Jev v2 rubric; daily totals record{" "}
            <strong>{fmtCount(rollupLabelledDen)}</strong> labelled follow-ups).
          </li>
          <li>
            <strong>How targets map to Assistant corrections:</strong>{" "}
            <strong>Assistant corrections</strong> counts all non-environment
            corrections (explicit <strong>Assistant</strong> plus{" "}
            <strong>No explicit target</strong>), whereas{" "}
            <strong>Friction targets</strong> isolates prompts explicitly naming
            who or what caused friction.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote
        dataset="friction_targets"
        subject="Friction targets"
      />
      {sorted.length === 0 && followUpMissing ? (
        <div className="not-applicable" role="status">
          <b>Not applicable</b>
          <p>
            {followUpMissing[0]?.note ||
              "Headless one-shot runs have no follow-up prompts to attribute."}
          </p>
        </div>
      ) : sorted.length === 0 ? (
        <p className="empty">
          No friction target labels in the selected range.
        </p>
      ) : (
        <>
          <div className="fric-mix-layout">
            <TargetDonut
              slices={slices}
              totalTasks={totalTasks}
              scope={scope}
              activeKey={hoverKey}
              onHover={setHoverKey}
            />
            <div
              className="aa-drag-table"
              role="table"
              aria-label="Friction target attribution breakdown"
            >
              <div className="fric-target-head" role="row">
                <SortHeadCell
                  label="Target"
                  colKey="label"
                  sort={sort}
                  onClick={() => setSort((s) => nextSort(s, "label", "asc"))}
                />
                <SortHeadCell
                  label="Share"
                  colKey="sharePct"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "sharePct", "desc"))
                  }
                />
                <SortHeadCell
                  label="Tasks"
                  colKey="tasks"
                  sort={sort}
                  numeric
                  onClick={() => setSort((s) => nextSort(s, "tasks", "desc"))}
                />
                <SortHeadCell
                  label="Corrected"
                  colKey="correctedN"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "correctedN", "desc"))
                  }
                />
                <SortHeadCell
                  label="Frustrated"
                  colKey="frustratedN"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "frustratedN", "desc"))
                  }
                />
              </div>
              {sorted.map((slice) => (
                <div
                  key={slice.key}
                  role="row"
                  className={
                    hoverKey === slice.key
                      ? "fric-target-row active"
                      : "fric-target-row"
                  }
                  onMouseEnter={() => setHoverKey(slice.key)}
                  onMouseLeave={() => setHoverKey(null)}
                >
                  <div className="fric-mix-kind" role="cell">
                    <HoverTip align="left" tip={slice.desc}>
                      <span className="fric-mix-kind-top" tabIndex={0}>
                        <span
                          className="fric-swatch fric-swatch-sm"
                          style={{ background: slice.color }}
                          aria-hidden="true"
                        />
                        <span>{slice.label}</span>
                      </span>
                    </HoverTip>
                  </div>
                  <div className="fric-mix-cell-num" role="cell">
                    {fmtPct(slice.sharePct)}
                  </div>
                  <div className="fric-mix-cell-num" role="cell">
                    {fmtCount(slice.tasks)}
                  </div>
                  <div className="fric-mix-cell-num" role="cell">
                    {fmtCount(slice.correctedN)}
                  </div>
                  <div className="fric-mix-cell-num" role="cell">
                    {fmtCount(slice.frustratedN)}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="fric-panel-foot">
            <span>{footerText}</span>
          </div>
        </>
      )}
    </Panel>
  );
}

type KindItem = {
  key: string;
  label: string;
  color: string;
  desc: string;
  tasks: number;
  sharePct: number;
  severity: number | null;
};

function toKindItems(rows: Row[]): { items: KindItem[]; total: number } {
  const total = rows.reduce((s, r) => s + num(r["tasks"]), 0);
  const items: KindItem[] = rows.map((row, idx) => {
    const raw = String(row["correction_kind"] ?? "").trim();
    const meta = correctionKindMeta(raw, idx);
    const tasks = num(row["tasks"]);
    const serverShare = maybe(row["share_rate"]);
    return {
      key: `${raw || "kind"}-${idx}`,
      label: meta.label,
      color: meta.color,
      desc: meta.desc,
      tasks,
      sharePct:
        serverShare !== null
          ? serverShare
          : total > 0
            ? (tasks / total) * 100
            : 0,
      severity: maybe(row["avg_rework_severity"]),
    };
  });
  return { items, total };
}

function pctWidth(val: number, max: number): number {
  return max > 0 ? Math.min(100, (val / max) * 100) : 0;
}

function reworkScaleNote(severity: number | null): string {
  if (severity === null) return "Unscored";
  return "0 = minimal tweak · 1 = partial redo · 2 = major rewrite";
}

function ReworkSeverityCell({
  severity,
  lowSample,
}: {
  severity: number | null;
  lowSample: boolean;
}) {
  if (severity === null) {
    return (
      <div
        className="fric-bar-cell"
        role="cell"
        aria-label="Rework severity unmeasured"
      >
        <div className="fric-unmeasured" />
      </div>
    );
  }
  const sevW = pctWidth(severity, 2);
  return (
    <div className="fric-bar-cell" role="cell">
      <div className="fric-bar-track" aria-hidden="true">
        {sevW > 0 && (
          <span
            className={
              lowSample ? "fric-bar-fill fric-bar-fill-muted" : "fric-bar-fill"
            }
            style={{ width: `${sevW}%`, background: FRICTION_COLORS.rework }}
          />
        )}
      </div>
      <span
        className={
          lowSample ? "fric-bar-val fric-bar-val-muted" : "fric-bar-val"
        }
      >
        {lowSample && <i className="fric-low-diamond" aria-hidden="true" />}
        {fmtDecimal(severity, 2)} / 2
      </span>
    </div>
  );
}

function CorrectionKindRow({
  item,
  maxShare,
  minRateN,
  expanded,
  onToggle,
}: {
  item: KindItem;
  maxShare: number;
  minRateN: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const shareW = pctWidth(item.sharePct, maxShare);
  const lowSample = item.tasks > 0 && item.tasks < minRateN;
  return (
    <div
      className={expanded ? "fric-row-wrap is-expanded" : "fric-row-wrap"}
      role="rowgroup"
    >
      <div className="fric-kinds-row" role="row">
        <div className="fric-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} details for ${item.label}`}
            onClick={onToggle}
          >
            <span
              className={
                expanded ? "spark-expand-icon is-open" : "spark-expand-icon"
              }
              aria-hidden="true"
            >
              ▸
            </span>
          </button>
          <span className="fric-label-primary">
            <span className="fric-label-primary-text">{item.label}</span>
          </span>
        </div>

        <div className="fric-bar-cell" role="cell">
          <div className="fric-bar-track" aria-hidden="true">
            {shareW > 0 && (
              <span
                className="fric-bar-fill"
                style={{
                  width: `${shareW}%`,
                  background: FRICTION_COLORS.shareBar,
                }}
              />
            )}
          </div>
          <span className="fric-bar-val">{fmtPct(item.sharePct)}</span>
        </div>

        <ReworkSeverityCell severity={item.severity} lowSample={lowSample} />

        <div className="fric-num-cell" role="cell">
          {fmtCount(item.tasks)}
        </div>
      </div>
      {expanded && (
        <div className="fric-row-drawer">
          <dl className="fric-drawer-dl">
            <div className="fric-drawer-item fric-drawer-item-prose">
              <dt>Definition</dt>
              <dd>{item.desc}</dd>
            </div>
            <div className="fric-drawer-item fric-drawer-item-prose">
              <dt>Rework scale</dt>
              <dd>{reworkScaleNote(item.severity)}</dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  );
}

function CorrectionKindsPanel({
  correctionKinds,
  minRateN,
  followUpMissing,
}: {
  correctionKinds: Row[];
  minRateN: number;
  followUpMissing?: SignalSupport[] | null | undefined;
}) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: KindSortKey; dir: SortDir }>({
    key: "tasks",
    dir: "desc",
  });
  const { items, total } = toKindItems(correctionKinds);
  const hasLowSample = items.some((i) => i.tasks > 0 && i.tasks < minRateN);
  const maxShare = niceRateCeiling(
    items.map((i) => i.sharePct),
    20,
  );
  const mult = sort.dir === "asc" ? 1 : -1;
  const sorted = items.toSorted((a, b) => {
    if (sort.key === "label") return mult * a.label.localeCompare(b.label);
    if (sort.key === "severity") {
      if (a.severity === null && b.severity === null) return 0;
      if (a.severity === null) return 1;
      if (b.severity === null) return -1;
      return mult * (a.severity - b.severity);
    }
    if (sort.key === "sharePct") return mult * (a.sharePct - b.sharePct);
    return mult * (a.tasks - b.tasks);
  });

  return (
    <Panel
      title="Correction kinds & rework severity"
      titleTip="Ranks why users redirected the assistant on follow-up turns alongside mean rework severity (0–2, lower is better)."
      source="correction_kinds"
      signals={["intent.correction_kind"]}
      span={12}
      zone="breakdown"
      dataQ="Q20"
      hideContributors
      chartGuide={KINDS_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Corrected-task base:</strong> shares divide by{" "}
            <strong>{fmtCount(total)}</strong> corrected follow-up tasks with a
            classified correction kind (Jev v2 rubric).
          </li>
          <li>
            <strong>Rework severity (0–2):</strong> 0 = minor tweak, 1 = partial
            redo, 2 = major rewrite or reset. Lower is better.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote
        dataset="correction_kinds"
        subject="Correction kinds"
      />
      {sorted.length === 0 && followUpMissing ? (
        <div className="not-applicable" role="status">
          <b>Not applicable</b>
          <p>
            {followUpMissing[0]?.note ||
              "Headless one-shot runs have no follow-up prompts to classify."}
          </p>
        </div>
      ) : sorted.length === 0 ? (
        <p className="empty">No corrected tasks in the selected range.</p>
      ) : (
        <>
          <FrictionKindsQuadrant items={sorted} minRateN={minRateN} />
          <div className="aa-dot-legend">
            <span>
              <i style={{ background: FRICTION_COLORS.shareBar }} />
              Share of corrected tasks (0–{maxShare}%)
            </span>
            <span>
              <i style={{ background: FRICTION_COLORS.rework }} />
              Mean rework score (0–2, lower is better ↓)
            </span>
            {hasLowSample && (
              <span>
                <i className="key-hollow-diamond" aria-hidden="true" />
                Low sample (&lt; {minRateN} tasks)
              </span>
            )}
          </div>

          <div
            className="fric-bar-list"
            role="table"
            aria-label="Correction kinds ranked by share and rework severity"
          >
            <div className="fric-kinds-head" role="row">
              <SortHeadCell
                label="Correction kind"
                colKey="label"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "label", "asc"))}
              />
              <SortHeadCell
                label="Share"
                colKey="sharePct"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "sharePct", "desc"))}
              />
              <SortHeadCell
                label="Mean rework (0–2)"
                colKey="severity"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "severity", "desc"))}
              />
              <SortHeadCell
                label="Tasks"
                colKey="tasks"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "tasks", "desc"))}
              />
            </div>

            {sorted.map((item) => (
              <CorrectionKindRow
                key={item.key}
                item={item}
                maxShare={maxShare}
                minRateN={minRateN}
                expanded={expandedKey === item.key}
                onToggle={() =>
                  setExpandedKey((prev) =>
                    prev === item.key ? null : item.key,
                  )
                }
              />
            ))}
          </div>

          <div className="fric-panel-foot">
            <span>
              {fmtCount(total)} corrected tasks across active correction kinds
              (kinds with 0 tasks in window omitted).
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

type RegimeItem = {
  key: string;
  rawRegime: string;
  rawOutcome: string;
  regime: string;
  outcome: string;
  desc: string;
  tasks: number;
  sharePct: number;
  correctedN: number;
  correctedDen: number;
  correctedRate: number | null;
  circularOutcome: "always_100" | "always_0" | null;
};

const NON_CORRECTED_OUTCOMES = new Set([
  "accepted",
  "clean_accepted",
  "continued",
  "censored",
  "frustrated",
]);

function circularOutcomeKind(
  rawOutcome: string,
): "always_100" | "always_0" | null {
  if (rawOutcome === "corrected" || rawOutcome === "corrected_frustrated") {
    return "always_100";
  }
  if (NON_CORRECTED_OUTCOMES.has(rawOutcome)) {
    return "always_0";
  }
  return null;
}

function toRegimeItems(rows: Row[]): { items: RegimeItem[]; total: number } {
  const total = rows.reduce((s, r) => s + num(r["tasks"]), 0);
  const items: RegimeItem[] = rows.map((row, idx) => {
    const rawRegime = String(row["behavioral_regime"] ?? "").trim();
    const rawOutcome = String(row["outcome_state"] ?? "").trim();
    const tasks = num(row["tasks"]);
    const serverShare = maybe(row["share_rate"]);
    const correctedDen = num(row["corrected_den"]);
    return {
      key: `${rawRegime}-${rawOutcome}-${idx}`,
      rawRegime,
      rawOutcome,
      regime: regimeLabel(rawRegime),
      outcome: outcomeLabel(rawOutcome),
      desc: regimeDesc(rawRegime),
      tasks,
      sharePct:
        serverShare !== null
          ? serverShare
          : total > 0
            ? (tasks / total) * 100
            : 0,
      correctedN: num(row["corrected_n"]),
      correctedDen,
      correctedRate: correctedDen > 0 ? maybe(row["corrected_rate"]) : null,
      circularOutcome: circularOutcomeKind(rawOutcome),
    };
  });
  return { items, total };
}

function compareNullable(
  a: number | null,
  b: number | null,
  mult: number,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return mult * (a - b);
}

function regimeCircularInfo(item: RegimeItem): {
  isTautological: boolean;
  note: string;
} {
  if (item.correctedRate === null) return { isTautological: false, note: "" };
  if (item.circularOutcome === "always_100") {
    return {
      isTautological: item.correctedRate >= 99.9,
      note: " · 100% by outcome definition",
    };
  }
  if (item.circularOutcome === "always_0" && item.correctedRate <= 0.01) {
    return {
      isTautological: true,
      note: " · 0% by outcome definition (non-corrected outcome tier)",
    };
  }
  return { isTautological: false, note: "" };
}

function RegimeCorrectedCell({
  item,
  minRateN,
}: {
  item: RegimeItem;
  minRateN: number;
}) {
  if (item.correctedRate === null || item.correctedDen <= 0) {
    return (
      <div
        className="fric-unmeasured"
        aria-label="Unmeasured: 0 labelled follow-ups"
      />
    );
  }
  const lowSample = item.correctedDen < minRateN;
  const width = pctWidth(item.correctedRate, 100);
  const lowNote = lowSample ? ` · low sample (< ${minRateN})` : "";
  const { isTautological, note: circularNote } = regimeCircularInfo(item);
  const tip = `${fmtPct(item.correctedRate)} corrected (${fmtCount(item.correctedN)} / ${plural(item.correctedDen, "labelled follow-up")})${lowNote}${circularNote}`;
  const muted = lowSample || isTautological;
  return (
    <HoverTip align="right" tip={tip}>
      <div className="fric-bar-cell" style={{ width: "100%" }} tabIndex={0}>
        <div className="fric-bar-track" aria-hidden="true">
          {width > 0 && (
            <span
              className={
                lowSample
                  ? "fric-bar-fill fric-bar-fill-muted"
                  : "fric-bar-fill"
              }
              style={{
                width: `${width}%`,
                background: FRICTION_COLORS.assistantCorrection,
              }}
            />
          )}
        </div>
        <span
          className={
            muted
              ? "fric-bar-val fric-bar-val-wide fric-bar-val-muted"
              : "fric-bar-val fric-bar-val-wide"
          }
        >
          {lowSample && <i className="fric-low-diamond" aria-hidden="true" />}
          {fmtPct(item.correctedRate)} ({fmtCount(item.correctedN)}/
          {fmtCount(item.correctedDen)}){isTautological ? " by def." : ""}
        </span>
      </div>
    </HoverTip>
  );
}

function BehavioralRegimesPanel({
  regimes,
  rollupTasksTotal,
  minRateN,
}: {
  regimes: Row[];
  rollupTasksTotal: number;
  minRateN: number;
}) {
  const [search, setSearch] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: RegimeSortKey; dir: SortDir }>({
    key: "tasks",
    dir: "desc",
  });

  const { items, total } = toRegimeItems(regimes);
  const outcomes = [...new Set(items.map((i) => i.rawOutcome).filter(Boolean))];
  const hasLowSample = items.some(
    (i) => i.correctedDen > 0 && i.correctedDen < minRateN,
  );
  const maxShare = niceRateCeiling(
    items.map((i) => i.sharePct),
    20,
  );

  const trimmed = search.trim();
  const mult = sort.dir === "asc" ? 1 : -1;
  const filtered = items
    .filter((i) => !outcomeFilter || i.rawOutcome === outcomeFilter)
    .map((item) => ({
      item,
      rank: rankSearchMatch(trimmed, item.regime, item.outcome),
    }))
    .filter((entry) => entry.rank >= 0)
    .toSorted((a, b) => {
      if (trimmed && b.rank !== a.rank) return b.rank - a.rank;
      if (sort.key === "regime") {
        return (
          mult *
          `${a.item.regime} ${a.item.outcome}`.localeCompare(
            `${b.item.regime} ${b.item.outcome}`,
          )
        );
      }
      if (sort.key === "sharePct") {
        return mult * (a.item.sharePct - b.item.sharePct);
      }
      if (sort.key === "correctedRate") {
        const diff = compareNullable(
          a.item.correctedRate,
          b.item.correctedRate,
          mult,
        );
        return diff !== 0 ? diff : b.item.correctedDen - a.item.correctedDen;
      }
      return mult * (a.item.tasks - b.item.tasks);
    })
    .map((entry) => entry.item);

  const visible = showAll ? filtered : filtered.slice(0, 10);

  return (
    <Panel
      title="Behavioral regimes"
      titleTip="Ranks deterministic workflow regimes paired with terminal outcomes and observed follow-up correction rates."
      source="regimes"
      signals={["friction.outcome_state", "intent.corrected"]}
      span={12}
      zone="breakdown"
      dataQ="Q20"
      hideContributors
      chartGuide={REGIMES_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Task-record base:</strong> shares divide by{" "}
            <strong>{fmtCount(total)}</strong> task records in the selected
            window (daily totals record{" "}
            <strong>{fmtCount(rollupTasksTotal)}</strong> tasks; slight
            differences arise at UTC day boundaries).
          </li>
          <li>
            <strong>Follow-up corrected:</strong> covers only the labelled
            follow-up subset inside each regime; blank cells indicate zero
            labelled follow-ups.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote dataset="regimes" subject="Behavioral regimes" />
      {items.length === 0 ? (
        <p className="empty">
          No behavioral regime rows in the selected range.
        </p>
      ) : (
        <>
          <div className="fric-list-controls">
            <div className="fric-list-inputs">
              <input
                type="search"
                className="fric-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${fmtCount(items.length)} regime-outcome pairs…`}
                aria-label="Search behavioral regimes"
              />
              <select
                className="fric-select"
                value={outcomeFilter}
                onChange={(e) => setOutcomeFilter(e.target.value)}
                aria-label="Filter regimes by terminal outcome"
              >
                <option value="">
                  All outcomes ({fmtCount(outcomes.length)})
                </option>
                {outcomes.map((raw) => (
                  <option key={raw} value={raw}>
                    {outcomeLabel(raw)}
                  </option>
                ))}
              </select>
            </div>
            <span className="fric-scope-note">
              Showing {fmtCount(visible.length)} of {fmtCount(filtered.length)}
            </span>
          </div>

          <div className="aa-dot-legend">
            <span>
              <i style={{ background: FRICTION_COLORS.regimeBar }} />
              Share of tasks (0–{maxShare}%)
            </span>
            <span>
              <i style={{ background: FRICTION_COLORS.assistantCorrection }} />
              Follow-up corrected (0–100%, lower is better ↓)
            </span>
            {hasLowSample && (
              <span>
                <i className="key-hollow-diamond" aria-hidden="true" />
                Low sample (&lt; {minRateN} prompts)
              </span>
            )}
          </div>

          <div
            className="fric-bar-list"
            role="table"
            aria-label="Behavioral regimes and outcomes"
          >
            <div className="fric-regimes-head" role="row">
              <SortHeadCell
                label="Regime & outcome"
                colKey="regime"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "regime", "asc"))}
              />
              <SortHeadCell
                label="Share of tasks"
                colKey="sharePct"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "sharePct", "desc"))}
              />
              <SortHeadCell
                label="Tasks"
                colKey="tasks"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "tasks", "desc"))}
              />
              <SortHeadCell
                label="Follow-up corrected"
                colKey="correctedRate"
                sort={sort}
                onClick={() =>
                  setSort((s) => nextSort(s, "correctedRate", "desc"))
                }
              />
            </div>

            {visible.length === 0 ? (
              <p className="empty">No regimes match your filter.</p>
            ) : (
              visible.map((item) => {
                const expanded = expandedKey === item.key;
                const shareW = pctWidth(item.sharePct, maxShare);
                return (
                  <div
                    key={item.key}
                    className={
                      expanded ? "fric-row-wrap is-expanded" : "fric-row-wrap"
                    }
                    role="rowgroup"
                  >
                    <div className="fric-regimes-row" role="row">
                      <div className="fric-label-cell" role="cell">
                        <button
                          type="button"
                          className="spark-expand-btn"
                          aria-expanded={expanded}
                          aria-label={`${expanded ? "Collapse" : "Expand"} details for ${item.regime} (${item.outcome})`}
                          onClick={() =>
                            setExpandedKey((prev) =>
                              prev === item.key ? null : item.key,
                            )
                          }
                        >
                          <span
                            className={
                              expanded
                                ? "spark-expand-icon is-open"
                                : "spark-expand-icon"
                            }
                            aria-hidden="true"
                          >
                            ▸
                          </span>
                        </button>
                        <div className="fric-label-stack">
                          <span className="fric-label-primary-text">
                            {item.regime}
                          </span>
                          <span className="fric-label-sub">{item.outcome}</span>
                        </div>
                      </div>

                      <div className="fric-bar-cell" role="cell">
                        <div className="fric-bar-track" aria-hidden="true">
                          {shareW > 0 && (
                            <span
                              className="fric-bar-fill"
                              style={{
                                width: `${shareW}%`,
                                background: FRICTION_COLORS.regimeBar,
                              }}
                            />
                          )}
                        </div>
                        <span className="fric-bar-val">
                          {fmtPct(item.sharePct)}
                        </span>
                      </div>

                      <div className="fric-num-cell" role="cell">
                        {fmtCount(item.tasks)}
                      </div>

                      <div className="fric-bar-host" role="cell">
                        <RegimeCorrectedCell item={item} minRateN={minRateN} />
                      </div>
                    </div>
                    {expanded && (
                      <div className="fric-row-drawer">
                        <dl className="fric-drawer-dl">
                          <div className="fric-drawer-item fric-drawer-item-prose">
                            <dt>Regime meaning</dt>
                            <dd>{item.desc}</dd>
                          </div>
                          <div className="fric-drawer-item fric-drawer-item-prose">
                            <dt>Outcome meaning</dt>
                            <dd>{outcomeDesc(item.rawOutcome)}</dd>
                          </div>
                          <div className="fric-drawer-item">
                            <dt>Labelled coverage</dt>
                            <dd>
                              {fmtCount(item.correctedDen)} of{" "}
                              {fmtCount(item.tasks)} tasks (
                              {fmtCount(
                                Math.max(0, item.tasks - item.correctedDen),
                              )}{" "}
                              unlabelled)
                            </dd>
                          </div>
                        </dl>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="fric-panel-foot">
            <span>
              {fmtCount(total)} task records across {fmtCount(items.length)}{" "}
              regime-outcome pairs
              {rollupTasksTotal > 0 && total !== rollupTasksTotal
                ? ` (vs. ${fmtCount(rollupTasksTotal)} daily-total tasks due to UTC boundary timing)`
                : ""}
              . Blank corrected cells = zero labelled follow-ups.
            </span>
            {filtered.length > 10 && (
              <button
                type="button"
                className="fric-more-btn"
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll
                  ? "Show top 10"
                  : `Show all ${fmtCount(filtered.length)} regimes`}
              </button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

export function FrictionAttributionTab({
  frictionTargets,
  correctionKinds,
  regimes,
  rollupTasksTotal,
  rollupLabelledDen,
  minRateN,
  followUpMissing,
}: {
  frictionTargets: Row[];
  correctionKinds: Row[];
  regimes: Row[];
  rollupTasksTotal: number;
  rollupLabelledDen: number;
  minRateN: number;
  followUpMissing?: SignalSupport[] | null | undefined;
}) {
  return (
    <Section zone="breakdown" dataQ="Q20" hideContributors>
      <FrictionTargetsPanel
        frictionTargets={frictionTargets}
        rollupLabelledDen={rollupLabelledDen}
        followUpMissing={followUpMissing}
      />
      <CorrectionKindsPanel
        correctionKinds={correctionKinds}
        minRateN={minRateN}
        followUpMissing={followUpMissing}
      />
      <BehavioralRegimesPanel
        regimes={regimes}
        rollupTasksTotal={rollupTasksTotal}
        minRateN={minRateN}
      />
    </Section>
  );
}
