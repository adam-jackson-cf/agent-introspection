import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  bump,
  sortedCountRecord,
  summarizeR456,
  type R456Summary,
  type TrialData,
} from "./ux_explore_r456";
import {
  RUBRIC_KEYS,
  TRIAL_FILE_RE,
  cmpCodepoint,
  nowUtcIso,
  type RubricKey,
  type StepRecord,
  type VerdictRecord,
} from "./ux_explore_validate";

export interface ScoreStats {
  mean: number | null;
  min: number | null;
  max: number | null;
  n: number;
}

export interface PersonaSummary {
  persona: string;
  trials: number;
  steps: number;
  outcomes: Record<string, number>;
  r1: ScoreStats;
  r2: ScoreStats;
  r3: ScoreStats;
}

export interface PageSummary {
  page: string;
  trials: number;
  steps: number;
  weak_steps: number;
  weak_pct: number;
  r1_mean: number | null;
  r2_mean: number | null;
  r3_mean: number | null;
}

export interface AggregateSummary extends R456Summary {
  schema_version: 1;
  generated_at: string;
  run_dirs: string[];
  total_trials: number;
  persona_count: number;
  step_count: number;
  outcomes: Record<string, number>;
  overall_scores: Record<RubricKey, ScoreStats>;
  personas: PersonaSummary[];
  pages: PageSummary[];
}

function parseTrialMeta(filePath: string): { persona: string; trial: string } {
  const name = basename(filePath);
  const match = TRIAL_FILE_RE.exec(name);
  const persona =
    match?.groups?.["persona"] ?? name.slice(0, -extname(name).length);
  const trial = match?.groups?.["trial"] ? `r${match.groups["trial"]}` : "r1";
  return { persona, trial };
}

function readTrial(filePath: string): TrialData {
  const { persona, trial } = parseTrialMeta(filePath);
  const steps: StepRecord[] = [];
  let verdict: VerdictRecord | null = null;
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const raw = (lines[i] ?? "").trim();
    if (raw.length === 0) {
      continue;
    }
    const item = JSON.parse(raw) as { record_type?: unknown };
    if (item.record_type === "step") {
      steps.push(item as StepRecord);
    } else if (item.record_type === "verdict") {
      verdict = item as VerdictRecord;
    } else {
      throw new Error(
        `${filePath}:${i + 1}: unknown record_type ${JSON.stringify(item.record_type)}`,
      );
    }
  }
  return { path: filePath, persona, trial, steps, verdict };
}

function scoreStats(values: readonly number[]): ScoreStats {
  if (values.length === 0) {
    return { mean: null, min: null, max: null, n: 0 };
  }
  let sum = 0;
  let minVal = values[0] ?? 0;
  let maxVal = values[0] ?? 0;
  for (const v of values) {
    sum += v;
    if (v < minVal) {
      minVal = v;
    }
    if (v > maxVal) {
      maxVal = v;
    }
  }
  return {
    mean: Math.round((sum / values.length) * 100) / 100,
    min: minVal,
    max: maxVal,
    n: values.length,
  };
}

function isWeakStep(step: StepRecord): boolean {
  const lowScore = RUBRIC_KEYS.some((k) => step[k] <= 1);
  return (
    lowScore || step.utility === "confusing" || step.utility === "dead_end"
  );
}

function collectTrials(runDirs: readonly string[]): TrialData[] {
  const trials: TrialData[] = [];
  for (const runDir of runDirs) {
    const entries = readdirSync(runDir)
      .filter((name) => name.endsWith(".jsonl") && TRIAL_FILE_RE.test(name))
      .toSorted(cmpCodepoint);
    for (const name of entries) {
      trials.push(readTrial(join(runDir, name)));
    }
  }
  return trials;
}

function summarizePersonas(trials: readonly TrialData[]): PersonaSummary[] {
  const grouped = new Map<string, TrialData[]>();
  for (const tr of trials) {
    const list = grouped.get(tr.persona) ?? [];
    list.push(tr);
    grouped.set(tr.persona, list);
  }
  const rows: PersonaSummary[] = [];
  for (const pid of [...grouped.keys()].toSorted(cmpCodepoint)) {
    const trs = grouped.get(pid) ?? [];
    const outcomes = new Map<string, number>();
    const steps: StepRecord[] = [];
    for (const tr of trs) {
      if (tr.verdict) {
        bump(outcomes, tr.verdict.task_outcome);
      }
      steps.push(...tr.steps);
    }
    rows.push({
      persona: pid,
      trials: trs.length,
      steps: steps.length,
      outcomes: sortedCountRecord(outcomes),
      r1: scoreStats(steps.map((s) => s.r1_comprehension)),
      r2: scoreStats(steps.map((s) => s.r2_signal_vs_confusion)),
      r3: scoreStats(steps.map((s) => s.r3_task_fit)),
    });
  }
  return rows;
}

function summarizePages(trials: readonly TrialData[]): PageSummary[] {
  const pageSteps = new Map<string, StepRecord[]>();
  const pageTrials = new Map<string, Set<string>>();
  for (const tr of trials) {
    const trialKey = `${tr.persona}:${tr.trial}:${tr.path}`;
    for (const step of tr.steps) {
      const list = pageSteps.get(step.page) ?? [];
      list.push(step);
      pageSteps.set(step.page, list);
      const set = pageTrials.get(step.page) ?? new Set<string>();
      set.add(trialKey);
      pageTrials.set(step.page, set);
    }
  }
  const sortedEntries = [...pageSteps.entries()].toSorted(
    (a, b) => b[1].length - a[1].length || cmpCodepoint(a[0], b[0]),
  );
  return sortedEntries.map(([page, steps]) => {
    const weak = steps.filter((s) => isWeakStep(s)).length;
    return {
      page,
      trials: pageTrials.get(page)?.size ?? 0,
      steps: steps.length,
      weak_steps: weak,
      weak_pct: Math.round((1000 * weak) / steps.length) / 10,
      r1_mean: scoreStats(steps.map((s) => s.r1_comprehension)).mean,
      r2_mean: scoreStats(steps.map((s) => s.r2_signal_vs_confusion)).mean,
      r3_mean: scoreStats(steps.map((s) => s.r3_task_fit)).mean,
    };
  });
}

export function aggregateRuns(
  runDirs: readonly string[],
  outDir: string,
): AggregateSummary {
  const trials = collectTrials(runDirs);
  const allSteps = trials.flatMap((tr) => tr.steps);
  const outcomes = new Map<string, number>();
  for (const tr of trials) {
    if (tr.verdict) {
      bump(outcomes, tr.verdict.task_outcome);
    }
  }
  const summary: AggregateSummary = {
    schema_version: 1,
    generated_at: nowUtcIso(),
    run_dirs: [...runDirs],
    total_trials: trials.length,
    persona_count: new Set(trials.map((tr) => tr.persona)).size,
    step_count: allSteps.length,
    outcomes: sortedCountRecord(outcomes),
    overall_scores: {
      r1_comprehension: scoreStats(allSteps.map((s) => s.r1_comprehension)),
      r2_signal_vs_confusion: scoreStats(
        allSteps.map((s) => s.r2_signal_vs_confusion),
      ),
      r3_task_fit: scoreStats(allSteps.map((s) => s.r3_task_fit)),
    },
    personas: summarizePersonas(trials),
    pages: summarizePages(trials),
    ...summarizeR456(trials),
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, "aggregate.json"),
    `${JSON.stringify(summary, null, 2)}\n`,
    "utf8",
  );
  return summary;
}
