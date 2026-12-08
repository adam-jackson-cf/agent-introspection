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
  TREND_STATE_MARKS,
  windowModeLabel,
} from "./format";
import { PanelContext, type Column, type Series } from "./charts";
import { clampFiltersForView } from "./app-state";
import { enabledHarnesses, isHidden } from "./harness-scope";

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

function unavailableCoverage(
  coverage: SnapshotCoverage | undefined,
  source: string | string[] = [],
): SnapshotCoverage | null {
  if (coverage?.state !== "unavailable") return null;
  const keys = [source].flat();
  return keys.some((key) => coverage.datasets.includes(key)) ? coverage : null;
}

function UnavailableCoverageNotice({
  coverage,
}: {
  coverage: SnapshotCoverage;
}) {
  return (
    <div className="not-applicable" role="status">
      <b>Unavailable beyond {coverage.horizonDays} days</b>
      <p>
        Backed by the {coverage.horizonDays}-day diagnostics snapshot (from{" "}
        {coverage.horizonStart.slice(0, 10)}).
      </p>
    </div>
  );
}

function PanelBody(props: {
  missing: SignalSupport[] | null;
  failed: string[];
  unavailable: SnapshotCoverage | null;
  children: ReactNode;
}) {
  if (props.missing) return <NotApplicableNotice entries={props.missing} />;
  if (props.failed.length > 0) return <PanelError messages={props.failed} />;
  if (props.unavailable)
    return <UnavailableCoverageNotice coverage={props.unavailable} />;
  return props.children;
}

export function Panel({
  title,
  subtitle,
  signals,
  source,
  span = 6,
  id,
  children,
}: {
  title: string;
  subtitle?: string;
  signals: string[];
  source?: string | string[] | undefined;
  span?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 12;
  id?: string;
  children: ReactNode;
}) {
  const context = useView();
  const band = useContext(BandContext);
  const [parts, reportSeries] = usePartSeries(band);
  const shown = signals.filter((signal) => !isHidden(context.registry, signal));
  const missing = notApplicable(context, shown);
  if (signals[0] !== undefined && shown[0] !== signals[0]) return null;
  const chips = panelChips(context, shown);
  const failed = failedSources(context.errors, source);
  const unavailable = unavailableCoverage(context.coverage, source);
  const sharedRow =
    band !== null && sameChips(chips, band.chips) && parts === band.neutral;
  const ownRow = chips.length > 0 && !sharedRow;
  return (
    <article className="panel" data-span={span} id={id}>
      <header className="panel-head">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        <InfoPopover label={`Definition of ${title}`}>
          <InfoNote signals={shown} />
        </InfoPopover>
      </header>
      {ownRow && <Contributors signals={shown} neutral={parts} />}
      <div className="panel-body">
        <PanelContext.Provider
          value={{
            label: title,
            harnessChips: chips.length > 0 && !parts,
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

export function Kpi({
  title,
  value,
  detail,
  signals,
  source,
  n,
  span = 3,
  children,
}: {
  title: string;
  value: string;
  detail?: string;
  signals: string[];
  source?: string | string[];
  n?: number;
  span?: 1 | 2 | 3 | 4;
  children?: ReactNode;
}) {
  const { minRateN } = useView();
  const muted = n !== undefined && isMutedRate(n, minRateN);
  return (
    <Panel title={title} signals={signals} source={source} span={span}>
      <div className="kpi">
        <strong className={muted ? "muted-rate" : undefined}>{value}</strong>
        {detail && <span>{detail}</span>}
        {children}
      </div>
    </Panel>
  );
}

const bandSignals = (
  children: ReactNode,
  hidden: (s: string) => boolean,
): string[][] =>
  Children.toArray(children).flatMap((child): string[][] => {
    if (!isValidElement<{ signals?: string[]; children?: ReactNode }>(child))
      return [];
    if (child.type === Fragment)
      return bandSignals(child.props.children, hidden);
    const signals = child.props.signals;
    return Array.isArray(signals) && !(signals[0] && hidden(signals[0]))
      ? [signals.filter((signal) => !hidden(signal))]
      : [];
  });

export function Section({
  title,
  columns,
  zone,
  strip = false,
  children,
}: {
  title: string;
  columns?: 4 | 5 | 6;
  zone?: "primary" | "detail";
  strip?: boolean;
  children: ReactNode;
}) {
  const context = useView();
  const panels = bandSignals(children, (signal) =>
    isHidden(context.registry, signal),
  );
  const union = [...new Set(panels.flat())];
  const chips = panelChips(context, union);
  const shared =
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
    <section className="view-section" data-zone={zone} data-q={title}>
      <h2>{title}</h2>
      {shared && <Contributors signals={union} neutral={neutral} />}
      <BandContext.Provider
        value={shared ? { chips, neutral, reportParts } : null}
      >
        <div
          className={strip ? "grid grid-strip" : "grid"}
          data-columns={columns}
        >
          {children}
        </div>
      </BandContext.Provider>
    </section>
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
  children,
}: {
  harness: unknown;
  session: unknown;
  children?: ReactNode;
}) {
  const { sessionHref } = useView();
  const id = String(session ?? "");
  if (id === "") return <span>—</span>;
  return (
    <a className="session-link" href={sessionHref(String(harness), id)}>
      {children ?? `${id.slice(0, 8)}…`}
    </a>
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
    worsening: { mark: "↑", label: "Worsening" },
    episodic: { mark: "▲", label: "Episodic spike" },
    improving: { mark: "✓", label: "Improving" },
    flat: { mark: "→", label: "Steady" },
    insufficient: { mark: "○", label: "Insufficient history" },
  };

export function TrendBadge({ state }: { state: unknown }) {
  const resolved = toTrendState(state);
  return (
    <span className={`trend-chip trend-${resolved}`}>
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

function verdictMetaParts(
  verdict: ViewVerdict | OverviewVerdict | Row,
): string[] {
  const parts: string[] = [];
  const buckets = maybe(verdict["buckets_total"]);
  const ratio = maybe(verdict["rate_ratio"]);
  if (buckets !== null) parts.push(`${fmtCount(buckets)} buckets`);
  else if (ratio !== null) parts.push(fmtRatio(ratio));
  parts.push(
    `${fmtCount(num(verdict["tasks"]))} tasks`,
    `${fmtCount(num(verdict["active_days"]))} active days`,
    windowModeLabel(verdict["window_mode"] ?? "calendar"),
  );
  return parts;
}

export function VerdictBanner({
  verdict,
}: {
  verdict: ViewVerdict | OverviewVerdict | Row | null | undefined;
}) {
  const headline = String(verdict?.["headline"] ?? "").trim();
  if (!verdict || headline === "") return null;
  const tone = toVerdictTone(verdict["tone"]);
  const badge = VERDICT_TONE_BADGE[tone];
  return (
    <div
      className={`verdict-banner verdict-${tone}`}
      data-zone="primary"
      role="status"
    >
      <div className="verdict-main">
        <span className="verdict-badge">
          <b aria-hidden="true">{badge.mark}</b>
          {badge.label}
        </span>
        <p className="verdict-headline">{headline}</p>
      </div>
      <span className="verdict-meta">
        {verdictMetaParts(verdict).join(" · ")}
      </span>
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
