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
  type ViewId,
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
    entries.every(
      (entry) =>
        entry?.alignment === "not applicable" ||
        entry?.alignment === "not emitted",
    )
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
  const label = displayHarnessLabel(harness);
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

export const displayHarnessLabel = (harness: Harness): string =>
  harness === "oh-my-pi" ? "Oh-My-Pi" : (HARNESS_LABEL[harness] ?? harness);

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
          {displayHarnessLabel(harness)}
          {chip.state !== "rows" && <small>{chip.state}</small>}
          {chip.state === "rows" && chip.from && (
            <small>· from {chip.from}</small>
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
      <th scope="row">{displayHarnessLabel(harness)}</th>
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
      <ViewLink
        view="glossary"
        query={signals[0] ? { signal: signals[0] } : undefined}
      >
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

export function HoverTip({
  tip,
  align = "center",
  underline = false,
  dismissOnClick = false,
  children,
}: {
  tip: ReactNode;
  align?: "left" | "center" | "right";
  underline?: boolean;
  dismissOnClick?: boolean;
  children: ReactNode;
}) {
  const tipId = useId();
  const [dismissed, setDismissed] = useState(false);
  return (
    <span
      className={
        dismissed ? "hover-tip-wrap hover-tip-dismissed" : "hover-tip-wrap"
      }
      onMouseLeave={() => setDismissed(false)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setDismissed(false);
        }
      }}
      onClick={() => {
        if (dismissOnClick) setDismissed(true);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") setDismissed(true);
      }}
    >
      <span
        className={
          underline ? "hover-tip-trigger hover-tip-dotted" : "hover-tip-trigger"
        }
        aria-describedby={tipId}
      >
        {children}
      </span>
      <span
        id={tipId}
        role="tooltip"
        className={`hover-tip-bubble hover-tip-${align}`}
      >
        {tip}
      </span>
    </span>
  );
}

function ChartGuideIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.2 2.2V11.8H11.8" />
      <path d="M4.2 9.2L6.6 6.2L8.6 7.8L11.2 4.2" />
    </svg>
  );
}

function DataInfoIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <ellipse cx="7" cy="3.6" rx="4.2" ry="1.6" />
      <path d="M2.8 3.6V10.4C2.8 11.3 4.7 12 7 12C9.3 12 11.2 11.3 11.2 10.4V3.6" />
      <path d="M2.8 7C2.8 7.9 4.7 8.6 7 8.6C9.3 8.6 11.2 7.9 11.2 7" />
    </svg>
  );
}

function CopyClipIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4.6" y="4.6" width="7.2" height="7.2" rx="1.4" />
      <path d="M9.4 4.6V3.1C9.4 2.4 8.8 1.8 8.1 1.8H3.1C2.4 1.8 1.8 2.4 1.8 3.1V8.1C1.8 8.8 2.4 9.4 3.1 9.4H4.6" />
    </svg>
  );
}

function CheckMarkIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.8 7.4L5.6 10.2L11.2 3.8" />
    </svg>
  );
}

