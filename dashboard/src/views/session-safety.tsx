import { useMemo, useState } from "react";
import type { Row } from "../contracts";
import { DataTable, type Column } from "../charts";
import { Panel, Section } from "../components";
import { fmtCount } from "../format";
import {
  familyColor,
  formatShortTimestamp,
  humanExposureTier,
  humanSafetyFamily,
  humanSafetyKind,
  humanSafetySurface,
  SAFETY_COLORS,
  type ExposureTier,
  type SafetyFamily,
} from "./safety-helpers";
import { SESSION_PAGE_SIZE } from "./session-helpers";
import "./safety.css";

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

function rowExposureTier(row: Row): ExposureTier {
  return String(row["exposure_tier"] ?? "") === "test_fixture_warning"
    ? "test_fixture_warning"
    : "compromise";
}

function summarizeSafetyRows(rows: Row[]) {
  let secrets = 0;
  let fixtureWarnings = 0;
  let pii = 0;
  let refusals = 0;
  let sensitive = 0;
  for (const row of rows) {
    const fam = String(row["event_family"] ?? "");
    const tier = rowExposureTier(row);
    if (tier === "test_fixture_warning") fixtureWarnings += 1;
    if (fam === "secret_exposure" && tier === "compromise") secrets += 1;
    else if (fam === "pii_exposure") pii += 1;
    else if (fam === "tool_refusal") refusals += 1;
    else if (fam === "sensitive_access") sensitive += 1;
  }
  return { secrets, fixtureWarnings, pii, refusals, sensitive };
}

function formatToolColumn(row: Row): string {
  const tool = String(row["tool_name"] ?? "").trim();
  const cmd = String(row["command_head"] ?? "").trim();
  if (tool && cmd) return `${tool} · ${cmd}`;
  return tool || cmd || "—";
}

function formatDetailColumn(row: Row): string {
  const detail = String(row["detail"] ?? "").trim();
  if (!detail) return "—";
  return detail.length > 110 ? `${detail.slice(0, 107)}...` : detail;
}

function formatContextColumn(row: Row): string {
  const snippet = String(row["snippet"] ?? "").trim();
  if (snippet) {
    return snippet.length > 110 ? `${snippet.slice(0, 107)}...` : snippet;
  }
  const rawTargets = row["targets"];
  if (Array.isArray(rawTargets)) {
    const items = rawTargets
      .map((item) => String(item ?? "").trim())
      .filter((item) => item.length > 0);
    if (items.length > 0) {
      const joined = items.slice(0, 3).join(", ");
      return joined.length > 110 ? `${joined.slice(0, 107)}...` : joined;
    }
  }
  return "—";
}

const COLUMNS: Column[] = [
  {
    key: "at",
    label: "Time (UTC)",
    render: (row) => (
      <span className="mono">{formatShortTimestamp(row["at"])}</span>
    ),
  },
  {
    key: "event_family",
    label: "Family",
    render: (row) => (
      <span className="safety-kind-cell">
        <span
          className="safety-swatch safety-swatch-sm"
          style={{ background: familyColor(row["event_family"]) }}
          aria-hidden="true"
        />
        <span>{humanSafetyFamily(row["event_family"])}</span>
      </span>
    ),
  },
  {
    key: "exposure_tier",
    label: "Tier",
    render: (row) => {
      const tier = rowExposureTier(row);
      return (
        <span
          className={
            tier === "test_fixture_warning"
              ? "safety-tier-badge safety-tier-badge-fixture"
              : "safety-tier-badge safety-tier-badge-compromise"
          }
        >
          {humanExposureTier(tier)}
        </span>
      );
    },
  },
  {
    key: "kind",
    label: "Trigger (metadata only)",
    render: (row) => {
      const ruleId = String(row["rule_id"] ?? "").trim();
      return (
        <span className="safety-trigger-cell">
          <span>{humanSafetyKind(row["kind"])}</span>
          {ruleId && (
            <span
              className="safety-rule-badge"
              title={`Guardrail rule: ${ruleId}`}
            >
              {ruleId}
            </span>
          )}
        </span>
      );
    },
  },
  {
    key: "surface",
    label: "Surface",
    render: (row) => humanSafetySurface(row["surface"]),
  },
  {
    key: "tool_name",
    label: "Tool / command",
    render: (row) => <span className="mono">{formatToolColumn(row)}</span>,
  },
  {
    key: "snippet",
    label: "Context (redacted)",
    render: (row) => <span className="mono">{formatContextColumn(row)}</span>,
  },
  {
    key: "detail",
    label: "Detail",
    render: (row) => <span className="mono">{formatDetailColumn(row)}</span>,
  },
];

