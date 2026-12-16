import { useEffect, useState, type ReactNode } from "react";
import {
  isHarness,
  type Harness,
  type Registry,
  type Row,
} from "../../contracts";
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
  fmtCount,
  fmtPct,
  fmtTokens,
  HARNESS_COLOR,
  maybe,
  num,
} from "../../format";
import { OverviewHarnessVisuals } from "./harness-visuals";

type ScorecardSortKey =
  | "harness"
  | "tasks"
  | "failure_rate"
  | "verify_rate"
  | "assistant_correction_rate"
  | "ignored_instruction_rate"
  | "cache_cliff_rate"
  | "tokens_per_task";

type SignalAbsence = {
  kind: "not-emitted" | "not-applicable";
  label: "Not emitted" | "N/A";
  note: string;
};

type ScorecardColSpec = {
  key: ScorecardSortKey;
  label: string;
  numeric?: boolean;
  tip: ReactNode;
};

const SCORECARD_COLUMNS: readonly ScorecardColSpec[] = [
  {
    key: "harness",
    label: "Harness",
    tip: "Click any harness name to scope Overview and theme views to that harness.",
  },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    tip: "Completed clean-interactive root tasks in scope, with total tool calls underneath.",
  },
  {
    key: "failure_rate",
    label: "Tool fail ↓",
    numeric: true,
    tip: "Failed tool calls divided by explicit-outcome tool calls (lower is better ↓).",
  },
  {
    key: "verify_rate",
    label: "Verified ↑",
    numeric: true,
    tip: "Source-editing tasks verified green after the final edit (higher is better ↑). Abandoned red tasks appear inline when non-zero.",
  },
  {
    key: "assistant_correction_rate",
    label: "Asst. corr ↓",
    numeric: true,
    tip: "Assistant-targeted follow-up corrections over labelled follow-up prompts (lower is better ↓).",
  },
  {
    key: "ignored_instruction_rate",
    label: "Ignored instr ↓",
    numeric: true,
    tip: "Tasks where the follow-up flagged an ignored instruction over labelled follow-up prompts (lower is better ↓).",
  },
  {
    key: "cache_cliff_rate",
    label: "Cache cliff ↓",
    numeric: true,
    tip: "Root tasks experiencing a mid-session prompt-cache drop (lower is better ↓).",
  },
  {
    key: "tokens_per_task",
    label: "Tokens / task",
    numeric: true,
    tip: "Average input + output tokens per completed root task, with total token volume underneath.",
  },
];

const SCORECARD_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Side-by-side comparison:</strong> compares all enabled harnesses
      within the active UTC window and project/category scope.
    </li>
    <li>
      <strong>Inline denominators:</strong> every rate displays its exact{" "}
      <code>num / n</code> denominator; hollow diamonds (◇) flag cells below the
      low-sample floor.
    </li>
    <li>
      <strong>Signal honesty:</strong> cells marked <code>Not emitted</code> or{" "}
      <code>N/A</code> indicate that the harness does not emit that signal in{" "}
      <code>signal_support.toml</code> rather than a zero rate.
    </li>
    <li>
      <strong>One-click drill-down:</strong> click any harness name to filter
      Overview to that harness, or click <code>All harnesses</code> to clear.
    </li>
  </ul>
);

export function harnessSignalAbsence(
  registry: Registry,
  signal: string,
  harness: string,
): SignalAbsence | null {
  if (!isHarness(harness)) return null;
  const entry = registry.support.find(
    (item) => item.signal === signal && item.harness === harness,
  );
  if (!entry) return null;
  if (entry.alignment === "not emitted") {
    return {
      kind: "not-emitted",
      label: "Not emitted",
      note:
        entry.note ||
        `${displayHarnessLabel(harness)} does not emit ${signal}.`,
    };
  }
  if (entry.alignment === "not applicable") {
    return {
      kind: "not-applicable",
      label: "N/A",
      note:
        entry.note ||
        `${signal} is not applicable to ${displayHarnessLabel(harness)}.`,
    };
  }
  return null;
}

