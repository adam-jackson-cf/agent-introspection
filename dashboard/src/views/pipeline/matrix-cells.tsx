import type { ReactNode } from "react";
import type { Harness, Row } from "../../contracts";
import { HoverTip } from "../../components";
import { fmtCount, fmtPct, maybe, num } from "../../format";
import {
  displayHarnessName,
  fmtLag,
  hostParityTone,
  resolveLagSeverity,
  type HarnessCoverageStat,
  type HarnessFreshnessStat,
  type LagSeverity,
} from "./model";

export type MatrixCheckId =
  "coverage" | "parity" | "freshness" | "host_parity" | "hook_otel";

export type MatrixMarkKind =
  "good" | "warning" | "critical" | "no-events" | "na";

export type MatrixLookupMaps = {
  coverageByHarness: Map<Harness, HarnessCoverageStat>;
  parityByHarness: Map<Harness, Row>;
  freshnessByHarness: Map<Harness, HarnessFreshnessStat>;
  hostByHarness: Map<Harness, Row>;
  hookOtelByHarness: Map<Harness, Row>;
  parityWindow: string;
};

export const LAG_SPEC: Record<
  LagSeverity,
  { kind: MatrixMarkKind; mark: string; desc: string }
> = {
  missing: { kind: "critical", mark: "✕", desc: "Missing facts" },
  critical: { kind: "critical", mark: "✕", desc: "Critical (> 6 h lag)" },
  warning: { kind: "warning", mark: "!", desc: "Delayed (> 1 h lag)" },
  healthy: { kind: "good", mark: "✓", desc: "Healthy (<= 1 h lag)" },
};

export function MarkDisc({
  kind,
  glyph,
}: {
  kind: MatrixMarkKind;
  glyph: string;
}) {
  return (
    <span className={`pl-mark-disc pl-mark-${kind}`} aria-hidden="true">
      {glyph}
    </span>
  );
}

export function isHookOtelNotApplicable(row: Row): boolean {
  return (
    num(row["not_applicable"]) === 1 ||
    row["status"] === "not_applicable" ||
    row["parity_applicability"] === "not_applicable" ||
    maybe(row["parity_rate"]) === null
  );
}

type TipAlign = "left" | "center" | "right";

function MatrixCircleButton({
  selected,
  ariaLabel,
  tip,
  align,
  onClick,
  kind,
  glyph,
}: {
  selected: boolean;
  ariaLabel: string;
  tip: ReactNode;
  align: TipAlign;
  onClick: () => void;
  kind: MatrixMarkKind;
  glyph: string;
}) {
  return (
    <HoverTip align={align} underline={false} tip={tip}>
      <button
        type="button"
        className={
          selected
            ? "pl-cell-btn pl-cell-icon-btn is-selected"
            : "pl-cell-btn pl-cell-icon-btn"
        }
        aria-expanded={selected}
        aria-label={ariaLabel}
        onClick={onClick}
      >
        <MarkDisc kind={kind} glyph={glyph} />
      </button>
    </HoverTip>
  );
}

function IdleCircle({
  label,
  detail,
  align,
}: {
  label: string;
  detail: string;
  align: TipAlign;
}) {
  return (
    <HoverTip
      align={align}
      underline={false}
      tip={
        <>
          <strong>{label}</strong> — {detail}
        </>
      }
    >
      <span className="pl-cell-static pl-cell-icon-static" aria-label={label}>
        <MarkDisc kind="na" glyph="·" />
      </span>
    </HoverTip>
  );
}

type CellSpec =
  | { idle: string; detail: string }
  | { kind: MatrixMarkKind; glyph: string; ariaLabel: string; tip: ReactNode };

function coverageSpec(
  harness: Harness,
  label: string,
  maps: MatrixLookupMaps,
): CellSpec {
  const stat = maps.coverageByHarness.get(harness);
  if (!stat || stat.total === 0) {
    return {
      idle: "Idle",
      detail: `No coverage cells recorded for ${label} in this window.`,
    };
  }
  const bad = stat.unexplained > 0;
  const noun = stat.unexplained === 1 ? "cell" : "cells";
  const summary = bad
    ? `${fmtCount(stat.unexplained)} unexplained coverage ${noun}`
    : `${fmtCount(stat.healthy)} of ${fmtCount(stat.applicable)} applicable cells healthy`;
  return {
    kind: bad ? "critical" : "good",
    glyph: bad ? "✕" : "✓",
    ariaLabel: `${label} coverage: ${summary}`,
    tip: (
      <>
        <strong>{label}:</strong> {summary} ({fmtCount(stat.healthy)}/
        {fmtCount(stat.applicable)} applicable healthy). Click for details.
      </>
    ),
  };
}

