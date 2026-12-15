import { useState, type ReactNode } from "react";
import type { Row } from "../../contracts";
import { HoverTip, Panel, Section, useView, ViewLink } from "../../components";
import {
  bucketClassLabel,
  compareNullableNumber,
  fmtCount,
  fmtPct,
  fmtSeconds,
  maybe,
  num,
} from "../../format";
import { VerificationMapVisuals } from "./map-visuals";

type ProjectSortKey =
  | "project_bucket"
  | "tasks"
  | "verify_rate"
  | "abandoned_red_verify"
  | "gate_bypasses"
  | "policy_blocked_calls"
  | "verify_calls"
  | "verify_duration_s";

type ProjectColSpec = {
  key: ProjectSortKey;
  label: string;
  numeric?: boolean;
  tip: ReactNode;
};

const PAGE_LIMIT = 15;

const PROJECT_COLUMNS: readonly ProjectColSpec[] = [
  {
    key: "project_bucket",
    label: "Project",
    tip: "Click any project to filter Verification to that project.",
  },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    tip: "Clean-interactive root tasks in scope, with source-editing tasks shown underneath.",
  },
  {
    key: "verify_rate",
    label: "Verified ↑",
    numeric: true,
    tip: "Source-editing tasks verified green after final edit (higher is better ↑).",
  },
  {
    key: "abandoned_red_verify",
    label: "Abandoned red ↓",
    numeric: true,
    tip: "Root tasks ending on a failed verification check without a subsequent green pass (lower is better ↓).",
  },
  {
    key: "gate_bypasses",
    label: "Gate bypasses ↓",
    numeric: true,
    tip: "Shell commands that bypassed pre-commit or quality gates (e.g., --no-verify) in the selected range.",
  },
  {
    key: "policy_blocked_calls",
    label: "Policy denials ↓",
    numeric: true,
    tip: "Tool calls blocked by harness policy rules in the selected range.",
  },
  {
    key: "verify_calls",
    label: "Verify calls",
    numeric: true,
    tip: "Shell verification commands (tests, lint, type-check, build, CI) executed in root tasks.",
  },
  {
    key: "verify_duration_s",
    label: "Verify time",
    numeric: true,
    tip: "Total verification command duration in the selected range, with share of project task wall time underneath.",
  },
];

const PROJECTS_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Compliance &amp; bypass matrix:</strong> ranks projects by
      verification compliance, abandoned red checks, gate bypasses, and total
      verification runtime.
    </li>
    <li>
      <strong>Click any project</strong> to scope all Verification tabs (Daily,
      Depth, Guardrails) to that project.
    </li>
    <li>
      <strong>Inline denominators:</strong> Verified rates show{" "}
      <code>verified / edited</code>; hollow diamonds (◇) flag projects with
      fewer than 20 source-editing tasks.
    </li>
  </ul>
);

const compactClassLabel = (value: unknown): string => {
  const raw = String(value ?? "");
  if (raw === "code_repo") return "Code repo";
  if (raw === "config_tooling") return "Config & tooling";
  return bucketClassLabel(value);
};

function projectMetricValue(row: Row, key: ProjectSortKey): number | null {
  if (key === "verify_rate") {
    return num(row["edited_source_tasks"]) > 0 ? maybe(row[key]) : null;
  }
  if (key === "verify_duration_s") {
    const val = maybe(row[key]);
    return val !== null && val > 0 ? val : null;
  }
  return maybe(row[key]);
}

function compareProjectRows(
  a: Row,
  b: Row,
  key: ProjectSortKey,
  dir: "asc" | "desc",
): number {
  const mult = dir === "asc" ? 1 : -1;
  if (key === "project_bucket") {
    return (
      String(a["project_bucket"] ?? "").localeCompare(
        String(b["project_bucket"] ?? ""),
      ) * mult
    );
  }
  const numDiff = compareNullableNumber(
    projectMetricValue(a, key),
    projectMetricValue(b, key),
    dir,
  );
  if (numDiff !== 0) return numDiff;
  const redDiff =
    num(b["abandoned_red_verify"]) - num(a["abandoned_red_verify"]);
  if (redDiff !== 0) return redDiff;
  return num(b["edited_source_tasks"]) - num(a["edited_source_tasks"]);
}

