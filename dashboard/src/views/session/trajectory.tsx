import { Fragment, useMemo, useState } from "react";
import type { Row } from "../../contracts";
import { HoverTip, Panel, Section, ViewLink } from "../../components";
import {
  resolveWindowStart,
  TRAJECTORY_WINDOW_SIZE,
  TrajectoryWindowBar,
} from "./trajectory-window";
import {
  bucketClassLabel,
  correctionKindLabel,
  effortLabel,
  fmtCount,
  fmtDecimal,
  fmtFlag,
  fmtSeconds,
  fmtTokens,
  frictionTargetLabel,
  handoffIntentLabel,
  maybe,
  num,
  outcomeLabel,
  plural,
  regimeLabel,
  serviceTierLabel,
  shortUuid7,
  taskTypeLabel,
  verifyDepthLabel,
} from "../../format";
import {
  cleanOptionalText,
  compareNumbersNullable,
  compareStringsEmptyLast,
  formatFullUtc,
  formatTrajectoryAvg,
  formatTrajectoryMetric,
  formatTurnStarted,
  nextSortState,
  niceCeiling,
  niceDurationCeiling,
  OUTCOME_KEY_GLOSS,
  outcomeVisual,
  sortAria,
  sortMark,
  TURN_TABLE_PAGE_SIZE,
  turnDiagnosticsEmptyText,
  type OutcomeVisual,
  type SessionTab,
  type SortDir,
  type TrajectoryMetric,
} from "./model";

type TurnSortKey =
  | "turn"
  | "started"
  | "outcome"
  | "regime"
  | "verify"
  | "calls"
  | "failed"
  | "duration"
  | "tokens";

type TurnDatum = {
  idx: number;
  turnNumber: number;
  taskId: string;
  startedRaw: string;
  startedShort: string;
  startedFull: string;
  durationSec: number | null;
  outcomeRaw: string;
  outcomeText: string;
  outcomeVis: OutcomeVisual;
  regimeRaw: string;
  regimeText: string;
  verifyRaw: string;
  verifyText: string;
  toolCalls: number;
  failedCalls: number;
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  model: string;
  effort: string;
  serviceTier: string;
  projectBucket: string;
  bucketClass: string;
  taskType: string;
  modelSteps: number | null;
  editCalls: number | null;
  verifyCalls: number | null;
  verifiedAfterEdit: unknown;
  abandonedRed: unknown;
  structuralClean: unknown;
  cleanInteractive: unknown;
  frictionTarget: string;
  correctionKind: string;
  handoffIntent: string;
  proactiveGap: number | null;
  reworkSeverity: number | null;
  interrupted: number;
  steered: number;
  errored: number;
  endedOnFailedTool: number;
};

const TRAJECTORY_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Ordered turn bars + lineage rail:</strong> each column aligns one
      turn&apos;s metric bar (Tokens, Duration, or Tool calls) directly above
      its shape-coded outcome node on the sequence rail.
    </li>
    <li>
      <strong>Session average line:</strong> the dashed horizontal reference
      marks the mean per-turn value across displayed turns.
    </li>
    <li>
      <strong>Click any turn</strong> to scope Turn diagnostics, Tool calls, and
      User signals to that turn; click again or use <strong>Clear turn</strong>{" "}
      to reset.
    </li>
  </ul>
);

const TRAJECTORY_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Outcome vs. Verification:</strong> Outcome classifies how the turn
      ended across user signals, tool errors, and follow-up labels; Verification
      tracks the highest check tier reached after the final source edit
      (independent of Outcome).
    </li>
    <li>
      <strong>Tokens:</strong> total attributed model tokens (input + output)
      for each turn. On tool-calls view, red base segments highlight failed
      calls within total calls.
    </li>
  </ul>
);

const DIAGNOSTICS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Expand any turn (▸)</strong> to open its recessed detail drawer
      with provenance, model/effort config, edit/verify counts, and Jev
      follow-up friction attributes.
    </li>
    <li>
      <strong>Sortable columns:</strong> click any header to sort by turn order,
      timing, outcome, regime, verification, tool failures, duration, or tokens.
    </li>
  </ul>
);

const DIAGNOSTICS_DATA_NOTE = (
  <ul className="popover-bullets">
    <li>
      <strong>Outcome distinction:</strong> Clean accepted ended with zero
      rework or friction; Accepted ended accepted after minor tool recovery or
      follow-up.
    </li>
    <li>
      <strong>Regime &amp; Model:</strong> Regime classifies the turn&apos;s
      workflow pattern. Task model records the representative model on the task
      row while turn tokens sum all root and subagent calls within that turn
      (see Usage &amp; models for exact per-model token splits).
    </li>
    <li>
      <strong>Structural clean:</strong> outcome-free provenance and timing
      hygiene check (Yes = genuine interactive turn; ignores tool errors and
      verification outcomes).
    </li>
  </ul>
);

const optLabel = (raw: unknown, fn: (v: unknown) => string): string => {
  const clean = cleanOptionalText(raw);
  return clean ? fn(clean) : "";
};

