import { useState } from "react";
import type { Harness, Row, WindowMode } from "../../contracts";
import {
  displayHarnessLabel,
  HoverTip,
  Panel,
  Section,
  useView,
  ViewLink,
} from "../../components";
import {
  compareNullableNumber,
  effortLabel,
  fmtCount,
  fmtPct,
  fmtSeconds,
  fmtTokens,
  maybe,
  num,
  orDash,
  plural,
  serviceTierLabel,
} from "../../format";
import { ModelsCohortsQuadrant } from "../../visualizations/theme-quadrants";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  aggregateWorkloadMix,
  ariaSortFor,
  isReasoningNotEmitted,
  medianOf,
  MODEL_COLORS,
  nextSort,
  niceLinearCeiling,
  niceRateCeiling,
  rankSearchMatch,
  sortGlyph,
  workloadCompanionColumnLabel,
  type SortDir,
  type WorkloadGroup,
  type WorkloadSlice,
} from "./metrics";
import { ModelDriftPanel } from "./drift";

type MixSortKey =
  "label" | "tasks" | "tokens" | "tokensPerTask" | "topCompanion";
type CohortSortKey =
  "label" | "tokensPerTask" | "cleanRate" | "errorRate" | "tasks";

const MIX_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>100% workload ring:</strong> hover any donut slice or table row to
      cross-highlight task share, token volume, tokens per task, and primary
      companion.
    </li>
    <li>
      <strong>Switch grouping:</strong> toggle between <strong>By model</strong>
      , <strong>By effort</strong>, and <strong>By harness</strong> in the panel
      header.
    </li>
    <li>
      <strong>Sort any column:</strong> click column headers to rank by task
      share, total tokens, or average tokens per task.
    </li>
  </ul>
);

