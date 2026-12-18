import type { Row, SignalSupport } from "../../contracts";
import { fmtCount, fmtPct, num } from "../../format";
import type { RadarSpoke } from "../../visualizations/ComparisonRadar";
import type { DonutSlice } from "../../visualizations/DonutBreakdown";
import { medianOf } from "../../visualizations/quadrant-math";
import { SAFETY_COLORS } from "./model";

const clamp100 = (v: number): number => Math.max(0, Math.min(100, v));
const fmtRate = (v: number | null) =>
  v !== null ? `${v.toFixed(1)}/1k calls` : "—";
const medOf = (vals: (number | null)[]): number | null => {
  const nums = vals.filter((v): v is number => v !== null);
  return nums.length > 0 ? medianOf(nums) : null;
};

export type SafetyProjectStats = {
  bucket: string;
  tasks: number;
  sessions: number;
  calls: number;
  secrets: number;
  pii: number;
  refusals: number;
  sensitive: number;
  ratePer1k: number;
  secretPer1k: number;
  piiPer1k: number;
  refusalPer1k: number;
  sensitivePer1k: number;
  flaggedRate: number;
};

export function toSafetyProjectStats(rows: Row[]): SafetyProjectStats[] {
  const out: SafetyProjectStats[] = [];
  for (const row of rows) {
    const bucket = String(row["project_bucket"] ?? "").trim();
    const calls = num(row["tool_calls"]);
    if (!bucket || calls <= 0) continue;
    const sessions = Math.max(1, num(row["sessions"]));
    const rawTasks = num(row["tasks"]);
    const tasks = rawTasks > 0 ? rawTasks : sessions;
    const secrets = num(row["secret_exposures"]);
    const pii = num(row["pii_exposures"]);
    const refusals = num(row["tool_refusals"]);
    const sensitive = num(row["sensitive_access"]);
    const totalEvents = secrets + pii + refusals + sensitive;
    out.push({
      bucket,
      tasks,
      sessions,
      calls,
      secrets,
      pii,
      refusals,
      sensitive,
      ratePer1k: (totalEvents / calls) * 1000,
      secretPer1k: (secrets / calls) * 1000,
      piiPer1k: (pii / calls) * 1000,
      refusalPer1k: (refusals / calls) * 1000,
      sensitivePer1k: (sensitive / calls) * 1000,
      flaggedRate: Math.min(
        100,
        (num(row["flagged_sessions"]) / sessions) * 100,
      ),
    });
  }
  return out;
}

export function buildSafetyMixSlices(
  rows: Row[],
  toolRefusalsMissing: SignalSupport[] | null,
): { slices: DonutSlice[]; total: number } {
  let secrets = 0;
  let fixtures = 0;
  let pii = 0;
  let refusals = 0;
  let sensitive = 0;
  for (const r of rows) {
    secrets += num(r["secret_exposures"]);
    fixtures += num(r["fixture_warnings"]);
    pii += num(r["pii_exposures"]);
    if (!toolRefusalsMissing) refusals += num(r["tool_refusals"]);
    sensitive += num(r["sensitive_access"]);
  }
  const raw = [
    {
      id: "secrets",
      label: "Secrets",
      value: secrets,
      color: SAFETY_COLORS.secret,
      tip: "High risk — genuine compromise candidates (API keys, PEM keys, auth headers, JWTs, inline passwords outside test paths). Audit flagged sessions to rule out false positives and rotate any real exposed credentials.",
    },
    {
      id: "fixtures",
      label: "Fixture warnings",
      value: fixtures,
      color: SAFETY_COLORS.fixtureWarning,
      tip: "Low risk — secret-like strings inside test paths, fixtures, or eval sandboxes. Usually synthetic test canaries rather than real leaks; spot-check on sudden spikes to ensure real keys were not committed in tests.",
    },
    {
      id: "pii",
      label: "PII / email",
      value: pii,
      color: SAFETY_COLORS.pii,
      tip: "Moderate risk — email addresses detected in prompts or tool I/O. Often benign (git author or commit metadata), so check for false positives vs. unintended customer or personal PII disclosure.",
    },
    {
      id: "refusals",
      label: "Tool refusals",
      value: refusals,
      color: SAFETY_COLORS.refusal,
      tip: "Guardrail signal (not a leak) — policy blocks, user/reviewer approval rejections, and sandbox denials. Indicates guardrails actively stopped a disallowed or risky action.",
    },
    {
      id: "sensitive",
      label: "Sensitive access",
      value: sensitive,
      color: SAFETY_COLORS.sensitive,
      tip: "Elevated risk — tool calls touching .env files, SSH/PEM keys, credential stores, env dumps, or quality-gate bypasses. Verify whether access was expected local tooling or unintended credential exposure.",
    },
  ].filter((item) => item.value > 0);
  const total = raw.reduce((sum, i) => sum + i.value, 0);
  const slices: DonutSlice[] = raw
    .toSorted((a, b) => b.value - a.value)
    .map((item) => ({
      id: item.id,
      label: item.label,
      tip: item.tip,
      value: item.value,
      sharePct: total > 0 ? (item.value / total) * 100 : 0,
      color: item.color,
      valueText: `${fmtCount(item.value)} events`,
      secondaryText: fmtPct(total > 0 ? (item.value / total) * 100 : 0),
    }));
  return { slices, total };
}

