import type { Row } from "../../contracts";
import { HoverTip } from "../../components";
import type { RichColumn } from "../../visualizations/expandable-table";
import {
  familyColor,
  formatShortTimestamp,
  humanExposureTier,
  humanSafetyFamily,
  humanSafetyKind,
  humanSafetySurface,
  SAFETY_COLORS,
  type ExposureTier,
} from "../safety/model";

export function rowExposureTier(row: Row): ExposureTier {
  return String(row["exposure_tier"] ?? "") === "test_fixture_warning"
    ? "test_fixture_warning"
    : "compromise";
}

export function formatToolColumn(row: Row): string {
  const tool = String(row["tool_name"] ?? "").trim();
  const cmd = String(row["command_head"] ?? "").trim();
  if (tool && cmd) return `${tool} · ${cmd}`;
  return tool || cmd || "—";
}

function parseTargets(row: Row): string[] {
  const rawTargets = row["targets"];
  if (!Array.isArray(rawTargets)) return [];
  return rawTargets
    .map((item) => String(item ?? "").trim())
    .filter((item) => item.length > 0);
}

function abbreviatePath(target: string, maxLen = 36): string {
  if (target.length <= maxLen) return target;
  const parts = target.split("/").filter(Boolean);
  if (parts.length >= 2) {
    const tail = `…/${parts.slice(-2).join("/")}`;
    if (tail.length <= maxLen) return tail;
  }
  return `…${target.slice(-(maxLen - 1))}`;
}

export function formatAffectedTarget(row: Row): {
  display: string;
  full: string;
} {
  const targets = parseTargets(row);
  if (targets.length === 0) return { display: "—", full: "" };
  const primary = abbreviatePath(targets[0]!);
  const display =
    targets.length > 1 ? `${primary} +${targets.length - 1}` : primary;
  return { display, full: targets.join(", ") };
}

function formatDetailPreview(row: Row): string {
  const detail = String(row["detail"] ?? "").trim();
  if (!detail) return "—";
  return detail.length > 96 ? `${detail.slice(0, 93)}…` : detail;
}

function swatchColorForRow(row: Row): string {
  return rowExposureTier(row) === "test_fixture_warning"
    ? SAFETY_COLORS.fixtureWarning
    : familyColor(row["event_family"]);
}

export function rowTierBadge(row: Row): { label: string; className: string } {
  const tier = rowExposureTier(row);
  if (tier === "test_fixture_warning") {
    return {
      label: humanExposureTier(tier),
      className: "safety-tier-badge safety-tier-badge-fixture",
    };
  }
  const family = String(row["event_family"] ?? "");
  if (family === "tool_refusal") {
    return {
      label: "Guardrail",
      className: "safety-tier-badge safety-tier-badge-fixture",
    };
  }
  if (family === "pii_exposure") {
    return {
      label: "PII / email",
      className: "safety-tier-badge safety-tier-badge-fixture",
    };
  }
  if (family === "sensitive_access") {
    return {
      label: "Sensitive",
      className: "safety-tier-badge safety-tier-badge-fixture",
    };
  }
  return {
    label: humanExposureTier(tier),
    className: "safety-tier-badge safety-tier-badge-compromise",
  };
}

