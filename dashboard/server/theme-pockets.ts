import type { Row } from "../src/contracts";

export const POCKET_MIN_DEN = 10;

export type PocketSpec = {
  themeId: string;
  metric: string;
  alias: string;
  denUnit: string;
};

type ProjectMetric = {
  bucket: string;
  num: number;
  den: number;
  rate: number;
};

const toNum = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const qualifies = (
  tasks: number,
  den: number,
  denUnit: string,
  minDen: number,
): boolean =>
  denUnit === "tokens" ? tasks >= minDen && den > 0 : den >= minDen;

const compareBest = (a: ProjectMetric, b: ProjectMetric): number =>
  a.rate - b.rate || b.den - a.den || a.bucket.localeCompare(b.bucket);

const compareWorst = (a: ProjectMetric, b: ProjectMetric): number =>
  b.rate - a.rate || b.den - a.den || a.bucket.localeCompare(b.bucket);

function partitionProjects(
  rows: Row[],
  spec: PocketSpec,
  minDen: number,
): {
  qualified: ProjectMetric[];
  excludedNum: number;
  excludedProjects: number;
} {
  const qualified: ProjectMetric[] = [];
  let excludedNum = 0;
  let excludedProjects = 0;
  for (const row of rows) {
    const bucket = String(row["project_bucket"] ?? "").trim();
    if (!bucket) continue;
    const tasks = toNum(row["tasks"]);
    const num = toNum(row[`${spec.alias}_num`]);
    const den = toNum(row[`${spec.alias}_den`]);
    if (den <= 0) continue;
    if (qualifies(tasks, den, spec.denUnit, minDen)) {
      qualified.push({ bucket, num, den, rate: (100 * num) / den });
    } else {
      excludedNum += num;
      excludedProjects += 1;
    }
  }
  return { qualified, excludedNum, excludedProjects };
}

function summarizePocket(spec: PocketSpec, rows: Row[], minDen: number): Row {
  const { qualified, excludedNum, excludedProjects } = partitionProjects(
    rows,
    spec,
    minDen,
  );
  const base: Row = {
    theme_id: spec.themeId,
    metric: spec.metric,
    den_unit: spec.denUnit,
    min_den: minDen,
    min_unit: spec.denUnit === "tokens" ? "tasks" : spec.denUnit,
    qualifying_projects: qualified.length,
    projects_above_best: 0,
    spread_pp: 0,
    excluded_num: excludedNum,
    excluded_projects: excludedProjects,
    pocket_state: "empty",
    uniform_rate: null,
    best_bucket: null,
    best_rate: null,
    best_num: null,
    best_den: null,
    worst_bucket: null,
    worst_rate: null,
    worst_num: null,
    worst_den: null,
  };
  if (qualified.length === 0) return base;
  if (qualified.length === 1) {
    const only = qualified[0]!;
    return {
      ...base,
      pocket_state: "single",
      best_bucket: only.bucket,
      best_rate: only.rate,
      best_num: only.num,
      best_den: only.den,
    };
  }
  const best = qualified.toSorted(compareBest)[0]!;
  const worst = qualified.toSorted(compareWorst)[0]!;
  if (worst.rate <= best.rate) {
    return {
      ...base,
      pocket_state: "uniform",
      uniform_rate: best.rate,
      best_bucket: best.bucket,
      best_rate: best.rate,
      best_num: best.num,
      best_den: best.den,
    };
  }
  const projectsAboveBest = qualified.filter(
    (entry) => entry.rate > best.rate,
  ).length;
  return {
    ...base,
    pocket_state: "spread",
    projects_above_best: projectsAboveBest,
    spread_pp: worst.rate - best.rate,
    best_bucket: best.bucket,
    best_rate: best.rate,
    best_num: best.num,
    best_den: best.den,
    worst_bucket: worst.bucket,
    worst_rate: worst.rate,
    worst_num: worst.num,
    worst_den: worst.den,
  };
}

export function buildThemePockets(
  rows: Row[],
  specs: readonly PocketSpec[],
  minDen: number = POCKET_MIN_DEN,
): Row[] {
  return specs.map((spec) => summarizePocket(spec, rows, minDen));
}

const numOrNull = (val: unknown): number | null => {
  if (val === null || val === undefined || val === "") return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
};

const themeUrgency = (state: string): number => {
  if (state === "worsening_emerging") return 0;
  if (state === "episodic_spike") return 1;
  return 9;
};

function highlightPocketFields(pocket: Row | undefined): Row {
  if (!pocket) {
    return {
      pocket_state: "empty",
      best_bucket: null,
      best_rate: null,
      worst_bucket: null,
      worst_rate: null,
      qualifying_projects: 0,
      projects_above_best: 0,
      spread_pp: null,
    };
  }
  return {
    pocket_state: String(pocket["pocket_state"] ?? "empty"),
    best_bucket: pocket["best_bucket"] ?? null,
    best_rate: numOrNull(pocket["best_rate"]),
    worst_bucket: pocket["worst_bucket"] ?? null,
    worst_rate: numOrNull(pocket["worst_rate"]),
    qualifying_projects: Number(pocket["qualifying_projects"] ?? 0),
    projects_above_best: Number(pocket["projects_above_best"] ?? 0),
    spread_pp: numOrNull(pocket["spread_pp"]),
  };
}

