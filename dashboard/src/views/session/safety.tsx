import { useMemo, useState } from "react";
import type { Row } from "../../contracts";
import { Panel, Section } from "../../components";
import { fmtCount, num } from "../../format";
import { ExpandableDataTable } from "../../visualizations/expandable-table";
import {
  humanSafetyKind,
  type ExposureTier,
  type SafetyFamily,
} from "../safety/model";
import { SafetyTriggerLegend } from "../safety/trigger-legend";
import { SESSION_PAGE_SIZE } from "./model";
import {
  rowExposureTier,
  SafetyEventDrawer,
  SESSION_SAFETY_COLUMNS,
} from "./safety-drawer";
import "../safety/styles.css";
export { findTurnForTimestamp } from "./session-actions";

type FamilyFilter = "all" | SafetyFamily;
type TierFilter = "all" | ExposureTier;

const FAMILY_FILTERS: readonly { id: FamilyFilter; label: string }[] = [
  { id: "all", label: "All events" },
  { id: "secret_exposure", label: "Secrets" },
  { id: "pii_exposure", label: "PII / email" },
  { id: "tool_refusal", label: "Refusals & blocks" },
  { id: "sensitive_access", label: "Sensitive access" },
];

const TIER_FILTERS: readonly { id: TierFilter; label: string }[] = [
  { id: "all", label: "All tiers" },
  { id: "compromise", label: "Compromise" },
  { id: "test_fixture_warning", label: "Fixture warnings" },
];

function summarizeSafetyWeighted(rows: Row[], weightKey?: string) {
  let secrets = 0;
  let fixtureWarnings = 0;
  let pii = 0;
  let refusals = 0;
  let sensitive = 0;
  for (const row of rows) {
    const fam = String(row["event_family"] ?? "");
    const tier = rowExposureTier(row);
    const weight = weightKey ? Math.max(0, num(row[weightKey])) : 1;
    if (tier === "test_fixture_warning") fixtureWarnings += weight;
    if (fam === "secret_exposure" && tier === "compromise") secrets += weight;
    else if (fam === "pii_exposure") pii += weight;
    else if (fam === "tool_refusal") refusals += weight;
    else if (fam === "sensitive_access") sensitive += weight;
  }
  return { secrets, fixtureWarnings, pii, refusals, sensitive };
}

function safetyEmptyMessage(loading: boolean, totalSafety: number): string {
  if (loading) return "Loading safety events…";
  if (totalSafety === 0) {
    return "No safety exposures, refusals, or sensitive accesses recorded in this session.";
  }
  return "No safety events match the active family or tier filter.";
}

function safetyRangeLabel(offset: number, shown: number): string {
  return offset > 0 && shown > 0
    ? `${fmtCount(offset + 1)}–${fmtCount(offset + shown)}`
    : fmtCount(shown);
}