function VerifyRateCell({ row, minRateN }: { row: Row; minRateN: number }) {
  const edited = num(row["edited_source_tasks"]);
  const verified = num(row["verified_tasks"]);
  const rate = maybe(row["verify_rate"]);
  if (edited <= 0 || rate === null) {
    return (
      <div className="verif-rate-cell">
        <span className="verif-rate-sub">0 edited</span>
      </div>
    );
  }
  const low = edited < minRateN;
  const tip = `${fmtCount(verified)} verified of ${fmtCount(edited)} edited tasks${low ? ` (low sample: < ${minRateN})` : ""}.`;
  return (
    <div className="verif-rate-cell">
      <HoverTip align="right" tip={tip}>
        <span
          className={low ? "verif-rate-main is-low" : "verif-rate-main"}
          tabIndex={0}
        >
          {fmtPct(rate)}
          {low && (
            <span className="verif-low-mark" aria-label="low sample">
              ◇
            </span>
          )}
        </span>
      </HoverTip>
      <span className="verif-rate-sub">
        {fmtCount(verified)} / {fmtCount(edited)}
      </span>
    </div>
  );
}

function VerifyDurationCell({ row }: { row: Row }) {
  const verifySec = num(row["verify_duration_s"]);
  const taskSec = num(row["duration_seconds"]);
  const sharePct =
    taskSec > 0 && verifySec > 0
      ? Math.min(100, (verifySec / taskSec) * 100)
      : null;
  if (verifySec <= 0) {
    return (
      <div className="verif-rate-cell">
        <span className="verif-rate-sub">—</span>
      </div>
    );
  }
  const titleText =
    sharePct !== null
      ? `${fmtSeconds(verifySec)} (${fmtPct(sharePct)} of task time)`
      : fmtSeconds(verifySec);
  return (
    <div className="verif-rate-cell" title={titleText}>
      <span className="verif-rate-main">{fmtSeconds(verifySec)}</span>
      {sharePct !== null && (
        <span className="verif-rate-sub">{fmtPct(sharePct)} of task time</span>
      )}
    </div>
  );
}

function ProjectsTableHead({
  sortKey,
  sortDir,
  onToggle,
}: {
  sortKey: ProjectSortKey;
  sortDir: "asc" | "desc";
  onToggle: (col: ProjectColSpec) => void;
}) {
  return (
    <thead>
      <tr>
        {PROJECT_COLUMNS.map((col) => {
          const active = sortKey === col.key;
          const glyph = active ? (sortDir === "asc" ? "↑" : "↓") : "↕";
          const ariaSort = active
            ? sortDir === "asc"
              ? "ascending"
              : "descending"
            : "none";
          return (
            <th
              key={col.key}
              scope="col"
              className={col.numeric ? "num" : undefined}
              aria-sort={ariaSort}
            >
              <button
                type="button"
                className={active ? "spark-sort-btn active" : "spark-sort-btn"}
                onClick={() => onToggle(col)}
              >
                <HoverTip
                  align={col.numeric ? "right" : "left"}
                  underline
                  tip={col.tip}
                >
                  <span>{col.label}</span>
                </HoverTip>
                <span className="spark-sort-mark" aria-hidden="true">
                  {glyph}
                </span>
              </button>
            </th>
          );
        })}
      </tr>
    </thead>
  );
}

function ProjectComplianceRow({
  row,
  minRateN,
  policyMissing,
}: {
  row: Row;
  minRateN: number;
  policyMissing: boolean;
}) {
  const bucket = String(row["project_bucket"] ?? "");
  const red = num(row["abandoned_red_verify"]);
  const bypasses = num(row["gate_bypasses"]);
  const denials = num(row["policy_blocked_calls"]);
  return (
    <tr>
      <td>
        <div className="verif-proj-cell">
          <ViewLink
            view="verification"
            filterPatch={{ project_bucket: bucket }}
            ariaLabel={`Filter Verification to ${bucket}`}
          >
            <span className="bucket-key" title={bucket}>
              {bucket}
            </span>
          </ViewLink>
          <span className="verif-rate-sub">
            {compactClassLabel(row["bucket_class"])}
          </span>
        </div>
      </td>
      <td className="num">
        <div className="verif-rate-cell">
          <span className="verif-rate-main">{fmtCount(num(row["tasks"]))}</span>
          <span className="verif-rate-sub">
            {fmtCount(num(row["edited_source_tasks"]))} edited
          </span>
        </div>
      </td>
      <td className="num">
        <VerifyRateCell row={row} minRateN={minRateN} />
      </td>
      <td
        className={`num verif-abandoned-num ${red > 0 ? "is-alert" : "is-zero"}`}
      >
        {fmtCount(red)}
      </td>
      <td
        className={`num verif-abandoned-num ${bypasses > 0 ? "is-alert" : "is-zero"}`}
      >
        {fmtCount(bypasses)}
      </td>
      <td
        className={`num verif-abandoned-num ${!policyMissing && denials > 0 ? "is-alert" : "is-zero"}`}
      >
        {policyMissing ? "N/A" : fmtCount(denials)}
      </td>
      <td className="num">{fmtCount(num(row["verify_calls"]))}</td>
      <td className="num">
        <VerifyDurationCell row={row} />
      </td>
    </tr>
  );
}