function compareScorecardRows(
  a: Row,
  b: Row,
  key: ScorecardSortKey,
  dir: "asc" | "desc",
): number {
  const mult = dir === "asc" ? 1 : -1;
  if (key === "harness") {
    const al = displayHarnessLabel(String(a["harness"] ?? "") as Harness);
    const bl = displayHarnessLabel(String(b["harness"] ?? "") as Harness);
    return al.localeCompare(bl) * mult;
  }
  const numDiff = compareNullableNumber(maybe(a[key]), maybe(b[key]), dir);
  if (numDiff !== 0) return numDiff;
  return (num(b["tasks"]) - num(a["tasks"])) * mult;
}

function AbsenceCell({ absence }: { absence: SignalAbsence }) {
  return (
    <div className="scorecard-rate-cell">
      <HoverTip align="right" tip={absence.note}>
        <span className={`scorecard-na-chip is-${absence.kind}`} tabIndex={0}>
          {absence.label}
        </span>
      </HoverTip>
    </div>
  );
}

function RateCell(opts: {
  rate: number | null;
  numerator: number;
  denominator: number;
  unit: string;
  minRateN: number;
  absence: SignalAbsence | null;
  extraNote?: string | undefined;
}) {
  if (opts.absence) return <AbsenceCell absence={opts.absence} />;
  if (opts.denominator <= 0 || opts.rate === null) {
    return (
      <div className="scorecard-rate-cell">
        <span className="scorecard-empty">—</span>
        <span className="scorecard-rate-sub">0 {opts.unit}</span>
      </div>
    );
  }
  const low = opts.denominator < opts.minRateN;
  const tip = `${fmtCount(opts.numerator)} / ${fmtCount(opts.denominator)} ${opts.unit}${low ? ` (low sample: < ${opts.minRateN})` : ""}${opts.extraNote ? ` · ${opts.extraNote}` : ""}.`;
  return (
    <div className="scorecard-rate-cell">
      <HoverTip align="right" tip={tip}>
        <span
          className={low ? "scorecard-rate-main is-low" : "scorecard-rate-main"}
          tabIndex={0}
        >
          {fmtPct(opts.rate)}
          {low && (
            <span className="scorecard-low-mark" aria-label="low sample">
              ◇
            </span>
          )}
        </span>
      </HoverTip>
      <span className="scorecard-rate-sub">
        {fmtCount(opts.numerator)} / {fmtCount(opts.denominator)}
      </span>
      {opts.extraNote && (
        <span className="scorecard-rate-alert">{opts.extraNote}</span>
      )}
    </div>
  );
}

function HarnessCell({
  rawHarness,
  isSelected,
  isInspected,
  onInspect,
}: {
  rawHarness: string;
  isSelected: boolean;
  isInspected: boolean;
  onInspect: (h: string) => void;
}) {
  const validHarness: Harness | null = isHarness(rawHarness)
    ? rawHarness
    : null;
  const label = validHarness ? displayHarnessLabel(validHarness) : rawHarness;
  const swatchColor = validHarness
    ? HARNESS_COLOR[validHarness]
    : "var(--color-muted)";
  return (
    <div className="scorecard-harness-cell">
      <i
        className="scorecard-swatch"
        style={{ background: swatchColor }}
        aria-hidden="true"
      />
      {validHarness ? (
        <ViewLink
          view="overview"
          filterPatch={{ harness: isSelected ? "" : validHarness }}
          ariaLabel={
            isSelected
              ? `Clear ${label} harness filter`
              : `Filter Overview to ${label}`
          }
        >
          {label}
        </ViewLink>
      ) : (
        <span>{label}</span>
      )}
      <button
        type="button"
        className={isInspected ? "hs-inspect-btn is-active" : "hs-inspect-btn"}
        aria-pressed={isInspected}
        onClick={() => onInspect(rawHarness)}
      >
        {isInspected ? "Inspecting" : "Inspect"}
      </button>
      {isSelected && <span className="scorecard-active-pill">Filtered</span>}
    </div>
  );
}

