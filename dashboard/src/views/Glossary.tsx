import { useMemo, useState } from "react";
import { DataTable, sortRows, type Column, type Sort } from "../charts";
import {
  ACTIVITY_CATEGORIES,
  ACTIVITY_CATEGORY_CLASSES,
  DEFAULT_BUCKET_CLASS,
  VIEW_IDS,
  type Registry,
  type Row,
  type SignalDefinition,
  type SignalSupport,
} from "../contracts";
import { HeadContext, InfoPopover, KeyStrip } from "../components";
import {
  bucketClassLabel,
  fmtCount,
  maybe,
  plain,
  plural,
  sentenceCase,
} from "../format";
import { VIEWS } from "../routes";

type ConceptTerm = {
  id: string;
  title: string;
  shortSummary: string;
  summary: string;
  detail: string;
};

const describeActivityCategories = (): string => {
  const categories = ACTIVITY_CATEGORIES.map((category) => {
    const members = ACTIVITY_CATEGORY_CLASSES[category]
      .map((cls) => bucketClassLabel(cls))
      .join(", ");
    const defaultTag = category === DEFAULT_BUCKET_CLASS ? " (default)" : "";
    return `${bucketClassLabel(category)}${defaultTag}: ${members}`;
  }).join("; ");
  return `Activity categories group attributed work classes — ${categories}. Use ${bucketClassLabel("all")} to include every attributed category, and toggle Unattributed → Included for the full unfiltered scope including Unattributed work.`;
};

const CORE_CONCEPTS: readonly ConceptTerm[] = [
  {
    id: "term-longitudinal-trends",
    title: "Longitudinal trend states",
    shortSummary: "Recent vs. prior trend classification",
    summary:
      "Longitudinal classification comparing the most recent 14 days against the prior 42 days (in calendar or active-day window mode).",
    detail:
      "States: Improving (resolved), Improving (partial), Persistent (flat), Worsening (emerging), Episodic spike, and Insufficient history (fewer than 20 tasks or 14 active days).",
  },
  {
    id: "term-project-bucket",
    title: "Project bucket",
    shortSummary: "Canonical repository or workspace anchor",
    summary:
      "Canonical repository or workspace anchor grouping tasks across harnesses and machines.",
    detail:
      "Derived from Git repository identity or normalized workspace root so longitudinal trends compare like-for-like work.",
  },
  {
    id: "term-bucket-class",
    title: "Bucket class & activity categories",
    shortSummary: "Activity categories and work-tier filters",
    summary: `Three activity categories (${ACTIVITY_CATEGORIES.map((category) => bucketClassLabel(category)).join(", ")}; default: ${bucketClassLabel(DEFAULT_BUCKET_CLASS)}) built over nine bucket classes.`,
    detail: describeActivityCategories(),
  },
  {
    id: "term-verify-depth",
    title: "Verification depth",
    shortSummary: "Highest check tier after final edit",
    summary:
      "Highest verification tier reached after the final source edit in a task.",
    detail:
      "Ordered from Full gate green, Unit tests green, Type check green, Lint only, and Remote CI down to Failed verification, Stale verification, and No verification.",
  },
  {
    id: "term-behavioral-regime",
    title: "Behavioral regime",
    shortSummary: "Workflow pattern of a task",
    summary:
      "Mutually exclusive workflow classification summarizing how a task unfolded.",
    detail:
      "Distinguishes verified clean edits, clean execution, and recovered errors from blind edits, unverified edits, verification thrash, abandoned red checks, environment/tool friction, clarification turns, and cache cliffs.",
  },
  {
    id: "term-outcome-state",
    title: "Outcome state",
    shortSummary: "Terminal outcome hierarchy per task",
    summary:
      "Terminal outcome hierarchy capturing how a task ended across user signals, tool states, and Jev prompt labels.",
    detail:
      "Values: Corrected (frustrated), Corrected, Interrupted, Errored, Abandoned red verify, Ended on failed tool, Steered, Frustrated, Continued, Censored, Clean accepted, and Accepted.",
  },
  {
    id: "term-structural-clean",
    title: "Structural clean",
    shortSummary: "Outcome-free provenance/timing filter",
    summary:
      "Outcome-free provenance, volume, timing, and input-structure hygiene filter separating genuine interactive work from synthetic or automated noise.",
    detail:
      "Excludes codex_exec runs, test/smoke/watchdog fixtures, clone sessions, and rapid-fire, cron, burst, or zero-output noise; intentionally never checks task outcomes so failure and correction rates remain unbiased.",
  },
  {
    id: "term-friction-target",
    title: "Friction target",
    shortSummary: "Separates assistant vs. tool friction",
    summary:
      "Prompt classification attribution separating assistant mistakes from environment/tooling or external/user friction.",
    detail:
      "Allows Assistant correction rate to exclude environment or external friction that the model did not cause.",
  },
  {
    id: "term-proactive-gap",
    title: "Proactive gap",
    shortSummary: "Flagged omitted obvious next step",
    summary:
      "Prompt judgment marking when the user's next prompt flagged an obvious next step the agent omitted.",
    detail:
      "Evaluated on follow-up prompts for labelled tasks to measure proactive follow-through.",
  },
  {
    id: "term-jev-decisions",
    title: "Jev decisions",
    shortSummary: "Prompt classification judgment runs",
    summary:
      "Prompt classification runs evaluating structured judgments across choice, binary, and score primitives.",
    detail:
      "Tracked on Pipeline with decision volume, attempts and retry rate, latency percentiles, rubric coverage, per-judgment trigger rates, and failure reasons.",
  },
  {
    id: "term-sidecar-judges",
    title: "Sidecar judges",
    shortSummary: "Out-of-band guardrail LLM monitors",
    summary:
      "Out-of-band LLM judges monitoring guardrails and execution quality alongside primary agent sessions.",
    detail:
      "Tracked on Pipeline and Cost by judge kind, call volume, non-noop fire rate, and runtime.",
  },
  {
    id: "term-token-spend",
    title: "Token spend",
    shortSummary: "Input plus output tokens across tasks",
    summary:
      "Model token consumption measured as input tokens plus output tokens across root tasks, subagents, errored tasks, and sessions.",
    detail:
      "Used consistently across Overview, Models, Cost, and Session instead of estimated USD spend because model pricing varies across providers, tiers, and subscriptions.",
  },
];