function toTurnDatum(task: Row, idx: number, multiDay: boolean): TurnDatum {
  const outcomeRaw = String(task["outcome_state"] ?? "");
  return {
    idx,
    turnNumber: idx + 1,
    taskId: cleanOptionalText(task["task_id"]),
    startedRaw: String(task["started"] ?? ""),
    startedShort: formatTurnStarted(task["started"], multiDay),
    startedFull: formatFullUtc(task["started"]),
    durationSec: maybe(task["duration_seconds"]),
    outcomeRaw,
    outcomeText: outcomeRaw ? outcomeLabel(outcomeRaw) : "",
    outcomeVis: outcomeVisual(outcomeRaw),
    regimeRaw: cleanOptionalText(task["behavioral_regime"]),
    regimeText: optLabel(task["behavioral_regime"], regimeLabel),
    verifyRaw: cleanOptionalText(task["verify_depth"]),
    verifyText: optLabel(task["verify_depth"], verifyDepthLabel),
    toolCalls: Math.max(0, num(task["tool_calls"])),
    failedCalls: Math.max(0, num(task["failed_tool_calls"])),
    totalTokens: maybe(task["total_tokens"]),
    inputTokens: maybe(task["input_tokens"]),
    outputTokens: maybe(task["output_tokens"]),
    reasoningTokens: maybe(task["reasoning_tokens"]),
    model: cleanOptionalText(task["model"]),
    effort: effortLabel(task["effort"]),
    serviceTier: optLabel(task["service_tier"], serviceTierLabel),
    projectBucket: cleanOptionalText(task["project_bucket"]),
    bucketClass: optLabel(task["bucket_class"], bucketClassLabel),
    taskType: optLabel(task["task_type"], taskTypeLabel),
    modelSteps: maybe(task["model_steps"]),
    editCalls: maybe(task["edit_calls"]),
    verifyCalls: maybe(task["verify_calls"]),
    verifiedAfterEdit: task["verified_after_last_edit"],
    abandonedRed: task["abandoned_red_verify"],
    structuralClean: task["is_structural_clean"],
    cleanInteractive: task["is_clean_interactive"],
    frictionTarget: optLabel(task["friction_target_next"], frictionTargetLabel),
    correctionKind: optLabel(
      task["correction_kind"] ?? task["correction_kind_next"],
      correctionKindLabel,
    ),
    handoffIntent: optLabel(task["handoff_intent_next"], handoffIntentLabel),
    proactiveGap: maybe(task["proactive_gap_next"]),
    reworkSeverity: maybe(task["rework_severity_next"]),
    interrupted: num(task["interrupted"]),
    steered: num(task["steered"]),
    errored: num(task["errored"]),
    endedOnFailedTool: num(task["ended_on_failed_tool"]),
  };
}

function buildTurnData(tasks: Row[], multiDay: boolean): TurnDatum[] {
  return tasks.map((task, idx) => toTurnDatum(task, idx, multiDay));
}

function metricValueOf(turn: TurnDatum, metric: TrajectoryMetric): number {
  if (metric === "tokens") return Math.max(0, turn.totalTokens ?? 0);
  if (metric === "duration") return Math.max(0, turn.durationSec ?? 0);
  return turn.toolCalls;
}

function presentTierLegend(turns: TurnDatum[]) {
  const present = new Set(turns.map((t) => t.outcomeVis.tier));
  const items: {
    tier: string;
    glyph: string;
    swatch: string;
    label: string;
  }[] = [];
  if (present.has("healthy")) {
    items.push({
      tier: "healthy",
      glyph: "●",
      swatch: "var(--color-status-healthy)",
      label: "Accepted",
    });
  }
  if (present.has("amber")) {
    items.push({
      tier: "amber",
      glyph: "◐",
      swatch: "var(--color-status-stray-explained)",
      label: "Corrected / steered / frustrated",
    });
  }
  if (present.has("critical")) {
    items.push({
      tier: "critical",
      glyph: "■",
      swatch: "var(--color-status-stray-unexplained)",
      label: "Interrupted / critical",
    });
  }
  if (present.has("neutral")) {
    items.push({
      tier: "neutral",
      glyph: "○",
      swatch: "var(--color-muted)",
      label: "Continued / other",
    });
  }
  return items;
}

function OutcomeNodeSvg({
  cx,
  cy,
  r,
  vis,
  selected,
}: {
  cx: number;
  cy: number;
  r: number;
  vis: OutcomeVisual;
  selected: boolean;
}) {
  const sq = r * 1.8;
  return (
    <g>
      {selected && (
        <circle
          cx={cx}
          cy={cy}
          r={r + 3.4}
          fill="none"
          stroke="var(--color-primary)"
          strokeWidth={1.8}
        />
      )}
      {vis.tier === "critical" ? (
        <rect
          x={cx - sq / 2}
          y={cy - sq / 2}
          width={sq}
          height={sq}
          rx={1}
          fill={vis.swatch}
        />
      ) : vis.tier === "amber" ? (
        <>
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="var(--color-paper)"
            stroke={vis.swatch}
            strokeWidth={1.5}
          />
          <path
            d={`M ${cx} ${cy - r} A ${r} ${r} 0 0 0 ${cx} ${cy + r} Z`}
            fill={vis.swatch}
          />
        </>
      ) : vis.tier === "healthy" ? (
        <circle cx={cx} cy={cy} r={r} fill={vis.swatch} />
      ) : (
        <circle
          cx={cx}
          cy={cy}
          r={Math.max(2.2, r - 0.4)}
          fill="var(--color-paper)"
          stroke={vis.swatch}
          strokeWidth={1.5}
        />
      )}
    </g>
  );
}

function computeXTickIndices(count: number, plotW: number): Set<number> {
  const result = new Set<number>();
  if (count === 0) return result;
  const maxTicks = Math.min(count, 12);
  const step = Math.max(1, Math.ceil(count / maxTicks));
  let lastX = -Infinity;
  const slotW = plotW / count;
  for (let i = 0; i < count; i += step) {
    const cx = i * slotW + slotW / 2;
    if (cx - lastX >= 44) {
      result.add(i);
      lastX = cx;
    }
  }
  const finalCx = (count - 1) * slotW + slotW / 2;
  if (finalCx - lastX >= 44) {
    result.add(count - 1);
  }
  return result;
}

