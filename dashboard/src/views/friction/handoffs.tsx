import { useState } from "react";
import type { Row } from "../../contracts";
import {
  HoverTip,
  Panel,
  Section,
  SessionLink,
  SnapshotHorizonNote,
  ViewLink,
} from "../../components";
import {
  correctionKindLabel,
  effortLabel,
  errorCategoryLabel,
  fmtCount,
  fmtPct,
  fmtProbabilityFlag,
  fmtSeconds,
  handoffIntentLabel,
  maybe,
  num,
  orDash,
  outcomeLabel,
  plural,
  regimeLabel,
  shortTime,
  taskTypeLabel,
} from "../../format";
import {
  FRICTION_COLORS,
  frictionTargetDisplayLabel,
  handoffDimensionMeta,
  humanHarnessName,
  rankSearchMatch,
} from "./model";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { HeaderWithTip } from "../../visualizations/column-tips";

type HandoffDimension =
  "handoff_intent" | "prompt_specificity" | "rework_severity";
type DimSortKey = "label" | "sharePct" | "tasks" | "correctedRate";
type TaskSortKey =
  | "session"
  | "project"
  | "outcome"
  | "target"
  | "kind"
  | "duration"
  | "started";
type SortDir = "asc" | "desc";

const HANDOFF_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>100% composition + correction rate:</strong> hover any donut slice
      or row to cross-highlight exact volume and share across follow-up handoff
      intents, opening prompt specificity, or rework severity.
    </li>
    <li>
      <strong>Follow-up corrected:</strong> lower is better ↓; hollow diamonds
      (◇) flag categories with fewer than 20 labelled follow-up prompts. Rework
      severity applies only to corrected tasks, so each row states the severity
      level meaning beneath its label instead of a circular 100% rate.
    </li>
  </ul>
);

const TASKS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Recent friction worklist:</strong> lists the latest tasks with
      corrections, interrupts, errors, or failed verification (labelled
      corrections ranked first).
    </li>
    <li>
      <strong>Inspect &amp; trace:</strong> click any session ID to open its
      turn-by-turn Session timeline, click a project to filter this view, or
      expand any row (▸) for model, regime, handoff intent, and rework details.
    </li>
  </ul>
);

