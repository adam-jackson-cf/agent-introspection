import {
  Children,
  Component,
  createContext,
  Fragment,
  isValidElement,
  useCallback,
  useContext,
  useId,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  toTrendState,
  TREND_STATE_LABELS,
  type Contribution,
  type Contributions,
  type DatasetStatus,
  type Filters,
  type Harness,
  type OverviewVerdict,
  type Registry,
  type Row,
  type SignalSupport,
  type SnapshotCoverage,
  type VerdictTone,
  type ViewPath,
  type ViewVerdict,
  type WindowMode,
} from "./contracts";
import {
  fmtCount,
  fmtPct,
  fmtRatio,
  HARNESS_COLOR,
  HARNESS_LABEL,
  maybe,
  num,
  plain,
  shortUuid7,
  TREND_STATE_MARKS,
} from "./format";
import { PanelContext, type Column, type Series } from "./charts";
import { clampFiltersForView } from "./app-state";
import { enabledHarnesses, isHidden } from "./harness-scope";

export type { DatasetStatus };

export type ViewContextValue = {
  registry: Registry;
  minRateN: number;
  contributions: Contributions;
  filters: Filters;
  sessionHref: (harness: string, session: string) => string;
  viewHref: (id: ViewPath, next?: Filters) => string;
  navigate: (path: string, next: Filters) => void;
  errors: Record<string, string>;
  coverage?: SnapshotCoverage | undefined;
  datasetStatus?: Record<string, DatasetStatus> | undefined;
};
export const ViewContext = createContext<ViewContextValue | null>(null);
export const useView = (): ViewContextValue => {
  const value = useContext(ViewContext);
  if (!value) throw new Error("view context is missing");
  return value;
};

const selectedHarnesses = (
  context: Pick<ViewContextValue, "registry" | "filters">,
): readonly Harness[] =>
  context.filters.harness === ""
    ? enabledHarnesses(context.registry)
    : [context.filters.harness];

export const useSelectedHarnesses = (): readonly Harness[] =>
  selectedHarnesses(useView());

const supportFor = (registry: Registry, signal: string, harness: Harness) =>
  registry.support.find(
    (entry) => entry.signal === signal && entry.harness === harness,
  );

const SUPPORTED_ALIGNMENTS = new Set(["aligned", "differs", "not applicable"]);

export function isPanelSignalSupported(
  context: Pick<ViewContextValue, "registry" | "filters">,
  signal: string,
): boolean {
  if (!isHidden(context.registry, signal)) return true;
  return selectedHarnesses(context).some((harness) => {
    const alignment = supportFor(context.registry, signal, harness)?.alignment;
    return alignment !== undefined && SUPPORTED_ALIGNMENTS.has(alignment);
  });
}

export function notApplicable(
  context: ViewContextValue,
  signals: string[],
): SignalSupport[] | null {
  const measured = signals[0];
  if (!measured) return null;
  const entries = selectedHarnesses(context).map((harness) =>
    supportFor(context.registry, measured, harness),
  );
  return entries.length > 0 &&
    entries.every((entry) => entry?.alignment === "not applicable")
    ? (entries as SignalSupport[])
    : null;
}

const SILENT_ORDER: Contribution["state"][] = [
  "route missing",
  "no events",
  "no activity",
  "not applicable",
];

export function panelContribution(
  contributions: Contributions,
  signals: string[],
  harness: Harness,
): Contribution {
  const entries = signals
    .map((signal) => contributions[signal]?.[harness])
    .filter((entry): entry is Contribution => entry !== undefined);
  const withRows = entries.filter((entry) => entry.state === "rows");
  if (withRows.length > 0)
    return {
      state: "rows",
      rows: Math.max(...withRows.map((entry) => entry.rows)),
      from: withRows[0]!.from,
    };
  const state =
    SILENT_ORDER.find((candidate) =>
      entries.some((entry) => entry.state === candidate),
    ) ?? "not applicable";
  return { state, rows: 0, from: null };
}