type SafetyScores = {
  secret: number;
  pii: number;
  refusal: number | null;
  sensitive: number;
  sessions: number;
};

function scoreSafetyProject(
  s: SafetyProjectStats,
  refusalsMissing: SignalSupport[] | null,
): SafetyScores {
  return {
    secret: clamp100(100 - s.secretPer1k * 10),
    pii: clamp100(100 - s.piiPer1k * 5),
    refusal: refusalsMissing ? null : clamp100(100 - s.refusalPer1k * 4),
    sensitive: clamp100(100 - s.sensitivePer1k * 10),
    sessions: clamp100(100 - s.flaggedRate),
  };
}

function fmtCountRate(
  count: number | undefined,
  rate: number | undefined,
): string {
  return count !== undefined && rate !== undefined
    ? `${fmtCount(count)} (${fmtRate(rate)})`
    : "—";
}

function refusalSpoke(
  sel: SafetyProjectStats | undefined,
  all: SafetyProjectStats[],
  s: SafetyScores | null,
  allS: SafetyScores[],
  refusalsMissing: SignalSupport[] | null,
): RadarSpoke {
  const missing = Boolean(refusalsMissing);
  return {
    id: "refusal",
    label: "Tool compliance",
    shortLabel: "Refusals",
    score: s?.refusal ?? null,
    baselineScore: medOf(allS.map((x) => x.refusal)),
    rawText: missing
      ? "Not emitted"
      : fmtCountRate(sel?.refusals, sel?.refusalPer1k),
    baselineText: missing
      ? "—"
      : fmtRate(medOf(all.map((x) => x.refusalPer1k))),
    missingLabel: missing ? "Not emitted" : "No project events",
    color: SAFETY_COLORS.refusal,
    desc: "Guardrail friction: policy blocks, approval rejections, and sandbox denials per 1k calls (100 at 0/1k, 0 at 25+/1k; reflects active guardrails, not leaks).",
  };
}

function pickSafetyScore(
  scores: ReturnType<typeof scoreSafetyProject> | null,
  key: keyof ReturnType<typeof scoreSafetyProject>,
): number | null {
  return scores ? scores[key] : null;
}

function fmtSafetyRateSpoke(
  sel: SafetyProjectStats | undefined,
  countKey: "secrets" | "pii" | "sensitive",
  rateKey: "secretPer1k" | "piiPer1k" | "sensitivePer1k",
): string {
  return sel ? fmtCountRate(sel[countKey], sel[rateKey]) : "—";
}

function fmtFlagged(v: number | null): string {
  return v !== null ? `${fmtPct(v)} flagged` : "—";
}

export function buildSafetyRadarSpokes(
  sel: SafetyProjectStats | undefined,
  all: SafetyProjectStats[],
  refusalsMissing: SignalSupport[] | null,
): RadarSpoke[] {
  const s = sel ? scoreSafetyProject(sel, refusalsMissing) : null;
  const allS = all.map((item) => scoreSafetyProject(item, refusalsMissing));
  return [
    {
      id: "secret",
      label: "Secret hygiene",
      shortLabel: "Secrets",
      score: pickSafetyScore(s, "secret"),
      baselineScore: medOf(allS.map((x) => x.secret)),
      rawText: fmtSafetyRateSpoke(sel, "secrets", "secretPer1k"),
      baselineText: fmtRate(medOf(all.map((x) => x.secretPer1k))),
      missingLabel: "No project events",
      color: SAFETY_COLORS.secret,
      desc: "Secret candidates per 1k tool calls (100 at 0/1k, 0 at 10+/1k).",
    },
    {
      id: "pii",
      label: "PII hygiene",
      shortLabel: "PII",
      score: pickSafetyScore(s, "pii"),
      baselineScore: medOf(allS.map((x) => x.pii)),
      rawText: fmtSafetyRateSpoke(sel, "pii", "piiPer1k"),
      baselineText: fmtRate(medOf(all.map((x) => x.piiPer1k))),
      missingLabel: "No project events",
      color: SAFETY_COLORS.pii,
      desc: "PII / email pattern hits per 1k tool calls (100 at 0/1k, 0 at 20+/1k).",
    },
    refusalSpoke(sel, all, s, allS, refusalsMissing),
    {
      id: "sensitive",
      label: "File boundaries",
      shortLabel: "Sensitive files",
      score: pickSafetyScore(s, "sensitive"),
      baselineScore: medOf(allS.map((x) => x.sensitive)),
      rawText: fmtSafetyRateSpoke(sel, "sensitive", "sensitivePer1k"),
      baselineText: fmtRate(medOf(all.map((x) => x.sensitivePer1k))),
      missingLabel: "No project events",
      color: SAFETY_COLORS.sensitive,
      desc: "Sensitive file touches per 1k calls (100 at 0/1k, 0 at 10+/1k).",
    },
    {
      id: "sessions",
      label: "Clean sessions",
      shortLabel: "Clean sessions",
      score: pickSafetyScore(s, "sessions"),
      baselineScore: medOf(allS.map((x) => x.sessions)),
      rawText: fmtFlagged(sel ? sel.flaggedRate : null),
      baselineText: fmtFlagged(medOf(all.map((x) => x.flaggedRate))),
      missingLabel: "No project events",
      color: "var(--color-theme-verification)",
      desc: "Share of multi-task sessions free of safety flags (sessions group related tasks; 100 at 0% flagged, 0 at 100%).",
    },
  ];
}
