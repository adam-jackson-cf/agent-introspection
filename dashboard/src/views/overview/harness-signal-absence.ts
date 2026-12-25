import type { Harness, Registry } from "../../contracts";
import { displayHarnessLabel } from "../../components";
import { fmtPct, fmtTokens } from "../../format";

export type SignalId = `${string}.${string}`;

export type SignalAbsence = {
  kind: "not-emitted" | "not-applicable";
  label: "Not emitted" | "N/A";
  note: string;
};

export function harnessSignalAbsence(
  registry: Registry,
  signal: SignalId,
  harness: Harness,
): SignalAbsence | null {
  const entry = registry.support.find(
    (item) => item.signal === signal && item.harness === harness,
  );
  if (!entry) return null;
  if (entry.alignment === "not emitted") {
    return {
      kind: "not-emitted",
      label: "Not emitted",
      note:
        entry.note ||
        `${displayHarnessLabel(harness)} does not emit ${signal}.`,
    };
  }
  if (entry.alignment === "not applicable") {
    return {
      kind: "not-applicable",
      label: "N/A",
      note:
        entry.note ||
        `${signal} is not applicable to ${displayHarnessLabel(harness)}.`,
    };
  }
  return null;
}

export const HARNESS_LENS_COPY = {
  execution: {
    aria: "Harnesses vs themes (tool failure rate vs assistant corrections)",
    xAxis: {
      label: "Tool failure rate (cleaner right →)",
      lowerRight: true,
      format: (v: number) => fmtPct(v),
      readoutFormat: (v: number) => `${fmtPct(v)} tool fail`,
    },
    yAxis: {
      label: "Assistant corrections (cleaner up ↑)",
      higherUp: false,
      format: (v: number) => fmtPct(v),
      readoutFormat: (v: number) => `${fmtPct(v)} corrections`,
    },
    quadrants: {
      topRight: "Exemplars",
      topLeft: "Tool drag",
      bottomRight: "Alignment friction",
      bottomLeft: "Needs intervention",
    },
  },
  context: {
    aria: "Harnesses vs themes (cache cliffs vs tokens per task)",
    xAxis: {
      label: "Cache cliff rate (cleaner right →)",
      lowerRight: true,
      format: (v: number) => fmtPct(v),
      readoutFormat: (v: number) => `${fmtPct(v)} cache cliffs`,
    },
    yAxis: {
      label: "Tokens per task (leaner up ↑)",
      higherUp: false,
      format: (v: number) => fmtTokens(v),
      readoutFormat: (v: number) => `${fmtTokens(v)}/task`,
    },
    quadrants: {
      topRight: "Lean & cached",
      topLeft: "Cache churn",
      bottomRight: "Heavy context",
      bottomLeft: "Needs intervention",
    },
  },
} as const;