const chipTitle = (harness: Harness, chip: Contribution) => {
  const label = HARNESS_LABEL[harness];
  if (chip.state !== "rows") return `${label}: ${chip.state}`;
  const since = chip.from ? `; its route starts on ${chip.from}` : "";
  return `${label}: ${fmtCount(chip.rows)} rows on its route${since}`;
};

type Chips = (readonly [Harness, Contribution])[];

const panelChips = (context: ViewContextValue, signals: string[]): Chips => {
  const scoped = signals.filter((signal) =>
    context.registry.signals.some(
      (entry) => entry.signal === signal && entry.scope === "harness",
    ),
  );
  return scoped.length === 0
    ? []
    : selectedHarnesses(context).map(
        (harness) =>
          [
            harness,
            panelContribution(context.contributions, scoped, harness),
          ] as const,
      );
};

const sameChips = (a: Chips, b: Chips) =>
  a.length === b.length &&
  a.every(
    ([harness, chip], index) =>
      b[index]![0] === harness &&
      b[index]![1].state === chip.state &&
      b[index]![1].from === chip.from,
  );

type Band = {
  chips: Chips;
  neutral: boolean;
  reportParts: (panel: string, parts: boolean) => void;
};
const BandContext = createContext<Band | null>(null);

export function Contributors({
  signals,
  neutral = false,
}: {
  signals: string[];
  neutral?: boolean;
}) {
  const context = useView();
  const chips = panelChips(context, signals);
  if (chips.length === 0) return null;
  return (
    <ul
      className={`contributors${neutral ? " contributors-neutral" : ""}`}
      aria-label="Harnesses contributing data"
    >
      {neutral && <li className="contributors-lead">Data from</li>}
      {chips.map(([harness, chip]) => (
        <li
          key={harness}
          className={`contributor contributor-${chip.state.replaceAll(" ", "-")}`}
        >
          {!neutral && (
            <i
              style={{
                background:
                  chip.state === "rows" ? HARNESS_COLOR[harness] : undefined,
              }}
              aria-hidden="true"
            />
          )}
          {HARNESS_LABEL[harness]}
          {chip.state !== "rows" && <small>{chip.state}</small>}
          {chip.state === "rows" && chip.from && (
            <small>from {chip.from}</small>
          )}
        </li>
      ))}
    </ul>
  );
}

function SupportRow(props: {
  context: ViewContextValue;
  signal: string;
  harness: Harness;
}) {
  const { context, signal, harness } = props;
  const support = supportFor(context.registry, signal, harness);
  if (!support) return null;
  const route = context.registry.routes.find(
    (entry) => entry.route === support.route && entry.harness === harness,
  );
  const rows = context.contributions[signal]?.[harness]?.rows;
  return (
    <tr>
      <th scope="row">{HARNESS_LABEL[harness]}</th>
      <td>
        <span className={`alignment ${support.alignment.replaceAll(" ", "-")}`}>
          {support.alignment}
        </span>
      </td>
      <td>
        {support.note && <p>{plain(support.note)}</p>}
        {support.alignment !== "not applicable" && (
          <details className="route-detail">
            <summary>How it&apos;s captured</summary>
            {route && <span>{plain(route.description)}</span>}
            <small>
              {rows === undefined
                ? "Row count unavailable"
                : `${fmtCount(rows)} rows on this route in the window`}
            </small>
          </details>
        )}
      </td>
    </tr>
  );
}

const glossaryLabel = (registry: Registry, signals: string[]): string =>
  registry.signals.find((entry) => entry.signal === signals[0])?.title ??
  "all signals";