export function VerificationProjectsSection({
  rows,
  policyMissing,
}: {
  rows: Row[];
  policyMissing: boolean;
}) {
  const { minRateN, filters } = useView();
  const [sortKey, setSortKey] = useState<ProjectSortKey>("gate_bypasses");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [expanded, setExpanded] = useState(false);

  const toggleSort = (col: ProjectColSpec) => {
    if (sortKey === col.key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
      return;
    }
    setSortKey(col.key);
    setSortDir(col.numeric ? "desc" : "asc");
  };

  const sorted = rows.toSorted((a, b) =>
    compareProjectRows(a, b, sortKey, sortDir),
  );
  const visible = expanded ? sorted : sorted.slice(0, PAGE_LIMIT);
  const totalVerifySec = rows.reduce(
    (sum, r) => sum + num(r["verify_duration_s"]),
    0,
  );
  const totalBypasses = rows.reduce(
    (sum, r) => sum + num(r["gate_bypasses"]),
    0,
  );

  return (
    <Section zone="breakdown" dataQ="Q4 Q6" hideContributors>
      <VerificationMapVisuals rows={rows} minRateN={minRateN} />
      <Panel
        id="verif-projects"
        title="Project compliance and bypass matrix"
        titleTip="Per-project verification discipline, abandoned red checks, gate bypasses, policy denials, and verification runtime."
        source="by_project"
        signals={[
          "verification.depth",
          "verification.abandoned_red",
          "guard.gate_bypass",
        ]}
        span={12}
        zone="breakdown"
        dataQ="Q4 Q6"
        hideContributors
        chartGuide={PROJECTS_GUIDE}
        headerAction={
          filters.project_bucket ? (
            <ViewLink
              view="verification"
              filterPatch={{ project_bucket: undefined }}
              ariaLabel="Clear project filter to compare all projects"
            >
              Compare all projects
            </ViewLink>
          ) : undefined
        }
      >
        {sorted.length === 0 ? (
          <p className="empty">
            No project verification records in the selected range.
          </p>
        ) : (
          <>
            <div className="verif-audit-bar">
              <span className="verif-audit-meta">
                {fmtCount(totalBypasses)} gate{" "}
                {totalBypasses === 1 ? "bypass" : "bypasses"}
                {totalVerifySec > 0
                  ? ` · ${fmtSeconds(totalVerifySec)} verify runtime`
                  : ""}
              </span>
              <span className="verif-audit-meta">
                ◇ Low sample (&lt; {minRateN} edited) · Click any project to
                filter
              </span>
            </div>
            <div
              className="verif-audit-table-wrap"
              tabIndex={0}
              role="region"
              aria-label="Project verification compliance and bypasses"
            >
              <table
                className="verif-audit-table verif-projects-table"
                aria-label="Project verification compliance and bypasses"
              >
                <ProjectsTableHead
                  sortKey={sortKey}
                  sortDir={sortDir}
                  onToggle={toggleSort}
                />
                <tbody>
                  {visible.map((row) => (
                    <ProjectComplianceRow
                      key={`${String(row["project_bucket"] ?? "")}-${String(row["bucket_class"] ?? "")}`}
                      row={row}
                      minRateN={minRateN}
                      policyMissing={policyMissing}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            {sorted.length > PAGE_LIMIT && (
              <div className="verif-audit-foot">
                <span>
                  Showing {fmtCount(visible.length)} of{" "}
                  {fmtCount(sorted.length)} projects
                </span>
                <button
                  type="button"
                  className="verif-more-btn"
                  onClick={() => setExpanded((prev) => !prev)}
                >
                  {expanded
                    ? `Show first ${PAGE_LIMIT} projects`
                    : `Show the other ${fmtCount(sorted.length - visible.length)} projects`}
                </button>
              </div>
            )}
          </>
        )}
      </Panel>
    </Section>
  );
}