function highlightFromTheme(
  kind: "attention" | "win" | "opportunity",
  theme: Row,
  pocket: Row | undefined,
): Row {
  return {
    kind,
    target_kind: "theme",
    theme_id: String(theme["theme_id"] ?? ""),
    view: String(theme["view"] ?? "overview"),
    trend_state: String(theme["trend_state"] ?? "persistent_flat"),
    recent_rate: numOrNull(theme["recent_rate"]),
    prior_rate: numOrNull(theme["prior_rate"]),
    recent_den: numOrNull(theme["recent_den"]),
    den_unit: String(theme["den_unit"] ?? "tasks"),
    ...highlightPocketFields(pocket),
  };
}

function pickAttentionRow(
  themeHealth: Row[],
  pocketByTheme: Map<string, Row>,
  trends: Row[],
): Row {
  const activeThemes = themeHealth
    .filter((r) => themeUrgency(String(r["trend_state"] ?? "")) < 2)
    .toSorted((a, b) => {
      const u =
        themeUrgency(String(a["trend_state"] ?? "")) -
        themeUrgency(String(b["trend_state"] ?? ""));
      if (u !== 0) return u;
      return (
        (numOrNull(b["recent_rate"]) ?? 0) - (numOrNull(a["recent_rate"]) ?? 0)
      );
    });
  if (activeThemes[0]) {
    const id = String(activeThemes[0]["theme_id"] ?? "");
    return highlightFromTheme(
      "attention",
      activeThemes[0],
      pocketByTheme.get(id),
    );
  }
  const badProject = trends.find((r) => {
    const s = String(r["trend_state"] ?? "");
    return s === "worsening_emerging" || s === "episodic_spike";
  });
  if (badProject) {
    return {
      kind: "attention",
      target_kind: "project",
      project_bucket: String(badProject["project_bucket"] ?? ""),
      view: "tools",
      trend_state: String(badProject["trend_state"] ?? "worsening_emerging"),
      recent_rate: numOrNull(badProject["recent_failure_rate"]),
      prior_rate: numOrNull(badProject["prior_failure_rate"]),
      den_unit: "explicit calls",
    };
  }
  return {
    kind: "attention",
    target_kind: "calm",
    trend_state: "persistent_flat",
  };
}

function pickWinRow(themeHealth: Row[], pocketByTheme: Map<string, Row>): Row {
  const winners = themeHealth
    .filter((r) => {
      const s = String(r["trend_state"] ?? "");
      return s === "improving_resolved" || s === "improving_partial";
    })
    .toSorted((a, b) => {
      const dropB =
        (numOrNull(b["prior_rate"]) ?? 0) - (numOrNull(b["recent_rate"]) ?? 0);
      const dropA =
        (numOrNull(a["prior_rate"]) ?? 0) - (numOrNull(a["recent_rate"]) ?? 0);
      return dropB - dropA;
    });
  if (!winners[0]) {
    return { kind: "win", target_kind: "calm", trend_state: "persistent_flat" };
  }
  const id = String(winners[0]["theme_id"] ?? "");
  return highlightFromTheme("win", winners[0], pocketByTheme.get(id));
}

function pickOpportunityRow(
  themeHealth: Row[],
  pocketByTheme: Map<string, Row>,
  excludeThemeId: string,
): Row {
  const spreads = themeHealth
    .map((theme) => {
      const id = String(theme["theme_id"] ?? "");
      const pocket = pocketByTheme.get(id);
      if (!pocket || pocket["pocket_state"] !== "spread") return null;
      const spread = numOrNull(pocket["spread_pp"]) ?? 0;
      return { theme, pocket, id, spread };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .toSorted((a, b) => b.spread - a.spread);
  const chosen = spreads.find((x) => x.id !== excludeThemeId) ?? spreads[0];
  if (!chosen) {
    return {
      kind: "opportunity",
      target_kind: "calm",
      trend_state: "persistent_flat",
    };
  }
  return highlightFromTheme("opportunity", chosen.theme, chosen.pocket);
}

export function buildOverviewHighlights(
  themeHealth: Row[],
  themePockets: Row[],
  trends: Row[],
): Row[] {
  const hasClassifiedTheme = themeHealth.some(
    (r) => r["trend_state"] !== "insufficient_history",
  );
  if (!hasClassifiedTheme) return [];
  const pocketByTheme = new Map(
    themePockets.map((row) => [String(row["theme_id"] ?? ""), row]),
  );
  const attention = pickAttentionRow(themeHealth, pocketByTheme, trends);
  const excludeId =
    attention["target_kind"] === "theme"
      ? String(attention["theme_id"] ?? "")
      : "";
  const win = pickWinRow(themeHealth, pocketByTheme);
  const opportunity = pickOpportunityRow(themeHealth, pocketByTheme, excludeId);
  return [attention, win, opportunity];
}
