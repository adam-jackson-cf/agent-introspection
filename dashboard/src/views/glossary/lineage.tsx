import type {
  Alignment,
  Registry,
  SignalDefinition,
  SignalSupport,
} from "../../contracts";
import {
  HoverTip,
  InfoPopover,
  KeyStrip,
  ThemeIconBadge,
} from "../../components";
import {
  ALIGNMENT_SPEC,
  displayHarnessName,
  humanizeRegistryText,
  humanizeRouteName,
  humanizeRouteSource,
  viewDisplayName,
} from "./catalog";

const LINEAGE_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>Left-to-right flow:</strong> traces how raw telemetry from the
      selected harness (or system pipeline) lands in the facts store and feeds
      the dashboard view.
    </li>
    <li>
      <strong>Switch harness:</strong> use the harness dropdown in the header to
      compare capture routes and alignment differences across enabled harnesses.
    </li>
    <li>
      <strong>Open view:</strong> click step 4 to jump directly to the dashboard
      page where this signal is plotted.
    </li>
  </ul>
);

const LINEAGE_DATA_INFO = (
  <ul className="popover-bullets">
    <li>
      <strong>Registry source:</strong> derived directly from the active signal
      support registry and route table loaded on this machine.
    </li>
    <li>
      <strong>Sanitized descriptions:</strong> route names and capture notes are
      translated into human-readable labels without exposing raw SQL internals.
    </li>
  </ul>
);

function buildLineageKeyItems(
  selectedDef: SignalDefinition,
  activeSupport: SignalSupport | null,
) {
  const items: { glyph?: string; swatch?: string; label: string }[] = [];
  if (selectedDef.scope === "harness" && activeSupport) {
    const spec = ALIGNMENT_SPEC[activeSupport.alignment as Alignment];
    if (spec) {
      items.push({
        glyph: spec.glyph,
        swatch: spec.swatch,
        label: spec.keyLabel,
      });
    }
  }
  items.push({
    glyph: "→",
    swatch: "var(--color-muted)",
    label: "Telemetry ingestion flow",
  });
  return items;
}

function LineageNodeCard({
  step,
  title,
  meta,
  href,
  glyph,
  accent,
}: {
  step: string;
  title: string;
  meta: string;
  href?: string | undefined;
  glyph?: string | undefined;
  accent?: string | undefined;
}) {
  const inner = (
    <>
      <span className="gl-lineage-step">{step}</span>
      <span className="gl-lineage-title">
        {glyph && (
          <b
            className="gl-align-glyph"
            style={{ color: accent }}
            aria-hidden="true"
          >
            {glyph}
          </b>
        )}
        {title}
      </span>
      <span className="gl-lineage-meta">{meta}</span>
    </>
  );
  if (href) {
    return (
      <a className="gl-lineage-node gl-lineage-node-link" href={href}>
        {inner}
      </a>
    );
  }
  return <div className="gl-lineage-node">{inner}</div>;
}

function LineageArrow() {
  return (
    <span className="gl-lineage-arrow" aria-hidden="true">
      →
    </span>
  );
}

function buildSourceNodeProps(
  selectedDef: SignalDefinition,
  activeSupport: SignalSupport | null,
  activeRoute: Registry["routes"][number] | null,
) {
  if (selectedDef.scope !== "harness" || !activeSupport) {
    return {
      title: "System pipeline",
      meta: "Fleet-wide scope",
      glyph: undefined,
      accent: undefined,
      ingestTitle: "Introspection loaders",
      ingestMeta: "Scheduled refresh",
      storeMeta: "System scope",
    };
  }
  const spec = ALIGNMENT_SPEC[activeSupport.alignment as Alignment];
  const sourceKind = activeRoute
    ? humanizeRouteSource(activeRoute.source)
    : "Telemetry stream";
  return {
    title: displayHarnessName(
      activeSupport.harness,
      activeSupport.harness_label,
    ),
    meta: spec?.shortLabel ?? activeSupport.alignment,
    glyph: spec?.glyph,
    accent: spec?.swatch,
    ingestTitle: activeSupport.route
      ? humanizeRouteName(activeSupport.route)
      : "SigNoz raw telemetry",
    ingestMeta: sourceKind,
    storeMeta: "Per-harness rollup",
  };
}