function TrajectorySlotSvg({
  turn,
  slot,
  state,
  onHover,
  onSelect,
}: {
  turn: TurnDatum;
  slot: {
    x: number;
    cx: number;
    slotW: number;
    barW: number;
    nodeR: number;
    barTop: number;
    barBottom: number;
    railY: number;
    h: number;
    failH: number;
    hasFailedCap: boolean;
    metricColor: string;
    showTick: boolean;
    labelText: string;
  };
  state: { isSelected: boolean; isHovered: boolean; dimmed: boolean };
  onHover: (idx: number | null) => void;
  onSelect: () => void;
}) {
  const highlighted = state.isSelected || state.isHovered;
  const slotFill = state.isSelected
    ? "var(--color-selection)"
    : "var(--color-raised)";
  const barOpacity = state.dimmed ? 0.3 : 0.92;
  const nodeOpacity = state.dimmed ? 0.45 : 1;
  const capY = Math.max(slot.barTop + 3, slot.barBottom - slot.h - 6);
  return (
    <g
      className="ses-bar-hit"
      role="button"
      tabIndex={0}
      aria-pressed={state.isSelected}
      aria-label={slot.labelText}
      onMouseEnter={() => onHover(turn.idx)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onHover(turn.idx)}
      onBlur={() => onHover(null)}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      <rect
        x={slot.x}
        y={slot.barTop - 4}
        width={slot.slotW}
        height={slot.railY - slot.barTop + 24}
        fill={slotFill}
        opacity={highlighted ? 0.75 : 0}
        className="ses-bar-focus-ring"
      />
      {slot.h > 0 && (
        <rect
          x={slot.cx - slot.barW / 2}
          y={slot.barBottom - slot.h}
          width={slot.barW}
          height={slot.h}
          rx={1.5}
          fill={slot.metricColor}
          opacity={barOpacity}
        />
      )}
      {slot.failH > 0 && (
        <rect
          x={slot.cx - slot.barW / 2}
          y={slot.barBottom - slot.failH}
          width={slot.barW}
          height={slot.failH}
          rx={1}
          fill="var(--color-status-stray-unexplained)"
          opacity={nodeOpacity}
        />
      )}
      {slot.hasFailedCap && (
        <path
          d={`M ${slot.cx} ${capY - 3} L ${slot.cx + 3.2} ${capY + 2.4} L ${slot.cx - 3.2} ${capY + 2.4} Z`}
          fill="var(--color-status-stray-unexplained)"
          opacity={nodeOpacity}
        />
      )}
      <g opacity={nodeOpacity}>
        <OutcomeNodeSvg
          cx={slot.cx}
          cy={slot.railY}
          r={slot.nodeR}
          vis={turn.outcomeVis}
          selected={state.isSelected}
        />
      </g>
      {slot.showTick && (
        <text
          x={slot.cx}
          y={198}
          textAnchor="middle"
          className="ses-svg-tick"
          aria-hidden="true"
        >
          T{turn.turnNumber}
        </text>
      )}
    </g>
  );
}

const METRIC_BAR_COLORS: Record<TrajectoryMetric, string> = {
  tokens: "var(--color-text-2)",
  duration: "var(--color-cat-5)",
  calls: "var(--color-cat-10)",
};

function TrajectoryCaptionBar({ metric }: { metric: TrajectoryMetric }) {
  const color = METRIC_BAR_COLORS[metric];
  if (metric === "calls") {
    return (
      <div className="ses-chart-caption">
        <span className="ses-key-item">
          <span
            className="ses-key-bar-swatch"
            style={{ background: color }}
            aria-hidden="true"
          />
          Tool calls per turn
          <span
            className="ses-key-bar-swatch"
            style={{
              background: "var(--color-status-stray-unexplained)",
              marginLeft: "8px",
            }}
            aria-hidden="true"
          />
          Failed share
          <b
            style={{
              color: "var(--color-status-stray-unexplained)",
              fontSize: "10px",
              marginLeft: "8px",
            }}
            aria-hidden="true"
          >
            ▲
          </b>
          Has failed calls
        </span>
        <span>Lower failures is better ↓</span>
      </div>
    );
  }
  const label =
    metric === "tokens"
      ? "Tokens per turn (input + output)"
      : "Active duration per turn";
  return (
    <div className="ses-chart-caption">
      <span className="ses-key-item">
        <span
          className="ses-key-bar-swatch"
          style={{ background: color }}
          aria-hidden="true"
        />
        {label}
      </span>
      <span>Dashed line = session mean</span>
    </div>
  );
}