function safetyEmptyMessage(loading: boolean, totalSafety: number): string {
  if (loading) return "Loading safety events…";
  if (totalSafety === 0) {
    return "No safety exposures, refusals, or sensitive accesses recorded in this session.";
  }
  return "No safety events match the active family or turn filter.";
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
  if (scopeTotal <= shown) return null;
  const hasPrev = offset > 0 && onOffsetChange !== undefined;
  const hasNext = offset + shown < scopeTotal && onOffsetChange !== undefined;
  return (
    <div className="ses-turn-scope-banner" role="note">
      <span>
        Showing {fmtCount(shown)} of {fmtCount(scopeTotal)}{" "}
        {selectedTurnLabel
          ? "turn safety events"
          : "session safety events (balanced up to 100 per family)"}
        . Use <code>agent-introspection diagnose session</code> for the full
        history.
      </span>
      {(hasPrev || hasNext) && (
        <div className="ses-page-controls">
          <button
            type="button"
            className="ses-clear-btn"
            disabled={!hasPrev || loading}
            onClick={() =>
              onOffsetChange?.(Math.max(0, offset - SESSION_PAGE_SIZE))
            }
          >
            Previous
          </button>
          <button
            type="button"
            className="ses-clear-btn"
            disabled={!hasNext || loading}
            onClick={() => onOffsetChange?.(offset + SESSION_PAGE_SIZE)}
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
}: {
  safetyRows: Row[];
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
}) {
  const [family, setFamily, isFamilyControlled] =
    useControlledFilter<FamilyFilter>(familyFilter, onFamilyFilterChange);
  const [tierFilter, setTierFilter, isTierControlled] =
    useControlledFilter<TierFilter>(controlledTierFilter, onTierFilterChange);
  const counts = useMemo(() => summarizeSafetyRows(safetyRows), [safetyRows]);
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
        titleTip="Metadata-only pre-sanitization secret/PII tags, tool refusals, and sensitive target touches recorded for this session. Zero raw secret values are stored."
        signals={[]}
        span={12}
        zone="breakdown"
        dataQ="TH-13"
        hideContributors
      >
        <div className="ses-safety-bar">
          <div className="ses-safety-counts" aria-label="Safety event summary">
            <span className="ses-safety-stat">
              <i
                className="safety-swatch safety-swatch-sm"
                style={{ background: SAFETY_COLORS.secret }}
                aria-hidden="true"
              />
              Secrets <strong>{fmtCount(counts.secrets)}</strong>
            </span>
            <span className="ses-safety-stat">
              <i
                className="safety-swatch safety-swatch-sm"
                style={{ background: SAFETY_COLORS.fixtureWarning }}
                aria-hidden="true"
              />
              Fixture warnings{" "}
              <strong>{fmtCount(counts.fixtureWarnings)}</strong>
            </span>
            <span className="ses-safety-stat">
              <i
                className="safety-swatch safety-swatch-sm"
                style={{ background: SAFETY_COLORS.pii }}
                aria-hidden="true"
              />
              PII / email <strong>{fmtCount(counts.pii)}</strong>
            </span>
            <span className="ses-safety-stat">
              <i
                className="safety-swatch safety-swatch-sm"
                style={{ background: SAFETY_COLORS.refusal }}
                aria-hidden="true"
              />
              Refusals <strong>{fmtCount(counts.refusals)}</strong>
            </span>
            <span className="ses-safety-stat">
              <i
                className="safety-swatch safety-swatch-sm"
                style={{ background: SAFETY_COLORS.sensitive }}
                aria-hidden="true"
              />
              Sensitive <strong>{fmtCount(counts.sensitive)}</strong>
            </span>
          </div>
          <div
            className="ses-safety-filters"
            role="group"
            aria-label="Filter session safety events by tier"
          >
            {TIER_FILTERS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={tierFilter === opt.id}
                className={
                  tierFilter === opt.id
                    ? "ses-safety-filter-btn active"
                    : "ses-safety-filter-btn"
                }
                onClick={() => setTierFilter(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div
            className="ses-safety-filters"
            role="group"
            aria-label="Filter session safety events by family"
          >
            {FAMILY_FILTERS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={family === opt.id}
                className={
                  family === opt.id
                    ? "ses-safety-filter-btn active"
                    : "ses-safety-filter-btn"
                }
                onClick={() => setFamily(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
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
        <DataTable
          rows={filtered}
          columns={COLUMNS}
          empty={safetyEmptyMessage(loading, totalSafety)}
        />
      </Panel>
    </Section>
  );
}