export const SESSION_SAFETY_COLUMNS: RichColumn[] = [
  {
    key: "at",
    label: "Time (UTC)",
    headerTip: "Exact UTC timestamp when this safety event was recorded.",
    render: (row) => {
      const raw = String(row["at"] ?? "").trim();
      return (
        <span className="mono ses-safety-time" title={raw || undefined}>
          {formatShortTimestamp(row["at"])}
        </span>
      );
    },
  },
  {
    key: "kind",
    label: "Trigger",
    headerTip:
      "Exposure family colour square (hover for exact trigger kind and guardrail rule; matches colour legend above).",
    sortValue: (row) => humanSafetyKind(row["kind"]),
    render: (row) => {
      const familyLabel = humanSafetyFamily(row["event_family"]);
      const kindLabel = humanSafetyKind(row["kind"]);
      const ruleId = String(row["rule_id"] ?? "").trim();
      const tip = `${familyLabel} · ${kindLabel}${ruleId ? ` (${ruleId})` : ""}`;
      return (
        <span className="safety-trigger-cell">
          <HoverTip align="left" underline={false} tip={tip}>
            <span
              className="safety-swatch-icon"
              style={{ background: swatchColorForRow(row) }}
              tabIndex={0}
              role="img"
              aria-label={tip}
            />
          </HoverTip>
          <span className="safety-trigger-label">{kindLabel}</span>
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
    key: "exposure_tier",
    label: "Tier",
    headerTip:
      "Compromise = genuine secret candidate outside test paths; Fixture warning = test/sandbox hit; Guardrail = policy/approval/sandbox block; PII / email and Sensitive = hygiene or sensitive-path signals.",
    sortValue: (row) => rowTierBadge(row).label,
    render: (row) => {
      const badge = rowTierBadge(row);
      return <span className={badge.className}>{badge.label}</span>;
    },
  },
  {
    key: "surface",
    label: "Surface",
    headerTip:
      "Where the detector matched (prompt, tool arguments, tool output, error output, or approval/sandbox).",
    sortValue: (row) => humanSafetySurface(row["surface"]),
    render: (row) => humanSafetySurface(row["surface"]),
  },
  {
    key: "tool_name",
    label: "Tool / command",
    headerTip:
      "Tool name and shell command head active when the detector fired.",
    render: (row) => {
      const text = formatToolColumn(row);
      return (
        <span
          className="mono ses-safety-tool"
          title={text !== "—" ? text : undefined}
        >
          {text}
        </span>
      );
    },
  },
  {
    key: "targets",
    label: "File / target",
    headerTip:
      "Affected file path or sensitive target matched by this event (hover for full path; expand the row to inspect redacted context).",
    sortValue: (row) => formatAffectedTarget(row).full,
    render: (row) => {
      const { display, full } = formatAffectedTarget(row);
      if (!full) return <span className="mono ses-safety-context">—</span>;
      return (
        <HoverTip align="left" underline={false} tip={full}>
          <span className="mono ses-safety-context" tabIndex={0}>
            {display}
          </span>
        </HoverTip>
      );
    },
  },
  {
    key: "detail",
    label: "Detail",
    headerTip:
      "Telemetry event source or guardrail signal that recorded this event.",
    render: (row) => {
      const full = String(row["detail"] ?? "").trim();
      return (
        <span className="mono ses-safety-detail" title={full || undefined}>
          {formatDetailPreview(row)}
        </span>
      );
    },
  },
];

export function SafetyEventDrawer({
  row,
  onJumpCalls,
}: {
  row: Row;
  onJumpCalls?: ((row: Row) => void) | undefined;
}) {
  const snippet = String(row["snippet"] ?? "").trim();
  const targets = parseTargets(row);
  const ruleId = String(row["rule_id"] ?? "").trim();
  const detail = String(row["detail"] ?? "").trim();
  const tierBadge = rowTierBadge(row);

  return (
    <div className="exp-drawer-box">
      <div className="exp-drawer-head">
        <span>
          <strong>{humanSafetyFamily(row["event_family"])}</strong> ·{" "}
          {humanSafetyKind(row["kind"])} ({tierBadge.label})
        </span>
        {onJumpCalls && (
          <button
            type="button"
            className="safety-scope-expand-btn"
            onClick={() => onJumpCalls(row)}
          >
            Inspect tool calls →
          </button>
        )}
      </div>
      {snippet ? (
        <pre className="exp-snippet-pre">{snippet}</pre>
      ) : (
        <p className="exp-snippet-note">
          No redacted text snippet was captured for this event (metadata-only
          telemetry or a surface without snippet export; raw secret values are
          never persisted). Use <strong>Inspect tool calls</strong> to review
          surrounding sanitized tool calls at{" "}
          <span className="mono">{formatShortTimestamp(row["at"])} UTC</span>.
        </p>
      )}
      <dl className="exp-drawer-meta">
        <div>
          <dt>Exact timestamp (UTC)</dt>
          <dd className="mono">{String(row["at"] ?? "—")}</dd>
        </div>
        <div>
          <dt>Surface</dt>
          <dd>{humanSafetySurface(row["surface"])}</dd>
        </div>
        <div>
          <dt>Tool / command</dt>
          <dd className="mono">{formatToolColumn(row)}</dd>
        </div>
        <div>
          <dt>Event source</dt>
          <dd className="mono">{detail || "—"}</dd>
        </div>
        {ruleId && (
          <div>
            <dt>Rule ID</dt>
            <dd className="mono">{ruleId}</dd>
          </div>
        )}
        {targets.length > 0 && (
          <div>
            <dt>Matched targets</dt>
            <dd className="mono">{targets.join(", ")}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