function TrajectorySvgChart({
  turns,
  metric,
  turnName,
  selectedTurn,
  hoveredTurn,
  onHoverTurn,
  onSelectTurn,
}: {
  turns: TurnDatum[];
  metric: TrajectoryMetric;
  turnName: string;
  selectedTurn: number | null;
  hoveredTurn: number | null;
  onHoverTurn: (idx: number | null) => void;
  onSelectTurn: (idx: number | null) => void;
}) {
  const W = 1000;
  const H = 212;
  const padL = 68;
  const padR = 108;
  const plotW = W - padL - padR;
  const barTop = 18;
  const barBottom = 132;
  const barH = barBottom - barTop;
  const railY = 164;

  const values = turns.map((t) => metricValueOf(t, metric));
  const [windowStart, setWindowStart] = useState(0);
  const start = resolveWindowStart(turns.length, windowStart, selectedTurn);
  const visibleTurns = turns.slice(start, start + TRAJECTORY_WINDOW_SIZE);
  const visibleValues = visibleTurns.map((t) => metricValueOf(t, metric));
  const ceil =
    metric === "duration"
      ? niceDurationCeiling(values)
      : niceCeiling(values, metric === "tokens" ? 10_000 : 5);
  const sum = values.reduce((a, b) => a + b, 0);
  const avg = turns.length > 0 ? sum / turns.length : 0;
  const avgY = barBottom - Math.min(1, avg / ceil) * barH;
  const clampedAvgLabelY = Math.max(
    barTop + 8,
    Math.min(barBottom - 4, avgY + 4),
  );

  const slotW = plotW / Math.max(1, visibleTurns.length);
  const barW = Math.max(1.5, Math.min(28, slotW * 0.64));
  const nodeR = Math.max(2, Math.min(4.2, slotW * 0.34));
  const ticks = computeXTickIndices(visibleTurns.length, plotW);

  const metricColor = METRIC_BAR_COLORS[metric];

  return (
    <div className="ses-chart-frame">
      <TrajectoryCaptionBar metric={metric} />
      <TrajectoryWindowBar
        start={start}
        end={start + visibleTurns.length}
        total={turns.length}
        turnName={turnName}
        onPrev={() =>
          setWindowStart(Math.max(0, start - TRAJECTORY_WINDOW_SIZE))
        }
        onNext={() => setWindowStart(start + TRAJECTORY_WINDOW_SIZE)}
      />
      <svg
        className="ses-chart-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Ordered turn trajectory by ${metric} across ${turns.length} turns`}
      >
        {[0, 0.5, 1].map((frac) => {
          const y = barBottom - frac * barH;
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={y}
                x2={padL + plotW}
                y2={y}
                className="ses-svg-grid"
              />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="ses-svg-tick"
              >
                {formatTrajectoryMetric(ceil * frac, metric)}
              </text>
            </g>
          );
        })}

        {avg > 0 && (
          <g>
            <line
              x1={padL}
              y1={avgY}
              x2={padL + plotW}
              y2={avgY}
              className="ses-svg-avg"
            />
            <text
              x={padL + plotW + 8}
              y={clampedAvgLabelY}
              textAnchor="start"
              className="ses-svg-avg-label"
            >
              {formatTrajectoryAvg(avg, metric)}
            </text>
          </g>
        )}

        {visibleTurns.length > 1 && (
          <line
            x1={padL + slotW / 2}
            y1={railY}
            x2={padL + (visibleTurns.length - 1) * slotW + slotW / 2}
            y2={railY}
            className="ses-svg-rail"
          />
        )}

        <text
          x={padL - 8}
          y={railY + 4}
          textAnchor="end"
          className="ses-svg-label"
        >
          Outcome
        </text>

        {visibleTurns.map((turn, localIdx) => {
          const val = visibleValues[localIdx]!;
          const isSelected = selectedTurn === turn.idx;
          const isHovered = hoveredTurn === turn.idx;
          const h = val > 0 ? Math.max(2, (val / ceil) * barH) : 0;
          const hasFailedCap = metric === "calls" && turn.failedCalls > 0;
          const failH =
            hasFailedCap && turn.toolCalls > 0
              ? Math.min(h, (turn.failedCalls / turn.toolCalls) * h)
              : 0;
          return (
            <TrajectorySlotSvg
              key={turn.taskId || turn.idx}
              turn={turn}
              slot={{
                x: padL + localIdx * slotW,
                cx: padL + localIdx * slotW + slotW / 2,
                slotW,
                barW,
                nodeR,
                barTop,
                barBottom,
                railY,
                h,
                failH,
                hasFailedCap,
                metricColor,
                showTick: ticks.has(localIdx),
                labelText: `${turnName} ${turn.turnNumber}: ${formatTrajectoryMetric(val, metric)}, ${turn.outcomeText || "recorded"}`,
              }}
              state={{
                isSelected,
                isHovered,
                dimmed: selectedTurn !== null && !isSelected && !isHovered,
              }}
              onHover={onHoverTurn}
              onSelect={() => onSelectTurn(isSelected ? null : turn.idx)}
            />
          );
        })}
      </svg>
    </div>
  );
}

function ExpandChevron({ open }: { open: boolean }) {
  return (
    <svg
      className={open ? "spark-expand-icon is-open" : "spark-expand-icon"}
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.2 2.5L7.8 6L4.2 9.5" />
    </svg>
  );
}

function DrawerProvenanceGroup({ turn }: { turn: TurnDatum }) {
  return (
    <div className="ses-drawer-group">
      <div className="ses-drawer-group-title">Provenance &amp; config</div>
      <dl className="ses-drawer-dl">
        {turn.taskId && (
          <div className="ses-drawer-dl-row">
            <dt>Task ID</dt>
            <dd data-kind="id">
              <code>{shortUuid7(turn.taskId)}</code>
            </dd>
          </div>
        )}
        {turn.projectBucket && (
          <div className="ses-drawer-dl-row">
            <dt>Project bucket</dt>
            <dd>
              <ViewLink
                view="overview"
                filterPatch={{ project_bucket: turn.projectBucket }}
                ariaLabel={`Open Overview for ${turn.projectBucket}`}
              >
                {turn.projectBucket}
              </ViewLink>
            </dd>
          </div>
        )}
        {turn.bucketClass && (
          <div className="ses-drawer-dl-row">
            <dt>Class</dt>
            <dd>{turn.bucketClass}</dd>
          </div>
        )}
        {turn.model && (
          <div className="ses-drawer-dl-row">
            <dt>
              <HoverTip
                align="left"
                underline
                tip="Representative model recorded on the task row. Turn token totals sum all root and subagent calls within the turn; open Usage & models for exact per-model token splits."
              >
                <span tabIndex={0}>Task model</span>
              </HoverTip>
            </dt>
            <dd>{turn.model}</dd>
          </div>
        )}
        <div className="ses-drawer-dl-row">
          <dt>Effort</dt>
          <dd>{turn.effort}</dd>
        </div>
        {turn.serviceTier && (
          <div className="ses-drawer-dl-row">
            <dt>Service tier</dt>
            <dd>{turn.serviceTier}</dd>
          </div>
        )}
        {turn.taskType && (
          <div className="ses-drawer-dl-row">
            <dt>Task type</dt>
            <dd>{turn.taskType}</dd>
          </div>
        )}
        <div className="ses-drawer-dl-row">
          <dt>Structural clean</dt>
          <dd>{fmtFlag(turn.structuralClean)}</dd>
        </div>
      </dl>
    </div>
  );
}

