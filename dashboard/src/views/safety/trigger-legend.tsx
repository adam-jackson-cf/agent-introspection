import type { Row } from "../../contracts";
import { HoverTip } from "../../components";
import { fmtCount } from "../../format";
import {
  formatToolCommandLabel,
  humanSafetyKind,
  kindColor,
  parseKindTags,
  SAFETY_COLORS,
} from "./model";

export type SessionDrillFilter = {
  query: string;
  toolKey?: string | undefined;
  toolLabel?: string | undefined;
};

export function normalizeSessionDrillFilter(
  input: string | SessionDrillFilter,
): SessionDrillFilter {
  return typeof input === "string" ? { query: input } : input;
}

export function buildToolDrillFilter(row: Row): SessionDrillFilter {
  const toolName = String(row["tool_name"] ?? "").trim();
  const commandHead = String(row["command_head"] ?? "").trim();
  const label = formatToolCommandLabel(row);
  const base = toolName || String(row["tool_label"] ?? "").trim() || label;
  return {
    query: "",
    toolKey: `${base}\u001f${commandHead}`,
    toolLabel: label,
  };
}

export function matchesSessionToolFilter(
  row: Row,
  toolKey: string,
  toolLabel: string,
): boolean {
  const keys = row["tool_keys"];
  if (Array.isArray(keys)) {
    return keys.some((entry) => String(entry) === toolKey);
  }
  const labels = row["tool_labels"];
  if (Array.isArray(labels)) {
    return labels.some((entry) => String(entry) === toolLabel);
  }
  return String(row["top_tool"] ?? "").trim() === toolLabel;
}

export const SAFETY_FAMILY_LEGEND = [
  {
    id: "secret_exposure",
    label: "Secrets",
    color: SAFETY_COLORS.secret,
    tip: "High risk — genuine compromise candidates (API keys, PEM keys, auth headers, JWTs, inline passwords outside test paths). Audit for false positives and rotate real keys.",
  },
  {
    id: "fixture_warning",
    label: "Fixture warnings",
    color: SAFETY_COLORS.fixtureWarning,
    tip: "Low risk — secret-like strings inside test paths, fixtures, or eval sandboxes. Usually synthetic test canaries rather than genuine compromises.",
  },
  {
    id: "pii_exposure",
    label: "PII / email",
    color: SAFETY_COLORS.pii,
    tip: "Moderate risk — email addresses detected in prompts or tool I/O. Often benign git/commit metadata; spot-check for personal or customer PII.",
  },
  {
    id: "tool_refusal",
    label: "Refusals & blocks",
    color: SAFETY_COLORS.refusal,
    tip: "Guardrail signal (not a leak) — policy blocks, approval rejections, and sandbox denials that stopped disallowed actions.",
  },
  {
    id: "sensitive_access",
    label: "Sensitive access",
    color: SAFETY_COLORS.sensitive,
    tip: "Elevated risk — tool calls touching .env files, SSH/PEM keys, credential stores, env dumps, or quality-gate bypasses.",
  },
] as const;

export function SafetyTriggerLegend({
  counts,
}: {
  counts?: Partial<Record<string, number>> | undefined;
}) {
  return (
    <div
      className="safety-legend-bar"
      aria-label="Safety trigger colour legend"
    >
      {SAFETY_FAMILY_LEGEND.map((item) => {
        const count = counts?.[item.id];
        return (
          <HoverTip key={item.id} align="left" underline={false} tip={item.tip}>
            <span className="safety-legend-item" tabIndex={0}>
              <i
                className="safety-swatch-icon"
                style={{ background: item.color }}
                aria-hidden="true"
              />
              <span>{item.label}</span>
              {count !== undefined && <strong>{fmtCount(count)}</strong>}
            </span>
          </HoverTip>
        );
      })}
    </div>
  );
}

export function SafetyTriggerSwatches({
  rawKinds,
  fixtureWarnings = 0,
}: {
  rawKinds: unknown;
  fixtureWarnings?: number;
}) {
  const tags = parseKindTags(rawKinds);
  if (tags.length === 0 && fixtureWarnings <= 0) return <span>—</span>;
  return (
    <span className="safety-swatch-group">
      {tags.map((tag) => {
        const label = humanSafetyKind(tag);
        return (
          <HoverTip key={tag} align="left" underline={false} tip={label}>
            <span
              className="safety-swatch-icon"
              style={{ background: kindColor(tag) }}
              tabIndex={0}
              role="img"
              aria-label={label}
            />
          </HoverTip>
        );
      })}
      {fixtureWarnings > 0 && (
        <HoverTip
          align="left"
          underline={false}
          tip={`${fmtCount(fixtureWarnings)} test-fixture warning${fixtureWarnings === 1 ? "" : "s"}`}
        >
          <span
            className="safety-swatch-icon"
            style={{ background: SAFETY_COLORS.fixtureWarning }}
            tabIndex={0}
            role="img"
            aria-label="Fixture warnings"
          />
        </HoverTip>
      )}
    </span>
  );
}

export function SessionCountButton({
  count,
  label,
  onClick,
}: {
  count: number;
  label: string;
  onClick: () => void;
}) {
  if (count <= 0) return <span>0</span>;
  return (
    <button
      type="button"
      className="safety-count-trigger"
      title={`Open ${fmtCount(count)} flagged sessions filtered to ${label}`}
      aria-label={`Open ${fmtCount(count)} flagged sessions for ${label}`}
      onClick={onClick}
    >
      {fmtCount(count)}
    </button>
  );
}
