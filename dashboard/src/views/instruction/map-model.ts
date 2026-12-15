import { fmtCount, fmtDecimal, fmtPct } from "../../format";
import type { RadarSpoke } from "../../visualizations/ComparisonRadar";
import { medianOf } from "../../visualizations/quadrant-math";

export type InstructionProjectDatum = {
  bucket: string;
  tasks: number;
  loadsPerTask: number | null;
  labelled: number;
  ignoredRate: number | null;
  missedRate: number | null;
  compactions: number;
};

const clamp100 = (v: number): number => Math.max(0, Math.min(100, v));

function scoreProject(item: InstructionProjectDatum, loadCeil: number) {
  const compactionPerTask =
    item.tasks > 0 ? item.compactions / item.tasks : null;
  const coveragePct =
    item.tasks > 0 ? Math.min(100, (item.labelled / item.tasks) * 100) : null;
  return {
    adherence:
      item.ignoredRate !== null ? clamp100(100 - item.ignoredRate * 4) : null,
    recall:
      item.missedRate !== null ? clamp100(100 - item.missedRate * 4) : null,
    leanLoad:
      item.loadsPerTask !== null && loadCeil > 0
        ? clamp100(100 - (item.loadsPerTask / loadCeil) * 100)
        : null,
    stability:
      compactionPerTask !== null
        ? clamp100(100 - compactionPerTask * 100)
        : null,
    coverage: coveragePct !== null ? clamp100(coveragePct) : null,
  };
}

function med(vals: (number | null)[]): number | null {
  const present = vals.filter((v): v is number => v !== null);
  return present.length > 0 ? medianOf(present) : null;
}

function fmtOpt<T>(v: T | null | undefined, fmt: (val: T) => string): string {
  return v !== null && v !== undefined ? fmt(v) : "—";
}

function fmtRateField(
  selected: InstructionProjectDatum | undefined,
  key: "ignoredRate" | "missedRate",
  suffix: string,
): string {
  if (!selected) return "—";
  const rate = selected[key];
  return rate !== null ? `${fmtPct(rate)} ${suffix}` : "Unmeasured";
}

function compactionRate(item: InstructionProjectDatum): number | null {
  return item.tasks > 0 ? item.compactions / item.tasks : null;
}

function labelCoveragePct(item: InstructionProjectDatum): number | null {
  return item.tasks > 0
    ? Math.min(100, (item.labelled / item.tasks) * 100)
    : null;
}

function pickScore(
  scored: ReturnType<typeof scoreProject> | null,
  key: keyof ReturnType<typeof scoreProject>,
): number | null {
  return scored ? scored[key] : null;
}

export function buildInstructionRadarSpokes(
  selected: InstructionProjectDatum | undefined,
  all: InstructionProjectDatum[],
): RadarSpoke[] {
  const loadValues = all
    .map((i) => i.loadsPerTask)
    .filter((v): v is number => v !== null && v > 0);
  const loadCeil = Math.max(4, ...loadValues);
  const scored = selected ? scoreProject(selected, loadCeil) : null;
  const allScores = all.map((i) => scoreProject(i, loadCeil));
  const selComp = selected ? compactionRate(selected) : null;
  const selLoads = selected ? selected.loadsPerTask : null;

  return [
    {
      id: "adherence",
      label: "Rule adherence",
      shortLabel: "Rule adherence",
      score: pickScore(scored, "adherence"),
      baselineScore: med(allScores.map((s) => s.adherence)),
      rawText: fmtRateField(selected, "ignoredRate", "ignored"),
      baselineText: fmtOpt(
        med(all.map((i) => i.ignoredRate)),
        (v) => `${fmtPct(v)} ignored`,
      ),
      missingLabel: "0 labelled",
      color: "var(--color-theme-instruction)",
      desc: "Rule & skill compliance (100 at 0% ignored instructions, 0 at 25%+).",
    },
    {
      id: "recall",
      label: "Context recall",
      shortLabel: "Context recall",
      score: pickScore(scored, "recall"),
      baselineScore: med(allScores.map((s) => s.recall)),
      rawText: fmtRateField(selected, "missedRate", "missed"),
      baselineText: fmtOpt(
        med(all.map((i) => i.missedRate)),
        (v) => `${fmtPct(v)} missed`,
      ),
      missingLabel: "0 labelled",
      color: "var(--color-theme-context)",
      desc: "Prompt & repo context recall (100 at 0% missed context, 0 at 25%+).",
    },
    {
      id: "lean_load",
      label: "Lean loading",
      shortLabel: "Lean loading",
      score: pickScore(scored, "leanLoad"),
      baselineScore: med(allScores.map((s) => s.leanLoad)),
      rawText: fmtOpt(selLoads, (v) => `${fmtDecimal(v, 2)}/task`),
      baselineText: fmtOpt(
        med(all.map((i) => i.loadsPerTask)),
        (v) => `${fmtDecimal(v, 2)}/task`,
      ),
      missingLabel: "No tasks in scope",
      color: "var(--color-theme-cost)",
      desc: "Instruction loads per task relative to peer projects (outward = fewer reloads per task).",
    },
    {
      id: "stability",
      label: "Context stability",
      shortLabel: "Context stability",
      score: pickScore(scored, "stability"),
      baselineScore: med(allScores.map((s) => s.stability)),
      rawText: fmtOpt(selComp, (v) => `${fmtDecimal(v, 2)}/task`),
      baselineText: fmtOpt(
        med(all.map(compactionRate)),
        (v) => `${fmtDecimal(v, 2)}/task`,
      ),
      missingLabel: "No tasks in scope",
      color: "var(--color-theme-verification)",
      desc: "Low context-compaction churn (100 at 0 compactions/task, 0 at 1.0+/task).",
    },
    {
      id: "coverage",
      label: "Label coverage",
      shortLabel: "Label coverage",
      score: pickScore(scored, "coverage"),
      baselineScore: med(allScores.map((s) => s.coverage)),
      rawText: fmtOpt(selected, (s) => `${fmtCount(s.labelled)} labelled`),
      baselineText: fmtOpt(med(all.map(labelCoveragePct)), (v) => fmtPct(v, 0)),
      missingLabel: "No tasks in scope",
      color: "var(--color-theme-tools)",
      desc: "Share of tasks with labelled follow-up prompts (measurement confidence).",
    },
  ];
}