function DrawerExecutionGroup({ turn }: { turn: TurnDatum }) {
  return (
    <div className="ses-drawer-group">
      <div className="ses-drawer-group-title">Tokens &amp; execution</div>
      <dl className="ses-drawer-dl">
        {turn.modelSteps !== null && (
          <div className="ses-drawer-dl-row">
            <dt>Model steps</dt>
            <dd>{fmtCount(turn.modelSteps)}</dd>
          </div>
        )}
        {turn.inputTokens !== null && (
          <div className="ses-drawer-dl-row">
            <dt>Input tokens</dt>
            <dd>{fmtTokens(turn.inputTokens)}</dd>
          </div>
        )}
        {turn.outputTokens !== null && (
          <div className="ses-drawer-dl-row">
            <dt>Output tokens</dt>
            <dd>{fmtTokens(turn.outputTokens)}</dd>
          </div>
        )}
        {turn.reasoningTokens !== null && turn.reasoningTokens > 0 && (
          <div className="ses-drawer-dl-row">
            <dt>Reasoning tokens</dt>
            <dd>{fmtTokens(turn.reasoningTokens)}</dd>
          </div>
        )}
        {turn.editCalls !== null && (
          <div className="ses-drawer-dl-row">
            <dt>Edit calls</dt>
            <dd>{fmtCount(turn.editCalls)}</dd>
          </div>
        )}
        {turn.verifyCalls !== null && (
          <div className="ses-drawer-dl-row">
            <dt>Verify calls</dt>
            <dd>{fmtCount(turn.verifyCalls)}</dd>
          </div>
        )}
        <div className="ses-drawer-dl-row">
          <dt>Verified after edit</dt>
          <dd>
            {turn.editCalls === 0 && num(turn.verifiedAfterEdit) !== 1
              ? "Not applicable"
              : fmtFlag(turn.verifiedAfterEdit)}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function turnFlagsText(turn: TurnDatum): string {
  return [
    turn.interrupted === 1 ? "Interrupted" : "",
    turn.steered === 1 ? "Steered" : "",
    turn.errored === 1 ? "Errored" : "",
    turn.endedOnFailedTool === 1 ? "Ended on failed tool" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

function DrawerFrictionGroup({ turn }: { turn: TurnDatum }) {
  const flags = turnFlagsText(turn);
  return (
    <div className="ses-drawer-group">
      <div className="ses-drawer-group-title">
        Follow-up friction &amp; handoff
      </div>
      <dl className="ses-drawer-dl">
        <div className="ses-drawer-dl-row">
          <dt>Friction target</dt>
          <dd>{turn.frictionTarget || "Unlabelled"}</dd>
        </div>
        {turn.correctionKind && (
          <div className="ses-drawer-dl-row">
            <dt>Correction kind</dt>
            <dd>{turn.correctionKind}</dd>
          </div>
        )}
        {turn.handoffIntent && (
          <div className="ses-drawer-dl-row">
            <dt>Handoff intent</dt>
            <dd>{turn.handoffIntent}</dd>
          </div>
        )}
        {turn.proactiveGap !== null && (
          <div className="ses-drawer-dl-row">
            <dt>Proactive gap</dt>
            <dd>{fmtDecimal(turn.proactiveGap, 2)}</dd>
          </div>
        )}
        {turn.reworkSeverity !== null && (
          <div className="ses-drawer-dl-row">
            <dt>Rework severity</dt>
            <dd>{fmtCount(turn.reworkSeverity)}</dd>
          </div>
        )}
        <div className="ses-drawer-dl-row">
          <dt>
            <HoverTip
              align="left"
              underline
              tip="Whether this turn ended with a failing test or verification check still unresolved."
            >
              <span tabIndex={0}>Abandoned red checks</span>
            </HoverTip>
          </dt>
          <dd>{fmtFlag(turn.abandonedRed)}</dd>
        </div>
        {flags && (
          <div className="ses-drawer-dl-row">
            <dt>Flags</dt>
            <dd>{flags}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function TurnDetailDrawer({
  turn,
  turnName,
  isSelected,
  onSelectTurn,
  onJumpTab,
}: {
  turn: TurnDatum;
  turnName: string;
  isSelected: boolean;
  onSelectTurn: (idx: number | null) => void;
  onJumpTab: (tab: SessionTab, turnOverride?: number | null) => void;
}) {
  return (
    <div className="ses-drawer">
      <div className="ses-drawer-actions">
        <button
          type="button"
          className={`ses-action-btn${isSelected ? " is-active" : ""}`}
          onClick={() => onSelectTurn(isSelected ? null : turn.idx)}
        >
          {isSelected
            ? `Scoped to ${turnName} ${turn.turnNumber} (clear)`
            : `Scope to ${turnName} ${turn.turnNumber}`}
        </button>
        <button
          type="button"
          className="ses-action-btn"
          onClick={() => onJumpTab("calls", turn.idx)}
        >
          Inspect tool calls →
        </button>
        <button
          type="button"
          className="ses-action-btn"
          onClick={() => onJumpTab("signals", turn.idx)}
        >
          Inspect user signals →
        </button>
      </div>

      <div className="ses-drawer-grid">
        <DrawerProvenanceGroup turn={turn} />
        <DrawerExecutionGroup turn={turn} />
        <DrawerFrictionGroup turn={turn} />
      </div>
    </div>
  );
}

function compareTurns(
  a: TurnDatum,
  b: TurnDatum,
  key: TurnSortKey,
  mult: number,
): number {
  if (key === "turn") return mult * (a.turnNumber - b.turnNumber);
  if (key === "started")
    return compareStringsEmptyLast(a.startedRaw, b.startedRaw, mult);
  if (key === "outcome")
    return compareStringsEmptyLast(a.outcomeText, b.outcomeText, mult);
  if (key === "regime")
    return compareStringsEmptyLast(a.regimeText, b.regimeText, mult);
  if (key === "verify")
    return compareStringsEmptyLast(a.verifyText, b.verifyText, mult);
  if (key === "calls") return mult * (a.toolCalls - b.toolCalls);
  if (key === "failed") return mult * (a.failedCalls - b.failedCalls);
  if (key === "duration")
    return compareNumbersNullable(a.durationSec, b.durationSec, mult);
  return compareNumbersNullable(a.totalTokens, b.totalTokens, mult);
}

function TurnHeaderLabel({
  label,
  tip,
  numeric,
}: {
  label: string;
  tip?: string | undefined;
  numeric: boolean;
}) {
  if (!tip) return <>{label}</>;
  return (
    <HoverTip align={numeric ? "right" : "left"} underline tip={tip}>
      <span>{label}</span>
    </HoverTip>
  );
}

function TurnSortTh({
  label,
  colKey,
  className = "",
  sort,
  onToggle,
  numeric = false,
  tip,
}: {
  label: string;
  colKey: TurnSortKey;
  className?: string;
  sort: { key: TurnSortKey; dir: SortDir } | null;
  onToggle: (key: TurnSortKey, def: SortDir) => void;
  numeric?: boolean;
  tip?: string;
}) {
  const active = sort?.key === colKey;
  const dir = sort?.dir;
  const thCls = `${className}${numeric ? " num" : ""}`.trim();
  const btnCls = `ses-sort-btn${numeric ? " num" : ""}${active ? " active" : ""}`;
  return (
    <th
      scope="col"
      className={thCls || undefined}
      aria-sort={sortAria(active, dir)}
    >
      <button
        type="button"
        className={btnCls}
        onClick={() => onToggle(colKey, numeric ? "desc" : "asc")}
      >
        <TurnHeaderLabel label={label} tip={tip} numeric={numeric} />
        <span className="ses-sort-glyph" aria-hidden="true">
          {sortMark(active, dir)}
        </span>
      </button>
    </th>
  );
}

function TurnReadout({
  activeTurn,
  turnName,
}: {
  activeTurn: TurnDatum | undefined;
  turnName: string;
}) {
  if (!activeTurn) {
    return <span className="aa-drag-sub">Click any turn to scope</span>;
  }
  const failSuffix =
    activeTurn.failedCalls > 0
      ? ` (${fmtCount(activeTurn.failedCalls)} failed)`
      : "";
  const callsPart =
    activeTurn.toolCalls > 0
      ? ` · ${fmtCount(activeTurn.toolCalls)} calls${failSuffix}`
      : "";
  return (
    <>
      <strong>
        {turnName} {activeTurn.turnNumber}
      </strong>{" "}
      · {activeTurn.startedShort} UTC · {fmtTokens(activeTurn.totalTokens)}{" "}
      tokens · {fmtSeconds(activeTurn.durationSec)} · {activeTurn.outcomeText}
      {callsPart}
    </>
  );
}

function TurnTableRow({
  turn,
  turnName,
  isExpanded,
  isSelected,
  onToggleExpand,
  onSelectTurn,
  onJumpTab,
}: {
  turn: TurnDatum;
  turnName: string;
  isExpanded: boolean;
  isSelected: boolean;
  onToggleExpand: () => void;
  onSelectTurn: (idx: number | null) => void;
  onJumpTab: (tab: SessionTab, turnOverride?: number | null) => void;
}) {
  const gloss = OUTCOME_KEY_GLOSS[turn.outcomeRaw];
  const outcomeTitle = gloss
    ? `${turn.outcomeText}: ${gloss}`
    : turn.outcomeText;
  const rowCls = [
    "ses-row",
    isSelected ? "is-selected" : "",
    isExpanded ? "is-expanded" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Fragment>
      <tr id={`session-turn-${turn.turnNumber}`} className={rowCls}>
        <td>
          <span className="ses-turn-cell">
            <button
              type="button"
              className="ses-expand-btn"
              aria-expanded={isExpanded}
              aria-label={`${isExpanded ? "Collapse" : "Expand"} ${turnName} ${turn.turnNumber} details`}
              onClick={onToggleExpand}
            >
              <ExpandChevron open={isExpanded} />
            </button>
            <span className="ses-turn-num">
              {turnName} {turn.turnNumber}
            </span>
          </span>
        </td>
        <td className="ses-mono ses-hide-narrow" title={turn.startedFull}>
          {turn.startedShort}
        </td>
        <td title={outcomeTitle}>
          {turn.outcomeText && (
            <span className="ses-outcome-cell">
              <span
                style={{ color: turn.outcomeVis.swatch }}
                aria-hidden="true"
              >
                {turn.outcomeVis.glyph}
              </span>
              <span className="ses-outcome-label">{turn.outcomeText}</span>
            </span>
          )}
        </td>
        <td title={turn.regimeText}>{turn.regimeText}</td>
        <td title={turn.verifyText}>{turn.verifyText}</td>
        <td className="num">{fmtCount(turn.toolCalls)}</td>
        <td className={`num${turn.failedCalls > 0 ? " ses-cell-fail" : ""}`}>
          {fmtCount(turn.failedCalls)}
        </td>
        <td className="num">
          {turn.durationSec !== null ? fmtSeconds(turn.durationSec) : ""}
        </td>
        <td className="num">
          {turn.totalTokens !== null ? fmtTokens(turn.totalTokens) : ""}
        </td>
      </tr>
      {isExpanded && (
        <tr className="ses-drawer-row">
          <td colSpan={9} className="ses-drawer-cell">
            <TurnDetailDrawer
              turn={turn}
              turnName={turnName}
              isSelected={isSelected}
              onSelectTurn={onSelectTurn}
              onJumpTab={onJumpTab}
            />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function EmptyTrajectoryState({
  historicalHorizonDays,
}: {
  historicalHorizonDays: number | null;
}) {
  if (historicalHorizonDays !== null) {
    return (
      <div className="not-applicable" role="status">
        <b>Historical session beyond {historicalHorizonDays} days</b>
        <p>
          Per-turn task diagnostics are unavailable beyond the{" "}
          {historicalHorizonDays}-day diagnostics snapshot horizon; raw usage,
          model calls, tool calls, and signals remain available in the adjacent
          tabs.
        </p>
      </div>
    );
  }
  return (
    <p className="empty">
      No tasks in this session (usage without a task boundary, or a slash
      command).
    </p>
  );
}

function TrajectoryMetricSwitch({
  metric,
  onSelect,
}: {
  metric: TrajectoryMetric;
  onSelect: (next: TrajectoryMetric) => void;
}) {
  return (
    <div className="ses-seg" role="group" aria-label="Turn trajectory metric">
      {(
        [
          ["tokens", "Tokens"],
          ["duration", "Duration"],
          ["calls", "Tool calls"],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          className={`ses-seg-btn${metric === id ? " active" : ""}`}
          data-label={label}
          aria-pressed={metric === id}
          onClick={() => onSelect(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function TurnTablePager({
  total,
  pageStart,
  visibleCount,
  safePage,
  totalPages,
  onPage,
}: {
  total: number;
  pageStart: number;
  visibleCount: number;
  safePage: number;
  totalPages: number;
  onPage: (next: number) => void;
}) {
  if (total <= TURN_TABLE_PAGE_SIZE) return null;
  return (
    <div className="ses-panel-foot">
      <span>
        Showing {fmtCount(pageStart + 1)}–{fmtCount(pageStart + visibleCount)}{" "}
        of {plural(total, "turn")}
      </span>
      <div className="ses-pager" aria-label="Turn diagnostics pagination">
        <button
          type="button"
          className="ses-pager-btn"
          disabled={safePage <= 0}
          onClick={() => onPage(Math.max(0, safePage - 1))}
        >
          ← Previous
        </button>
        <button
          type="button"
          className="ses-pager-btn"
          disabled={safePage >= totalPages - 1}
          onClick={() => onPage(Math.min(totalPages - 1, safePage + 1))}
        >
          Next →
        </button>
      </div>
    </div>
  );
}

function OutcomeFilterSelect({
  options,
  value,
  onChange,
}: {
  options: string[];
  value: string;
  onChange: (next: string) => void;
}) {
  if (options.length <= 1) return null;
  return (
    <select
      className="ses-panel-select"
      aria-label="Filter turns by outcome"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">All outcomes</option>
      {options.map((code) => (
        <option key={code} value={code}>
          {outcomeLabel(code)}
        </option>
      ))}
    </select>
  );
}

export function SessionTrajectoryTab({
  tasks,
  multiDay,
  historicalHorizonDays,
  partialTurns,
  turnName,
  selectedTurn,
  onSelectTurn,
  onJumpTab,
  initialExpandedTurn,
}: {
  tasks: Row[];
  multiDay: boolean;
  historicalHorizonDays: number | null;
  partialTurns: boolean;
  turnName: string;
  selectedTurn: number | null;
  onSelectTurn: (turn: number | null) => void;
  onJumpTab: (tab: SessionTab, turnOverride?: number | null) => void;
  initialExpandedTurn?: number | undefined;
}) {
  const [metric, setMetric] = useState<TrajectoryMetric>("tokens");
  const [hoveredTurn, setHoveredTurn] = useState<number | null>(null);
  const [outcomeFilter, setOutcomeFilter] = useState<string>("");
  const [sort, setSort] = useState<{ key: TurnSortKey; dir: SortDir } | null>(
    null,
  );
  const [expandedIdx, setExpandedIdx] = useState<number | null>(
    initialExpandedTurn ?? null,
  );
  const [page, setPage] = useState(0);

  const turns = useMemo(
    () => buildTurnData(tasks, multiDay),
    [tasks, multiDay],
  );
  const legendItems = useMemo(() => presentTierLegend(turns), [turns]);
  const outcomeOptions = useMemo(
    () => [...new Set(turns.map((t) => t.outcomeRaw).filter(Boolean))],
    [turns],
  );

  const filteredTurns = useMemo(
    () =>
      turns.filter(
        (t) =>
          (selectedTurn === null || t.idx === selectedTurn) &&
          (!outcomeFilter || t.outcomeRaw === outcomeFilter),
      ),
    [turns, selectedTurn, outcomeFilter],
  );

  const sortedTurns = useMemo(() => {
    if (!sort) return filteredTurns;
    const mult = sort.dir === "asc" ? 1 : -1;
    return filteredTurns.toSorted((a, b) => compareTurns(a, b, sort.key, mult));
  }, [filteredTurns, sort]);

  const totalPages = Math.max(
    1,
    Math.ceil(sortedTurns.length / TURN_TABLE_PAGE_SIZE),
  );
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * TURN_TABLE_PAGE_SIZE;
  const visibleTurns = sortedTurns.slice(
    pageStart,
    pageStart + TURN_TABLE_PAGE_SIZE,
  );

  const focusIdx = hoveredTurn ?? selectedTurn;
  const activeTurn = focusIdx !== null ? turns[focusIdx] : undefined;

  const toggleSort = (key: TurnSortKey, def: SortDir) => {
    setSort((cur) => nextSortState(cur, key, def));
    setPage(0);
  };

  return (
    <Section zone="board" dataQ="Q29" hideContributors>
      <Panel
        title="Turn trajectory timeline"
        titleTip="Ordered turn-by-turn resource usage aligned with shape-coded turn outcomes. Click any turn to scope details."
        signals={[]}
        span={12}
        zone="board"
        dataQ="Q29"
        hideContributors
        headerAction={
          turns.length > 0 ? (
            <TrajectoryMetricSwitch metric={metric} onSelect={setMetric} />
          ) : undefined
        }
        chartGuide={TRAJECTORY_GUIDE}
        infoExtra={TRAJECTORY_DATA_NOTE}
      >
        {partialTurns && (
          <div className="not-applicable" role="status">
            <b>Partial turn history</b>
            <p>
              This session started before the {historicalHorizonDays}-day
              diagnostics snapshot horizon. Only turns inside the horizon are
              shown and numbered; usage, model calls, tool calls, and signals
              cover the full session.
            </p>
          </div>
        )}

        {turns.length === 0 ? (
          <EmptyTrajectoryState historicalHorizonDays={historicalHorizonDays} />
        ) : (
          <>
            <div className="pm-top-bar ses-top-bar">
              <div className="aa-dot-legend">
                {legendItems.map((item) => (
                  <span key={item.tier} className="ses-key-item">
                    <b
                      style={{ color: item.swatch, fontSize: "12px" }}
                      aria-hidden="true"
                    >
                      {item.glyph}
                    </b>
                    {item.label}
                  </span>
                ))}
              </div>
              <div className="pm-readout ses-readout-line" aria-live="polite">
                <TurnReadout activeTurn={activeTurn} turnName={turnName} />
              </div>
            </div>

            <TrajectorySvgChart
              turns={turns}
              metric={metric}
              turnName={turnName}
              selectedTurn={selectedTurn}
              hoveredTurn={hoveredTurn}
              onHoverTurn={setHoveredTurn}
              onSelectTurn={(idx) => {
                onSelectTurn(idx);
                setPage(0);
              }}
            />
          </>
        )}
      </Panel>

      <Panel
        title="Turn diagnostics"
        titleTip="Per-turn workflow regime, verification tier, tool activity, and expandable provenance/Jev friction drawers."
        signals={[]}
        span={12}
        zone="lookup"
        dataQ="Q29"
        hideContributors
        headerAction={
          <OutcomeFilterSelect
            options={outcomeOptions}
            value={outcomeFilter}
            onChange={(next) => {
              setOutcomeFilter(next);
              setPage(0);
            }}
          />
        }
        chartGuide={DIAGNOSTICS_GUIDE}
        infoExtra={DIAGNOSTICS_DATA_NOTE}
      >
        {sortedTurns.length === 0 ? (
          <p className="empty">
            {turns.length === 0
              ? turnDiagnosticsEmptyText(historicalHorizonDays)
              : "No turns match the active outcome filter."}
          </p>
        ) : (
          <>
            <div className="ses-table-wrap">
              <table
                className="ses-table ses-table-fixed"
                aria-label="Turn diagnostics"
              >
                <thead>
                  <tr>
                    <TurnSortTh
                      label="Turn"
                      colKey="turn"
                      className="ses-col-turn"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <TurnSortTh
                      label="Started (UTC)"
                      colKey="started"
                      className="ses-col-started ses-hide-narrow"
                      sort={sort}
                      onToggle={toggleSort}
                    />
                    <TurnSortTh
                      label="Outcome"
                      colKey="outcome"
                      className="ses-col-outcome"
                      sort={sort}
                      onToggle={toggleSort}
                      tip="How the turn ended: Clean accepted = zero rework or friction; Accepted = accepted after minor tool recovery or follow-up; Corrected/Steered = user redirected; Interrupted/Errored = halted."
                    />
                    <TurnSortTh
                      label="Regime"
                      colKey="regime"
                      className="ses-col-regime"
                      sort={sort}
                      onToggle={toggleSort}
                      tip="Mutually exclusive workflow pattern for the turn."
                    />
                    <TurnSortTh
                      label="Verification"
                      colKey="verify"
                      className="ses-col-verify"
                      sort={sort}
                      onToggle={toggleSort}
                      tip="Highest verification tier reached after the final source edit."
                    />
                    <TurnSortTh
                      label="Tool calls"
                      colKey="calls"
                      className="ses-col-calls"
                      sort={sort}
                      onToggle={toggleSort}
                      numeric
                      tip="Total tool invocations during this turn (distinct from provider model steps in the expanded drawer)."
                    />
                    <TurnSortTh
                      label="Failed"
                      colKey="failed"
                      className="ses-col-failed"
                      sort={sort}
                      onToggle={toggleSort}
                      numeric
                      tip="Failed tool calls during this turn (lower is better ↓)."
                    />
                    <TurnSortTh
                      label="Duration"
                      colKey="duration"
                      className="ses-col-dur"
                      sort={sort}
                      onToggle={toggleSort}
                      numeric
                    />
                    <TurnSortTh
                      label="Tokens"
                      colKey="tokens"
                      className="ses-col-tok"
                      sort={sort}
                      onToggle={toggleSort}
                      numeric
                      tip="Total attributed model tokens (input + output) for this turn."
                    />
                  </tr>
                </thead>
                <tbody>
                  {visibleTurns.map((turn) => (
                    <TurnTableRow
                      key={turn.taskId || turn.idx}
                      turn={turn}
                      turnName={turnName}
                      isExpanded={expandedIdx === turn.idx}
                      isSelected={selectedTurn === turn.idx}
                      onToggleExpand={() =>
                        setExpandedIdx(
                          expandedIdx === turn.idx ? null : turn.idx,
                        )
                      }
                      onSelectTurn={onSelectTurn}
                      onJumpTab={onJumpTab}
                    />
                  ))}
                </tbody>
              </table>
            </div>

            <TurnTablePager
              total={sortedTurns.length}
              pageStart={pageStart}
              visibleCount={visibleTurns.length}
              safePage={safePage}
              totalPages={totalPages}
              onPage={setPage}
            />
          </>
        )}
      </Panel>
    </Section>
  );
}
