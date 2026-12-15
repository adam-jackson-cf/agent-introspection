import type { Row } from "../../contracts";
import { fmtCount, fmtPct, fmtSeconds, maybe, num } from "../../format";
import type { RadarSpoke } from "../../visualizations/ComparisonRadar";
import { medianOf } from "../../visualizations/quadrant-math";

const clamp100 = (v: number): number => Math.max(0, Math.min(100, v));

export type VerifProjectStats = {
  bucket: string;
  tasks: number;
  edited: number;
  verifyRate: number | null;
  abandonedRate: number | null;
  bypassRate: number | null;
  policyRate: number | null;
  verifySharePct: number | null;
  verifySec: number;
  abandonedCount: number;
  bypassCount: number;
  policyCount: number;
  riskRate: number;
};

export function toVerifProjectStats(rows: Row[]): VerifProjectStats[] {
  const out: VerifProjectStats[] = [];
  for (const row of rows) {
    const bucket = String(row["project_bucket"] ?? "").trim();
    if (!bucket) continue;
    const edited = num(row["edited_source_tasks"]);
    const tasks = Math.max(edited, num(row["tasks"]));
    if (tasks <= 0) continue;
    const abandonedCount = num(
      row["abandoned_red_verify"] ?? row["abandoned_red_verify_tasks"],
    );
    const bypassTasks = num(row["gate_bypass_tasks"] ?? row["gate_bypasses"]);
    const bypassCount = num(row["gate_bypasses"]);
    const policyCount = num(row["policy_blocked_calls"]);
    const verifySec = num(row["verify_duration_s"]);
    const taskSec = num(row["duration_seconds"]);
    out.push({
      bucket,
      tasks,
      edited,
      verifyRate: edited > 0 ? maybe(row["verify_rate"]) : null,
      abandonedRate: Math.min(100, (abandonedCount / tasks) * 100),
      bypassRate: Math.min(100, (bypassTasks / tasks) * 100),
      policyRate: (policyCount / tasks) * 100,
      verifySharePct:
        taskSec > 0 && verifySec > 0
          ? Math.min(100, (verifySec / taskSec) * 100)
          : null,
      verifySec,
      abandonedCount,
      bypassCount,
      policyCount,
      riskRate: Math.min(100, ((abandonedCount + bypassTasks) / tasks) * 100),
    });
  }
  return out;
}

function scoreStats(s: VerifProjectStats) {
  return {
    verified: s.verifyRate !== null ? clamp100(s.verifyRate) : null,
    cleanFinish:
      s.abandonedRate !== null ? clamp100(100 - s.abandonedRate * 5) : null,
    gateDiscipline:
      s.bypassRate !== null ? clamp100(100 - s.bypassRate * 10) : null,
    policyClean:
      s.policyRate !== null ? clamp100(100 - s.policyRate * 10) : null,
    verifySpeed:
      s.verifySharePct !== null ? clamp100(100 - s.verifySharePct * 2) : null,
  };
}

function med(vals: (number | null)[]): number | null {
  const present = vals.filter((v): v is number => v !== null);
  return present.length > 0 ? medianOf(present) : null;
}

function fmtOpt<T>(v: T | null | undefined, fmt: (val: T) => string): string {
  return v !== null && v !== undefined ? fmt(v) : "—";
}

function fmtVerifySpeed(s: VerifProjectStats | undefined): string {
  if (!s) return "—";
  return s.verifySharePct !== null
    ? `${fmtPct(s.verifySharePct)} wall`
    : fmtSeconds(s.verifySec);
}

function pickScore(
  scored: ReturnType<typeof scoreStats> | null,
  key: keyof ReturnType<typeof scoreStats>,
): number | null {
  return scored ? scored[key] : null;
}

export function buildVerifRadarSpokes(
  selected: VerifProjectStats | undefined,
  all: VerifProjectStats[],
): RadarSpoke[] {
  const scored = selected ? scoreStats(selected) : null;
  const allScores = all.map(scoreStats);
  return [
    {
      id: "verified",
      label: "Verified after edit",
      shortLabel: "Verified",
      score: pickScore(scored, "verified"),
      baselineScore: med(allScores.map((s) => s.verified)),
      rawText: fmtOpt(selected, (s) => fmtPct(s.verifyRate)),
      baselineText: fmtPct(med(all.map((s) => s.verifyRate))),
      missingLabel: "0 edited tasks",
      color: "var(--color-theme-verification)",
      desc: "Share of source-editing tasks verified green after final edit (outward = higher compliance).",
    },
    {
      id: "clean_finish",
      label: "Clean finish",
      shortLabel: "Clean finish",
      score: pickScore(scored, "cleanFinish"),
      baselineScore: med(allScores.map((s) => s.cleanFinish)),
      rawText: fmtOpt(selected, (s) => `${fmtPct(s.abandonedRate)} red`),
      baselineText: fmtOpt(
        med(all.map((s) => s.abandonedRate)),
        (v) => `${fmtPct(v)} red`,
      ),
      missingLabel: "No tasks in scope",
      color: "var(--color-theme-friction)",
      desc: "Tasks finishing without an abandoned red verification check (100 at 0%, 0 at 20%+).",
    },
    {
      id: "gate_discipline",
      label: "Gate discipline",
      shortLabel: "Gate discipline",
      score: pickScore(scored, "gateDiscipline"),
      baselineScore: med(allScores.map((s) => s.gateDiscipline)),
      rawText: fmtOpt(selected, (s) => `${fmtCount(s.bypassCount)} bypass`),
      baselineText: fmtOpt(
        med(all.map((s) => s.bypassRate)),
        (v) => `${fmtPct(v)}/task`,
      ),
      missingLabel: "No tasks in scope",
      color: "var(--color-theme-safety)",
      desc: "Pre-commit and quality-gate adherence without --no-verify bypasses (100 at 0%, 0 at 10%+).",
    },
    {
      id: "policy_clean",
      label: "Policy clean",
      shortLabel: "Policy clean",
      score: pickScore(scored, "policyClean"),
      baselineScore: med(allScores.map((s) => s.policyClean)),
      rawText: fmtOpt(selected, (s) => `${fmtCount(s.policyCount)} denied`),
      baselineText: fmtOpt(
        med(all.map((s) => s.policyRate)),
        (v) => `${v.toFixed(1)}/100t`,
      ),
      missingLabel: "No tasks in scope",
      color: "var(--color-theme-instruction)",
      desc: "Policy-denied tool calls per 100 tasks (100 at 0, 0 at 10+/100 tasks).",
    },
    {
      id: "verify_speed",
      label: "Verify efficiency",
      shortLabel: "Verify speed",
      score: pickScore(scored, "verifySpeed"),
      baselineScore: med(allScores.map((s) => s.verifySpeed)),
      rawText: fmtVerifySpeed(selected),
      baselineText: fmtOpt(
        med(all.map((s) => s.verifySharePct)),
        (v) => `${fmtPct(v)} wall`,
      ),
      missingLabel: "No timed checks",
      color: "var(--color-theme-cost)",
      desc: "Lean verification runtime relative to total task wall time (100 at 0%, 0 at 50%+).",
    },
  ];
}