const DIM_LABELS: Record<HandoffDimension, string> = {
  handoff_intent: "Handoff intents",
  prompt_specificity: "Prompt specificity",
  rework_severity: "Rework severity",
};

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
  hideNarrow = false,
}: {
  label: string;
  colKey: K;
  sort: { key: K; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
  hideNarrow?: boolean;
}) {
  const active = sort.key === colKey;
  const wrapCls = [
    numeric ? "fric-col-head-num" : "",
    hideNarrow ? "fric-hide-narrow" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const btnCls = ["fric-sort-btn", numeric ? "num" : "", active ? "active" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={wrapCls || undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <HeaderWithTip label={label} align={numeric ? "right" : "left"}>
        <button type="button" className={btnCls} onClick={onClick}>
          {label}
          <span className="fric-sort-glyph" aria-hidden="true">
            {sortGlyph(active, sort.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </div>
  );
}

type DimSlice = {
  key: string;
  label: string;
  color: string;
  desc: string;
  meaning: string;
  tasks: number;
  sharePct: number;
  correctedN: number;
  correctedDen: number;
  correctedRate: number | null;
};

function buildDimSlices(
  rows: Row[],
  dimension: HandoffDimension,
): { slices: DimSlice[]; totalTasks: number; totalFollowupDen: number } {
  const scoped = rows.filter((r) => r["dimension"] === dimension);
  const totalTasks = scoped.reduce((s, r) => s + num(r["tasks"]), 0);
  const totalFollowupDen = scoped.reduce(
    (s, r) => s + num(r["corrected_den"]),
    0,
  );
  const slices: DimSlice[] = scoped
    .map((row, idx) => {
      const raw = String(row["value"] ?? "").trim();
      const meta = handoffDimensionMeta(dimension, raw, idx);
      const tasks = num(row["tasks"]);
      const serverShare = maybe(row["share_rate"]);
      const correctedDen = num(row["corrected_den"]);
      return {
        key: `${dimension}-${raw || idx}`,
        label: meta.label,
        color: meta.color,
        desc: meta.desc,
        meaning: meta.meaning ?? "",
        tasks,
        sharePct:
          serverShare !== null
            ? serverShare
            : totalTasks > 0
              ? (tasks / totalTasks) * 100
              : 0,
        correctedN: num(row["corrected_n"]),
        correctedDen,
        correctedRate: correctedDen > 0 ? maybe(row["corrected_rate"]) : null,
      };
    })
    .filter((s) => s.tasks > 0)
    .toSorted((a, b) =>
      dimension === "prompt_specificity" || dimension === "rework_severity"
        ? a.label.localeCompare(b.label)
        : b.tasks - a.tasks,
    );
  return { slices, totalTasks, totalFollowupDen };
}

function DimDonut({
  slices,
  totalTasks,
  dimension,
  activeKey,
  onHover,
}: {
  slices: DimSlice[];
  totalTasks: number;
  dimension: HandoffDimension;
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
    : dimension === "rework_severity"
      ? "corrected tasks"
      : dimension === "handoff_intent"
        ? "labelled follow-ups"
        : "labelled tasks";

  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`${DIM_LABELS[dimension]} breakdown (${centerTop} ${centerSub})`}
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

function DimCorrectedBar({
  slice,
  minRateN,
}: {
  slice: DimSlice;
  minRateN: number;
}) {
  if (slice.correctedRate === null || slice.correctedDen <= 0) {
    return (
      <div
        className="fric-unmeasured"
        aria-label="Unmeasured: 0 labelled follow-ups"
      />
    );
  }
  const lowSample = slice.correctedDen < minRateN;
  const width = Math.min(100, slice.correctedRate);
  const lowNote = lowSample ? ` · low sample (< ${minRateN})` : "";
  const tip = `${fmtPct(slice.correctedRate)} corrected (${fmtCount(slice.correctedN)} / ${plural(slice.correctedDen, "labelled follow-up")})${lowNote}`;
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
            lowSample
              ? "fric-bar-val fric-bar-val-wide fric-bar-val-muted"
              : "fric-bar-val fric-bar-val-wide"
          }
        >
          {lowSample && <i className="fric-low-diamond" aria-hidden="true" />}
          {fmtPct(slice.correctedRate)} ({fmtCount(slice.correctedN)}/
          {fmtCount(slice.correctedDen)})
        </span>
      </div>
    </HoverTip>
  );
}

function dimFooterNote(
  dimension: HandoffDimension,
  totalTasks: number,
  totalFollowupDen: number,
  rollupLabelledDen: number,
): string {
  if (dimension === "handoff_intent") {
    return rollupLabelledDen > totalTasks
      ? `${fmtCount(totalTasks)} of ${fmtCount(rollupLabelledDen)} labelled follow-ups classified by handoff intent (remaining follow-ups had no classified intent).`
      : `${fmtCount(totalTasks)} labelled follow-ups classified by handoff intent.`;
  }
  if (dimension === "prompt_specificity") {
    return `${fmtCount(totalTasks)} labelled tasks scored for opening prompt specificity (0 = open-ended, 2 = concrete); follow-up corrected covers the ${fmtCount(totalFollowupDen)} tasks with a follow-up prompt.`;
  }
  return `${fmtCount(totalTasks)} corrected tasks scored for rework severity (0 = minimal tweak, 2 = major rewrite).`;
}

function HandoffProfilePanel({
  handoffRows,
  rollupLabelledDen,
  minRateN,
}: {
  handoffRows: Row[];
  rollupLabelledDen: number;
  minRateN: number;
}) {
  const [dimension, setDimension] =
    useState<HandoffDimension>("handoff_intent");
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: DimSortKey; dir: SortDir }>({
    key: "tasks",
    dir: "desc",
  });

  const { slices, totalTasks, totalFollowupDen } = buildDimSlices(
    handoffRows,
    dimension,
  );
  const isRework = dimension === "rework_severity";
  const hasLowSample =
    !isRework &&
    slices.some((s) => s.correctedDen > 0 && s.correctedDen < minRateN);

  const mult = sort.dir === "asc" ? 1 : -1;
  const sorted = slices.toSorted((a, b) => {
    if (sort.key === "label") return mult * a.label.localeCompare(b.label);
    if (sort.key === "sharePct") return mult * (a.sharePct - b.sharePct);
    if (sort.key === "correctedRate" && !isRework) {
      const diff = compareNullable(a.correctedRate, b.correctedRate, mult);
      return diff !== 0 ? diff : b.correctedDen - a.correctedDen;
    }
    return mult * (a.tasks - b.tasks);
  });

  const switchDim = (next: HandoffDimension) => {
    setDimension(next);
    setHoverKey(null);
    setSort(
      next === "prompt_specificity" || next === "rework_severity"
        ? { key: "label", dir: "asc" }
        : { key: "tasks", dir: "desc" },
    );
  };

  return (
    <Panel
      title="Follow-up handoffs & prompt profile"
      titleTip="Inspects handoff intents, opening prompt specificity, and rework severity across labelled tasks."
      source="handoff_and_specificity"
      signals={["friction.handoff_intent", "intent.corrected"]}
      span={12}
      zone="breakdown"
      dataQ="Q21"
      hideContributors
      chartGuide={HANDOFF_GUIDE}
      headerAction={
        <div
          className="fric-seg"
          role="group"
          aria-label="Prompt label dimension"
        >
          {(
            ["handoff_intent", "prompt_specificity", "rework_severity"] as const
          ).map((dim) => (
            <button
              key={dim}
              type="button"
              className={
                dimension === dim ? "fric-seg-btn active" : "fric-seg-btn"
              }
              data-label={DIM_LABELS[dim]}
              aria-pressed={dimension === dim}
              onClick={() => switchDim(dim)}
            >
              {DIM_LABELS[dim]}
            </button>
          ))}
        </div>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Active dimension:</strong> {DIM_LABELS[dimension]} (
            {fmtCount(totalTasks)} tasks in window, Jev v2 rubric).
          </li>
          <li>
            <strong>Follow-up subset:</strong> Prompt specificity covers all
            labelled tasks; Follow-up corrected measures only the subset that
            received a subsequent follow-up prompt.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote
        dataset="handoff_and_specificity"
        subject="Handoff breakdown"
      />
      {sorted.length === 0 ? (
        <p className="empty">
          No {DIM_LABELS[dimension].toLowerCase()} rows in the selected range.
        </p>
      ) : (
        <>
          {!isRework && (
            <div className="aa-dot-legend">
              <span>
                <i
                  style={{ background: FRICTION_COLORS.assistantCorrection }}
                />
                Follow-up corrected (0–100%, lower is better ↓)
              </span>
              {hasLowSample && (
                <span>
                  <i className="key-hollow-diamond" aria-hidden="true" />
                  Low sample (&lt; {minRateN} prompts)
                </span>
              )}
            </div>
          )}

          <div className="fric-mix-layout">
            <DimDonut
              slices={slices}
              totalTasks={totalTasks}
              dimension={dimension}
              activeKey={hoverKey}
              onHover={setHoverKey}
            />
            <div
              className="aa-drag-table"
              role="table"
              aria-label={`${DIM_LABELS[dimension]} breakdown`}
            >
              <div
                className={isRework ? "fric-rework-head" : "fric-handoff-head"}
                role="row"
              >
                <SortHeadCell
                  label={DIM_LABELS[dimension]}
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
                {!isRework && (
                  <SortHeadCell
                    label="Follow-up corrected"
                    colKey="correctedRate"
                    sort={sort}
                    onClick={() =>
                      setSort((s) => nextSort(s, "correctedRate", "desc"))
                    }
                  />
                )}
              </div>

              {sorted.map((slice) => (
                <div
                  key={slice.key}
                  role="row"
                  className={
                    isRework
                      ? hoverKey === slice.key
                        ? "fric-rework-row active"
                        : "fric-rework-row"
                      : hoverKey === slice.key
                        ? "fric-handoff-row active"
                        : "fric-handoff-row"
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
                    {isRework && slice.meaning && (
                      <span className="fric-label-sub fric-rework-sub">
                        {slice.meaning}
                      </span>
                    )}
                  </div>
                  <div className="fric-mix-cell-num" role="cell">
                    {fmtPct(slice.sharePct)}
                  </div>
                  <div className="fric-mix-cell-num" role="cell">
                    {fmtCount(slice.tasks)}
                  </div>
                  {!isRework && (
                    <div className="fric-bar-host" role="cell">
                      <DimCorrectedBar slice={slice} minRateN={minRateN} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="fric-panel-foot">
            <span>
              {dimFooterNote(
                dimension,
                totalTasks,
                totalFollowupDen,
                rollupLabelledDen,
              )}
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

type TaskItem = {
  key: string;
  harness: string;
  harnessName: string;
  sessionId: string;
  turnIndex: number | undefined;
  projectBucket: string;
  rawOutcome: string;
  outcome: string;
  rawTarget: string;
  target: string;
  kind: string;
  durationSec: number | null;
  started: string;
  startedShort: string;
  model: string;
  effort: string;
  regime: string;
  taskType: string;
  handoffIntent: string;
  reworkSeverity: number | null;
  proactiveGap: unknown;
  failedToolCalls: number;
  errorCategory: string;
};

const trimmedStr = (value: unknown): string => String(value ?? "").trim();

const optionalLabel = (
  value: unknown,
  fn: (raw: unknown) => string,
): string => {
  const raw = trimmedStr(value);
  return raw ? fn(raw) : "";
};

const positiveTurnIndex = (value: unknown): number | undefined => {
  const parsed = maybe(value);
  return parsed !== null && Number.isInteger(parsed) && parsed >= 1
    ? parsed
    : undefined;
};

function toTaskItem(row: Row, idx: number): TaskItem {
  const harness = String(row["harness"] ?? "");
  const sessionId = String(row["session_id"] ?? "");
  const taskId = String(row["task_id"] ?? idx);
  const rawOutcome = trimmedStr(row["outcome_state"]);
  const rawTarget = trimmedStr(row["friction_target_next"]);
  return {
    key: `${sessionId}-${taskId}-${idx}`,
    harness,
    harnessName: humanHarnessName(harness),
    sessionId,
    turnIndex: positiveTurnIndex(row["turn_index"] ?? row["turn"]),
    projectBucket: trimmedStr(row["project_bucket"]),
    rawOutcome,
    outcome: outcomeLabel(rawOutcome),
    rawTarget,
    target: optionalLabel(rawTarget, frictionTargetDisplayLabel),
    kind: optionalLabel(row["correction_kind_next"], correctionKindLabel),
    durationSec: maybe(row["duration_seconds"]),
    started: String(row["started"] ?? ""),
    startedShort: shortTime(row["started"]),
    model: trimmedStr(row["model"]),
    effort: effortLabel(row["effort"]),
    regime: regimeLabel(row["behavioral_regime"]),
    taskType: optionalLabel(row["task_type"], taskTypeLabel),
    handoffIntent: optionalLabel(
      row["handoff_intent_next"],
      handoffIntentLabel,
    ),
    reworkSeverity: maybe(row["rework_severity_next"]),
    proactiveGap: row["proactive_gap_next"],
    failedToolCalls: num(row["failed_tool_calls"]),
    errorCategory: optionalLabel(
      row["dominant_error_category"],
      errorCategoryLabel,
    ),
  };
}

function toTaskItems(rows: Row[]): TaskItem[] {
  return rows.map(toTaskItem);
}

function compareTaskItems(
  a: TaskItem,
  b: TaskItem,
  sort: { key: TaskSortKey; dir: SortDir },
): number {
  const mult = sort.dir === "asc" ? 1 : -1;
  switch (sort.key) {
    case "session":
      return mult * a.sessionId.localeCompare(b.sessionId);
    case "project":
      return mult * a.projectBucket.localeCompare(b.projectBucket);
    case "outcome":
      return mult * a.outcome.localeCompare(b.outcome);
    case "target":
      return mult * a.target.localeCompare(b.target);
    case "kind":
      return mult * a.kind.localeCompare(b.kind);
    case "duration":
      return compareNullable(a.durationSec, b.durationSec, mult);
    default:
      return mult * a.started.localeCompare(b.started);
  }
}

function filterAndSortTasks(
  items: TaskItem[],
  search: string,
  outcomeFilter: string,
  targetFilter: string,
  sort: { key: TaskSortKey; dir: SortDir },
): TaskItem[] {
  const trimmed = search.trim();
  return items
    .filter((i) => !outcomeFilter || i.rawOutcome === outcomeFilter)
    .filter((i) => !targetFilter || i.rawTarget === targetFilter)
    .map((item) => ({
      item,
      rank: rankSearchMatch(
        trimmed,
        `${item.projectBucket} ${item.sessionId}`,
        `${item.outcome} ${item.target} ${item.kind} ${item.harnessName}`,
      ),
    }))
    .filter((entry) => entry.rank >= 0)
    .toSorted((a, b) =>
      trimmed && b.rank !== a.rank
        ? b.rank - a.rank
        : compareTaskItems(a.item, b.item, sort),
    )
    .map((entry) => entry.item);
}

function TaskDrawer({ item }: { item: TaskItem }) {
  return (
    <div className="fric-row-drawer">
      <dl className="fric-drawer-dl">
        {item.model && (
          <div className="fric-drawer-item">
            <dt>Model &amp; effort</dt>
            <dd>
              {item.model} · {item.effort}
            </dd>
          </div>
        )}
        <div className="fric-drawer-item">
          <dt>Behavioral regime</dt>
          <dd>{item.regime}</dd>
        </div>
        {item.taskType && (
          <div className="fric-drawer-item">
            <dt>Task type</dt>
            <dd>{item.taskType}</dd>
          </div>
        )}
        {item.handoffIntent && (
          <div className="fric-drawer-item">
            <dt>Handoff intent</dt>
            <dd>{item.handoffIntent}</dd>
          </div>
        )}
        {item.reworkSeverity !== null && (
          <div className="fric-drawer-item">
            <dt>Rework severity</dt>
            <dd>{item.reworkSeverity} / 2</dd>
          </div>
        )}
        <div className="fric-drawer-item">
          <dt>Proactive gap</dt>
          <dd>{fmtProbabilityFlag(item.proactiveGap)}</dd>
        </div>
        <div className="fric-drawer-item">
          <dt>Failed tool calls</dt>
          <dd>
            {fmtCount(item.failedToolCalls)}
            {item.errorCategory ? ` (${item.errorCategory})` : ""}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function RecentFrictionTasksPanel({ frictionTasks }: { frictionTasks: Row[] }) {
  const [search, setSearch] = useState("");
  const [outcomeFilter, setOutcomeFilter] = useState("");
  const [targetFilter, setTargetFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: TaskSortKey; dir: SortDir }>({
    key: "started",
    dir: "desc",
  });

  const items = toTaskItems(frictionTasks);
  const totalInScope = num(frictionTasks[0]?.["total_rows"]) || items.length;
  const outcomes = [...new Set(items.map((i) => i.rawOutcome).filter(Boolean))];
  const targets = [...new Set(items.map((i) => i.rawTarget).filter(Boolean))];

  const filtered = filterAndSortTasks(
    items,
    search,
    outcomeFilter,
    targetFilter,
    sort,
  );

  const visible = showAll ? filtered : filtered.slice(0, 10);

  return (
    <Panel
      title="Recent friction tasks"
      titleTip="Latest tasks with user corrections, interrupts, errors, or failed verification; click any session to open its timeline."
      source="tasks"
      signals={[
        "friction.outcome_state",
        "intent.corrected",
        "intent.friction_target",
      ]}
      span={12}
      zone="breakdown"
      dataQ="Q21"
      hideContributors
      chartGuide={TASKS_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Worklist cap:</strong> query returns the latest{" "}
            {fmtCount(items.length)} of {fmtCount(totalInScope)} matching
            friction tasks, prioritizing tasks with labelled corrections or
            target attribution.
          </li>
          <li>
            <strong>Blank cells:</strong> tasks without a follow-up correction
            label render blank in Target and Correction kind.
          </li>
        </ul>
      }
    >
      <SnapshotHorizonNote dataset="tasks" subject="Recent friction tasks" />
      {items.length === 0 ? (
        <p className="empty">
          No friction or corrected tasks in the selected range.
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
                placeholder={`Search ${fmtCount(items.length)} recent friction tasks…`}
                aria-label="Search recent friction tasks"
              />
              <select
                className="fric-select"
                value={outcomeFilter}
                onChange={(e) => setOutcomeFilter(e.target.value)}
                aria-label="Filter tasks by outcome"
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
              {targets.length > 0 && (
                <select
                  className="fric-select"
                  value={targetFilter}
                  onChange={(e) => setTargetFilter(e.target.value)}
                  aria-label="Filter tasks by friction target"
                >
                  <option value="">
                    All targets ({fmtCount(targets.length)})
                  </option>
                  {targets.map((raw) => (
                    <option key={raw} value={raw}>
                      {frictionTargetDisplayLabel(raw)}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <span className="fric-scope-note">
              Showing {fmtCount(visible.length)} of {fmtCount(filtered.length)}
            </span>
          </div>

          <div
            className="fric-bar-list"
            role="table"
            aria-label="Recent friction tasks"
          >
            <div className="fric-tasks-head" role="row">
              <SortHeadCell
                label="Project"
                colKey="project"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "project", "asc"))}
              />
              <SortHeadCell
                label="Outcome"
                colKey="outcome"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "outcome", "asc"))}
              />
              <SortHeadCell
                label="Target"
                colKey="target"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "target", "asc"))}
              />
              <SortHeadCell
                label="Correction kind"
                colKey="kind"
                sort={sort}
                hideNarrow
                onClick={() => setSort((s) => nextSort(s, "kind", "asc"))}
              />
              <SortHeadCell
                label="Duration"
                colKey="duration"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "duration", "desc"))}
              />
              <SortHeadCell
                label="Started (UTC)"
                colKey="started"
                sort={sort}
                numeric
                hideNarrow
                onClick={() => setSort((s) => nextSort(s, "started", "desc"))}
              />
              <SortHeadCell
                label="Session"
                colKey="session"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "session", "asc"))}
              />
            </div>

            {visible.length === 0 ? (
              <p className="empty">No friction tasks match your filter.</p>
            ) : (
              visible.map((item) => {
                const expanded = expandedKey === item.key;
                return (
                  <div
                    key={item.key}
                    className={
                      expanded ? "fric-row-wrap is-expanded" : "fric-row-wrap"
                    }
                    role="rowgroup"
                  >
                    <div className="fric-tasks-row" role="row">
                      <div className="fric-label-cell" role="cell">
                        <button
                          type="button"
                          className="spark-expand-btn"
                          aria-expanded={expanded}
                          aria-label={`${expanded ? "Collapse" : "Expand"} details for session ${item.sessionId.slice(0, 8)}`}
                          onClick={() =>
                            setExpandedKey((prev) =>
                              prev === item.key ? null : item.key,
                            )
                          }
                        >
                          <ExpandChevron open={expanded} />
                        </button>
                        <div className="fric-session-cell">
                          <span className="fric-task-bucket">
                            {item.projectBucket ? (
                              <ViewLink
                                view="friction"
                                filterPatch={{
                                  project_bucket: item.projectBucket,
                                }}
                                ariaLabel={`Filter Friction to ${item.projectBucket}`}
                              >
                                {item.projectBucket}
                              </ViewLink>
                            ) : (
                              <span className="fric-task-text">
                                {orDash(item.projectBucket)}
                              </span>
                            )}
                          </span>
                          <span className="fric-label-sub">
                            {item.harnessName}
                          </span>
                        </div>
                      </div>

                      <div
                        className="fric-task-text fric-task-outcome"
                        role="cell"
                        title={item.outcome || undefined}
                      >
                        {item.outcome}
                      </div>

                      <div
                        className="fric-task-text"
                        role="cell"
                        title={item.target || undefined}
                      >
                        {item.target}
                      </div>

                      <div
                        className="fric-task-text fric-hide-narrow"
                        role="cell"
                        title={item.kind || undefined}
                      >
                        {item.kind}
                      </div>

                      <div className="fric-num-cell" role="cell">
                        {fmtSeconds(item.durationSec)}
                      </div>

                      <div
                        className="fric-num-cell fric-hide-narrow"
                        role="cell"
                      >
                        {item.startedShort}
                      </div>

                      <div className="fric-num-cell" role="cell">
                        <SessionLink
                          harness={item.harness}
                          session={item.sessionId}
                          from="friction"
                          turn={item.turnIndex}
                          showCopy
                        />
                      </div>
                    </div>
                    {expanded && <TaskDrawer item={item} />}
                  </div>
                );
              })
            )}
          </div>

          <div className="fric-panel-foot">
            <span>
              {totalInScope > items.length
                ? `Latest ${fmtCount(items.length)} of ${fmtCount(totalInScope)} friction or corrected tasks in scope (labelled corrections ranked first).`
                : `${fmtCount(items.length)} friction or corrected tasks in scope.`}
            </span>
            {filtered.length > 10 && (
              <button
                type="button"
                className="fric-more-btn"
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll
                  ? "Show top 10"
                  : `Show all ${fmtCount(filtered.length)} tasks`}
              </button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

export function FrictionHandoffsTab({
  handoffRows,
  frictionTasks,
  rollupLabelledDen,
  minRateN,
}: {
  handoffRows: Row[];
  frictionTasks: Row[];
  rollupLabelledDen: number;
  minRateN: number;
}) {
  return (
    <Section zone="breakdown" dataQ="Q21" hideContributors>
      <HandoffProfilePanel
        handoffRows={handoffRows}
        rollupLabelledDen={rollupLabelledDen}
        minRateN={minRateN}
      />
      <RecentFrictionTasksPanel frictionTasks={frictionTasks} />
    </Section>
  );
}