export function InfoPopover({
  label,
  icon = "data",
  heading,
  children,
}: {
  label: string;
  icon?: "chart" | "data" | "i" | "?";
  heading?: string;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;
  const noteId = useId();
  const isChart = icon === "chart" || icon === "?";
  const btnClass = isChart ? "details details-guide" : "details details-data";
  const resolvedHeading =
    heading ?? (isChart ? "How to read this chart" : "About this data");
  const glyph = isChart ? <ChartGuideIcon /> : <DataInfoIcon />;
  return (
    <span
      className="panel-info"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setHovered(false);
          setPinned(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setHovered(false);
          setPinned(false);
        }
      }}
    >
      <button
        type="button"
        className={btnClass}
        aria-expanded={open}
        aria-controls={noteId}
        aria-label={label}
        onClick={() => setPinned((prev) => !prev)}
      >
        {glyph}
      </button>
      <div
        id={noteId}
        role="region"
        aria-label={resolvedHeading}
        className="panel-popover"
        hidden={!open}
      >
        <div className="panel-popover-head">
          {glyph}
          <strong>{resolvedHeading}</strong>
        </div>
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

export function isSnapshotCapped(
  coverage: SnapshotCoverage | undefined,
  dataset: string | string[],
): boolean {
  if (!coverage) return false;
  const state = coverage.state as string;
  if (state !== "partial" && state !== "unavailable" && state !== "none") {
    return false;
  }
  const keys = [dataset].flat();
  if (coverage.scope === "view" || coverage.datasets.length === 0) return true;
  return keys.some((key) => coverage.datasets.includes(key));
}

export function SnapshotHorizonNote({
  dataset,
  subject,
}: {
  dataset: string | string[];
  subject?: string | undefined;
}) {
  const { coverage } = useView();
  if (!coverage || !isSnapshotCapped(coverage, dataset)) return null;
  const days = coverage.horizonDays ?? 90;
  const since = coverage.horizonStart
    ? ` (from ${coverage.horizonStart.slice(0, 10)})`
    : "";
  const prefix = subject ?? "This table";
  const text =
    coverage.state === "partial"
      ? `${prefix} uses the ${days}-day live snapshot${since}; earlier activity in the selected range is excluded.`
      : `${prefix} uses the ${days}-day live snapshot${since} and has no coverage for ranges ending before that horizon.`;
  return (
    <p
      className="snapshot-horizon-note"
      role="status"
      data-coverage={coverage.state}
    >
      {text}
    </p>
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
  titleTip,
  subtitle,
  headerAction,
  chartGuide,
  infoExtra,
  shown,
}: {
  title: string;
  titleTip?: ReactNode;
  subtitle?: string | undefined;
  headerAction?: ReactNode;
  chartGuide?: ReactNode;
  infoExtra?: ReactNode;
  shown: string[];
}) {
  return (
    <header className="panel-head">
      <div>
        {titleTip ? (
          <HoverTip align="left" underline tip={titleTip}>
            <h3 tabIndex={0}>{title}</h3>
          </HoverTip>
        ) : (
          <h3>{title}</h3>
        )}
        {subtitle && <p>{subtitle}</p>}
      </div>
      <div className="panel-head-actions">
        {headerAction}
        {chartGuide && (
          <InfoPopover icon="chart" label={`How to read ${title}`}>
            <div className="info-extra">{chartGuide}</div>
          </InfoPopover>
        )}
        <InfoPopover icon="data" label={`About the data in ${title}`}>
          {infoExtra && <div className="info-extra">{infoExtra}</div>}
          <InfoNote signals={shown} />
        </InfoPopover>
      </div>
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
  titleTip,
  subtitle,
  signals,
  source,
  span = 6,
  id,
  zone,
  dataQ,
  hideContributors = false,
  headerAction,
  chartGuide,
  infoExtra,
  children,
}: {
  title: string;
  titleTip?: ReactNode;
  subtitle?: string | undefined;
  signals: string[];
  source?: string | string[] | undefined;
  span?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 12;
  id?: string | undefined;
  zone?: string | undefined;
  dataQ?: string | undefined;
  hideContributors?: boolean;
  headerAction?: ReactNode;
  chartGuide?: ReactNode;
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
        titleTip={titleTip}
        subtitle={subtitle}
        headerAction={headerAction}
        chartGuide={chartGuide}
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

export function ThemeIconBadge({
  theme,
  label,
}: {
  theme: ViewId;
  label?: string | undefined;
}) {
  return (
    <span
      className="theme-icon-badge"
      data-theme={theme}
      aria-label={label ? `${label} theme` : undefined}
      aria-hidden={label ? undefined : true}
    />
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

export function CopyIconButton({
  value,
  label,
}: {
  value: string;
  label: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="copy-icon-wrap">
      <button
        type="button"
        className={copied ? "copy-icon-btn copied" : "copy-icon-btn"}
        aria-label={copied ? `Copied: ${label}` : label}
        title={copied ? "Copied to clipboard" : label}
        onClick={(event) => {
          event.stopPropagation();
          navigator.clipboard?.writeText(value).catch(() => undefined);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <CheckMarkIcon /> : <CopyClipIcon />}
      </button>
      <span className="copy-icon-status" role="status" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </span>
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
  line?: boolean;
  dotted?: boolean;
  dashed?: boolean;
  shade?: boolean;
  hollow?: boolean;
  hollowDiamond?: boolean;
  solidDot?: boolean;
  whisker?: boolean;
  label: string;
  state?: string;
};

function KeyStripShape({ item }: { item: KeyStripItem }) {
  if (item.hollowDiamond) {
    return (
      <i
        className="key-hollow-diamond"
        style={item.swatch ? { borderColor: item.swatch } : undefined}
        aria-hidden="true"
      />
    );
  }
  if (item.solidDot) {
    return (
      <i
        className="key-solid-dot"
        style={item.swatch ? { background: item.swatch } : undefined}
        aria-hidden="true"
      />
    );
  }
  if (item.shade) return <i className="key-shade" aria-hidden="true" />;
  if (item.whisker) return <i className="key-whisker" aria-hidden="true" />;
  if (item.hollow) {
    return (
      <i
        className="key-hollow-dot"
        style={item.swatch ? { borderColor: item.swatch } : undefined}
        aria-hidden="true"
      />
    );
  }
  return null;
}

function KeyStripLine({ item }: { item: KeyStripItem }) {
  const cls = item.dotted
    ? "key-line dotted"
    : item.dashed
      ? "key-line dashed"
      : item.line
        ? "key-line"
        : null;
  if (!cls) return null;
  return (
    <i
      className={cls}
      style={item.swatch ? { borderColor: item.swatch } : undefined}
      aria-hidden="true"
    />
  );
}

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
  const shape = KeyStripShape({ item }) ?? KeyStripLine({ item });
  if (shape) return shape;
  if (!item.swatch) return null;
  return (
    <i
      className="key-swatch"
      style={{ background: item.swatch }}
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
      <label htmlFor="harness">
        <HoverTip
          align="left"
          underline
          tip="Filter metrics to one coding agent harness, or combine all enabled harnesses."
        >
          Harness
        </HoverTip>
      </label>
      <select
        id="harness"
        value={value}
        onChange={(event) => onChange(event.target.value as Filters["harness"])}
      >
        <option value="">All harnesses</option>
        {harnesses.map((harness) => (
          <option key={harness} value={harness}>
            {displayHarnessLabel(harness)}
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
      {displayHarnessLabel(harness)}
    </span>
  );
}

const formatTurnParam = (turn: number | undefined): string | undefined =>
  turn !== undefined && Number.isInteger(turn) && turn >= 1
    ? String(turn)
    : undefined;

export function SessionLink({
  harness,
  session,
  tab,
  turn,
  from,
  outcome,
  showCopy = false,
  children,
}: {
  harness: unknown;
  session: unknown;
  tab?: string | undefined;
  turn?: number | undefined;
  from?: ViewId | undefined;
  outcome?: string | undefined;
  showCopy?: boolean;
  children?: ReactNode;
}) {
  const { sessionHref, navigate, filters } = useView();
  const id = String(session ?? "");
  if (id === "") return <span>—</span>;
  const href = appendExtraQuery(sessionHref(String(harness), id), {
    tab,
    turn: formatTurnParam(turn),
    from,
    outcome,
  });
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

function appendExtraQuery(
  href: string,
  query?: Record<string, string | undefined>,
): string {
  if (!query) return href;
  const entries = Object.entries(query).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" && entry[1] !== "",
  );
  if (entries.length === 0) return href;
  const [baseWithQuery = "", hash = ""] = href.split("#", 2);
  const [path = "", existing = ""] = baseWithQuery.split("?", 2);
  const params = new URLSearchParams(existing);
  for (const [k, v] of entries) {
    params.set(k, v);
  }
  const qs = params.toString();
  const suffix = hash ? `#${hash}` : "";
  return qs ? `${path}?${qs}${suffix}` : `${path}${suffix}`;
}

export function ViewLink({
  view,
  filterPatch,
  query,
  ariaLabel,
  children,
}: {
  view: ViewPath;
  filterPatch?: Partial<Filters> | undefined;
  query?: Record<string, string | undefined> | undefined;
  ariaLabel?: string | undefined;
  children: ReactNode;
}) {
  const { viewHref, navigate, filters } = useView();
  const merged = filterPatch ? { ...filters, ...filterPatch } : filters;
  const next = clampFiltersForView(merged, view);
  const href = appendExtraQuery(viewHref(view, next), query);
  return (
    <a
      className="view-link"
      href={href}
      aria-label={ariaLabel}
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

function signalCoverageNote(
  registry: Registry,
  signal: string,
  harnesses: readonly Harness[],
): string | null {
  const def = registry.signals.find((s) => s.signal === signal);
  if (!def || def.scope !== "harness") return null;
  const rows = harnesses
    .map((h) => supportFor(registry, signal, h))
    .filter((r): r is SignalSupport => r !== undefined);
  if (rows.length === 0) return null;
  const unsupported = rows.filter(
    (r) => r.alignment === "not emitted" || r.alignment === "not applicable",
  );
  const supportedCount = rows.length - unsupported.length;
  if (unsupported.length === 0 || supportedCount >= harnesses.length) {
    return null;
  }
  const noun = harnesses.length === 1 ? "harness" : "harnesses";
  if (unsupported.length <= 2) {
    const names = unsupported
      .map((r) => displayHarnessLabel(r.harness))
      .join(", ");
    return `${def.title}: ${supportedCount}/${harnesses.length} ${noun} (${names} not emitted)`;
  }
  return `${def.title}: ${supportedCount}/${harnesses.length} ${noun}`;
}

function earliestFromByHarness(
  contributions: Contributions,
  harnesses: readonly Harness[],
): Map<Harness, string> {
  const earliest = new Map<Harness, string>();
  for (const byHarness of Object.values(contributions)) {
    for (const harness of harnesses) {
      const from = byHarness[harness]?.from;
      if (!from) continue;
      const cur = earliest.get(harness);
      if (!cur || from < cur) earliest.set(harness, from);
    }
  }
  return earliest;
}

function collectCoverageCaveats(
  context: Pick<ViewContextValue, "registry" | "filters" | "contributions">,
  signals: readonly string[],
  extraNotes: readonly string[],
): string[] {
  const harnesses = selectedHarnesses(context);
  const seen = new Set<string>();
  const add = (note: string | null) => {
    if (note) seen.add(note);
  };
  for (const [harness, from] of earliestFromByHarness(
    context.contributions,
    harnesses,
  )) {
    add(`${displayHarnessLabel(harness)} data starts ${from}`);
  }
  for (const signal of signals) {
    add(signalCoverageNote(context.registry, signal, harnesses));
  }
  for (const note of extraNotes) add(note || null);
  return [...seen];
}

export function CoverageCaveatStrip({
  signals,
  extraNotes = [],
}: {
  signals: readonly string[];
  extraNotes?: readonly string[];
}) {
  const context = useView();
  const caveats = collectCoverageCaveats(context, signals, extraNotes);
  if (caveats.length === 0) return null;
  return (
    <div
      className="coverage-caveat-strip"
      role="note"
      aria-label="Harness coverage caveats"
    >
      <span className="coverage-caveat-label">Coverage caveats</span>
      {caveats.map((item) => (
        <span key={item} className="coverage-caveat-item">
          <span className="coverage-caveat-dot" aria-hidden="true" />
          <span>{item}</span>
        </span>
      ))}
    </div>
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
  hideFacts = false,
  infoExtra,
}: {
  verdict: ViewVerdict | OverviewVerdict | Row | null | undefined;
  dataQ?: string;
  hideFacts?: boolean;
  infoExtra?: ReactNode;
}) {
  const view = useContext(ViewContext);
  const headline = String(verdict?.["headline"] ?? "").trim();
  if (!verdict || headline === "") return null;
  const tone = toVerdictTone(verdict["tone"]);
  const badge = VERDICT_TONE_BADGE[tone];
  const facts = hideFacts
    ? []
    : verdictFacts(verdict, tone, view?.filters.window_mode);
  return (
    <div
      className={`verdict-banner verdict-${tone}`}
      data-zone="head"
      data-q={dataQ}
      data-state={tone}
      role="status"
    >
      <div className="verdict-main">
        <HoverTip
          align="left"
          tip={
            <div className="verdict-gate-note">
              <p>
                Trend verdicts require an active-day history floor and a minimum
                effect-size shift between the recent and prior halves of the
                window before classifying as Improving or Worsening; otherwise
                they report Persistent (flat) or Insufficient history.
              </p>
              {infoExtra}
            </div>
          }
        >
          <span className="verdict-badge" data-state={tone} tabIndex={0}>
            <b aria-hidden="true">{badge.mark}</b>
            {badge.label}
          </span>
        </HoverTip>
        <p className="verdict-headline">{headline}</p>
      </div>
      {facts.length > 0 && (
        <div className="verdict-aside">
          <dl className="verdict-facts">
            {facts.map((fact) => (
              <div key={fact.label} className="verdict-fact">
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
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

function isInteractiveHighlightTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("a, button, input, select, summary, .hover-tip-trigger") !==
      null
  );
}

export function HighlightsStrip({
  className = "highlights-strip highlights-strip-4",
  ariaLabel,
  dataZone = "head",
  dataQ,
  defaultExpanded = false,
  children,
}: {
  className?: string;
  ariaLabel: string;
  dataZone?: string;
  dataQ?: string;
  defaultExpanded?: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const toggleLabel = expanded
    ? "Collapse summary details"
    : "Expand summary details";
  return (
    <div
      className={
        expanded
          ? "highlights-shell highlights-shell-expanded"
          : "highlights-shell highlights-shell-compact"
      }
      data-expanded={expanded ? "true" : "false"}
    >
      <div
        className={className}
        data-zone={dataZone}
        data-q={dataQ}
        role="region"
        aria-label={ariaLabel}
        onClick={
          expanded
            ? undefined
            : (event) => {
                if (!isInteractiveHighlightTarget(event.target)) {
                  setExpanded(true);
                }
              }
        }
      >
        {children}
      </div>
      <button
        type="button"
        className="highlights-toggle-btn"
        aria-expanded={expanded}
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={() => setExpanded((open) => !open)}
      >
        <svg
          className="highlights-toggle-chevron"
          width="14"
          height="14"
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M3.25 5.25L7 9L10.75 5.25"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="highlights-toggle-text">
          {expanded ? "Hide summary details" : "Show summary details"}
        </span>
      </button>
    </div>
  );
}