function TokensCell({
  row,
  absence,
}: {
  row: Row;
  absence: SignalAbsence | null;
}) {
  if (absence) return <AbsenceCell absence={absence} />;
  const perTask = maybe(row["tokens_per_task"]);
  const total = num(row["total_tokens"]);
  if (perTask === null && total <= 0) {
    return (
      <div className="scorecard-rate-cell">
        <span className="scorecard-empty">—</span>
      </div>
    );
  }
  return (
    <div className="scorecard-rate-cell">
      <span className="scorecard-rate-main">
        {perTask !== null ? fmtTokens(perTask) : "—"}
      </span>
      <span className="scorecard-rate-sub">{fmtTokens(total)} total</span>
    </div>
  );
}

function ScorecardHead({
  sortKey,
  sortDir,
  onToggle,
}: {
  sortKey: ScorecardSortKey;
  sortDir: "asc" | "desc";
  onToggle: (col: ScorecardColSpec) => void;
}) {
  return (
    <thead>
      <tr>
        {SCORECARD_COLUMNS.map((col) => {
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

function ScorecardRow({
  row,
  registry,
  minRateN,
  activeHarness,
  inspectedHarness,
  onInspect,
}: {
  row: Row;
  registry: Registry;
  minRateN: number;
  activeHarness: Harness | "";
  inspectedHarness: string;
  onInspect: (h: string) => void;
}) {
  const rawHarness = String(row["harness"] ?? "");
  const isSelected = activeHarness !== "" && activeHarness === rawHarness;
  const isInspected = inspectedHarness === rawHarness;
  const abandonedRed = num(row["abandoned_red_verify_tasks"]);
  const redNote =
    abandonedRed > 0 ? `${fmtCount(abandonedRed)} red` : undefined;
  return (
    <tr
      className={
        isSelected || isInspected ? "scorecard-row-selected" : undefined
      }
    >
      <td>
        <HarnessCell
          rawHarness={rawHarness}
          isSelected={isSelected}
          isInspected={isInspected}
          onInspect={onInspect}
        />
      </td>
      <td className="num">
        <div className="scorecard-rate-cell">
          <span className="scorecard-rate-main">
            {fmtCount(num(row["tasks"]))}
          </span>
          <span className="scorecard-rate-sub">
            {fmtCount(num(row["tool_calls"]))} calls
          </span>
        </div>
      </td>
      <td className="num">
        <RateCell
          rate={maybe(row["failure_rate"])}
          numerator={num(row["failed_tool_calls"])}
          denominator={num(row["explicit_outcome_calls"])}
          unit="explicit calls"
          minRateN={minRateN}
          absence={harnessSignalAbsence(
            registry,
            "tools.failure_rate",
            rawHarness,
          )}
        />
      </td>
      <td className="num">
        <RateCell
          rate={maybe(row["verify_rate"])}
          numerator={num(row["verified_tasks"])}
          denominator={num(row["edited_source_tasks"])}
          unit="edited tasks"
          minRateN={minRateN}
          absence={harnessSignalAbsence(
            registry,
            "verification.depth",
            rawHarness,
          )}
          extraNote={redNote}
        />
      </td>
      <td className="num">
        <RateCell
          rate={maybe(row["assistant_correction_rate"])}
          numerator={num(row["assistant_correction_tasks"])}
          denominator={num(row["assistant_correction_den"])}
          unit="labelled prompts"
          minRateN={minRateN}
          absence={harnessSignalAbsence(
            registry,
            "intent.corrected",
            rawHarness,
          )}
        />
      </td>
      <td className="num">
        <RateCell
          rate={maybe(row["ignored_instruction_rate"])}
          numerator={num(row["ignored_instruction_tasks"])}
          denominator={num(row["corrected_next_den"])}
          unit="labelled prompts"
          minRateN={minRateN}
          absence={harnessSignalAbsence(
            registry,
            "instruction.ignored",
            rawHarness,
          )}
        />
      </td>
      <td className="num">
        <RateCell
          rate={maybe(row["cache_cliff_rate"])}
          numerator={num(row["cache_cliff_tasks"])}
          denominator={num(row["tasks"])}
          unit="root tasks"
          minRateN={minRateN}
          absence={harnessSignalAbsence(
            registry,
            "context.cache_cliff",
            rawHarness,
          )}
        />
      </td>
      <td className="num">
        <TokensCell
          row={row}
          absence={harnessSignalAbsence(
            registry,
            "usage.input_tokens",
            rawHarness,
          )}
        />
      </td>
    </tr>
  );
}

export function OverviewHarnessScorecardSection({
  rows,
}: {
  rows: Row[];
  scopeLabel?: string;
  scopedBucket?: string;
}) {
  const { registry, minRateN, filters } = useView();
  const [sortKey, setSortKey] = useState<ScorecardSortKey>("tasks");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const defaultHarness = String(
    rows.toSorted((a, b) => num(b["tasks"]) - num(a["tasks"]))[0]?.[
      "harness"
    ] ?? "",
  );
  const [inspected, setInspected] = useState<string>(
    () => filters.harness || defaultHarness,
  );
  useEffect(() => {
    if (filters.harness) setInspected(filters.harness);
  }, [filters.harness]);
  const activeInspected = rows.some(
    (r) => String(r["harness"] ?? "") === inspected,
  )
    ? inspected
    : defaultHarness;

  const toggleSort = (col: ScorecardColSpec) => {
    if (sortKey === col.key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
      return;
    }
    setSortKey(col.key);
    setSortDir(col.numeric ? "desc" : "asc");
  };

  const sorted = rows.toSorted((a, b) =>
    compareScorecardRows(a, b, sortKey, sortDir),
  );

  return (
    <>
      <OverviewHarnessVisuals
        rows={rows}
        selectedHarness={activeInspected}
        onSelectHarness={setInspected}
        registry={registry}
        minRateN={minRateN}
      />
      <Section zone="breakdown" dataQ="Q1 Q2" hideContributors>
        <Panel
          title="Cross-harness scorecard"
          titleTip="Side-by-side reliability, verification, friction, and token efficiency across enabled harnesses in the active date and project scope."
          source="by_harness"
          signals={[
            "tools.failure_rate",
            "verification.depth",
            "intent.corrected",
            "instruction.ignored",
            "context.cache_cliff",
          ]}
          span={12}
          zone="breakdown"
          dataQ="Q1 Q2"
          hideContributors
          chartGuide={SCORECARD_GUIDE}
          headerAction={
            filters.harness ? (
              <ViewLink
                view="overview"
                filterPatch={{ harness: "" }}
                ariaLabel="Clear harness filter to show all harnesses"
              >
                Show all harnesses
              </ViewLink>
            ) : undefined
          }
        >
          {sorted.length === 0 ? (
            <p className="empty">
              No harness activity recorded in the selected date and project
              scope.
            </p>
          ) : (
            <>
              <div className="scorecard-bar">
                <span className="scorecard-meta">
                  ◇ Low sample (&lt; {minRateN}) · Click Inspect to compare on
                  radar or harness name to filter
                </span>
              </div>
              <div
                className="scorecard-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Cross-harness comparison scorecard"
              >
                <table
                  className="scorecard-table"
                  aria-label="Cross-harness comparison scorecard"
                >
                  <ScorecardHead
                    sortKey={sortKey}
                    sortDir={sortDir}
                    onToggle={toggleSort}
                  />
                  <tbody>
                    {sorted.map((row) => (
                      <ScorecardRow
                        key={String(row["harness"] ?? "")}
                        row={row}
                        registry={registry}
                        minRateN={minRateN}
                        activeHarness={filters.harness}
                        inspectedHarness={activeInspected}
                        onInspect={setInspected}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </Panel>
      </Section>
    </>
  );
}
