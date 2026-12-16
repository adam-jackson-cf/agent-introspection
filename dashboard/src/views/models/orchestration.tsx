import { useState } from "react";
import type { Harness, Row } from "../../contracts";
import {
  displayHarnessLabel,
  HoverTip,
  Panel,
  Section,
  ViewLink,
} from "../../components";
import { HeaderWithTip } from "../../visualizations/column-tips";
import {
  bucketClassLabel,
  compareNullableNumber,
  fmtCount,
  fmtDecimal,
  fmtPct,
  fmtTokens,
  maybe,
  num,
  orDash,
  plural,
  shortTime,
} from "../../format";
import {
  ariaSortFor,
  MODEL_COLORS,
  nextSort,
  niceLinearCeiling,
  rankSearchMatch,
  sortGlyph,
  type SortDir,
} from "./metrics";

type DelegationSortKey =
  | "bucket"
  | "bucketClass"
  | "harness"
  | "calls"
  | "sessions"
  | "children"
  | "maxDepth";

type ProbeSortKey =
  | "harness"
  | "model"
  | "passRate"
  | "runs"
  | "avgScore"
  | "proactivePass"
  | "lastRun";

const DELEGATION_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Per-harness cards:</strong> show each delegating harness&apos;s
      subagent share of its own total token volume alongside subagent token
      counts and <strong>delegated root tasks</strong>. Harnesses that emit
      delegations without separate child token telemetry show{" "}
      <strong>Not split</strong>.
    </li>
    <li>
      <strong>Root tasks vs. raw delegation calls:</strong> one delegated root
      task can spawn multiple sibling or nested subagent calls/child sessions,
      so raw delegation calls in the table below naturally exceed delegated root
      tasks in the cards above.
    </li>
    <li>
      <strong>Deep-link any project:</strong> click a project bucket name to
      scope the entire Models view to that repository.
    </li>
  </ul>
);

const PROBES_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Synthetic canary pass rate:</strong> calibrated 0–100% bar (higher
      is better ↑) over completed probe runs; hollow diamonds (◇) and faded bars
      flag fewer than 20 completed runs.
    </li>
    <li>
      <strong>Execution errors:</strong> when a canary run fails to execute,
      Runs displays completed / total with execution error count separately from
      rubric pass rate.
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

type DelegationItem = {
  key: string;
  harness: Harness;
  harnessName: string;
  bucket: string;
  bucketClassLabel: string;
  sessions: number;
  calls: number;
  maxDepth: number;
  children: number;
};

function toDelegationItems(rows: Row[]): DelegationItem[] {
  return rows.map((row, idx) => {
    const rawH = String(row["harness"] ?? "");
    const harness = rawH as Harness;
    const bucket = String(row["project_bucket"] ?? "");
    return {
      key: `${rawH}-${bucket}-${idx}`,
      harness,
      harnessName: rawH ? displayHarnessLabel(harness) : "—",
      bucket,
      bucketClassLabel: bucketClassLabel(row["bucket_class"]),
      sessions: num(row["sessions"]),
      calls: num(row["delegation_calls"]),
      maxDepth: num(row["max_depth"]),
      children: num(row["child_sessions"]),
    };
  });
}

const DELEGATION_COMPARATORS: Record<
  DelegationSortKey,
  (a: DelegationItem, b: DelegationItem, dir: SortDir) => number
> = {
  bucket: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.bucket.localeCompare(b.bucket),
  bucketClass: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) *
    a.bucketClassLabel.localeCompare(b.bucketClassLabel),
  harness: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.harnessName.localeCompare(b.harnessName),
  calls: (a, b, dir) => compareNullableNumber(a.calls, b.calls, dir),
  sessions: (a, b, dir) => compareNullableNumber(a.sessions, b.sessions, dir),
  children: (a, b, dir) => compareNullableNumber(a.children, b.children, dir),
  maxDepth: (a, b, dir) => compareNullableNumber(a.maxDepth, b.maxDepth, dir),
};