const alignmentClass = (alignment: string) => alignment.replaceAll(" ", "-");

const summarizeFormula = (formula: string, signal?: string): string => {
  if (signal === "pipeline.freshness") {
    return "Latest fact timestamp vs source";
  }
  const cleaned = plain(formula)
    .replace(/\bmax\(ts\)/gi, "latest timestamp")
    .replace(/\bmin\(ts\)/gi, "earliest timestamp")
    .replace(/\b[a-z_]+\.([a-z0-9_]+)\b/g, "$1")
    .replace(/\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g, (token) =>
      token.replaceAll("_", " "),
    )
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= 44) return cleaned;
  const slice = cleaned.slice(0, 43);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= 16 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:]+$/, "")}…`;
};

const summarizeAlignments = (supportRows: SignalSupport[]): string => {
  if (supportRows.length === 0) return "—";
  const counts = new Map<string, number>();
  for (const entry of supportRows) {
    counts.set(entry.alignment, (counts.get(entry.alignment) ?? 0) + 1);
  }
  const order = ["aligned", "differs", "not applicable", "not emitted"];
  return order
    .filter((key) => (counts.get(key) ?? 0) > 0)
    .map((key) => `${sentenceCase(key)}: ${counts.get(key)}`)
    .join(", ");
};

const viewRank = (view: string): number => {
  if (view === "pipeline") return -1;
  const idx = (VIEW_IDS as readonly string[]).indexOf(view);
  return idx === -1 ? VIEW_IDS.length : idx;
};

type AlignmentSpec = {
  glyph: string;
  swatch: string;
  keyLabel: string;
};

const ALIGNMENT_ORDER = [
  "aligned",
  "differs",
  "not applicable",
  "not emitted",
] as const;

const ALIGNMENT_SPEC: Record<string, AlignmentSpec> = {
  aligned: {
    glyph: "■",
    swatch: "var(--color-status-healthy)",
    keyLabel: "Aligned — matches canonical formula",
  },
  differs: {
    glyph: "▲",
    swatch: "var(--color-status-alignment-differs)",
    keyLabel: "Differs — partial or alternate source",
  },
  "not applicable": {
    glyph: "○",
    swatch: "var(--color-status-not-emitted)",
    keyLabel: "Not applicable — harness omits concept",
  },
  "not emitted": {
    glyph: "◌",
    swatch: "var(--color-muted)",
    keyLabel: "Not emitted — expected but absent",
  },
};

const ALIGNMENT_KEY_ITEMS = ALIGNMENT_ORDER.map((key) => ({
  glyph: ALIGNMENT_SPEC[key]!.glyph,
  swatch: ALIGNMENT_SPEC[key]!.swatch,
  label: ALIGNMENT_SPEC[key]!.keyLabel,
}));

function AlignmentChips({ summary }: { summary: string }) {
  if (summary === "System scope" || summary === "—") {
    return <span>{summary}</span>;
  }
  const parts = summary.split(", ").filter(Boolean);
  return (
    <span className="session-link-wrap" title={summary}>
      {parts.map((part) => {
        const [rawLabel, countStr] = part.split(": ");
        const key = (rawLabel ?? "").toLowerCase();
        const spec = ALIGNMENT_SPEC[key];
        if (!spec || !countStr) return <span key={part}>{part}</span>;
        return (
          <span
            key={key}
            className={`alignment ${alignmentClass(key)}`}
            title={part}
            aria-label={part}
          >
            <b
              className="key-glyph"
              style={{ color: spec.swatch }}
              aria-hidden="true"
            >
              {spec.glyph}
            </b>{" "}
            {countStr}
          </span>
        );
      })}
    </span>
  );
}

function ConceptsTable({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState<Sort | null>(null);
  if (rows.length === 0) {
    return <p className="empty">No core concepts match your search.</p>;
  }
  const toggleSort = (key: string) =>
    setSort((cur) => {
      if (cur?.key !== key) return { key, descending: false };
      return cur.descending ? null : { key, descending: true };
    });
  const ordered = sortRows(rows, sort);
  const sortGlyph = (key: string) =>
    sort?.key === key ? (sort.descending ? "▼" : "▲") : "⇅";
  const ariaSortFor = (key: string): "ascending" | "descending" | "none" =>
    sort?.key === key ? (sort.descending ? "descending" : "ascending") : "none";
  return (
    <div
      className="table-wrap no-scroll-trap"
      tabIndex={0}
      role="region"
      aria-label="Core Facts concepts"
    >
      <table>
        <colgroup>
          <col style={{ width: "22ch" }} />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" aria-sort={ariaSortFor("title")}>
              <button
                type="button"
                className="sort"
                onClick={() => toggleSort("title")}
              >
                Concept
                <span
                  className={
                    sort?.key === "title"
                      ? "sort-mark"
                      : "sort-mark sort-mark-idle"
                  }
                  aria-hidden="true"
                >
                  {sortGlyph("title")}
                </span>
              </button>
            </th>
            <th scope="col" aria-sort={ariaSortFor("shortSummary")}>
              <button
                type="button"
                className="sort"
                onClick={() => toggleSort("shortSummary")}
              >
                Summary
                <span
                  className={
                    sort?.key === "shortSummary"
                      ? "sort-mark"
                      : "sort-mark sort-mark-idle"
                  }
                  aria-hidden="true"
                >
                  {sortGlyph("shortSummary")}
                </span>
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((row) => (
            <tr key={String(row["id"] ?? "")}>
              <td className="matrix-row-label">
                <span id={String(row["id"] ?? "")}>
                  {String(row["title"] ?? "")}
                </span>
              </td>
              <td>
                <details className="cell-detail">
                  <summary>
                    {String(row["shortSummary"] ?? "")}{" "}
                    <span aria-hidden="true">▸</span>
                  </summary>
                  <small>{String(row["summary"] ?? "")}</small>
                  <small>{String(row["detail"] ?? "")}</small>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const EXCLUDED_SIGNAL_COLUMNS: Column[] = [
  { key: "title", label: "Signal" },
  { key: "missing", label: "Missing for" },
  {
    key: "reason",
    label: "Reason",
    render: (row) => plain(String(row["reason"] ?? "")),
  },
];

const LINEAGE_KEY_ITEMS = [
  {
    swatch: "var(--color-status-healthy)",
    label: "Aligned (matches canonical formula)",
  },
  {
    swatch: "var(--color-status-alignment-differs)",
    label: "Differs (partial or alternate source)",
  },
  {
    glyph: "→",
    label: "Telemetry ingestion flow",
  },
];

function buildSupportBySignal(
  support: Registry["support"],
): Map<string, SignalSupport[]> {
  const map = new Map<string, SignalSupport[]>();
  for (const entry of support) {
    const list = map.get(entry.signal) ?? [];
    list.push(entry);
    map.set(entry.signal, list);
  }
  return map;
}

function buildConceptRows(trimmedSearch: string): Row[] {
  return CORE_CONCEPTS.filter((term) => {
    if (!trimmedSearch) return true;
    const haystack =
      `${term.title} ${term.shortSummary} ${term.summary} ${term.detail}`.toLowerCase();
    return haystack.includes(trimmedSearch);
  }).map((term) => ({
    id: term.id,
    title: term.title,
    shortSummary: term.shortSummary,
    summary: term.summary,
    detail: term.detail,
  }));
}

function matchesSignalFilters(
  def: SignalDefinition,
  supportRows: SignalSupport[],
  viewFilter: string,
  alignmentFilter: string,
  trimmedSearch: string,
): boolean {
  if (viewFilter && def.view !== viewFilter) return false;
  if (alignmentFilter) {
    if (def.scope !== "harness") return false;
    if (!supportRows.some((entry) => entry.alignment === alignmentFilter)) {
      return false;
    }
  }
  if (!trimmedSearch) return true;
  const routesText = supportRows
    .map((entry) => `${entry.route} ${entry.harness_label} ${entry.note}`)
    .join(" ");
  const haystack =
    `${def.title} ${def.signal} ${def.question} ${def.formula} ${def.view_title} ${routesText}`.toLowerCase();
  return haystack.includes(trimmedSearch);
}

interface SignalGroup {
  viewId: string;
  viewTitle: string;
  signals: SignalDefinition[];
}

function groupSignalsByView(
  filteredSignals: SignalDefinition[],
): SignalGroup[] {
  const map = new Map<string, SignalGroup>();
  for (const def of filteredSignals) {
    const existing = map.get(def.view);
    if (existing) {
      existing.signals.push(def);
    } else {
      const viewTitle =
        def.view_title ||
        VIEWS.find((v) => v.id === def.view)?.title ||
        sentenceCase(def.view);
      map.set(def.view, { viewId: def.view, viewTitle, signals: [def] });
    }
  }
  return [...map.values()].toSorted(
    (a, b) =>
      viewRank(a.viewId) - viewRank(b.viewId) ||
      a.viewTitle.localeCompare(b.viewTitle),
  );
}

function listAvailableViews(signals: SignalDefinition[]) {
  const ids = [...new Set(signals.map((s) => s.view))].toSorted(
    (a, b) =>
      (VIEW_IDS as readonly string[]).indexOf(a) -
      (VIEW_IDS as readonly string[]).indexOf(b),
  );
  return ids.map((id) => ({
    id,
    title:
      signals.find((s) => s.view === id)?.view_title ??
      VIEWS.find((v) => v.id === id)?.title ??
      sentenceCase(id),
  }));
}

function buildSignalGroupRows(
  signals: SignalDefinition[],
  supportBySignal: Map<string, SignalSupport[]>,
): Row[] {
  return signals.map((def) => {
    const supportRows = supportBySignal.get(def.signal) ?? [];
    const isSystem = def.scope === "system";
    return {
      signal: def.signal,
      title: def.title,
      unit: def.unit,
      scope: def.scope,
      question: def.question,
      formula: def.formula,
      shortFormula: summarizeFormula(def.formula, def.signal),
      harnessCount: isSystem ? null : supportRows.length,
      alignmentSummary: isSystem
        ? "System scope"
        : summarizeAlignments(supportRows),
    };
  });
}

function buildSignalColumns(
  selectedSignal: string | null,
  onSelectLineage: (signalKey: string) => void,
  totalHarnesses: number,
): Column[] {
  return [
    {
      key: "title",
      label: "Signal",
      render: (row) => (
        <span id={String(row["signal"] ?? "")}>
          {String(row["title"] ?? "")}
        </span>
      ),
    },
    {
      key: "unit",
      label: "Unit",
      render: (row) => sentenceCase(String(row["unit"] ?? "")),
    },
    {
      key: "scope",
      label: "Scope",
      render: (row) => (row["scope"] === "harness" ? "Per harness" : "System"),
    },
    {
      key: "shortFormula",
      label: "Formula",
      render: (row) => (
        <details className="cell-detail">
          <summary>
            {String(row["shortFormula"] ?? "")}{" "}
            <span aria-hidden="true">▸</span>
          </summary>
          <small>{String(row["question"] ?? "")}</small>
          <small>{plain(String(row["formula"] ?? ""))}</small>
        </details>
      ),
    },
    {
      key: "harnessCount",
      label:
        totalHarnesses > 0
          ? `Harnesses (of ${fmtCount(totalHarnesses)})`
          : "Harnesses",
      title:
        "All enabled harnesses tracked in signal_support (including Not applicable)",
      numeric: true,
      render: (row) => {
        if (row["scope"] === "system") return "";
        const count = maybe(row["harnessCount"]);
        return count === null ? "" : fmtCount(count);
      },
    },
    {
      key: "alignmentSummary",
      label: "Alignment",
      render: (row) => {
        const signalKey = String(row["signal"] ?? "");
        const isSelected = selectedSignal === signalKey;
        return (
          <span className="session-link-wrap">
            <AlignmentChips summary={String(row["alignmentSummary"] ?? "")} />
            <button
              type="button"
              className="copy-id"
              aria-pressed={isSelected}
              onClick={() => onSelectLineage(signalKey)}
            >
              {isSelected ? "Selected" : "Select lineage"}
            </button>
          </span>
        );
      },
    },
  ];
}

function LineageFlow({
  selectedDef,
  activeSupport,
}: {
  selectedDef: SignalDefinition;
  activeSupport: SignalSupport | null;
}) {
  const viewTitle = selectedDef.view_title || sentenceCase(selectedDef.view);
  return (
    <div className="lineage-flow" role="group" aria-label="Signal capture path">
      {selectedDef.scope === "harness" && activeSupport ? (
        <>
          <span className="lineage-node">
            {activeSupport.harness_label} capture (
            <span
              className={`alignment ${alignmentClass(activeSupport.alignment)}`}
            >
              {sentenceCase(activeSupport.alignment)}
            </span>
            )
          </span>
          <span className="lineage-arrow" aria-hidden="true">
            →
          </span>
          <span className="lineage-node">SigNoz raw telemetry</span>
        </>
      ) : (
        <>
          <span className="lineage-node">
            Pipeline telemetry (System scope)
          </span>
          <span className="lineage-arrow" aria-hidden="true">
            →
          </span>
          <span className="lineage-node">Introspection facts store</span>
        </>
      )}
      <span className="lineage-arrow" aria-hidden="true">
        →
      </span>
      <span className="lineage-node">{selectedDef.title} view</span>
      <span className="lineage-arrow" aria-hidden="true">
        →
      </span>
      <a className="lineage-node" href={`/${selectedDef.view}`}>
        {viewTitle} view
      </a>
    </div>
  );
}

function SignalLineageSection({
  selectedDef,
  selectedSupportRows,
  activeSupport,
  activeRoute,
  onSelectHarness,
  onClose,
}: {
  selectedDef: SignalDefinition;
  selectedSupportRows: SignalSupport[];
  activeSupport: SignalSupport | null;
  activeRoute: Registry["routes"][number] | null;
  onSelectHarness: (harness: string) => void;
  onClose: () => void;
}) {
  return (
    <section
      id="glossary-lineage"
      className="view-section"
      data-zone="lineage"
      data-q="Q30"
    >
      <div className="grid">
        <article
          className="panel"
          data-span={12}
          data-zone="lineage"
          data-q="Q30"
        >
          <header className="panel-head">
            <div>
              <h3>Selected signal provenance</h3>
              <p>{selectedDef.title}</p>
            </div>
            <button type="button" className="refresh" onClick={onClose}>
              Close
            </button>
          </header>
          <div className="panel-body">
            <KeyStrip items={LINEAGE_KEY_ITEMS} />

            {selectedDef.scope === "harness" &&
              selectedSupportRows.length > 0 && (
                <div className="inline-controls">
                  <label htmlFor="glossary-lineage-harness">Harness</label>
                  <select
                    id="glossary-lineage-harness"
                    value={activeSupport?.harness ?? ""}
                    onChange={(event) => onSelectHarness(event.target.value)}
                  >
                    {selectedSupportRows.map((entry) => (
                      <option key={entry.harness} value={entry.harness}>
                        {entry.harness_label} ({sentenceCase(entry.alignment)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

            <LineageFlow
              selectedDef={selectedDef}
              activeSupport={activeSupport}
            />

            <dl className="head-context">
              {activeSupport?.route && (
                <div className="head-context-row">
                  <dt>Route key</dt>
                  <dd>
                    <code>{activeSupport.route}</code>
                  </dd>
                </div>
              )}
              {activeRoute && (
                <div className="head-context-row">
                  <dt>Capture description</dt>
                  <dd>{plain(activeRoute.description)}</dd>
                </div>
              )}
              {activeSupport?.note && (
                <div className="head-context-row">
                  <dt>Alignment note</dt>
                  <dd>{plain(activeSupport.note)}</dd>
                </div>
              )}
              <div className="head-context-row">
                <dt>Formula</dt>
                <dd>{plain(selectedDef.formula)}</dd>
              </div>
            </dl>
          </div>
        </article>
      </div>
    </section>
  );
}

function SignalGroupsList({
  groupedSignals,
  supportBySignal,
  signalColumns,
  expandFiltered,
  hasSignalFilter,
  viewFilter,
  alignmentFilter,
}: {
  groupedSignals: SignalGroup[];
  supportBySignal: Map<string, SignalSupport[]>;
  signalColumns: Column[];
  expandFiltered: boolean;
  hasSignalFilter: boolean;
  viewFilter: string;
  alignmentFilter: string;
}) {
  if (groupedSignals.length === 0) {
    return (
      <p className="empty">
        No signals match the selected view, alignment, or search query.
      </p>
    );
  }
  return (
    <>
      {groupedSignals.map((group) => {
        const isOpen =
          expandFiltered || (!hasSignalFilter && group.viewId === "pipeline");
        const tableRows = buildSignalGroupRows(group.signals, supportBySignal);
        return (
          <details
            key={`${group.viewId}-${hasSignalFilter ? "f" : "d"}-${viewFilter}-${alignmentFilter}`}
            className="l2-fold"
            open={isOpen || undefined}
            data-q="Q30"
          >
            <summary>
              <span>{group.viewTitle}</span>
              <span className="fold-count">
                {plural(group.signals.length, "row")}
              </span>
            </summary>
            <div className="l2-fold-body">
              <div className="coverage-views">
                <DataTable
                  columns={signalColumns}
                  rows={tableRows}
                  label={`${group.viewTitle} signals`}
                />
              </div>
              {group.viewId !== "pipeline" && (
                <a className="view-link" href={`/${group.viewId}`}>
                  Open {group.viewTitle} →
                </a>
              )}
            </div>
          </details>
        );
      })}
    </>
  );
}

export function Glossary({ registry }: { registry: Registry }) {
  const [search, setSearch] = useState<string>("");
  const [viewFilter, setViewFilter] = useState<string>("");
  const [alignmentFilter, setAlignmentFilter] = useState<string>("");
  const [selectedSignal, setSelectedSignal] = useState<string | null>(null);
  const [selectedHarness, setSelectedHarness] = useState<string>("");

  const trimmedSearch = search.trim().toLowerCase();
  const supportBySignal = useMemo(
    () => buildSupportBySignal(registry.support),
    [registry.support],
  );
  const harnessScopedCount = useMemo(
    () => registry.signals.filter((s) => s.scope === "harness").length,
    [registry.signals],
  );
  const systemScopedCount = registry.signals.length - harnessScopedCount;
  const visibleHarnessScopedCount = useMemo(() => {
    const hiddenSet = new Set(registry.hidden.map((h) => h.signal));
    return registry.signals.filter(
      (s) => s.scope === "harness" && !hiddenSet.has(s.signal),
    ).length;
  }, [registry.signals, registry.hidden]);

  const conceptRows = useMemo(
    () => buildConceptRows(trimmedSearch),
    [trimmedSearch],
  );
  const filteredSignals = useMemo(
    () =>
      registry.signals.filter((def) =>
        matchesSignalFilters(
          def,
          supportBySignal.get(def.signal) ?? [],
          viewFilter,
          alignmentFilter,
          trimmedSearch,
        ),
      ),
    [
      registry.signals,
      viewFilter,
      alignmentFilter,
      trimmedSearch,
      supportBySignal,
    ],
  );
  const groupedSignals = useMemo(
    () => groupSignalsByView(filteredSignals),
    [filteredSignals],
  );
  const availableViews = useMemo(
    () => listAvailableViews(registry.signals),
    [registry.signals],
  );

  const handleSelectLineage = (signalKey: string) => {
    setSelectedSignal(signalKey);
    const supportRows = supportBySignal.get(signalKey) ?? [];
    const preferred =
      supportRows.find((entry) => entry.alignment === "aligned") ??
      supportRows[0];
    setSelectedHarness(preferred?.harness ?? "");
    if (typeof document !== "undefined") {
      window.setTimeout(() => {
        document
          .getElementById("glossary-lineage")
          ?.scrollIntoView({ behavior: "smooth" });
      }, 0);
    }
  };

  const signalColumns = useMemo(
    () =>
      buildSignalColumns(
        selectedSignal,
        handleSelectLineage,
        registry.harnesses.length,
      ),
    [selectedSignal, supportBySignal, registry.harnesses.length],
  );
  const selectedDef = useMemo(
    () =>
      selectedSignal
        ? (registry.signals.find((s) => s.signal === selectedSignal) ?? null)
        : null,
    [registry.signals, selectedSignal],
  );
  const selectedSupportRows = useMemo(
    () => (selectedDef ? (supportBySignal.get(selectedDef.signal) ?? []) : []),
    [selectedDef, supportBySignal],
  );
  const activeSupport = useMemo(
    () =>
      selectedSupportRows.find((entry) => entry.harness === selectedHarness) ??
      selectedSupportRows[0] ??
      null,
    [selectedSupportRows, selectedHarness],
  );
  const activeRoute = useMemo(() => {
    if (!activeSupport?.route) return null;
    return (
      registry.routes.find(
        (candidate) =>
          candidate.route === activeSupport.route &&
          candidate.harness === activeSupport.harness,
      ) ?? null
    );
  }, [registry.routes, activeSupport]);

  const hasSignalFilter =
    viewFilter !== "" || alignmentFilter !== "" || trimmedSearch !== "";
  const expandFiltered = hasSignalFilter && filteredSignals.length <= 50;

  const harnessCountLabel = plural(
    registry.harnesses.length,
    "harness",
    "harnesses",
  );

  return (
    <>
      <HeadContext
        dataQ="Q30"
        rows={[
          {
            label: "Core concepts",
            value: plural(CORE_CONCEPTS.length, "definition"),
          },
          {
            label: "Active signals",
            value: plural(registry.signals.length, "signal"),
          },
          {
            label: "Excluded signals",
            value: plural(registry.exclusions.length, "signal"),
          },
          {
            label: "Harness-scoped signals",
            value: plural(harnessScopedCount, "signal"),
          },
          {
            label: "System-scoped signals",
            value: plural(systemScopedCount, "signal"),
          },
          {
            label: "Harness support rows",
            value: (
              <span className="session-link-wrap">
                <span>{plural(registry.support.length, "row")}</span>
                <InfoPopover label="About harness support rows">
                  <p className="scope">
                    {fmtCount(harnessScopedCount)} harness-scoped signals ×{" "}
                    {harnessCountLabel} = {fmtCount(registry.support.length)}{" "}
                    registry support rows; {fmtCount(visibleHarnessScopedCount)}{" "}
                    visible × {fmtCount(registry.harnesses.length)} ={" "}
                    {fmtCount(
                      visibleHarnessScopedCount * registry.harnesses.length,
                    )}{" "}
                    cells on Coverage grid.
                  </p>
                </InfoPopover>
              </span>
            ),
          },
        ]}
      />

      <div
        className="inline-controls"
        data-zone="filters"
        data-q="Q30"
        role="region"
        aria-label="Glossary search"
      >
        <input
          type="search"
          aria-label="Search concepts, signals, or routes"
          placeholder="Search term, signal, route..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button
          type="button"
          className="refresh"
          onClick={() => {
            setSearch("");
            setViewFilter("");
            setAlignmentFilter("");
          }}
        >
          Clear
        </button>
      </div>

      <section className="view-section" data-zone="lookup" data-q="Q30">
        <div className="grid">
          <article
            className="panel"
            data-span={12}
            data-zone="lookup"
            data-q="Q30"
          >
            <header className="panel-head">
              <div>
                <h3>Core Facts concepts</h3>
                <p>
                  Expand any concept row for its complete definition and scope
                </p>
              </div>
            </header>
            <div className="panel-body">
              <ConceptsTable rows={conceptRows} />
            </div>
          </article>

          <article
            className="panel"
            data-span={12}
            data-zone="lookup"
            data-q="Q30"
          >
            <header className="panel-head">
              <div>
                <h3>Signal definitions and capture provenance</h3>
                <p>
                  Grouped by dashboard view across {harnessCountLabel}; expand
                  any formula preview or select lineage for a signal&apos;s
                  capture path
                </p>
              </div>
              <InfoPopover label="About Scope, Harnesses, and Alignment">
                <div className="verdict-gate-note">
                  <p>
                    <strong>Scope</strong>: Per harness signals are evaluated
                    separately for each harness; System signals apply
                    fleet-wide.
                  </p>
                  <p>
                    <strong>Harnesses</strong>: all enabled harnesses tracked in{" "}
                    <code>signal_support</code> ({harnessCountLabel}, including
                    Not applicable) for per-harness signals (blank for
                    system-scoped signals).
                  </p>
                  <p>
                    <strong>Alignment</strong>: compares each harness&apos;s
                    capture route against the canonical signal formula (Aligned,
                    Differs, Not applicable, or Not emitted).
                  </p>
                </div>
              </InfoPopover>
            </header>
            <div className="panel-body">
              <div className="inline-controls">
                <select
                  aria-label="Filter signals by view"
                  value={viewFilter}
                  onChange={(event) => setViewFilter(event.target.value)}
                >
                  <option value="">All views</option>
                  {availableViews.map((view) => (
                    <option key={view.id} value={view.id}>
                      {view.title}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter signals by alignment"
                  value={alignmentFilter}
                  onChange={(event) => setAlignmentFilter(event.target.value)}
                >
                  <option value="">All alignments</option>
                  <option value="aligned">Aligned</option>
                  <option value="differs">Differs</option>
                  <option value="not applicable">Not applicable</option>
                  <option value="not emitted">Not emitted</option>
                </select>
              </div>

              <KeyStrip items={ALIGNMENT_KEY_ITEMS} />

              <SignalGroupsList
                groupedSignals={groupedSignals}
                supportBySignal={supportBySignal}
                signalColumns={signalColumns}
                expandFiltered={expandFiltered}
                hasSignalFilter={hasSignalFilter}
                viewFilter={viewFilter}
                alignmentFilter={alignmentFilter}
              />

              {registry.exclusions.length > 0 && (
                <details className="l2-fold" data-q="Q30">
                  <summary>
                    <span>Excluded signals (outside the active total)</span>
                    <span className="fold-count">
                      {plural(registry.exclusions.length, "signal")}
                    </span>
                  </summary>
                  <div className="l2-fold-body">
                    <p className="scope">
                      Omitted by every enabled harness on this machine; excluded
                      from the {fmtCount(registry.signals.length)} active
                      signals above.
                    </p>
                    <div className="coverage-views">
                      <DataTable
                        columns={EXCLUDED_SIGNAL_COLUMNS}
                        rows={registry.exclusions.map((entry) => ({
                          title: entry.title,
                          missing: entry.missing,
                          reason: entry.reason,
                        }))}
                        label="Excluded signals"
                      />
                    </div>
                  </div>
                </details>
              )}
            </div>
          </article>
        </div>
      </section>

      {selectedDef !== null && (
        <SignalLineageSection
          selectedDef={selectedDef}
          selectedSupportRows={selectedSupportRows}
          activeSupport={activeSupport}
          activeRoute={activeRoute}
          onSelectHarness={setSelectedHarness}
          onClose={() => setSelectedSignal(null)}
        />
      )}
    </>
  );
}

export default Glossary;
