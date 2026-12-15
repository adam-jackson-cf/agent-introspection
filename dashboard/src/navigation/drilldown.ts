import type { Filters, ViewId } from "../contracts";
export { readUrlParam, useSyncUrlParam } from "./arrival-focus";

export type DrilldownQuery = Record<string, string | undefined>;

const THEME_ID_DESTINATIONS: Record<string, DrilldownQuery> = {
  "TH-01": { tab: "guardrails", sub: "abandoned", focus: "verif-guardrails" },
  "TH-02": { tab: "compliance", focus: "instr-daily-compliance" },
  "TH-03": { tab: "errors", focus: "tools-error-share" },
  "TH-04": { tab: "daily", focus: "models-daily-reliability" },
  "TH-05": { tab: "daily", focus: "context-daily-cache" },
  "TH-06": { tab: "daily", focus: "models-daily-reliability" },
  "TH-07": { tab: "trends", focus: "friction-daily-rates" },
  "TH-09": { tab: "daily", focus: "cost-daily-shares" },
  "TH-10": { tab: "guardrails", sub: "bypasses", focus: "verif-guardrails" },
  "TH-11": { tab: "errors", focus: "tools-error-share" },
  "TH-12": { tab: "jev", focus: "jev-judgments" },
  "TH-13": { tab: "trends", focus: "safety-daily-exposures" },
};

const DRIVER_DESTINATIONS: Record<
  string,
  { view: ViewId; query: DrilldownQuery }
> = {
  "cache-cliffs": {
    view: "context",
    query: { tab: "daily", focus: "context-daily-cache" },
  },
  subagents: {
    view: "models",
    query: { tab: "orchestration", focus: "models-delegation" },
  },
  compactions: {
    view: "context",
    query: { tab: "daily", focus: "context-daily-volume" },
  },
  instructions: {
    view: "instruction",
    query: { tab: "targets", focus: "instr-load-mix" },
  },
  corrections: {
    view: "friction",
    query: { tab: "attribution", focus: "friction-targets" },
  },
  recovery: {
    view: "tools",
    query: { tab: "errors", focus: "tools-error-share" },
  },
  verification: {
    view: "verification",
    query: { tab: "guardrails", sub: "kinds", focus: "verif-guardrails" },
  },
  errored: {
    view: "cost",
    query: { tab: "daily", focus: "cost-daily-shares" },
  },
};

const PILLAR_DESTINATIONS: Record<string, DrilldownQuery> = {
  verification: { tab: "projects", focus: "verif-projects" },
  instruction: { tab: "projects", focus: "instr-projects" },
  tools: { tab: "errors", focus: "tools-error-share" },
  context: { tab: "models", focus: "context-models" },
  friction: { tab: "trends", focus: "friction-daily-rates" },
  cost: { tab: "breakdown", focus: "cost-breakdown" },
};

export function themeDrilldownQuery(themeId: string): DrilldownQuery {
  return THEME_ID_DESTINATIONS[themeId] ?? {};
}

export function driverDrilldown(
  driverId: string,
  fallbackView: ViewId,
): { view: ViewId; query: DrilldownQuery } {
  return DRIVER_DESTINATIONS[driverId] ?? { view: fallbackView, query: {} };
}

export function pillarDrilldownQuery(pillarId: string): DrilldownQuery {
  return PILLAR_DESTINATIONS[pillarId] ?? {};
}

const NON_CODE_BUCKET_PREFIXES = [
  "eval:",
  "bot:",
  "docs:",
  "scratch:",
  "personal:",
  "memory:",
  "unattributed",
];

export function mergeDrilldownFilters(
  current: Filters,
  patch?: Partial<Filters>,
): Filters {
  if (!patch) return current;
  const merged: Filters = { ...current, ...patch };
  if (
    patch.project_bucket &&
    !patch.bucket_class &&
    current.bucket_class &&
    current.bucket_class !== "all"
  ) {
    const isNonCode = NON_CODE_BUCKET_PREFIXES.some((p) =>
      patch.project_bucket!.startsWith(p),
    );
    if (isNonCode || current.bucket_class !== "code_generation") {
      merged.bucket_class = "all";
    }
  }
  return merged;
}