function LineageFlow({
  selectedDef,
  activeSupport,
  activeRoute,
}: {
  selectedDef: SignalDefinition;
  activeSupport: SignalSupport | null;
  activeRoute: Registry["routes"][number] | null;
}) {
  const viewTitle = viewDisplayName(selectedDef.view);
  const src = buildSourceNodeProps(selectedDef, activeSupport, activeRoute);

  return (
    <div
      className="gl-lineage-flow"
      role="group"
      aria-label={`Capture lineage for ${selectedDef.title}`}
    >
      <LineageNodeCard
        step="1 · Source"
        title={src.title}
        meta={src.meta}
        glyph={src.glyph}
        accent={src.accent}
      />
      <LineageArrow />
      <LineageNodeCard
        step="2 · Ingest"
        title={src.ingestTitle}
        meta={src.ingestMeta}
      />
      <LineageArrow />
      <LineageNodeCard
        step="3 · Facts store"
        title={selectedDef.title}
        meta={src.storeMeta}
      />
      <LineageArrow />
      <LineageNodeCard
        step="4 · Dashboard"
        title={`${viewTitle} view`}
        meta={`Open ${viewTitle} →`}
        href={`/${selectedDef.view}`}
      />
    </div>
  );
}

function LineageHarnessSelect({
  selectedSupportRows,
  activeSupport,
  onSelectHarness,
}: {
  selectedSupportRows: SignalSupport[];
  activeSupport: SignalSupport | null;
  onSelectHarness: (harness: string) => void;
}) {
  return (
    <select
      id="glossary-lineage-harness"
      className="gl-panel-select"
      aria-label="Inspect harness capture lineage"
      value={activeSupport?.harness ?? ""}
      onChange={(event) => onSelectHarness(event.target.value)}
    >
      {selectedSupportRows.map((entry) => {
        const spec = ALIGNMENT_SPEC[entry.alignment as Alignment];
        return (
          <option key={entry.harness} value={entry.harness}>
            {displayHarnessName(entry.harness, entry.harness_label)} (
            {spec?.shortLabel ?? entry.alignment})
          </option>
        );
      })}
    </select>
  );
}

function LineageDetailsList({
  activeSupport,
  activeRoute,
}: {
  activeSupport: SignalSupport | null;
  activeRoute: Registry["routes"][number] | null;
}) {
  const methodText = activeRoute
    ? humanizeRegistryText(activeRoute.description)
    : null;
  const noteText = activeSupport?.note
    ? humanizeRegistryText(activeSupport.note)
    : null;
  if (!methodText && !noteText) return null;
  return (
    <dl className="gl-lineage-dl">
      {methodText && (
        <div className="gl-lineage-dl-row">
          <dt>Capture method</dt>
          <dd>{methodText}</dd>
        </div>
      )}
      {noteText && (
        <div className="gl-lineage-dl-row">
          <dt>Alignment note</dt>
          <dd>{noteText}</dd>
        </div>
      )}
    </dl>
  );
}

export function SignalLineageSection({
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
  const viewTitle = viewDisplayName(selectedDef.view);
  const keyItems = buildLineageKeyItems(selectedDef, activeSupport);
  const showHarnessPicker =
    selectedDef.scope === "harness" && selectedSupportRows.length > 0;

  return (
    <section
      id="glossary-lineage"
      className="view-section gl-lineage-section"
      data-zone="lineage"
      data-q="Q30"
    >
      <article
        className="panel"
        data-span={12}
        data-zone="lineage"
        data-q="Q30"
      >
        <header className="panel-head">
          <div className="gl-panel-head-title">
            <HoverTip
              align="left"
              underline
              tip="End-to-end capture lineage from source telemetry through the facts store to the owning dashboard view."
            >
              <h3 tabIndex={0}>Signal provenance</h3>
            </HoverTip>
          </div>
          <div className="panel-head-actions">
            {showHarnessPicker && (
              <LineageHarnessSelect
                selectedSupportRows={selectedSupportRows}
                activeSupport={activeSupport}
                onSelectHarness={onSelectHarness}
              />
            )}
            <button type="button" className="gl-close-btn" onClick={onClose}>
              Close
            </button>
            <InfoPopover
              icon="chart"
              heading="How to read signal provenance"
              label="How to read signal provenance"
            >
              <div className="info-extra">{LINEAGE_GUIDE}</div>
            </InfoPopover>
            <InfoPopover
              icon="data"
              heading="About provenance metadata"
              label="About provenance metadata"
            >
              <div className="info-extra">{LINEAGE_DATA_INFO}</div>
            </InfoPopover>
          </div>
        </header>

        <div className="panel-body">
          <div className="gl-lineage-context">
            <span className="gl-lineage-subject">
              <strong>{selectedDef.title}</strong>
              <span className="gl-lineage-subject-theme">
                <ThemeIconBadge theme={selectedDef.view} label={viewTitle} />
                {viewTitle}
              </span>
            </span>
            <KeyStrip items={keyItems} />
          </div>

          <LineageFlow
            selectedDef={selectedDef}
            activeSupport={activeSupport}
            activeRoute={activeRoute}
          />

          <LineageDetailsList
            activeSupport={activeSupport}
            activeRoute={activeRoute}
          />
        </div>
      </article>
    </section>
  );
}