const COHORTS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Calibrated comparison bars:</strong> compare tokens per task (with
      qualifying median tick for cohorts ≥ 20 tasks, lower is leaner ↓),
      structural clean rate (0–100%, higher is better ↑), and root error rate
      (lower is better ↓) on shared scales.
    </li>
    <li>
      <strong>Scale caps &amp; low-sample cues:</strong> axes calibrate to
      qualifying cohorts (≥ 20 tasks) so tiny-sample outliers do not crush
      primary bars; values above the axis ceiling clamp with a ▸ mark. Hollow
      diamonds (◇) and faded bars flag cohorts under 20 tasks.
    </li>
    <li>
      <strong>Expand any row (▸)</strong> to open its recessed detail drawer
      with total tokens, average duration, reasoning tokens, model steps, and a
      quick harness filter link.
    </li>
  </ul>
);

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
  const cls = ["models-sort-btn", numeric ? "num" : "", active ? "active" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      className={numeric ? "models-col-head-num" : undefined}
      role="columnheader"
      aria-sort={ariaSortFor(active, sort.dir)}
    >
      <HeaderWithTip label={label} align={numeric ? "right" : "left"}>
        <button type="button" className={cls} onClick={onClick}>
          {label}
          <span className="models-sort-glyph" aria-hidden="true">
            {sortGlyph(active, sort.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </div>
  );
}

function MixDonut({
  slices,
  distinctCount,
  totalTasks,
  groupBy,
  activeKey,
  onHover,
}: {
  slices: WorkloadSlice[];
  distinctCount: number;
  totalTasks: number;
  groupBy: WorkloadGroup;
  activeKey: string | null;
  onHover: (key: string | null) => void;
}) {
  const radius = 78;
  const stroke = 28;
  const circ = 2 * Math.PI * radius;
  let offset = 0;
  const active = slices.find((s) => s.key === activeKey);
  const centerTop = active ? fmtCount(active.tasks) : fmtCount(totalTasks);
  const groupUnit =
    groupBy === "effort"
      ? plural(distinctCount, "effort tier")
      : groupBy === "harness"
        ? plural(distinctCount, "harness", "harnesses")
        : plural(distinctCount, "model");
  const centerSub = active
    ? `${active.label} · ${fmtPct(active.taskSharePct, 0)}`
    : `tasks · ${groupUnit}`;

  return (
    <div className="aa-donut-wrap">
      <svg
        className="aa-donut-svg"
        viewBox="0 0 212 212"
        role="img"
        aria-label={`Model workload share across ${plural(totalTasks, "root task")}`}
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
          const frac = slice.taskSharePct / 100;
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

const MIX_COMPARATORS: Record<
  MixSortKey,
  (a: WorkloadSlice, b: WorkloadSlice, dir: SortDir) => number
> = {
  label: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.label.localeCompare(b.label),
  topCompanion: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.topCompanion.localeCompare(b.topCompanion),
  tasks: (a, b, dir) => compareNullableNumber(a.tasks, b.tasks, dir),
  tokens: (a, b, dir) =>
    compareNullableNumber(
      a.tokens > 0 ? a.tokens : null,
      b.tokens > 0 ? b.tokens : null,
      dir,
    ),
  tokensPerTask: (a, b, dir) =>
    compareNullableNumber(
      a.tokens > 0 ? a.tokensPerTask : null,
      b.tokens > 0 ? b.tokensPerTask : null,
      dir,
    ),
};

export function sortMixSlices(
  slices: WorkloadSlice[],
  sort: { key: MixSortKey; dir: SortDir },
): WorkloadSlice[] {
  const compare = MIX_COMPARATORS[sort.key];
  return slices.toSorted((a, b) => {
    if (a.key === "__other__" && b.key !== "__other__") return 1;
    if (b.key === "__other__" && a.key !== "__other__") return -1;
    return compare(a, b, sort.dir);
  });
}

function WorkloadMixPanel({
  byModelEffort,
  totalRootTasks,
}: {
  byModelEffort: Row[];
  totalRootTasks: number;
}) {
  const [groupBy, setGroupBy] = useState<WorkloadGroup>("model");
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: MixSortKey; dir: SortDir }>({
    key: "tasks",
    dir: "desc",
  });

  const { slices, distinctCount, hasUnknownModel, totalTasks, totalTokens } =
    aggregateWorkloadMix(byModelEffort, groupBy);
  const sorted = sortMixSlices(slices, sort);
  const omittedTasks = Math.max(0, totalRootTasks - totalTasks);
  const taskNoun = hasUnknownModel
    ? "cohort root task"
    : "named-model root task";
  const switchGroup = (next: WorkloadGroup) => {
    setGroupBy(next);
    setHoverKey(null);
  };

  const primaryCol =
    groupBy === "effort"
      ? "Reasoning effort"
      : groupBy === "harness"
        ? "Harness"
        : "Model";
  const companionCol = workloadCompanionColumnLabel(groupBy);

  return (
    <Panel
      title="Workload composition"
      titleTip="100% share of named-model root tasks and token volume grouped by model, reasoning effort, or harness."
      source="by_model_effort"
      signals={["task.count", "effort.level"]}
      span={12}
      zone="breakdown"
      dataQ="Q14"
      hideContributors
      chartGuide={MIX_GUIDE}
      headerAction={
        <div
          className="models-seg"
          role="group"
          aria-label="Group workload mix"
        >
          {(
            [
              ["model", "By model"],
              ["effort", "By effort"],
              ["harness", "By harness"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={
                groupBy === id ? "models-seg-btn active" : "models-seg-btn"
              }
              data-label={label}
              aria-pressed={groupBy === id}
              onClick={() => switchGroup(id)}
            >
              {label}
            </button>
          ))}
        </div>
      }
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Root-task rollup scope:</strong> aggregates the top{" "}
            {fmtCount(byModelEffort.length)} model/effort cohorts (
            {plural(totalTasks, "named-model root task")},{" "}
            {fmtTokens(totalTokens)} total input + output tokens).
          </li>
          <li>
            <strong>Effort ramp:</strong> when grouped by effort, slices use the
            ordered Low → XHigh sequential ramp with amber for mixed-effort
            tasks and neutral grey for unset defaults.
          </li>
        </ul>
      }
    >
      {sorted.length === 0 ? (
        <p className="empty">
          No model and effort cohorts in the selected range.
        </p>
      ) : (
        <>
          <div className="models-mix-layout">
            <MixDonut
              slices={slices}
              distinctCount={distinctCount}
              totalTasks={totalTasks}
              groupBy={groupBy}
              activeKey={hoverKey}
              onHover={setHoverKey}
            />
            <div
              className="aa-drag-table"
              role="table"
              aria-label="Model workload breakdown"
            >
              <div className="models-mix-head" role="row">
                <SortHeadCell
                  label={primaryCol}
                  colKey="label"
                  sort={sort}
                  onClick={() => setSort((s) => nextSort(s, "label", "asc"))}
                />
                <SortHeadCell
                  label="Tasks"
                  colKey="tasks"
                  sort={sort}
                  numeric
                  onClick={() => setSort((s) => nextSort(s, "tasks", "desc"))}
                />
                <SortHeadCell
                  label="Tokens"
                  colKey="tokens"
                  sort={sort}
                  numeric
                  onClick={() => setSort((s) => nextSort(s, "tokens", "desc"))}
                />
                <SortHeadCell
                  label="Tokens / task"
                  colKey="tokensPerTask"
                  sort={sort}
                  numeric
                  onClick={() =>
                    setSort((s) => nextSort(s, "tokensPerTask", "desc"))
                  }
                />
                <SortHeadCell
                  label={companionCol}
                  colKey="topCompanion"
                  sort={sort}
                  onClick={() =>
                    setSort((s) => nextSort(s, "topCompanion", "asc"))
                  }
                />
              </div>
              {sorted.map((slice) => (
                <div
                  key={slice.key}
                  role="row"
                  className={
                    hoverKey === slice.key
                      ? "models-mix-row active"
                      : "models-mix-row"
                  }
                  onMouseEnter={() => setHoverKey(slice.key)}
                  onMouseLeave={() => setHoverKey(null)}
                >
                  <div className="models-mix-label" role="cell">
                    <span className="models-mix-label-top">
                      <span
                        className="models-swatch models-swatch-sm"
                        style={{ background: slice.color }}
                        aria-hidden="true"
                      />
                      <span
                        className="models-mix-label-name"
                        title={slice.label}
                      >
                        {slice.label}
                      </span>
                    </span>
                    <span className="models-mix-label-sub">
                      {plural(slice.cohortCount, "cohort")}
                      {slice.erroredTasks > 0
                        ? ` · ${plural(slice.erroredTasks, "error")}`
                        : ""}
                    </span>
                  </div>
                  <div className="models-mix-cell-stack" role="cell">
                    <span className="models-mix-cell-main">
                      {fmtPct(slice.taskSharePct)}
                    </span>
                    <span className="models-mix-cell-sub">
                      {plural(slice.tasks, "task")}
                    </span>
                  </div>
                  <div
                    className="models-mix-cell-stack"
                    role="cell"
                    aria-label={
                      slice.tokens > 0 ? undefined : "Tokens unmeasured"
                    }
                  >
                    {slice.tokens > 0 && (
                      <>
                        <span className="models-mix-cell-main">
                          {fmtTokens(slice.tokens)}
                        </span>
                        <span className="models-mix-cell-sub">
                          {fmtPct(slice.tokenSharePct)} share
                        </span>
                      </>
                    )}
                  </div>
                  <div
                    className="models-mix-cell-stack"
                    role="cell"
                    aria-label={
                      slice.tokens > 0
                        ? undefined
                        : "Tokens per task unmeasured"
                    }
                  >
                    {slice.tokens > 0 && (
                      <span className="models-mix-cell-main">
                        {fmtTokens(slice.tokensPerTask)}
                      </span>
                    )}
                  </div>
                  <div
                    className="models-mix-companion"
                    role="cell"
                    title={slice.topCompanion}
                  >
                    {slice.topCompanion}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="models-panel-foot">
            <span>
              100% of {plural(totalTasks, taskNoun)} ({fmtTokens(totalTokens)}{" "}
              total input + output tokens). Neutral workload mix. Blank tokens =
              unmeasured.
              {omittedTasks > 0
                ? ` ${plural(omittedTasks, "root task")} omitted (no model recorded).`
                : ""}
            </span>
          </div>
        </>
      )}
    </Panel>
  );
}

type CohortItem = {
  key: string;
  harness: Harness;
  harnessName: string;
  isCodexExec: boolean;
  model: string;
  effortRaw: string;
  effortName: string;
  tierName: string;
  tasks: number;
  cleanTasks: number;
  structuralTasks: number;
  cleanRate: number | null;
  erroredTasks: number;
  errorRate: number | null;
  tokensPerTask: number | null;
  totalTokens: number;
  durationPerTask: number | null;
  reasoningTokens: number;
  modelSteps: number;
};

export function toCohortItems(rows: Row[]): CohortItem[] {
  return rows.map((row, idx) => {
    const rawHarness = String(row["harness"] ?? "");
    const harness = rawHarness as Harness;
    const isCodexExec = rawHarness === "codex_exec";
    const model = orDash(row["model"]);
    const effortRaw = String(row["effort"] ?? "").toLowerCase() || "unset";
    const tierRaw = String(row["service_tier"] ?? "");
    return {
      key: `${rawHarness}-${model}-${effortRaw}-${tierRaw}-${idx}`,
      harness,
      harnessName: rawHarness ? displayHarnessLabel(harness) : "—",
      isCodexExec,
      model,
      effortRaw,
      effortName: effortLabel(effortRaw),
      tierName: serviceTierLabel(tierRaw),
      tasks: num(row["tasks"]),
      cleanTasks: num(row["structural_clean_tasks"]),
      structuralTasks: num(row["structural_tasks"]),
      cleanRate: isCodexExec ? null : maybe(row["structural_clean_rate"]),
      erroredTasks: num(row["errored_tasks"]),
      errorRate: maybe(row["errored_rate"]),
      tokensPerTask: maybe(row["tokens_per_task"]),
      totalTokens: num(row["total_tokens"]),
      durationPerTask: maybe(row["duration_per_task"]),
      reasoningTokens: num(row["reasoning_tokens"]),
      modelSteps: num(row["model_steps"]),
    };
  });
}

const COHORT_COMPARATORS: Record<
  CohortSortKey,
  (a: CohortItem, b: CohortItem, dir: SortDir) => number
> = {
  label: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.model.localeCompare(b.model),
  tokensPerTask: (a, b, dir) =>
    compareNullableNumber(a.tokensPerTask, b.tokensPerTask, dir),
  cleanRate: (a, b, dir) =>
    compareNullableNumber(a.cleanRate, b.cleanRate, dir),
  errorRate: (a, b, dir) =>
    compareNullableNumber(a.errorRate, b.errorRate, dir),
  tasks: (a, b, dir) => compareNullableNumber(a.tasks, b.tasks, dir),
};

export function filterAndSortCohorts(
  items: CohortItem[],
  query: string,
  effortFilter: string,
  sort: { key: CohortSortKey; dir: SortDir },
): CohortItem[] {
  const trimmed = query.trim();
  const matched = items
    .filter((item) => !effortFilter || item.effortRaw === effortFilter)
    .map((item) => ({
      item,
      rank: rankSearchMatch(
        trimmed,
        item.model,
        `${item.harnessName} ${item.effortName} ${item.tierName}`,
      ),
    }))
    .filter((e) => e.rank >= 0);

  const cmp = COHORT_COMPARATORS[sort.key];
  return matched
    .toSorted((a, b) =>
      trimmed && b.rank !== a.rank
        ? b.rank - a.rank
        : cmp(a.item, b.item, sort.dir),
    )
    .map((e) => e.item);
}

function CohortDrawer({ item }: { item: CohortItem }) {
  const { registry } = useView();
  const reasoningNotEmitted = isReasoningNotEmitted(registry, item.harness);
  const reasoningText =
    item.reasoningTokens > 0
      ? fmtTokens(item.reasoningTokens)
      : reasoningNotEmitted
        ? "Not emitted"
        : "0";
  return (
    <div className="models-row-drawer">
      <dl className="models-drawer-dl">
        <div className="models-drawer-item">
          <dt>Service tier</dt>
          <dd>{item.tierName}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>Total tokens</dt>
          <dd>{fmtTokens(item.totalTokens)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>Avg duration</dt>
          <dd>{fmtSeconds(item.durationPerTask)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>
            <HoverTip
              align="left"
              underline
              tip="Explicit reasoning tokens emitted by this cohort (Not emitted when the harness does not report separate reasoning counts)."
            >
              <span tabIndex={0}>Reasoning tokens</span>
            </HoverTip>
          </dt>
          <dd>{reasoningText}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>
            <HoverTip
              align="left"
              underline
              tip="Total model request/response turns recorded on root tasks in this cohort."
            >
              <span tabIndex={0}>Model steps</span>
            </HoverTip>
          </dt>
          <dd>{fmtCount(item.modelSteps)}</dd>
        </div>
        <div className="models-drawer-item">
          <dt>Clean / tasks</dt>
          <dd>
            {item.isCodexExec
              ? "Unscored (headless)"
              : `${fmtCount(item.cleanTasks)} / ${fmtCount(item.structuralTasks)}`}
          </dd>
        </div>
        <div className="models-drawer-item">
          <dt>Errored / tasks</dt>
          <dd>
            {fmtCount(item.erroredTasks)} / {fmtCount(item.tasks)}
          </dd>
        </div>
      </dl>
      {item.harness && (
        <div className="models-drawer-action">
          <ViewLink
            view="models"
            filterPatch={{ harness: item.harness }}
            ariaLabel={`Filter Models to ${item.harnessName}`}
          >
            Filter to {item.harnessName} →
          </ViewLink>
        </div>
      )}
    </div>
  );
}

const pctWidth = (value: number | null, max: number): number =>
  value !== null && max > 0 ? Math.min(100, (value / max) * 100) : 0;

function CalibratedMetricBar({
  value,
  max,
  color,
  text,
  low,
  capped,
  tickPct,
}: {
  value: number | null;
  max: number;
  color: string;
  text: string;
  low: boolean;
  capped?: boolean;
  tickPct?: number | null;
}) {
  return (
    <div className="models-bar-cell">
      <div className="models-bar-track" aria-hidden="true">
        {value !== null && (
          <span
            className={
              low ? "models-bar-fill models-bar-fill-muted" : "models-bar-fill"
            }
            style={{ width: `${pctWidth(value, max)}%`, background: color }}
          />
        )}
        {tickPct !== null && tickPct !== undefined && (
          <span className="models-bar-tick" style={{ left: `${tickPct}%` }} />
        )}
      </div>
      <span
        className={
          low ? "models-bar-val models-bar-val-muted" : "models-bar-val"
        }
      >
        {text}
        {capped && (
          <span className="models-cap-mark" aria-label="exceeds bar scale">
            ▸
          </span>
        )}
      </span>
    </div>
  );
}

function CohortCleanCell({
  item,
  minRateN,
}: {
  item: CohortItem;
  minRateN: number;
}) {
  const low = item.structuralTasks < minRateN;
  const lowNote = low ? ` — low sample (< ${minRateN})` : "";
  return (
    <div
      className="models-bar-host"
      role="cell"
      aria-label={
        item.isCodexExec
          ? "Structural clean not applicable for headless Codex exec"
          : undefined
      }
    >
      {item.cleanRate !== null && (
        <HoverTip
          align="center"
          tip={`Structural clean: ${fmtPct(item.cleanRate)} (${fmtCount(item.cleanTasks)} / ${fmtCount(item.structuralTasks)} tasks)${lowNote}.`}
        >
          <CalibratedMetricBar
            value={item.cleanRate}
            max={100}
            color={MODEL_COLORS.structuralClean}
            text={fmtPct(item.cleanRate)}
            low={low}
          />
        </HoverTip>
      )}
    </div>
  );
}

function CohortBarRow({
  item,
  tokensMax,
  tokensMedian,
  errorMax,
  minRateN,
  expanded,
  onToggle,
}: {
  item: CohortItem;
  tokensMax: number;
  tokensMedian: number | null;
  errorMax: number;
  minRateN: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const low = item.tasks < minRateN;
  const lowNote = low ? ` — low sample (< ${minRateN})` : "";
  const medPct =
    tokensMedian !== null ? pctWidth(tokensMedian, tokensMax) : null;
  const subtitle = `${item.harnessName} · ${item.effortName} effort · ${item.tierName} tier`;

  return (
    <div
      className={expanded ? "models-row-wrap is-expanded" : "models-row-wrap"}
      role="rowgroup"
    >
      <div className="models-list-row models-cohorts-row" role="row">
        <div className="models-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} details for ${item.harnessName} ${item.model} (${item.effortName})`}
            onClick={onToggle}
          >
            <ExpandChevron open={expanded} />
          </button>
          <div className="models-entity-stack">
            <span className="models-entity-primary" title={item.model}>
              {item.model}
            </span>
            <span className="models-entity-sub" title={subtitle}>
              {subtitle}
            </span>
          </div>
        </div>

        <div className="models-bar-host" role="cell">
          <HoverTip
            align="center"
            tip={`${fmtTokens(item.tokensPerTask)}/task (${fmtTokens(item.totalTokens)} total across ${plural(item.tasks, "task")})${lowNote}.`}
          >
            <CalibratedMetricBar
              value={item.tokensPerTask}
              max={tokensMax}
              color={MODEL_COLORS.tokens}
              text={fmtTokens(item.tokensPerTask)}
              low={low}
              capped={(item.tokensPerTask ?? 0) > tokensMax}
              tickPct={medPct}
            />
          </HoverTip>
        </div>

        <CohortCleanCell item={item} minRateN={minRateN} />

        <div className="models-bar-host" role="cell">
          <HoverTip
            align="right"
            tip={`Root error: ${fmtPct(item.errorRate)} (${fmtCount(item.erroredTasks)} / ${fmtCount(item.tasks)} tasks)${lowNote}.`}
          >
            <CalibratedMetricBar
              value={item.errorRate}
              max={errorMax}
              color={MODEL_COLORS.rootError}
              text={fmtPct(item.errorRate)}
              low={low}
              capped={(item.errorRate ?? 0) > errorMax}
            />
          </HoverTip>
        </div>

        <div className="models-num-cell" role="cell">
          {low && (
            <span className="models-low-diamond" aria-label="low sample" />
          )}
          {fmtCount(item.tasks)}
        </div>
      </div>
      {expanded && <CohortDrawer item={item} />}
    </div>
  );
}

function CohortsLegend({
  tokensMax,
  tokensMedian,
  errorMax,
  hasLowSample,
  hasCapped,
  minRateN,
}: {
  tokensMax: number;
  tokensMedian: number | null;
  errorMax: number;
  hasLowSample: boolean;
  hasCapped: boolean;
  minRateN: number;
}) {
  return (
    <div className="aa-dot-legend">
      <span>
        <i style={{ background: MODEL_COLORS.tokens }} />
        Tokens / task (0–{fmtTokens(tokensMax)}, lower ↓)
      </span>
      {tokensMedian !== null && (
        <span>
          <i className="models-legend-tick" aria-hidden="true" />
          Median (≥ {minRateN} tasks: {fmtTokens(tokensMedian)})
        </span>
      )}
      <span>
        <i style={{ background: MODEL_COLORS.structuralClean }} />
        Structural clean (0–100%, higher ↑)
      </span>
      <span>
        <i style={{ background: MODEL_COLORS.rootError }} />
        Root error (0–{errorMax}%, lower ↓)
      </span>
      {hasLowSample && (
        <span>
          <i className="key-hollow-diamond" aria-hidden="true" />
          <i className="models-legend-muted" aria-hidden="true" />
          Low sample (&lt; {minRateN} tasks)
        </span>
      )}
      {hasCapped && <span>▸ Exceeds scale cap</span>}
    </div>
  );
}

function computeCohortScales(
  items: CohortItem[],
  visible: CohortItem[],
  minRateN: number,
) {
  const qualifying = items.filter((item) => item.tasks >= minRateN);
  const scaleSource = qualifying.length > 0 ? qualifying : items;
  const tokensMax = niceLinearCeiling(
    scaleSource.map((item) => item.tokensPerTask ?? 0),
    100_000,
  );
  const tokensMedian = medianOf(
    qualifying
      .filter((item) => item.tokensPerTask !== null)
      .map((item) => item.tokensPerTask!),
  );
  const errorMax = niceRateCeiling(
    scaleSource.map((item) => item.errorRate ?? 0),
    5,
  );
  const hasLowSample = items.some((item) => item.tasks < minRateN);
  const hasCapped = visible.some(
    (item) =>
      (item.tokensPerTask ?? 0) > tokensMax || (item.errorRate ?? 0) > errorMax,
  );
  return { tokensMax, tokensMedian, errorMax, hasLowSample, hasCapped };
}

function CohortsComparisonPanel({
  byModelEffort,
  minRateN,
  bucketFiltered,
}: {
  byModelEffort: Row[];
  minRateN: number;
  bucketFiltered: boolean;
}) {
  const [search, setSearch] = useState("");
  const [effortFilter, setEffortFilter] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [sort, setSort] = useState<{ key: CohortSortKey; dir: SortDir }>({
    key: "tasks",
    dir: "desc",
  });

  const items = toCohortItems(byModelEffort);
  const totalInScope = num(byModelEffort[0]?.["total_rows"]) || items.length;
  const effortsPresent = [...new Set(items.map((item) => item.effortRaw))];
  const filtered = filterAndSortCohorts(items, search, effortFilter, sort);
  const visible = showAll ? filtered : filtered.slice(0, 10);
  const { tokensMax, tokensMedian, errorMax, hasLowSample, hasCapped } =
    computeCohortScales(items, visible, minRateN);
  const footScope =
    totalInScope > items.length
      ? `Top ${fmtCount(items.length)} of ${fmtCount(totalInScope)} cohorts by task volume.`
      : `${plural(items.length, "cohort")} in scope.`;

  return (
    <Panel
      title="Task-level cohorts"
      titleTip="Compare tokens per task, structural clean share, and root error rate across harness, model, reasoning effort, and service tier cohorts."
      source="by_model_effort"
      signals={["task.count", "effort.level", "effort.reasoning_tokens"]}
      span={12}
      zone="breakdown"
      dataQ="Q14"
      hideContributors
      chartGuide={COHORTS_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Matched comparisons:</strong>{" "}
            {bucketFiltered
              ? "Filtered to your active project bucket or category scope."
              : "Currently pooled across categories — select a specific project bucket in the top filter bar for matched-repo model comparisons."}
          </li>
          <li>
            <strong>Qualifying scale &amp; median:</strong> axis ceilings and
            median tick calibrate to cohorts with ≥ {fmtCount(minRateN)} tasks
            so tiny-sample outliers clamp with ▸ instead of crushing main bars.
          </li>
          <li>
            <strong>Headless runs:</strong> structural clean renders blank for
            Codex exec cohorts because non-interactive runs are not scored for
            interactive hygiene.
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">
          No model and effort cohorts in the selected range.
        </p>
      ) : (
        <>
          <ModelsCohortsQuadrant items={filtered} minRateN={minRateN} />
          <div className="models-list-controls">
            <div className="models-list-inputs">
              <input
                type="search"
                className="models-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${fmtCount(items.length)} cohorts…`}
                aria-label="Search model and effort cohorts"
              />
              <select
                className="models-select"
                value={effortFilter}
                onChange={(e) => setEffortFilter(e.target.value)}
                aria-label="Filter cohorts by effort"
              >
                <option value="">
                  All efforts ({fmtCount(effortsPresent.length)})
                </option>
                {effortsPresent.map((ef) => (
                  <option key={ef} value={ef}>
                    {effortLabel(ef)}
                  </option>
                ))}
              </select>
            </div>
            <span className="models-scope-note">
              Showing {fmtCount(visible.length)} of {fmtCount(filtered.length)}
            </span>
          </div>

          <CohortsLegend
            tokensMax={tokensMax}
            tokensMedian={tokensMedian}
            errorMax={errorMax}
            hasLowSample={hasLowSample}
            hasCapped={hasCapped}
            minRateN={minRateN}
          />

          <div
            className="models-list"
            role="table"
            aria-label="Task-level model and effort cohorts"
          >
            <div className="models-list-head models-cohorts-head" role="row">
              <SortHeadCell
                label="Cohort"
                colKey="label"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "label", "asc"))}
              />
              <SortHeadCell
                label="Tokens / task"
                colKey="tokensPerTask"
                sort={sort}
                onClick={() =>
                  setSort((s) => nextSort(s, "tokensPerTask", "desc"))
                }
              />
              <SortHeadCell
                label="Structural clean"
                colKey="cleanRate"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "cleanRate", "desc"))}
              />
              <SortHeadCell
                label="Root error"
                colKey="errorRate"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "errorRate", "desc"))}
              />
              <SortHeadCell
                label="Tasks"
                colKey="tasks"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "tasks", "desc"))}
              />
            </div>
            {visible.length === 0 ? (
              <p className="empty">No cohorts match your filter.</p>
            ) : (
              visible.map((item) => (
                <CohortBarRow
                  key={item.key}
                  item={item}
                  tokensMax={tokensMax}
                  tokensMedian={tokensMedian}
                  errorMax={errorMax}
                  minRateN={minRateN}
                  expanded={expandedKeys.has(item.key)}
                  onToggle={() =>
                    setExpandedKeys((prev) => {
                      const next = new Set(prev);
                      if (next.has(item.key)) next.delete(item.key);
                      else next.add(item.key);
                      return next;
                    })
                  }
                />
              ))
            )}
          </div>

          <div className="models-panel-foot">
            <span>
              {footScope} Blank structural clean = non-interactive Codex exec
              (unscored).
            </span>
            {filtered.length > 10 && (
              <button
                type="button"
                className="models-more-btn"
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll
                  ? "Show top 10"
                  : `Show all ${fmtCount(filtered.length)} cohorts`}
              </button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

export function ModelsCohortsTab({
  byModelEffort,
  modelDrift = [],
  windowMode = "calendar",
  totalRootTasks,
  minRateN,
  bucketFiltered,
}: {
  byModelEffort: Row[];
  modelDrift?: Row[];
  windowMode?: WindowMode;
  totalRootTasks: number;
  minRateN: number;
  bucketFiltered: boolean;
}) {
  return (
    <Section zone="breakdown" dataQ="Q14" hideContributors>
      <WorkloadMixPanel
        byModelEffort={byModelEffort}
        totalRootTasks={totalRootTasks}
      />
      <CohortsComparisonPanel
        byModelEffort={byModelEffort}
        minRateN={minRateN}
        bucketFiltered={bucketFiltered}
      />
      <ModelDriftPanel rows={modelDrift} windowMode={windowMode} />
    </Section>
  );
}