export function InfoNote({ signals }: { signals: string[] }) {
  const context = useView();
  return (
    <div className="info-note">
      {panelChips(context, signals).length > 0 && (
        <ul className="chip-details" aria-label="Harnesses contributing data">
          {panelChips(context, signals).map(([harness, chip]) => (
            <li key={harness}>{chipTitle(harness, chip)}</li>
          ))}
        </ul>
      )}
      {signals.map((signal) => {
        const definition = context.registry.signals.find(
          (entry) => entry.signal === signal,
        );
        if (!definition) return null;
        return (
          <section key={signal}>
            <b>{definition.title}</b>
            <p>{definition.question}</p>
            <p className="formula">{plain(definition.formula)}</p>
            {definition.scope === "harness" && (
              <table>
                <tbody>
                  {selectedHarnesses(context).map((harness) => (
                    <SupportRow
                      key={harness}
                      context={context}
                      signal={signal}
                      harness={harness}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </section>
        );
      })}
      <ViewLink view="glossary">
        Glossary: {glossaryLabel(context.registry, signals)}
      </ViewLink>
    </div>
  );
}

class Boundary extends Component<
  { children: ReactNode; label: string },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <div className="state-notice" role="alert">
        <b>{this.props.label} could not be displayed.</b>
      </div>
    ) : (
      this.props.children
    );
  }
}

export const failedSources = (
  errors: Record<string, string>,
  source: string | string[] = [],
): string[] => [
  ...new Set(
    [source].flat().flatMap((key) => (key in errors ? [errors[key]!] : [])),
  ),
];

export function PanelError({ messages }: { messages: string[] }) {
  return (
    <div className="state-notice" role="alert">
      <b>Query failed. Try a shorter range or retry.</b>
      <span>{[...new Set(messages)].join(" · ")}</span>
    </div>
  );
}

export function NotApplicableNotice({ entries }: { entries: SignalSupport[] }) {
  const notes = [...new Set(entries.map((entry) => entry.note))];
  return (
    <div className="not-applicable" role="status">
      <b>Not applicable</b>
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}

export function InfoPopover({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const noteId = useId();
  return (
    <span
      className="panel-info"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setOpen(false);
      }}
    >
      <button
        className="details"
        aria-describedby={noteId}
        aria-label={label}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">i</span>
      </button>
      <div id={noteId} role="tooltip" className="panel-popover" hidden={!open}>
        {children}
      </div>
    </span>
  );
}

function usePartSeries(band: Band | null): [boolean, (parts: boolean) => void] {
  const panelId = useId();
  const [parts, setParts] = useState(false);
  const reportBand = band?.reportParts;
  const report = useCallback(
    (hasParts: boolean) => {
      setParts(hasParts);
      reportBand?.(panelId, hasParts);
    },
    [reportBand, panelId],
  );
  return [parts, report];
}

type HistoricalUnavailable = {
  horizonDays: number;
  horizonStart?: string | null | undefined;
};

const isKeySkippedHistorical = (
  status: Record<string, DatasetStatus> | undefined,
  keys: string[],
): boolean => keys.some((key) => status?.[key] === "skipped_historical");

const isKeyCoveredUnavailable = (
  coverage: SnapshotCoverage | undefined,
  keys: string[],
): boolean =>
  coverage?.state === "unavailable" &&
  keys.some((key) => coverage.datasets.includes(key));

export function unavailableDataset(
  context: Pick<ViewContextValue, "coverage" | "datasetStatus">,
  source: string | string[] = [],
): HistoricalUnavailable | null {
  const keys = [source].flat();
  if (keys.length === 0) return null;
  if (
    !isKeySkippedHistorical(context.datasetStatus, keys) &&
    !isKeyCoveredUnavailable(context.coverage, keys)
  ) {
    return null;
  }
  return {
    horizonDays: context.coverage?.horizonDays ?? 90,
    horizonStart: context.coverage?.horizonStart ?? null,
  };
}

export function UnavailableCoverageNotice({
  unavailable,
}: {
  unavailable: HistoricalUnavailable;
}) {
  const since = unavailable.horizonStart
    ? ` (from ${unavailable.horizonStart.slice(0, 10)})`
    : "";
  return (
    <div className="not-applicable" role="status">
      <b>Unavailable beyond {unavailable.horizonDays} days</b>
      <p>
        Detail unavailable beyond the {unavailable.horizonDays}-day snapshot
        horizon{since}.
      </p>
    </div>
  );
}

function PanelBody(props: {
  missing: SignalSupport[] | null;
  failed: string[];
  unavailable: HistoricalUnavailable | null;
  children: ReactNode;
}) {
  if (props.missing) return <NotApplicableNotice entries={props.missing} />;
  if (props.failed.length > 0) return <PanelError messages={props.failed} />;
  if (props.unavailable)
    return <UnavailableCoverageNotice unavailable={props.unavailable} />;
  return props.children;
}

function showOwnContributorRow(
  band: Band | null,
  chips: ReturnType<typeof panelChips>,
  parts: boolean,
  hideContributors: boolean,
): boolean {
  const sharedRow =
    band !== null && sameChips(chips, band.chips) && parts === band.neutral;
  return !hideContributors && chips.length > 0 && !sharedRow;
}

function PanelHead({
  title,
  subtitle,
  infoExtra,
  shown,
}: {
  title: string;
  subtitle?: string | undefined;
  infoExtra?: ReactNode;
  shown: string[];
}) {
  return (
    <header className="panel-head">
      <div>
        <h3>{title}</h3>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <InfoPopover label={`Definition of ${title}`}>
        {infoExtra && <div className="info-extra">{infoExtra}</div>}
        <InfoNote signals={shown} />
      </InfoPopover>
    </header>
  );
}

const hasKeyStripChild = (children: ReactNode): boolean =>
  Children.toArray(children).some((child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return false;
    if (child.type === KeyStrip) return true;
    if (child.type === Fragment) return hasKeyStripChild(child.props.children);
    return false;
  });

export function Panel({
  title,
  subtitle,
  signals,
  source,
  span = 6,
  id,
  zone,
  dataQ,
  hideContributors = false,
  infoExtra,
  children,
}: {
  title: string;
  subtitle?: string | undefined;
  signals: string[];
  source?: string | string[] | undefined;
  span?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 12;
  id?: string | undefined;
  zone?: string | undefined;
  dataQ?: string | undefined;
  hideContributors?: boolean;
  infoExtra?: ReactNode;
  children: ReactNode;
}) {
  const context = useView();
  const band = useContext(BandContext);
  const [parts, reportSeries] = usePartSeries(band);
  const supported = signals.filter((signal) =>
    isPanelSignalSupported(context, signal),
  );
  if (signals.length > 0 && supported.length === 0) return null;
  const missing = notApplicable(context, supported);
  const shown = signals.filter((signal) => !isHidden(context.registry, signal));
  const chipSignals = shown.length > 0 ? shown : supported;
  const chips = panelChips(context, chipSignals);
  const failed = failedSources(context.errors, source);
  const unavailable = unavailableDataset(context, source);
  const ownRow = showOwnContributorRow(band, chips, parts, hideContributors);
  const hasKeyStrip = hasKeyStripChild(children);
  return (
    <article
      className="panel"
      data-span={span}
      data-zone={zone}
      data-q={dataQ}
      id={id}
    >
      <PanelHead
        title={title}
        subtitle={subtitle}
        infoExtra={infoExtra}
        shown={supported}
      />
      {ownRow && <Contributors signals={chipSignals} neutral={parts} />}
      <div className="panel-body">
        <PanelContext.Provider
          value={{
            label: title,
            harnessChips: chips.length > 0 && !parts,
            hasKeyStrip,
            reportSeries,
          }}
        >
          <Boundary label={title}>
            <PanelBody
              missing={missing}
              failed={failed}
              unavailable={unavailable}
            >
              {children}
            </PanelBody>
          </Boundary>
        </PanelContext.Provider>
      </div>
    </article>
  );
}

function KpiBody({
  value,
  detail,
  muted,
  resolvedTrend,
  children,
}: {
  value: string;
  detail?: string | undefined;
  muted: boolean;
  resolvedTrend: ReturnType<typeof toTrendState> | null;
  children?: ReactNode;
}) {
  const hasValue = value !== "" || resolvedTrend !== null;
  if (!hasValue && !detail && !children) return null;
  return (
    <div className="kpi">
      {hasValue && (
        <strong className={muted ? "muted-rate" : undefined}>
          {resolvedTrend && (
            <span
              className={`kpi-trend-dot trend-${resolvedTrend}`}
              data-state={resolvedTrend}
              aria-hidden="true"
            >
              {TREND_STATE_MARKS[resolvedTrend]}
            </span>
          )}
          {value}
        </strong>
      )}
      {detail && <span className="kpi-detail">{detail}</span>}
      {children}
    </div>
  );
}

export function Kpi({
  title,
  value,
  detail,
  signals,
  source,
  n,
  span = 3,
  dataQ,
  infoExtra,
  trendState,
  children,
}: {
  title: string;
  value: string;
  detail?: string;
  signals: string[];
  source?: string | string[];
  n?: number;
  span?: 1 | 2 | 3 | 4;
  dataQ?: string;
  infoExtra?: ReactNode;
  trendState?: string;
  children?: ReactNode;
}) {
  const { minRateN } = useView();
  const muted = n !== undefined && isMutedRate(n, minRateN);
  const resolvedTrend = trendState ? toTrendState(trendState) : null;
  return (
    <Panel
      title={title}
      signals={signals}
      source={source}
      span={span}
      dataQ={dataQ}
      hideContributors
      infoExtra={infoExtra}
    >
      <KpiBody
        value={value}
        detail={detail}
        muted={muted}
        resolvedTrend={resolvedTrend}
      >
        {children}
      </KpiBody>
    </Panel>
  );
}

const bandSignals = (
  children: ReactNode,
  supported: (s: string) => boolean,
): string[][] =>
  Children.toArray(children).flatMap((child): string[][] => {
    if (!isValidElement<{ signals?: string[]; children?: ReactNode }>(child))
      return [];
    if (child.type === Fragment)
      return bandSignals(child.props.children, supported);
    const signals = child.props.signals;
    if (!Array.isArray(signals)) return [];
    const active = signals.filter((signal) => supported(signal));
    return active.length > 0 ? [active] : [];
  });

function SectionHead({
  title,
  keySlot,
}: {
  title?: string | undefined;
  keySlot?: ReactNode;
}) {
  if (!title && !keySlot) return null;
  return (
    <div className="section-head">
      {title && <h2>{title}</h2>}
      {keySlot}
    </div>
  );
}

export function Section({
  title,
  columns,
  zone,
  dataQ,
  strip = false,
  hideContributors = false,
  keySlot,
  children,
}: {
  title?: string;
  columns?: 3 | 4 | 5 | 6;
  zone?: string;
  dataQ?: string;
  strip?: boolean;
  hideContributors?: boolean;
  keySlot?: ReactNode;
  children: ReactNode;
}) {
  const context = useView();
  const panels = bandSignals(children, (signal) =>
    isPanelSignalSupported(context, signal),
  );
  const union = [...new Set(panels.flat())];
  const chips = panelChips(context, union);
  const shared =
    !strip &&
    !hideContributors &&
    chips.length > 0 &&
    panels.some((signals) => sameChips(panelChips(context, signals), chips));
  const [partPanels, setPartPanels] = useState<ReadonlySet<string>>(new Set());
  const reportParts = useCallback((panel: string, hasParts: boolean) => {
    setPartPanels((current) => {
      if (current.has(panel) === hasParts) return current;
      const next = new Set(current);
      if (hasParts) next.add(panel);
      else next.delete(panel);
      return next;
    });
  }, []);
  const neutral = partPanels.size > 0;
  return (
    <section className="view-section" data-zone={zone} data-q={dataQ ?? title}>
      <SectionHead title={title} keySlot={keySlot} />
      {shared && <Contributors signals={union} neutral={neutral} />}
      <BandContext.Provider
        value={shared ? { chips, neutral, reportParts } : null}
      >
        <div
          className={strip ? "grid grid-strip strip-grid" : "grid"}
          data-columns={columns}
        >
          {children}
        </div>
      </BandContext.Provider>
    </section>
  );
}

export function CopyIdButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="copy-id"
      aria-label={`Copy full identifier ${value}`}
      onClick={(event) => {
        event.stopPropagation();
        navigator.clipboard?.writeText(value).catch(() => undefined);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export function HeadContext({
  rows,
  dataQ,
}: {
  rows: readonly { label: string; value: ReactNode }[];
  dataQ?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <dl className="head-context" data-zone="head" data-q={dataQ}>
      {rows.map((row) => (
        <div key={row.label} className="head-context-row">
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

type KeyStripItem = {
  glyph?: string;
  swatch?: string;
  dashed?: boolean;
  hollow?: boolean;
  label: string;
  state?: string;
};

function KeyStripSymbol({ item }: { item: KeyStripItem }) {
  if (item.glyph) {
    return (
      <b
        className="key-glyph"
        style={item.swatch ? { color: item.swatch } : undefined}
        aria-hidden="true"
      >
        {item.glyph}
      </b>
    );
  }
  if (item.hollow) {
    return (
      <i
        className="key-hollow-dot"
        style={item.swatch ? { borderColor: item.swatch } : undefined}
        aria-hidden="true"
      />
    );
  }
  if (!item.swatch) return null;
  return (
    <i
      className={item.dashed ? "key-swatch dashed" : "key-swatch"}
      style={
        item.dashed ? { borderColor: item.swatch } : { background: item.swatch }
      }
      aria-hidden="true"
    />
  );
}

export function KeyStrip({ items }: { items: readonly KeyStripItem[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="panel-key" aria-label="Visual key">
      {items.map((item) => (
        <li key={item.label} data-state={item.state}>
          <KeyStripSymbol item={item} />
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

function foldBadgeText(
  count: number | undefined,
  failed: string[],
  unavailable: HistoricalUnavailable | null,
): string | null {
  if (failed.length > 0) return "Error";
  if (unavailable) return `Unavailable (>${unavailable.horizonDays}d)`;
  return count !== undefined ? `${fmtCount(count)} rows` : null;
}

export function FoldSection({
  summary,
  count,
  source,
  defaultOpen = false,
  dataQ,
  children,
}: {
  summary: string;
  count?: number;
  source?: string | string[] | undefined;
  defaultOpen?: boolean;
  dataQ?: string;
  children: ReactNode;
}) {
  const context = useContext(ViewContext);
  const failed = context && source ? failedSources(context.errors, source) : [];
  const unavailable =
    context && source ? unavailableDataset(context, source) : null;
  const badge = foldBadgeText(count, failed, unavailable);
  const body =
    failed.length > 0 ? (
      <PanelError messages={failed} />
    ) : unavailable ? (
      <UnavailableCoverageNotice unavailable={unavailable} />
    ) : (
      children
    );
  return (
    <details className="l2-fold" open={defaultOpen || undefined} data-q={dataQ}>
      <summary>
        <span>{summary}</span>
        {badge !== null && <span className="fold-count">{badge}</span>}
      </summary>
      <div className="l2-fold-body">{body}</div>
    </details>
  );
}

export function HarnessSelector({
  value,
  harnesses,
  onChange,
}: {
  value: Filters["harness"];
  harnesses: readonly Harness[];
  onChange: (value: Filters["harness"]) => void;
}) {
  return (
    <div className="filter">
      <label htmlFor="harness">Harness</label>
      <select
        id="harness"
        value={value}
        onChange={(event) => onChange(event.target.value as Filters["harness"])}
      >
        <option value="">All harnesses</option>
        {harnesses.map((harness) => (
          <option key={harness} value={harness}>
            {HARNESS_LABEL[harness]}
          </option>
        ))}
      </select>
    </div>
  );
}

export function HarnessName({ value }: { value: unknown }) {
  const harness = String(value) as Harness;
  return (
    <span className="harness-name">
      <i style={{ background: HARNESS_COLOR[harness] }} aria-hidden="true" />
      {HARNESS_LABEL[harness] ?? String(value)}
    </span>
  );
}

export function SessionLink({
  harness,
  session,
  showCopy = false,
  children,
}: {
  harness: unknown;
  session: unknown;
  showCopy?: boolean;
  children?: ReactNode;
}) {
  const { sessionHref, navigate, filters } = useView();
  const id = String(session ?? "");
  if (id === "") return <span>—</span>;
  const href = sessionHref(String(harness), id);
  return (
    <span className="session-link-wrap" data-kind="id">
      <a
        className="session-link"
        href={href}
        title={`Inspect session ${id}`}
        onClick={(event) => {
          if (!isPlainClick(event)) return;
          event.preventDefault();
          navigate(href, filters);
        }}
      >
        {children ?? `Inspect ${shortUuid7(id)}`}
      </a>
      {showCopy && <CopyIdButton value={id} />}
    </span>
  );
}

export const isPlainClick = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

export function ViewLink({
  view,
  filterPatch,
  children,
}: {
  view: ViewPath;
  filterPatch?: Partial<Filters>;
  children: ReactNode;
}) {
  const { viewHref, navigate, filters } = useView();
  const merged = filterPatch ? { ...filters, ...filterPatch } : filters;
  const next = clampFiltersForView(merged, view);
  const href = viewHref(view, next);
  return (
    <a
      className="view-link"
      href={href}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        navigate(href, next);
      }}
    >
      {children}
    </a>
  );
}

const VERDICT_TONE_BADGE: Record<VerdictTone, { mark: string; label: string }> =
  {
    worsening: { mark: "▼", label: "Worsening" },
    episodic: { mark: "▲", label: "Episodic spike" },
    improving: { mark: "↑", label: "Improving" },
    flat: { mark: "=", label: "Persistent (flat)" },
    insufficient: { mark: "○", label: "Insufficient history" },
  };

export function TrendBadge({ state }: { state: unknown }) {
  const resolved = toTrendState(state);
  return (
    <span className={`trend-chip trend-${resolved}`} data-state={resolved}>
      <b aria-hidden="true">{TREND_STATE_MARKS[resolved]}</b>
      {TREND_STATE_LABELS[resolved]}
    </span>
  );
}

const toVerdictTone = (value: unknown): VerdictTone => {
  const raw = String(value ?? "");
  return raw in VERDICT_TONE_BADGE ? (raw as VerdictTone) : "insufficient";
};

export const verdictFromData = (data: Record<string, Row[]>): Row | undefined =>
  data["verdict"]?.[0];

export type ComparatorLabels = {
  mode: WindowMode;
  recentDays: number;
  priorDays: number;
  pairCompact: string;
  comparison: string;
  recentLabel: string;
  priorLabel: string;
  barFillLegend: string;
  tickLegend: string;
};

type ComparatorSource =
  | ViewVerdict
  | OverviewVerdict
  | Row
  | Record<string, unknown>
  | null
  | undefined;

const fieldOf = (source: ComparatorSource, key: string): unknown =>
  source ? (source as Record<string, unknown>)[key] : undefined;

const resolveComparatorMode = (
  source: ComparatorSource,
  fallbackMode?: WindowMode,
): WindowMode => {
  const unit = fieldOf(source, "comparator_unit");
  if (unit === "active_days") return "active";
  if (unit === "calendar_days") return "calendar";
  const rawMode = fieldOf(source, "window_mode");
  if (rawMode === "active" || rawMode === "calendar") return rawMode;
  return fallbackMode ?? "calendar";
};

export function comparatorWindowLabels(
  source: ComparatorSource,
  fallbackMode?: WindowMode,
): ComparatorLabels {
  const mode = resolveComparatorMode(source, fallbackMode);
  const recentDays = maybe(fieldOf(source, "comparator_recent_days")) ?? 14;
  const priorDays = maybe(fieldOf(source, "comparator_prior_days")) ?? 42;
  if (mode === "active") {
    return {
      mode,
      recentDays,
      priorDays,
      pairCompact: `${recentDays}+${priorDays} active days`,
      comparison: `${recentDays} active days vs. prior ${priorDays} active days`,
      recentLabel: `Recent ${recentDays} active days`,
      priorLabel: `Prior ${priorDays} active days`,
      barFillLegend: `Bar fill: recent ${recentDays} active-day rate`,
      tickLegend: `Tick: prior ${priorDays} active-day rate`,
    };
  }
  return {
    mode,
    recentDays,
    priorDays,
    pairCompact: `${recentDays}d+${priorDays}d`,
    comparison: `Trailing ${recentDays}d vs. prior ${priorDays}d`,
    recentLabel: `Recent ${recentDays}d`,
    priorLabel: `Prior ${priorDays}d`,
    barFillLegend: `Bar fill: recent ${recentDays}d rate`,
    tickLegend: `Tick: prior ${priorDays}d rate`,
  };
}

function verdictFacts(
  verdict: ViewVerdict | OverviewVerdict | Row,
  tone: VerdictTone,
  fallbackMode?: WindowMode,
): { label: string; value: string }[] {
  const facts: { label: string; value: string }[] = [];
  const record = verdict as Record<string, unknown>;
  const buckets = maybe(record["buckets_total"]);
  const ratio = maybe(record["rate_ratio"]);
  const isSteady =
    record["trend_state"] === "persistent_flat" || tone === "flat";
  if (buckets !== null) {
    facts.push({ label: "Buckets", value: fmtCount(buckets) });
  } else if (ratio !== null) {
    const belowGate = isSteady && (ratio >= 1.25 || ratio <= 0.8);
    facts.push({
      label: "Ratio",
      value: belowGate
        ? `${fmtRatio(ratio)} (below gate threshold)`
        : fmtRatio(ratio),
    });
  }
  const labels = comparatorWindowLabels(record, fallbackMode);
  const activeDays =
    maybe(record["comparator_active_days"]) ?? num(record["active_days"]);
  facts.push(
    {
      label: `Comparator tasks (${labels.pairCompact})`,
      value: fmtCount(num(record["tasks"])),
    },
    {
      label: "Comparator active days",
      value: fmtCount(activeDays),
    },
  );
  return facts;
}

export function VerdictBanner({
  verdict,
  dataQ,
  infoExtra,
}: {
  verdict: ViewVerdict | OverviewVerdict | Row | null | undefined;
  dataQ?: string;
  infoExtra?: ReactNode;
}) {
  const view = useContext(ViewContext);
  const headline = String(verdict?.["headline"] ?? "").trim();
  if (!verdict || headline === "") return null;
  const tone = toVerdictTone(verdict["tone"]);
  const badge = VERDICT_TONE_BADGE[tone];
  const facts = verdictFacts(verdict, tone, view?.filters.window_mode);
  return (
    <div
      className={`verdict-banner verdict-${tone}`}
      data-zone="head"
      data-q={dataQ}
      data-state={tone}
      role="status"
    >
      <div className="verdict-main">
        <span className="verdict-badge" data-state={tone}>
          <b aria-hidden="true">{badge.mark}</b>
          {badge.label}
        </span>
        <p className="verdict-headline">{headline}</p>
      </div>
      <div className="verdict-aside">
        <dl className="verdict-facts">
          {facts.map((fact) => (
            <div key={fact.label} className="verdict-fact">
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
        <InfoPopover label="How trend verdicts are gated">
          <div className="verdict-gate-note">
            <p>
              Trend verdicts require an active-day history floor and a minimum
              effect-size shift between the recent and prior halves of the
              window before classifying as Improving or Worsening; otherwise
              they report Persistent (flat) or Insufficient history.
            </p>
            {infoExtra}
          </div>
        </InfoPopover>
      </div>
    </div>
  );
}

export function ShowLink(props: { target: string; children: string }) {
  return (
    <a
      className="view-link"
      href={`#${props.target}`}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        document.getElementById(props.target)?.scrollIntoView();
      }}
    >
      {props.children}
    </a>
  );
}

export const isMutedRate = (n: number, minRateN: number) => n < minRateN;

export function RateValue(props: {
  pct: number | null;
  n: number;
  digits?: number;
}) {
  const { minRateN } = useView();
  return (
    <span className={isMutedRate(props.n, minRateN) ? "muted-rate" : undefined}>
      {fmtPct(props.pct, props.digits)}
      <span className="rate-n"> · n={fmtCount(props.n)}</span>
    </span>
  );
}

export const rateSeriesColumns = (series: Series[]): Column[] =>
  series.map((entry) => ({
    key: entry.key,
    label: `${entry.label} %`,
    numeric: true,
    render: (row) => (
      <RateValue
        pct={typeof row[entry.key] === "number" ? Number(row[entry.key]) : null}
        n={num(row[`${entry.key}_n`])}
        digits={1}
      />
    ),
  }));