function filterAndSortDelegation(
  items: DelegationItem[],
  query: string,
  sort: { key: DelegationSortKey; dir: SortDir },
): DelegationItem[] {
  const trimmed = query.trim();
  const matched = items
    .map((item) => ({
      item,
      rank: rankSearchMatch(
        trimmed,
        item.bucket,
        `${item.harnessName} ${item.bucketClassLabel}`,
      ),
    }))
    .filter((e) => e.rank >= 0);

  const cmp = DELEGATION_COMPARATORS[sort.key];
  return matched
    .toSorted((a, b) =>
      trimmed && b.rank !== a.rank
        ? b.rank - a.rank
        : cmp(a.item, b.item, sort.dir),
    )
    .map((e) => e.item);
}

function HarnessSubagentGrid({ kpiRows }: { kpiRows: Row[] }) {
  const delegating = kpiRows
    .filter(
      (row) =>
        String(row["harness"] ?? "") !== "" &&
        (num(row["delegations"]) > 0 || num(row["subagent_tokens"]) > 0),
    )
    .toSorted((a, b) => num(b["subagent_tokens"]) - num(a["subagent_tokens"]));

  if (delegating.length === 0) return null;

  return (
    <div
      className="models-del-grid"
      aria-label="Per-harness subagent token share"
    >
      {delegating.map((row) => {
        const h = String(row["harness"]) as Harness;
        const share = maybe(row["subagent_token_share"]);
        const subTok = num(row["subagent_tokens"]);
        const delTasks = num(row["delegated_tasks"]);
        const tokenUnmeasured = subTok === 0 && delTasks > 0;
        const tasksUnlinked = delTasks === 0 && subTok > 0;

        return (
          <div key={h} className="models-del-card">
            <div className="models-del-card-title">
              {displayHarnessLabel(h)}
            </div>
            <dl className="models-del-dl">
              <div className="models-del-dl-row">
                <dt>Share of harness tokens</dt>
                <dd>
                  {tokenUnmeasured ? (
                    <HoverTip
                      align="right"
                      underline
                      tip="This harness records delegation events without splitting subagent tokens separately from root token totals."
                    >
                      <span tabIndex={0}>Not split</span>
                    </HoverTip>
                  ) : share !== null ? (
                    fmtPct(share)
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div className="models-del-dl-row">
                <dt>Subagent tokens</dt>
                <dd>{tokenUnmeasured ? "Not split" : fmtTokens(subTok)}</dd>
              </div>
              <div className="models-del-dl-row">
                <dt>Delegated tasks</dt>
                <dd>
                  {tasksUnlinked ? (
                    <HoverTip
                      align="right"
                      underline
                      tip="Subagent token volume was recorded without a linked root delegation task row in daily rollups."
                    >
                      <span tabIndex={0}>0 root (unlinked)</span>
                    </HoverTip>
                  ) : (
                    plural(delTasks, "task")
                  )}
                </dd>
              </div>
            </dl>
          </div>
        );
      })}
    </div>
  );
}

function DelegationPanel({
  rows,
  kpiRows,
  rollupDelegations,
  delegatedTasksTotal,
}: {
  rows: Row[];
  kpiRows: Row[];
  rollupDelegations: number;
  delegatedTasksTotal: number;
}) {
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [sort, setSort] = useState<{ key: DelegationSortKey; dir: SortDir }>({
    key: "calls",
    dir: "desc",
  });

  const items = toDelegationItems(rows);
  const filtered = filterAndSortDelegation(items, search, sort);
  const visible = showAll ? filtered : filtered.slice(0, 10);
  const scaleMax = niceLinearCeiling(
    items.map((item) => item.calls),
    10,
  );
  const rawCallTotal = items.reduce((sum, item) => sum + item.calls, 0);

  return (
    <Panel
      id="models-delegation"
      title="Delegation topology"
      titleTip="Multi-agent delegation event volume, root sessions, child subagent sessions, and max nesting depth per project bucket and harness."
      source="delegation_summary"
      signals={["models.delegation"]}
      span={12}
      zone="breakdown"
      dataQ="Q15"
      hideContributors
      chartGuide={DELEGATION_GUIDE}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Event vs. rollup counts:</strong> this table reads raw
            delegation events ({fmtCount(rawCallTotal)} events across{" "}
            {plural(items.length, "pair")}) vs. {fmtCount(rollupDelegations)}{" "}
            rollup delegation calls across{" "}
            {plural(delegatedTasksTotal, "delegated root task")} in the
            highlight strip (one root task can emit multiple nested or sibling
            delegation events).
          </li>
          <li>
            <strong>Per-harness cards:</strong> percentages divide each
            harness&apos;s subagent tokens by that harness&apos;s own total
            token volume (not the portfolio sum).
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <p className="empty">No delegated sessions in the selected range.</p>
      ) : (
        <>
          <HarnessSubagentGrid kpiRows={kpiRows} />

          {items.length > 6 && (
            <div className="models-list-controls">
              <input
                type="search"
                className="models-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={`Search ${fmtCount(items.length)} project delegations…`}
                aria-label="Search delegation topology"
              />
              <span className="models-scope-note">
                Showing {fmtCount(visible.length)} of{" "}
                {fmtCount(filtered.length)}
              </span>
            </div>
          )}

          <div className="aa-dot-legend">
            <span>
              <i style={{ background: MODEL_COLORS.delegation }} />
              Delegation calls (0–{fmtCount(scaleMax)} events, workload volume)
            </span>
            <span>
              <i style={{ background: "var(--color-raised)" }} />
              Unfilled track = scale max
            </span>
          </div>

          <div
            className="models-list"
            role="table"
            aria-label="Delegation topology by project bucket"
          >
            <div className="models-list-head models-delegation-head" role="row">
              <SortHeadCell
                label="Project bucket"
                colKey="bucket"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "bucket", "asc"))}
              />
              <SortHeadCell
                label="Class"
                colKey="bucketClass"
                sort={sort}
                onClick={() =>
                  setSort((s) => nextSort(s, "bucketClass", "asc"))
                }
              />
              <SortHeadCell
                label="Harness"
                colKey="harness"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "harness", "asc"))}
              />
              <SortHeadCell
                label="Delegation calls"
                colKey="calls"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "calls", "desc"))}
              />
              <SortHeadCell
                label="Sessions"
                colKey="sessions"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "sessions", "desc"))}
              />
              <SortHeadCell
                label="Child sessions"
                colKey="children"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "children", "desc"))}
              />
              <SortHeadCell
                label="Max depth"
                colKey="maxDepth"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "maxDepth", "desc"))}
              />
            </div>

            {visible.length === 0 ? (
              <p className="empty">No delegation rows match your filter.</p>
            ) : (
              visible.map((item) => (
                <div
                  key={item.key}
                  className="models-list-row models-delegation-row"
                  role="row"
                >
                  <div className="models-mono-cell" role="cell">
                    {item.bucket ? (
                      <ViewLink
                        view="models"
                        filterPatch={{ project_bucket: item.bucket }}
                        ariaLabel={`Filter Models to ${item.bucket}`}
                      >
                        <span className="bucket-key">{item.bucket}</span>
                      </ViewLink>
                    ) : (
                      "—"
                    )}
                  </div>
                  <div className="models-text-cell" role="cell">
                    {item.bucketClassLabel}
                  </div>
                  <div className="models-text-cell" role="cell">
                    {item.harnessName}
                  </div>
                  <div className="models-bar-cell" role="cell">
                    <div className="models-bar-track" aria-hidden="true">
                      <span
                        className="models-bar-fill"
                        style={{
                          width: `${Math.min(100, (item.calls / scaleMax) * 100)}%`,
                          background: MODEL_COLORS.delegation,
                        }}
                      />
                    </div>
                    <span className="models-bar-val">
                      {fmtCount(item.calls)}
                    </span>
                  </div>
                  <div className="models-num-cell" role="cell">
                    {fmtCount(item.sessions)}
                  </div>
                  <div className="models-num-cell" role="cell">
                    {fmtCount(item.children)}
                  </div>
                  <div className="models-num-cell" role="cell">
                    {fmtCount(item.maxDepth)}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="models-panel-foot">
            <span>
              {plural(rawCallTotal, "raw event")} across{" "}
              {plural(items.length, "pair")} (multiple events per task across{" "}
              {plural(delegatedTasksTotal, "delegated task")}). Click any bucket
              to filter.
            </span>
            {filtered.length > 10 && (
              <button
                type="button"
                className="models-more-btn"
                onClick={() => setShowAll((prev) => !prev)}
              >
                {showAll
                  ? "Show top 10"
                  : `Show all ${fmtCount(filtered.length)} rows`}
              </button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

type ProbeItem = {
  key: string;
  harnessName: string;
  model: string;
  runs: number;
  completedRuns: number;
  execErrors: number;
  passRate: number | null;
  avgScore: number | null;
  proactivePassRate: number | null;
  lastRunRaw: string;
  lastRunText: string;
};

export function toProbeItems(rows: Row[]): ProbeItem[] {
  return rows.map((row, idx) => {
    const rawH = String(row["harness"] ?? "");
    const runs = num(row["runs"]);
    const execErrors = num(row["exec_errors"]);
    const completedRuns =
      maybe(row["completed_runs"]) ?? Math.max(0, runs - execErrors);
    const rawSeen = String(row["last_run_at"] ?? "");
    return {
      key: `${rawH}-${String(row["model"] ?? "")}-${idx}`,
      harnessName: rawH ? displayHarnessLabel(rawH as Harness) : "—",
      model: orDash(row["model"]),
      runs,
      completedRuns,
      execErrors,
      passRate: maybe(row["pass_rate"]),
      avgScore: maybe(row["avg_score"]),
      proactivePassRate: maybe(row["proactive_pass_rate"]),
      lastRunRaw: rawSeen,
      lastRunText: shortTime(rawSeen),
    };
  });
}

function fmtProbeRuns(item: ProbeItem): string {
  if (item.execErrors <= 0) return fmtCount(item.runs);
  return `${fmtCount(item.completedRuns)} / ${fmtCount(item.runs)} (${plural(item.execErrors, "exec error")})`;
}

const PROBE_COMPARATORS: Record<
  ProbeSortKey,
  (a: ProbeItem, b: ProbeItem, dir: SortDir) => number
> = {
  harness: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.harnessName.localeCompare(b.harnessName),
  model: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.model.localeCompare(b.model),
  runs: (a, b, dir) => compareNullableNumber(a.runs, b.runs, dir),
  passRate: (a, b, dir) => compareNullableNumber(a.passRate, b.passRate, dir),
  avgScore: (a, b, dir) => compareNullableNumber(a.avgScore, b.avgScore, dir),
  proactivePass: (a, b, dir) =>
    compareNullableNumber(a.proactivePassRate, b.proactivePassRate, dir),
  lastRun: (a, b, dir) =>
    (dir === "asc" ? 1 : -1) * a.lastRunRaw.localeCompare(b.lastRunRaw),
};

export function sortProbes(
  items: ProbeItem[],
  sort: { key: ProbeSortKey; dir: SortDir },
): ProbeItem[] {
  const cmp = PROBE_COMPARATORS[sort.key];
  return items.toSorted((a, b) => cmp(a, b, sort.dir));
}

function ProbesPanel({ rows, minRateN }: { rows: Row[]; minRateN: number }) {
  const [sort, setSort] = useState<{ key: ProbeSortKey; dir: SortDir }>({
    key: "lastRun",
    dir: "desc",
  });
  const items = sortProbes(toProbeItems(rows), sort);
  const hasLow = items.some((item) => item.completedRuns < minRateN);

  return (
    <Panel
      title="Canary probes"
      titleTip="Synthetic canary probe pass rates, rubric scores, and proactive-pass checks across harnesses and models."
      source="probe_summary"
      signals={["models.probes"]}
      span={12}
      zone="breakdown"
      dataQ="Q15"
      hideContributors
      chartGuide={items.length > 0 ? PROBES_GUIDE : undefined}
      infoExtra={
        <ul className="popover-bullets">
          <li>
            <strong>Probe scope:</strong> synthetic canary evaluations run
            against harnesses and models in the selected UTC range (independent
            of project bucket filters).
          </li>
          <li>
            <strong>Pass rate denominator:</strong> divides passed evaluations
            by completed runs (excluding execution errors).
          </li>
        </ul>
      }
    >
      {items.length === 0 ? (
        <div className="models-empty-state" role="status">
          <div className="models-empty-copy">
            <strong>Zero canary probe runs in the selected range</strong>
            <span>
              Widen the top date range (e.g. 90d or 180d) or inspect probe
              ingestion status in Health.
            </span>
          </div>
          <ViewLink
            view="pipeline"
            query={{ tab: "lookup", sub: "judges", focus: "pipeline-lookup" }}
            ariaLabel="Open Health overview to inspect canary probes"
          >
            Open Health overview →
          </ViewLink>
        </div>
      ) : (
        <>
          <div className="aa-dot-legend">
            <span>
              <i style={{ background: MODEL_COLORS.probePass }} />
              Pass rate (0–100%, higher ↑)
            </span>
            {hasLow && (
              <span>
                <i className="key-hollow-diamond" aria-hidden="true" />
                <i className="models-legend-muted" aria-hidden="true" />
                Low sample (&lt; {minRateN} completed runs)
              </span>
            )}
          </div>

          <div
            className="models-list"
            role="table"
            aria-label="Synthetic canary probe results"
          >
            <div className="models-list-head models-probes-head" role="row">
              <SortHeadCell
                label="Harness"
                colKey="harness"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "harness", "asc"))}
              />
              <SortHeadCell
                label="Model"
                colKey="model"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "model", "asc"))}
              />
              <SortHeadCell
                label="Pass rate"
                colKey="passRate"
                sort={sort}
                onClick={() => setSort((s) => nextSort(s, "passRate", "desc"))}
              />
              <SortHeadCell
                label="Runs"
                colKey="runs"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "runs", "desc"))}
              />
              <SortHeadCell
                label="Avg score"
                colKey="avgScore"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "avgScore", "desc"))}
              />
              <SortHeadCell
                label="Proactive"
                colKey="proactivePass"
                sort={sort}
                numeric
                onClick={() =>
                  setSort((s) => nextSort(s, "proactivePass", "desc"))
                }
              />
              <SortHeadCell
                label="Last run (UTC)"
                colKey="lastRun"
                sort={sort}
                numeric
                onClick={() => setSort((s) => nextSort(s, "lastRun", "desc"))}
              />
            </div>

            {items.map((item) => {
              const low = item.completedRuns < minRateN;
              return (
                <div
                  key={item.key}
                  className="models-list-row models-probes-row"
                  role="row"
                >
                  <div className="models-text-cell" role="cell">
                    {item.harnessName}
                  </div>
                  <div
                    className="models-mono-cell"
                    role="cell"
                    title={item.model}
                  >
                    {item.model}
                  </div>
                  <div className="models-bar-host" role="cell">
                    {item.passRate !== null && (
                      <HoverTip
                        align="center"
                        tip={`${fmtPct(item.passRate)} pass rate over ${plural(item.completedRuns, "completed run")}${low ? ` — low sample (< ${minRateN})` : ""}.`}
                      >
                        <div className="models-bar-cell">
                          <div className="models-bar-track" aria-hidden="true">
                            <span
                              className={
                                low
                                  ? "models-bar-fill models-bar-fill-muted"
                                  : "models-bar-fill"
                              }
                              style={{
                                width: `${Math.min(100, item.passRate)}%`,
                                background: MODEL_COLORS.probePass,
                              }}
                            />
                          </div>
                          <span
                            className={
                              low
                                ? "models-bar-val models-bar-val-muted"
                                : "models-bar-val"
                            }
                          >
                            {fmtPct(item.passRate)}
                          </span>
                        </div>
                      </HoverTip>
                    )}
                  </div>
                  <div className="models-num-cell" role="cell">
                    {low && (
                      <span
                        className="models-low-diamond"
                        aria-label="low sample"
                      />
                    )}
                    {fmtProbeRuns(item)}
                  </div>
                  <div className="models-num-cell" role="cell">
                    {fmtDecimal(item.avgScore)}
                  </div>
                  <div className="models-num-cell" role="cell">
                    {item.proactivePassRate !== null
                      ? fmtPct(item.proactivePassRate)
                      : ""}
                  </div>
                  <div className="models-num-cell" role="cell">
                    {item.lastRunText}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Panel>
  );
}

export function ModelsOrchestrationTab({
  delegationSummary,
  probeSummary,
  kpiRows,
  rollupDelegations,
  delegatedTasksTotal,
  minRateN,
}: {
  delegationSummary: Row[];
  probeSummary: Row[];
  kpiRows: Row[];
  rollupDelegations: number;
  delegatedTasksTotal: number;
  minRateN: number;
}) {
  return (
    <Section zone="breakdown" dataQ="Q15" hideContributors>
      <DelegationPanel
        rows={delegationSummary}
        kpiRows={kpiRows}
        rollupDelegations={rollupDelegations}
        delegatedTasksTotal={delegatedTasksTotal}
      />
      <ProbesPanel rows={probeSummary} minRateN={minRateN} />
    </Section>
  );
}