function SafetyTruncationBanner({
  shown,
  scopeTotal,
  selectedTurnLabel,
  offset,
  loading,
  onOffsetChange,
}: {
  shown: number;
  scopeTotal: number;
  selectedTurnLabel: string | null;
  offset: number;
  loading: boolean;
  onOffsetChange?: ((next: number) => void) | undefined;
}) {
  if (scopeTotal <= shown && offset === 0) return null;
  const canPage = onOffsetChange !== undefined;
  const scopeText = selectedTurnLabel
    ? "turn safety events"
    : `session safety events (chronological, ${SESSION_PAGE_SIZE} per page)`;
  return (
    <div className="ses-turn-scope-banner" role="note">
      <span>
        Showing {safetyRangeLabel(offset, shown)} of {fmtCount(scopeTotal)}{" "}
        {scopeText}. Use <code>agent-introspection diagnose session</code> for
        the full history.
      </span>
      {canPage && (offset > 0 || offset + shown < scopeTotal) && (
        <div className="ses-page-controls">
          <button
            type="button"
            className="ses-clear-btn"
            disabled={offset <= 0 || loading}
            onClick={() =>
              onOffsetChange(Math.max(0, offset - SESSION_PAGE_SIZE))
            }
          >
            Previous
          </button>
          <button
            type="button"
            className="ses-clear-btn"
            disabled={offset + shown >= scopeTotal || loading}
            onClick={() => onOffsetChange(offset + SESSION_PAGE_SIZE)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

function useControlledFilter<T extends string>(
  controlled: string | undefined,
  onChange: ((next: string) => void) | undefined,
): [T, (next: T) => void, boolean] {
  const [local, setLocal] = useState<T>("all" as T);
  const isControlled = onChange !== undefined;
  const value = (isControlled ? controlled || "all" : local) as T;
  const setValue = (next: T) => {
    if (isControlled) onChange(next === "all" ? "" : next);
    else setLocal(next);
  };
  return [value, setValue, isControlled];
}

export function SessionSafetyTab({
  safetyRows,
  safetySummaryRows,
  matchedTotal,
  totalSafety,
  familyFilter,
  onFamilyFilterChange,
  tierFilter: controlledTierFilter,
  onTierFilterChange,
  offset = 0,
  loading = false,
  error = null,
  onOffsetChange,
  selectedTurnLabel,
  onClearTurn,
  onJumpCalls,
}: {
  safetyRows: Row[];
  safetySummaryRows?: Row[] | undefined;
  matchedTotal?: number | undefined;
  totalSafety: number;
  familyFilter?: string | undefined;
  onFamilyFilterChange?: ((next: string) => void) | undefined;
  tierFilter?: string | undefined;
  onTierFilterChange?: ((next: string) => void) | undefined;
  offset?: number | undefined;
  loading?: boolean | undefined;
  error?: string | null | undefined;
  onOffsetChange?: ((next: number) => void) | undefined;
  selectedTurnLabel: string | null;
  onClearTurn: () => void;
  onJumpCalls?: ((row: Row) => void) | undefined;
}) {
  const [family, setFamily, isFamilyControlled] =
    useControlledFilter<FamilyFilter>(familyFilter, onFamilyFilterChange);
  const [tierFilter, setTierFilter, isTierControlled] =
    useControlledFilter<TierFilter>(controlledTierFilter, onTierFilterChange);
  const counts = useMemo(
    () =>
      !selectedTurnLabel && safetySummaryRows && safetySummaryRows.length > 0
        ? summarizeSafetyWeighted(safetySummaryRows, "n")
        : summarizeSafetyWeighted(safetyRows),
    [selectedTurnLabel, safetySummaryRows, safetyRows],
  );
  const filtered = useMemo(() => {
    const familyFiltered =
      isFamilyControlled || family === "all"
        ? safetyRows
        : safetyRows.filter((row) => String(row["event_family"]) === family);
    if (isTierControlled || tierFilter === "all") return familyFiltered;
    return familyFiltered.filter((row) => rowExposureTier(row) === tierFilter);
  }, [isFamilyControlled, isTierControlled, safetyRows, family, tierFilter]);
  const scopeTotal = matchedTotal ?? totalSafety;

  return (
    <Section zone="breakdown" dataQ="TH-13" hideContributors>
      <Panel
        title="Session safety events"
        titleTip="Pre-sanitization secret/PII tags, tool refusals, and sensitive target touches recorded for this session. Expand any row to inspect the redacted snippet and verification metadata."
        signals={[]}
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
        infoExtra={
          <ul className="popover-bullets">
            <li>
              <strong>Pre-persistence redaction:</strong> detectors stamp
              metadata tags before raw payloads are scrubbed, so zero raw secret
              values are persisted or shown.
            </li>
            <li>
              <strong>Tiers:</strong> <strong>Compromise</strong> marks genuine
              secret candidates outside test paths;{" "}
              <strong>Fixture warning</strong> marks test/sandbox matches;{" "}
              <strong>Guardrail</strong> marks policy, approval, or sandbox
              blocks; <strong>PII / email</strong> excludes routine home-path
              rewrites.
            </li>
          </ul>
        }
      >
        <div className="ui-filter-bar">
          <div className="ui-filter-inputs">
            <select
              className={
                family !== "all"
                  ? "ui-filter-select is-active"
                  : "ui-filter-select"
              }
              aria-label="Filter session safety events by family"
              value={family}
              onChange={(e) => setFamily(e.target.value as FamilyFilter)}
            >
              {FAMILY_FILTERS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            <select
              className={
                tierFilter !== "all"
                  ? "ui-filter-select is-active"
                  : "ui-filter-select"
              }
              aria-label="Filter session safety events by tier"
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value as TierFilter)}
            >
              {TIER_FILTERS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <span className="safety-session-count">
            {fmtCount(filtered.length)} of {fmtCount(scopeTotal)} events
          </span>
        </div>
        <SafetyTriggerLegend
          counts={{
            secret_exposure: counts.secrets,
            fixture_warning: counts.fixtureWarnings,
            pii_exposure: counts.pii,
            tool_refusal: counts.refusals,
            sensitive_access: counts.sensitive,
          }}
        />
        {selectedTurnLabel && (
          <div className="ses-turn-scope-banner">
            <span>
              Scoped to <strong>{selectedTurnLabel}</strong> (showing{" "}
              {fmtCount(filtered.length)} of {fmtCount(scopeTotal)} matching
              safety events; {fmtCount(totalSafety)} in session)
            </span>
            <button
              type="button"
              className="ses-clear-btn is-active"
              onClick={onClearTurn}
            >
              Show all turns
            </button>
          </div>
        )}
        <SafetyTruncationBanner
          shown={filtered.length}
          scopeTotal={scopeTotal}
          selectedTurnLabel={selectedTurnLabel}
          offset={offset}
          loading={loading}
          onOffsetChange={onOffsetChange}
        />
        {error && (
          <div className="ses-turn-scope-banner" role="alert">
            <span>Unable to load safety events page: {error}</span>
          </div>
        )}
        <div className="ses-safety-table-wrap">
          <ExpandableDataTable
            rows={filtered}
            columns={SESSION_SAFETY_COLUMNS}
            empty={safetyEmptyMessage(loading, totalSafety)}
            rowKey={(row, idx) =>
              `${String(row["at"] ?? "")}-${String(row["kind"] ?? "")}-${idx}`
            }
            expandAriaLabel={(row) =>
              `Expand redacted context for ${humanSafetyKind(row["kind"])}`
            }
            renderExpanded={(row) => (
              <SafetyEventDrawer row={row} onJumpCalls={onJumpCalls} />
            )}
          />
        </div>
      </Panel>
    </Section>
  );
}
