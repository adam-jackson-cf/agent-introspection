import { useState } from "react";
import type { Row } from "../../contracts";
import { HoverTip, Panel, Section, ViewLink } from "../../components";
import {
  bucketClassLabel,
  fmtCount,
  fmtDecimal,
  fmtPct,
  maybe,
  num,
  plural,
} from "../../format";
import { InstructionMapVisuals } from "./map-visuals";
import { ExpandChevron } from "../../visualizations/expand-chevron";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  INSTR_COLORS,
  medianOf,
  niceRateCeiling,
  rankSearchMatch,
} from "./model";

type CohortFilter = "all" | "labelled";
type ProjectSortKey =
  | "bucket"
  | "loadsPerTask"
  | "ignoredRate"
  | "missedRate"
  | "tasks"
  | "labelled";
type SortDir = "asc" | "desc";

const PROJECTS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Shared comparison scales:</strong> compare instruction workload
      (loads per task) against prompt-labelled compliance rates across projects.
    </li>
    <li>
      <strong>Polarity &amp; medians:</strong> lower is better on Ignored % and
      Missed %; vertical black ticks mark active-filter medians on Loads / task
      and Ignored %. Loads / task is neutral workload context.
    </li>
    <li>
      <strong>Low-sample &amp; unmeasured honesty:</strong> muted bars with ◇
      flag projects below 20 labelled prompts; projects with zero labelled
      prompts render blank rather than zero.
    </li>
    <li>
      <strong>Drill down:</strong> expand any row (▸) for full counts and
      compactions, or click any project name to filter this view to that
      project.
    </li>
  </ul>
);

type ProjectRowItem = {
  key: string;
  bucket: string;
  classLabel: string;
  tasks: number;
  loads: number;
  loadsPerTask: number | null;
  labelled: number;
  ignoredCount: number;
  missedCount: number;
  ignoredRate: number | null;
  missedRate: number | null;
  compactions: number;
};

function toProjectItems(rows: Row[]): ProjectRowItem[] {
  return rows.map((row, idx) => {
    const bucket = String(row["project_bucket"] ?? "").trim();
    const tasks = num(row["tasks"]);
    const labelled = num(row["corrected_next_den"]);
    return {
      key: `${bucket}-${String(row["bucket_class"] ?? "")}-${idx}`,
      bucket,
      classLabel: bucketClassLabel(row["bucket_class"]),
      tasks,
      loads: num(row["instruction_load_calls"]),
      loadsPerTask: tasks > 0 ? maybe(row["loads_per_task"]) : null,
      labelled,
      ignoredCount: num(row["ignored_instruction_tasks"]),
      missedCount: num(row["missed_context_tasks"]),
      ignoredRate: labelled > 0 ? maybe(row["ignored_instruction_rate"]) : null,
      missedRate: labelled > 0 ? maybe(row["missed_context_rate"]) : null,
      compactions: num(row["compaction_count"]),
    };
  });
}