function paritySpec(
  harness: Harness,
  label: string,
  maps: MatrixLookupMaps,
): CellSpec {
  const row = maps.parityByHarness.get(harness);
  if (!row) {
    return {
      idle: "Idle",
      detail: `No source-parity activity for ${label} (${maps.parityWindow}).`,
    };
  }
  const ok = num(row["ok"]) === 1;
  const body = ok
    ? `Raw telemetry and loaded facts align (${maps.parityWindow}).`
    : `Raw telemetry and loaded facts counts differ (${maps.parityWindow}).`;
  return {
    kind: ok ? "good" : "warning",
    glyph: ok ? "✓" : "!",
    ariaLabel: `${label} source parity: ${ok ? "aligned" : "mismatch"}`,
    tip: (
      <>
        <strong>
          {label} · {ok ? "Match" : "Differs"}:
        </strong>{" "}
        {body} Click for details.
      </>
    ),
  };
}

function freshnessSpec(
  harness: Harness,
  label: string,
  maps: MatrixLookupMaps,
): CellSpec {
  const entry = maps.freshnessByHarness.get(harness);
  if (!entry) {
    return {
      idle: "Idle",
      detail: `No active streams for ${label} in the last 24h.`,
    };
  }
  const spec = LAG_SPEC[resolveLagSeverity(entry)];
  const lagText = entry.missing > 0 ? "No facts" : fmtLag(entry.maxLag);
  return {
    kind: spec.kind,
    glyph: spec.mark,
    ariaLabel: `${label} fact lag: ${lagText} (${spec.desc})`,
    tip: (
      <>
        <strong>
          {label} · {lagText}:
        </strong>{" "}
        {spec.desc}. Click for details.
      </>
    ),
  };
}

const HOST_TONE_SPEC: Record<
  "healthy" | "warning" | "critical" | "neutral",
  { kind: MatrixMarkKind; glyph: string }
> = {
  healthy: { kind: "good", glyph: "✓" },
  warning: { kind: "warning", glyph: "!" },
  critical: { kind: "critical", glyph: "✕" },
  neutral: { kind: "critical", glyph: "✕" },
};

function hostParitySpec(
  harness: Harness,
  label: string,
  maps: MatrixLookupMaps,
): CellSpec {
  const row = maps.hostByHarness.get(harness);
  if (!row || num(row["calls"]) <= 0) {
    return {
      idle: "Idle",
      detail: `No tool calls recorded for ${label} in the selected range.`,
    };
  }
  const rate = maybe(row["fill_rate"]);
  const { kind, glyph } =
    HOST_TONE_SPEC[hostParityTone(rate, row["parity_status"])];
  return {
    kind,
    glyph,
    ariaLabel: `${label} host attribution: ${fmtPct(rate)}`,
    tip: (
      <>
        <strong>
          {label} · {fmtPct(rate)} host attribution:
        </strong>{" "}
        {fmtCount(num(row["calls"]))} tool calls in selected range. Click for
        details.
      </>
    ),
  };
}

function hookOtelSpec(
  harness: Harness,
  label: string,
  maps: MatrixLookupMaps,
): CellSpec {
  const row = maps.hookOtelByHarness.get(harness);
  if (!row) {
    return {
      idle: "Idle",
      detail: `No hook-eligible sessions for ${label} in the selected range.`,
    };
  }
  if (isHookOtelNotApplicable(row)) {
    return { idle: "N/A", detail: `${label} does not emit activity hooks.` };
  }
  const rate = maybe(row["parity_rate"])!;
  const aligned = rate >= 90;
  return {
    kind: aligned ? "good" : "warning",
    glyph: aligned ? "✓" : "!",
    ariaLabel: `${label} hook vs OpenTelemetry parity: ${fmtPct(rate)}`,
    tip: (
      <>
        <strong>
          {label} · {fmtPct(rate)} hook-OTel parity:
        </strong>{" "}
        {aligned ? "Aligned (>= 90%)." : "Below 90% overlap threshold."} Click
        for details.
      </>
    ),
  };
}

const SPEC_BUILDERS: Record<
  MatrixCheckId,
  (harness: Harness, label: string, maps: MatrixLookupMaps) => CellSpec
> = {
  coverage: coverageSpec,
  parity: paritySpec,
  freshness: freshnessSpec,
  host_parity: hostParitySpec,
  hook_otel: hookOtelSpec,
};

export function renderMatrixCell(args: {
  check: MatrixCheckId;
  harness: Harness;
  maps: MatrixLookupMaps;
  selected: boolean;
  align: TipAlign;
  onToggle: () => void;
}) {
  const spec = SPEC_BUILDERS[args.check](
    args.harness,
    displayHarnessName(args.harness),
    args.maps,
  );
  if ("idle" in spec) {
    return (
      <IdleCircle label={spec.idle} detail={spec.detail} align={args.align} />
    );
  }
  return (
    <MatrixCircleButton
      selected={args.selected}
      align={args.align}
      ariaLabel={spec.ariaLabel}
      kind={spec.kind}
      glyph={spec.glyph}
      tip={spec.tip}
      onClick={args.onToggle}
    />
  );
}
