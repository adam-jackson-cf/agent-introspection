import { describe, expect, test } from "bun:test";
import {
  buildOverviewHighlights,
  buildThemePockets,
  type PocketSpec,
} from "./theme-pockets";
import { overviewThemePocketsQuery } from "./views";

const SPECS: readonly PocketSpec[] = [
  {
    themeId: "TH-03",
    metric: "failure_rate",
    alias: "th03",
    denUnit: "tool calls",
  },
  {
    themeId: "TH-09",
    metric: "errored_token_share",
    alias: "th09",
    denUnit: "tokens",
  },
];

describe("buildThemePockets", () => {
  test("classifies spread, tie-breaks deterministically by larger den then alphabetical, and ignores empty buckets", () => {
    const [th03] = buildThemePockets(
      [
        { project_bucket: "", tasks: 50, th03_num: 10, th03_den: 50 },
        { project_bucket: "zebra", tasks: 20, th03_num: 0, th03_den: 20 },
        { project_bucket: "alpha", tasks: 20, th03_num: 0, th03_den: 40 },
        { project_bucket: "beta", tasks: 20, th03_num: 4, th03_den: 20 },
        { project_bucket: "tiny", tasks: 5, th03_num: 3, th03_den: 5 },
      ],
      [SPECS[0]!],
      10,
    );
    expect(th03).toMatchObject({
      theme_id: "TH-03",
      pocket_state: "spread",
      qualifying_projects: 3,
      projects_above_best: 1,
      spread_pp: 20,
      excluded_num: 3,
      excluded_projects: 1,
      best_bucket: "alpha",
      best_rate: 0,
      best_den: 40,
      worst_bucket: "beta",
      worst_rate: 20,
      worst_den: 20,
    });
  });

  test("returns uniform when >= 2 qualifying projects share identical rate, preserving excluded_num", () => {
    const [th03] = buildThemePockets(
      [
        { project_bucket: "repo-a", tasks: 20, th03_num: 0, th03_den: 30 },
        { project_bucket: "repo-b", tasks: 25, th03_num: 0, th03_den: 40 },
        { project_bucket: "small-repo", tasks: 3, th03_num: 2, th03_den: 5 },
      ],
      [SPECS[0]!],
      10,
    );
    expect(th03).toMatchObject({
      pocket_state: "uniform",
      uniform_rate: 0,
      qualifying_projects: 2,
      excluded_num: 2,
      excluded_projects: 1,
      best_bucket: "repo-b",
      best_rate: 0,
      worst_bucket: null,
    });
  });

  test("returns single when only 1 project meets minDen, and empty when 0 meet minDen", () => {
    const [single] = buildThemePockets(
      [
        { project_bucket: "solo", tasks: 12, th03_num: 2, th03_den: 20 },
        { project_bucket: "tiny", tasks: 4, th03_num: 1, th03_den: 4 },
      ],
      [SPECS[0]!],
      10,
    );
    expect(single).toMatchObject({
      pocket_state: "single",
      qualifying_projects: 1,
      best_bucket: "solo",
      best_rate: 10,
      worst_bucket: null,
    });

    const [empty] = buildThemePockets(
      [{ project_bucket: "tiny", tasks: 4, th03_num: 1, th03_den: 4 }],
      [SPECS[0]!],
      10,
    );
    expect(empty).toMatchObject({
      pocket_state: "empty",
      qualifying_projects: 0,
      excluded_num: 1,
      excluded_projects: 1,
    });
  });

  test("gates token-denominated TH-09 by tasks >= 10 instead of token count", () => {
    const [th09] = buildThemePockets(
      [
        {
          project_bucket: "few-tasks-huge-tokens",
          tasks: 3,
          th09_num: 500_000,
          th09_den: 1_000_000,
        },
        {
          project_bucket: "clean-repo",
          tasks: 15,
          th09_num: 0,
          th09_den: 500_000,
        },
        {
          project_bucket: "noisy-repo",
          tasks: 12,
          th09_num: 100_000,
          th09_den: 500_000,
        },
      ],
      [SPECS[1]!],
      10,
    );
    expect(th09).toMatchObject({
      pocket_state: "spread",
      min_unit: "tasks",
      qualifying_projects: 2,
      excluded_projects: 1,
      best_bucket: "clean-repo",
      best_rate: 0,
      worst_bucket: "noisy-repo",
      worst_rate: 20,
    });
  });

  test("overviewThemePocketsQuery supports calendar and per-theme active-day ranking over daily_anchor_rollups FINAL", () => {
    const cal = overviewThemePocketsQuery("calendar");
    const act = overviewThemePocketsQuery("active");
    expect(cal).toContain("FROM introspection.daily_anchor_rollups AS r FINAL");
    expect(cal).toContain("GROUP BY r.date, r.project_bucket");
    expect(cal).toContain("GROUP BY dm.project_bucket");
    expect(act).toContain("daily_ranks AS (");
    expect(act).toContain(
      "PARTITION BY (d.th07_den > 0) ORDER BY d.date DESC) <= 14",
    );
    expect(act).toContain(
      "toFloat64(sumIf(p.th07_num, dr.th07_recent)) AS th07_num",
    );
    expect(act).toContain("th06_den > 0");
  });

  test("buildOverviewHighlights selects server-owned attention, win, and replication opportunity", () => {
    const highlights = buildOverviewHighlights(
      [
        {
          theme_id: "TH-07",
          view: "friction",
          trend_state: "episodic_spike",
          recent_rate: 13.9,
          prior_rate: 7.5,
          den_unit: "labelled prompts",
        },
        {
          theme_id: "TH-02",
          view: "instruction",
          trend_state: "improving_resolved",
          recent_rate: 2.0,
          prior_rate: 24.9,
          den_unit: "labelled prompts",
        },
        {
          theme_id: "TH-05",
          view: "context",
          trend_state: "improving_partial",
          recent_rate: 6.7,
          prior_rate: 13.0,
          den_unit: "tasks",
        },
      ],
      [
        {
          theme_id: "TH-07",
          pocket_state: "spread",
          best_bucket: "agent-introspection",
          best_rate: 0,
          worst_bucket: "dot-agents",
          worst_rate: 21.2,
          qualifying_projects: 6,
          projects_above_best: 5,
          spread_pp: 21.2,
        },
        {
          theme_id: "TH-05",
          pocket_state: "spread",
          best_bucket: "scout",
          best_rate: 0,
          worst_bucket: "pr-lander",
          worst_rate: 15.4,
          qualifying_projects: 10,
          projects_above_best: 9,
          spread_pp: 15.4,
        },
      ],
      [],
    );
    expect(highlights).toHaveLength(3);
    expect(highlights[0]).toMatchObject({
      kind: "attention",
      theme_id: "TH-07",
      trend_state: "episodic_spike",
      worst_bucket: "dot-agents",
    });
    expect(highlights[1]).toMatchObject({
      kind: "win",
      theme_id: "TH-02",
      trend_state: "improving_resolved",
    });
    expect(highlights[2]).toMatchObject({
      kind: "opportunity",
      theme_id: "TH-05",
      best_bucket: "scout",
      projects_above_best: 9,
    });
  });

  test("buildOverviewHighlights yields no calm highlights when every theme lacks history", () => {
    const highlights = buildOverviewHighlights(
      [
        { theme_id: "TH-07", trend_state: "insufficient_history" },
        { theme_id: "TH-02", trend_state: "insufficient_history" },
      ],
      [],
      [],
    );
    expect(highlights).toEqual([]);
  });
});
