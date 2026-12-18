import {
  cmpCodepoint,
  type StepRecord,
  type VerdictRecord,
} from "./ux_explore_validate";

export interface TrialData {
  path: string;
  persona: string;
  trial: string;
  steps: StepRecord[];
  verdict: VerdictRecord | null;
}

export interface R456Summary {
  r4_gaps_by_page: { page: string; gap_steps: number; personas: string[] }[];
  r4_verdict_missing: [string, number][];
  r5_anchors: { surface: string; personas: string[]; persona_count: number }[];
  r6_untouched_nav: [string, number][];
  r6_untouched_tabs: [string, number][];
  r6_verdict_skipped: [string, number][];
}

interface R456State {
  r4Gaps: Map<string, Map<string, number>>;
  r4VerdictMissing: Map<string, number>;
  r5Anchors: Map<string, Set<string>>;
  untouchedNav: Map<string, number>;
  untouchedTabs: Map<string, number>;
  skippedVerdict: Map<string, number>;
}

export function bump(counter: Map<string, number>, key: string): void {
  counter.set(key, (counter.get(key) ?? 0) + 1);
}

export function sortedCountRecord(
  counter: Map<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of [...counter.keys()].toSorted(cmpCodepoint)) {
    out[key] = counter.get(key) ?? 0;
  }
  return out;
}

function mostCommon(counter: Map<string, number>): [string, number][] {
  return [...counter.entries()].toSorted(
    (a, b) => b[1] - a[1] || cmpCodepoint(a[0], b[0]),
  );
}

function addAnchor(
  map: Map<string, Set<string>>,
  surf: string,
  pid: string,
): void {
  const set = map.get(surf) ?? new Set<string>();
  set.add(pid);
  map.set(surf, set);
}

function collectSeenChrome(steps: readonly StepRecord[]): {
  seenNav: Set<string>;
  seenTabs: Set<string>;
} {
  const seenNav = new Set<string>();
  const seenTabs = new Set<string>();
  for (const step of steps) {
    for (const nav of step.visible_nav) {
      if (nav.trim()) {
        seenNav.add(nav.trim());
      }
    }
    for (const tab of step.visible_tabs) {
      if (tab.trim()) {
        seenTabs.add(`${step.page}>${tab.trim()}`);
      }
    }
  }
  return { seenNav, seenTabs };
}

function collectTrialChrome(
  steps: readonly StepRecord[],
  state: R456State,
): void {
  const visitedPages = new Set(steps.map((s) => s.page.trim().toLowerCase()));
  const visitedAreas = new Set(
    steps.map((s) => s.area.trim().toLowerCase()).filter(Boolean),
  );
  const { seenNav, seenTabs } = collectSeenChrome(steps);
  for (const nav of seenNav) {
    if (!visitedPages.has(nav.toLowerCase())) {
      bump(state.untouchedNav, nav);
    }
  }
  for (const tab of seenTabs) {
    const tabLabel = tab.slice(tab.indexOf(">") + 1).toLowerCase();
    if (!visitedAreas.has(tabLabel) && !visitedPages.has(tabLabel)) {
      bump(state.untouchedTabs, tab);
    }
  }
}

function collectTrialR456(trial: TrialData, state: R456State): void {
  const pid = trial.persona;
  for (const step of trial.steps) {
    if (step.missing.trim()) {
      const pageMap = state.r4Gaps.get(step.page) ?? new Map<string, number>();
      bump(pageMap, pid);
      state.r4Gaps.set(step.page, pageMap);
    }
    if (step.utility === "anchor") {
      const surf = step.area.trim() ? `${step.page} > ${step.area}` : step.page;
      addAnchor(state.r5Anchors, surf, pid);
    }
  }
  collectTrialChrome(trial.steps, state);
  const verdict = trial.verdict;
  if (!verdict) {
    return;
  }
  for (const anchor of verdict.top_anchors) {
    addAnchor(state.r5Anchors, `Verdict > ${anchor}`, pid);
  }
  for (const missing of verdict.top_missing) {
    bump(state.r4VerdictMissing, missing);
  }
  for (const skipped of verdict.unused_or_skipped) {
    bump(state.skippedVerdict, skipped);
  }
}

function sumValues(counter: Map<string, number>): number {
  let total = 0;
  for (const n of counter.values()) {
    total += n;
  }
  return total;
}

export function summarizeR456(trials: readonly TrialData[]): R456Summary {
  const state: R456State = {
    r4Gaps: new Map(),
    r4VerdictMissing: new Map(),
    r5Anchors: new Map(),
    untouchedNav: new Map(),
    untouchedTabs: new Map(),
    skippedVerdict: new Map(),
  };
  for (const trial of trials) {
    collectTrialR456(trial, state);
  }
  const r4GapsByPage = [...state.r4Gaps.entries()]
    .toSorted(
      (a, b) => sumValues(b[1]) - sumValues(a[1]) || cmpCodepoint(a[0], b[0]),
    )
    .map(([page, counts]) => ({
      page,
      gap_steps: sumValues(counts),
      personas: [...counts.keys()].toSorted(cmpCodepoint),
    }));
  const r5Anchors = [...state.r5Anchors.entries()]
    .toSorted((a, b) => b[1].size - a[1].size || cmpCodepoint(a[0], b[0]))
    .map(([surface, pids]) => ({
      surface,
      personas: [...pids].toSorted(cmpCodepoint),
      persona_count: pids.size,
    }));
  return {
    r4_gaps_by_page: r4GapsByPage,
    r4_verdict_missing: mostCommon(state.r4VerdictMissing),
    r5_anchors: r5Anchors,
    r6_untouched_nav: mostCommon(state.untouchedNav),
    r6_untouched_tabs: mostCommon(state.untouchedTabs),
    r6_verdict_skipped: mostCommon(state.skippedVerdict),
  };
}
