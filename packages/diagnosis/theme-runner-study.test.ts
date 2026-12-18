/**
 * End-to-end tests for `theme-runner`, `study`, and `cli/diagnose`
 * using mocked ClickHouse runners and a synthetic git repo.
 */

import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { EXIT_VALIDATION, buildParser, main } from "../cli/app";
import { defaultCliContext } from "../cli/context";
import { diagnoseCommand } from "../cli/diagnose";
import { JevUnavailableError } from "../facts/classify";
import * as study from "./study";
import {
  buildMockDataset,
  makeSqlRouter,
  makeTempRepo,
} from "./theme-runner-study-fixtures";

const makeMockFetch =
  (sqlRouter: (sql: string) => Promise<string>) =>
  async (_input: string | URL, init?: RequestInit) =>
    new Response(
      await sqlRouter(typeof init?.body === "string" ? init.body : ""),
      { status: 200 },
    );

const emptySqlRun = async (): Promise<string> => "";

describe("theme-runner and study end-to-end", () => {
  test("themePackets + study.extract + extract_jsons dir + portfolio + jevRunner work deterministically", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ai-theme-runner-test-"));
    try {
      const repo = makeTempRepo(tmp);
      const extDirTs = join(tmp, "ext-ts");
      mkdirSync(extDirTs, { recursive: true });
      const data = buildMockDataset();

      const tsExtract = await study.extract(repo, {
        bucket: "demo-repo",
        until: "2026-06-16T00:00:00Z",
        run: null,
      });
      expect(tsExtract.project_bucket).toBe("demo-repo");
      expect(tsExtract.git.commits).toHaveLength(1);
      writeFileSync(
        join(extDirTs, "demo-repo.json"),
        JSON.stringify(tsExtract),
        "utf8",
      );
      const opts = {
        bucket: "demo-repo",
        days: 90,
        recentDays: 14,
        priorDays: 42,
        windowMode: "calendar",
        asOf: "2026-06-16",
        extractJsons: [extDirTs],
        jevRunner: async (actionId: string, items: readonly unknown[]) => ({
          action_id: actionId,
          evaluated: items.length,
          status: "ok",
        }),
        portfolio: true,
      };
      const tsThemes = await study.themePackets(makeSqlRouter(data), opts);
      const packets = tsThemes.packets["demo-repo"]!;
      expect(packets).toHaveLength(13);
      expect(tsThemes.portfolio_theme_health).toHaveLength(12);
      expect(await study.themePackets(makeSqlRouter(data), opts)).toEqual(
        tsThemes,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("validates options and dispatches CLI diagnose subcommands cleanly", async () => {
    await expect(
      study.themePackets(emptySqlRun, { windowMode: "bad" }),
    ).rejects.toThrow("window_mode");
    await expect(
      study.themePackets(emptySqlRun, { safetyTier: "bad" }),
    ).rejects.toThrow("unknown safety_tier");
    await expect(
      study.themePackets(emptySqlRun, { themeIds: ["TH-99"] }),
    ).rejects.toThrow("unknown theme_id");

    const tmp = mkdtempSync(join(tmpdir(), "ai-cli-diag-test-"));
    try {
      const repo = makeTempRepo(tmp);
      const outPath = join(tmp, "out", "extract.json");
      const cfgPath = join(tmp, "config.toml");
      writeFileSync(
        cfgPath,
        '[signoz]\nclickhouse_url = "http://127.0.0.1:8123"\n[labels]\ntypesafe_key_command = ["echo", "fake-key"]\n',
        "utf8",
      );
      const stdout: string[] = [];
      const code = await main(
        [
          "diagnose",
          "extract",
          "--offline",
          "--repo",
          repo,
          "--bucket",
          "demo-repo",
          "--until",
          "2026-06-16T00:00:00Z",
          "--output",
          outPath,
        ],
        { stdout: (l) => stdout.push(l), diagnostic: () => {} },
      );
      expect(code).toBe(0);
      const summary = JSON.parse(stdout[0] ?? "{}") as Record<string, unknown>;
      expect(summary["project_bucket"]).toBe("demo-repo");
      expect(summary["commit_count"]).toBe(1);
      expect(JSON.parse(readFileSync(outPath, "utf8"))).toMatchObject({
        project_bucket: "demo-repo",
      });

      const badAsOf = await main(
        ["--config", cfgPath, "diagnose", "themes", "--as-of", "not-a-date"],
        { stdout: () => {}, diagnostic: () => {} },
      );
      expect(badAsOf).toBe(EXIT_VALIDATION);

      const sqlRouter = makeSqlRouter(buildMockDataset());
      const ctx = defaultCliContext({
        typesafe: {
          runKeyCommand: () => ({ returncode: 0, stdout: "fake-key\n" }),
        },
        machine: {
          ...defaultCliContext().machine,
          clickhouse: { fetch: makeMockFetch(sqlRouter) },
        },
      });
      const jevExtPath = join(tmp, "out", "jev-extract.json");
      const baseExt = JSON.parse(readFileSync(outPath, "utf8")) as Record<
        string,
        unknown
      >;
      writeFileSync(
        jevExtPath,
        JSON.stringify({
          ...baseExt,
          jev_candidates: {
            rule_mechanizable: [
              { item_id: "rule-1", rule_text: "Always run unit tests" },
            ],
          },
        }),
        "utf8",
      );
      const parsedThemes = buildParser().parse([
        "--config",
        cfgPath,
        "diagnose",
        "themes",
        "--bucket",
        "demo-repo",
        "--theme",
        "TH-02",
        "--extract-json",
        jevExtPath,
        "--as-of",
        "2026-06-16",
        "--run-jev",
      ]);
      const themesRes = await diagnoseCommand(parsedThemes, ctx, {
        jevEvaluator: async () => {
          throw new JevUnavailableError("key revoked");
        },
      });
      expect(themesRes["jev_enabled"]).toBe(true);
      const packets = (themesRes["packets"] as Record<string, unknown[]>)[
        "demo-repo"
      ] as Record<string, unknown>[];
      const caveats = packets[0]?.["data_caveats"] as Record<string, string>[];
      expect(caveats.some((c) => c["code"] === "jev_unavailable")).toBe(true);

      const summaryRes = await diagnoseCommand(
        buildParser().parse(["--config", cfgPath, "diagnose", "summary"]),
        ctx,
      );
      expect(summaryRes["window_days"]).toBe(30);

      const driftRes = await diagnoseCommand(
        buildParser().parse(["--config", cfgPath, "diagnose", "drift"]),
        ctx,
      );
      expect(driftRes["primary_detector"]).toBe("pca_q_mewma");

      const sessionRes = await diagnoseCommand(
        buildParser().parse([
          "--config",
          cfgPath,
          "diagnose",
          "session",
          "claude-code",
          "s1",
        ]),
        ctx,
      );
      expect(sessionRes["session_id"]).toBe("s1");

      const scopeRes = await diagnoseCommand(
        buildParser().parse([
          "--config",
          cfgPath,
          "diagnose",
          "scope",
          "--no-history",
        ]),
        ctx,
      );
      expect(scopeRes["manifest_version"]).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