function nextSort(
  current: { key: ProjectSortKey; dir: SortDir },
  clicked: ProjectSortKey,
  defaultDir: SortDir,
): { key: ProjectSortKey; dir: SortDir } {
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

function filterAndSortProjects(
  items: ProjectRowItem[],
  cohort: CohortFilter,
  query: string,
  sort: { key: ProjectSortKey; dir: SortDir },
): ProjectRowItem[] {
  const trimmed = query.trim();
  const matched = items
    .filter((item) => cohort === "all" || item.labelled > 0)
    .map((item) => ({
      item,
      rank: rankSearchMatch(trimmed, item.bucket, item.classLabel),
    }))
    .filter((entry) => entry.rank >= 0);

  const mult = sort.dir === "asc" ? 1 : -1;
  return matched
    .toSorted((a, b) => {
      if (trimmed && b.rank !== a.rank) return b.rank - a.rank;
      if (sort.key === "bucket") {
        return mult * a.item.bucket.localeCompare(b.item.bucket);
      }
      if (sort.key === "loadsPerTask") {
        return compareNullable(a.item.loadsPerTask, b.item.loadsPerTask, mult);
      }
      if (sort.key === "ignoredRate") {
        const diff = compareNullable(
          a.item.ignoredRate,
          b.item.ignoredRate,
          mult,
        );
        return diff !== 0 ? diff : b.item.labelled - a.item.labelled;
      }
      if (sort.key === "missedRate") {
        const diff = compareNullable(
          a.item.missedRate,
          b.item.missedRate,
          mult,
        );
        return diff !== 0 ? diff : b.item.labelled - a.item.labelled;
      }
      if (sort.key === "labelled") {
        return mult * (a.item.labelled - b.item.labelled);
      }
      return mult * (a.item.tasks - b.item.tasks);
    })
    .map((entry) => entry.item);
}

function pctOf(value: number, ceiling: number): number {
  return ceiling > 0 ? Math.min(100, (value / ceiling) * 100) : 0;
}

function RateBarCell({
  rate,
  count,
  labelled,
  maxRate,
  medianRate,
  color,
  minRateN,
  metricLabel,
}: {
  rate: number | null;
  count: number;
  labelled: number;
  maxRate: number;
  medianRate: number | null;
  color: string;
  minRateN: number;
  metricLabel: string;
}) {
  if (rate === null || labelled <= 0) {
    return (
      <div
        className="instr-unmeasured"
        aria-label="Unmeasured: 0 labelled prompts"
      />
    );
  }
  const lowSample = labelled < minRateN;
  const pctWidth = pctOf(rate, maxRate);
  const medLeft = medianRate !== null ? pctOf(medianRate, maxRate) : null;
  const lowNote = lowSample ? ` · low sample (< ${minRateN})` : "";
  const tip = `${fmtPct(rate)} ${metricLabel} (${fmtCount(count)} / ${plural(labelled, "labelled prompt")})${lowNote}`;
  return (
    <HoverTip align="right" tip={tip}>
      <div className="instr-bar-cell" style={{ width: "100%" }} tabIndex={0}>
        <div className="instr-bar-track" aria-hidden="true">
          {pctWidth > 0 && (
            <span
              className={
                lowSample
                  ? "instr-bar-fill instr-bar-fill-muted"
                  : "instr-bar-fill"
              }
              style={{ width: `${pctWidth}%`, background: color }}
            />
          )}
          {medLeft !== null && (
            <span className="instr-bar-med" style={{ left: `${medLeft}%` }} />
          )}
        </div>
        <span
          className={
            lowSample ? "instr-bar-val instr-bar-val-muted" : "instr-bar-val"
          }
        >
          {lowSample && <i className="instr-low-diamond" aria-hidden="true" />}
          {fmtPct(rate)}
        </span>
      </div>
    </HoverTip>
  );
}

function fmtPromptSummary(
  count: number,
  labelled: number,
  rate: number | null,
): string {
  if (labelled <= 0) return "No labelled prompts";
  return `${fmtCount(count)} / ${fmtCount(labelled)} (${fmtPct(rate)})`;
}

function ProjectDrawer({ item }: { item: ProjectRowItem }) {
  return (
    <div className="instr-row-drawer">
      <dl className="instr-drawer-dl">
        <div className="instr-drawer-item">
          <dt>Total loads</dt>
          <dd>{plural(item.loads, "load")}</dd>
        </div>
        <div className="instr-drawer-item">
          <dt>Ignored prompts</dt>
          <dd>
            {fmtPromptSummary(
              item.ignoredCount,
              item.labelled,
              item.ignoredRate,
            )}
          </dd>
        </div>
        <div className="instr-drawer-item">
          <dt>Missed context</dt>
          <dd>
            {fmtPromptSummary(item.missedCount, item.labelled, item.missedRate)}
          </dd>
        </div>
        <div className="instr-drawer-item">
          <dt>Compactions</dt>
          <dd>{plural(item.compactions, "compaction")}</dd>
        </div>
      </dl>
      {item.bucket && (
        <div className="instr-drawer-action">
          <ViewLink
            view="instruction"
            filterPatch={{ project_bucket: item.bucket }}
            ariaLabel={`Filter Instruction to ${item.bucket}`}
          >
            Filter to {item.bucket} →
          </ViewLink>
        </div>
      )}
    </div>
  );
}

function LoadsPerTaskBarCell({
  item,
  maxLoadsPerTask,
  medianLoads,
}: {
  item: ProjectRowItem;
  maxLoadsPerTask: number;
  medianLoads: number | null;
}) {
  if (item.loadsPerTask === null) {
    return <div className="instr-unmeasured" aria-label="Unmeasured" />;
  }
  const lptWidth = pctOf(item.loadsPerTask, maxLoadsPerTask);
  const medLeft =
    medianLoads !== null ? pctOf(medianLoads, maxLoadsPerTask) : null;
  return (
    <HoverTip
      align="left"
      tip={`${fmtDecimal(item.loadsPerTask, 2)} loads/task (${plural(item.loads, "load")} across ${plural(item.tasks, "task")})`}
    >
      <div className="instr-bar-cell" style={{ width: "100%" }} tabIndex={0}>
        <div className="instr-bar-track" aria-hidden="true">
          {lptWidth > 0 && (
            <span
              className="instr-bar-fill"
              style={{ width: `${lptWidth}%`, background: INSTR_COLORS.loads }}
            />
          )}
          {medLeft !== null && (
            <span className="instr-bar-med" style={{ left: `${medLeft}%` }} />
          )}
        </div>
        <span className="instr-bar-val">
          {fmtDecimal(item.loadsPerTask, 1)}
        </span>
      </div>
    </HoverTip>
  );
}

function ProjectComparisonRow({
  item,
  maxLoadsPerTask,
  maxIgnored,
  maxMissed,
  medianLoads,
  medianIgnored,
  minRateN,
  expanded,
  onToggle,
}: {
  item: ProjectRowItem;
  maxLoadsPerTask: number;
  maxIgnored: number;
  maxMissed: number;
  medianLoads: number | null;
  medianIgnored: number | null;
  minRateN: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className={expanded ? "instr-row-wrap is-expanded" : "instr-row-wrap"}
      role="rowgroup"
    >
      <div className="instr-projects-row" role="row">
        <div className="instr-label-cell" role="cell">
          <button
            type="button"
            className="spark-expand-btn"
            aria-expanded={expanded}
            aria-label={`${expanded ? "Collapse" : "Expand"} details for ${item.bucket || "project"}`}
            onClick={onToggle}
          >
            <ExpandChevron open={expanded} />
          </button>
          <div className="instr-project-stack">
            {item.bucket ? (
              <ViewLink
                view="instruction"
                filterPatch={{ project_bucket: item.bucket }}
                ariaLabel={`Filter Instruction to ${item.bucket}`}
              >
                {item.bucket}
              </ViewLink>
            ) : (
              <span>—</span>
            )}
            <span className="instr-project-class">{item.classLabel}</span>
          </div>
        </div>

        <div className="instr-bar-cell instr-bar-host" role="cell">
          <LoadsPerTaskBarCell
            item={item}
            maxLoadsPerTask={maxLoadsPerTask}
            medianLoads={medianLoads}
          />
        </div>

        <div className="instr-bar-host" role="cell">
          <RateBarCell
            rate={item.ignoredRate}
            count={item.ignoredCount}
            labelled={item.labelled}
            maxRate={maxIgnored}
            medianRate={medianIgnored}
            color={INSTR_COLORS.ignored}
            minRateN={minRateN}
            metricLabel="ignored instructions"
          />
        </div>

        <div className="instr-bar-host instr-hide-narrow" role="cell">
          <RateBarCell
            rate={item.missedRate}
            count={item.missedCount}
            labelled={item.labelled}
            maxRate={maxMissed}
            medianRate={null}
            color={INSTR_COLORS.missed}
            minRateN={minRateN}
            metricLabel="missed context"
          />
        </div>

        <div className="instr-num-cell" role="cell">
          {fmtCount(item.tasks)}
        </div>
        <div className="instr-num-cell instr-hide-narrow" role="cell">
          {fmtCount(item.labelled)}
        </div>
      </div>
      {expanded && <ProjectDrawer item={item} />}
    </div>
  );
}

function ProjectSortCell({
  label,
  colKey,
  sort,
  onClick,
  numeric = false,
  hideNarrow = false,
}: {
  label: string;
  colKey: ProjectSortKey;
  sort: { key: ProjectSortKey; dir: SortDir };
  onClick: () => void;
  numeric?: boolean;
  hideNarrow?: boolean;
}) {
  const active = sort.key === colKey;
  const wrapCls = [
    numeric ? "instr-col-head-num" : "",
    hideNarrow ? "instr-hide-narrow" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const btnCls = [
    "instr-sort-btn",
    numeric ? "num" : "",
    active ? "active" : "",
  ]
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
          <span className="instr-sort-glyph" aria-hidden="true">
            {sortGlyph(active, sort.dir)}
          </span>
        </button>
      </HeaderWithTip>
    </div>
  );
}

function ProjectsTableHead({
  sort,
  setSort,
}: {
  sort: { key: ProjectSortKey; dir: SortDir };
  setSort: (
    updater: (s: { key: ProjectSortKey; dir: SortDir }) => {
      key: ProjectSortKey;
      dir: SortDir;
    },
  ) => void;
}) {
  return (
    <div className="instr-projects-head" role="row">
      <ProjectSortCell
        label="Project"
        colKey="bucket"
        sort={sort}
        onClick={() => setSort((s) => nextSort(s, "bucket", "asc"))}
      />
      <ProjectSortCell
        label="Loads / task"
        colKey="loadsPerTask"
        sort={sort}
        onClick={() => setSort((s) => nextSort(s, "loadsPerTask", "desc"))}
      />
      <ProjectSortCell
        label="Ignored %"
        colKey="ignoredRate"
        sort={sort}
        onClick={() => setSort((s) => nextSort(s, "ignoredRate", "desc"))}
      />
      <ProjectSortCell
        label="Missed %"
        colKey="missedRate"
        sort={sort}
        hideNarrow
        onClick={() => setSort((s) => nextSort(s, "missedRate", "desc"))}
      />
      <ProjectSortCell
        label="Tasks"
        colKey="tasks"
        sort={sort}
        numeric
        onClick={() => setSort((s) => nextSort(s, "tasks", "desc"))}
      />
      <ProjectSortCell
        label="Prompts"
        colKey="labelled"
        sort={sort}
        numeric
        hideNarrow
        onClick={() => setSort((s) => nextSort(s, "labelled", "desc"))}
      />
    </div>
  );
}

function ProjectsCohortToggle({
  cohort,
  onChange,
}: {
  cohort: CohortFilter;
  onChange: (next: CohortFilter) => void;
}) {
  return (
    <div className="instr-seg" role="group" aria-label="Project cohort">
      <button
        type="button"
        className={cohort === "all" ? "instr-seg-btn active" : "instr-seg-btn"}
        data-label="Active in window"
        aria-pressed={cohort === "all"}
        onClick={() => onChange("all")}
      >
        Active in window
      </button>
      <button
        type="button"
        className={
          cohort === "labelled" ? "instr-seg-btn active" : "instr-seg-btn"
        }
        data-label="Labelled only"
        aria-pressed={cohort === "labelled"}
        onClick={() => onChange("labelled")}
      >
        Labelled only
      </button>
    </div>
  );
}

function ProjectsLegend({
  maxLoadsPerTask,
  maxIgnored,
  maxMissed,
  medianLoads,
  medianIgnored,
  hasLowSample,
  minRateN,
}: {
  maxLoadsPerTask: number;
  maxIgnored: number;
  maxMissed: number;
  medianLoads: number | null;
  medianIgnored: number | null;
  hasLowSample: boolean;
  minRateN: number;
}) {
  const medParts = [
    medianLoads !== null ? `Loads ${fmtDecimal(medianLoads, 1)}` : "",
    medianIgnored !== null ? `Ignored ${fmtPct(medianIgnored)}` : "",
  ].filter(Boolean);
  return (
    <div className="aa-dot-legend">
      <span>
        <i style={{ background: INSTR_COLORS.loads }} />
        Loads / task (0–{maxLoadsPerTask}, workload)
      </span>
      <span>
        <i style={{ background: INSTR_COLORS.ignored }} />
        Ignored % (0–{maxIgnored}%, lower is better ↓)
      </span>
      <span className="instr-hide-narrow">
        <i style={{ background: INSTR_COLORS.missed }} />
        Missed % (0–{maxMissed}%, lower is better ↓)
      </span>
      {medParts.length > 0 && (
        <span>
          <span className="instr-legend-med" aria-hidden="true" />
          Column median ({medParts.join(", ")})
        </span>
      )}
      {hasLowSample && (
        <span>
          <i className="key-hollow-diamond" aria-hidden="true" />
          Low sample (&lt; {minRateN} prompts)
        </span>
      )}
    </div>
  );
}

function formatMedianPoolNote(
  medianIgnored: number | null,
  qualifyingCount: number,
  labelledCount: number,
  minRateN: number,
): string {
  if (medianIgnored === null) return "No labelled projects in scope.";
  if (qualifyingCount > 0) {
    const totalSuffix =
      labelledCount > qualifyingCount
        ? `; ${fmtCount(labelledCount)} labelled total`
        : "";
    return `${fmtPct(medianIgnored)} ignored instructions across ${plural(qualifyingCount, "qualifying project")} (≥ ${fmtCount(minRateN)} labelled prompts${totalSuffix}).`;
  }
  return `${fmtPct(medianIgnored)} ignored instructions across ${plural(labelledCount, "labelled project")} (below ≥ ${fmtCount(minRateN)} prompt threshold).`;
}

export function InstructionProjectsTab({
  byBucket,
  minRateN,
}: {
  byBucket: Row[];
  minRateN: number;
}) {
  const [cohort, setCohort] = useState<CohortFilter>("all");
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: ProjectSortKey; dir: SortDir }>({
    key: "ignoredRate",
    dir: "desc",
  });

  const items = toProjectItems(byBucket);
  const labelledItems = items.filter((item) => item.labelled > 0);
  const unlabelledCount = items.length - labelledItems.length;
  const hasLowSample = labelledItems.some((item) => item.labelled < minRateN);

  const qualifying = labelledItems.filter((item) => item.labelled >= minRateN);
  const scalePool = qualifying.length > 0 ? qualifying : labelledItems;
  const maxLoadsPerTask = Math.max(
    5,
    Math.ceil(Math.max(0, ...items.map((item) => item.loadsPerTask ?? 0))),
  );
  const maxIgnored = niceRateCeiling(
    scalePool.map((item) => item.ignoredRate ?? 0),
    10,
  );
  const maxMissed = niceRateCeiling(
    scalePool.map((item) => item.missedRate ?? 0),
    5,
  );
  const medianLoads = medianOf(
    items
      .map((item) => item.loadsPerTask)
      .filter((val): val is number => val !== null),
  );
  const medianIgnored = medianOf(
    scalePool
      .map((item) => item.ignoredRate)
      .filter((val): val is number => val !== null),
  );

  const filtered = filterAndSortProjects(items, cohort, search, sort);
  const visible = showAll ? filtered : filtered.slice(0, 10);
  const footerText =
    unlabelledCount > 0
      ? `${fmtCount(unlabelledCount)} of ${fmtCount(items.length)} active projects in this window have zero labelled follow-up prompts and render blank on compliance columns.`
      : `All ${fmtCount(items.length)} active projects in this window have labelled follow-up prompts.`;

  return (
    <Section zone="breakdown" dataQ="Q9" hideContributors>
      <InstructionMapVisuals items={filtered} minRateN={minRateN} />
      <Panel
        id="instr-projects"
        title="Project instruction compliance"
        titleTip="Compare instruction load intensity and prompt-labelled compliance rates across project buckets on shared scales."
        source="by_bucket"
        signals={["instruction.loads", "instruction.ignored"]}
        span={12}
        zone="breakdown"
        dataQ="Q9"
        hideContributors
        chartGuide={PROJECTS_GUIDE}
        headerAction={
          <ProjectsCohortToggle cohort={cohort} onChange={setCohort} />
        }
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Root-task rollup scope:</strong> matches the selected UTC
              range and top filters.
            </li>
            <li>
              <strong>Active-filter median:</strong>{" "}
              {formatMedianPoolNote(
                medianIgnored,
                qualifying.length,
                labelledItems.length,
                minRateN,
              )}
            </li>
          </ul>
        }
      >
        {items.length === 0 ? (
          <p className="empty">
            No project-level instruction rows in the selected range.
          </p>
        ) : (
          <>
            <div className="instr-list-controls">
              <input
                type="search"
                className="instr-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${fmtCount(items.length)} projects…`}
                aria-label="Search projects"
              />
              <span className="instr-scope-note">
                Showing {fmtCount(visible.length)} of{" "}
                {fmtCount(filtered.length)} projects
              </span>
            </div>

            <ProjectsLegend
              maxLoadsPerTask={maxLoadsPerTask}
              maxIgnored={maxIgnored}
              maxMissed={maxMissed}
              medianLoads={medianLoads}
              medianIgnored={medianIgnored}
              hasLowSample={hasLowSample}
              minRateN={minRateN}
            />

            <div
              className="instr-projects-list"
              role="table"
              aria-label="Project instruction compliance comparison"
            >
              <ProjectsTableHead sort={sort} setSort={setSort} />

              {visible.length === 0 ? (
                <p className="empty">No projects match your filter.</p>
              ) : (
                visible.map((item) => (
                  <ProjectComparisonRow
                    key={item.key}
                    item={item}
                    maxLoadsPerTask={maxLoadsPerTask}
                    maxIgnored={maxIgnored}
                    maxMissed={maxMissed}
                    medianLoads={medianLoads}
                    medianIgnored={medianIgnored}
                    minRateN={minRateN}
                    expanded={expandedKey === item.key}
                    onToggle={() =>
                      setExpandedKey((prev) =>
                        prev === item.key ? null : item.key,
                      )
                    }
                  />
                ))
              )}
            </div>

            <div className="instr-panel-foot">
              <span>{footerText}</span>
              {filtered.length > 10 && (
                <button
                  type="button"
                  className="instr-more-btn"
                  onClick={() => setShowAll((prev) => !prev)}
                >
                  {showAll
                    ? "Show top 10"
                    : `Show all ${fmtCount(filtered.length)} projects`}
                </button>
              )}
            </div>
          </>
        )}
      </Panel>
    </Section>
  );
}
