/**
 * End-to-end Python parity tests for `theme-runner`, `study`, and `cli/diagnose`
 * against `.venv/bin/python` using mocked ClickHouse runners and a synthetic git repo.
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
  assertZeroDiffs,
  buildMockDataset,
  makeSqlRouter,
  makeTempRepo,
  runPythonJson,
} from "./theme-runner-study-fixtures";

const makeMockFetch =
  (sqlRouter: (sql: string) => Promise<string>) =>
  async (_input: string | URL, init?: RequestInit) =>
    new Response(
      await sqlRouter(typeof init?.body === "string" ? init.body : ""),
      { status: 200 },
    );

const PY_THEME_RUNNER_SCRIPT = `
import json, sys
from pathlib import Path
from agent_introspection.diagnosis import study

payload = json.loads(sys.stdin.read())
data = payload["data"]

def jl(rows):
    return "\\n".join(json.dumps(r) for r in rows) + ("\\n" if rows else "")

routes = [
    ("AS unattributed_tasks", data["attribution"]),
    ("FROM introspection.daily_anchor_rollups", data["rollups"]),
    ("AS th13_affected_calls", data["safetyDaily"]),
    ("AS v2_labelled_tasks", data["auditMain"]),
    ("AS tool_call_rows", data["auditTools"]),
    ("AS hook_sessions", data["auditParity"]),
    ("FROM introspection.sidecar_judges", data["judges"]),
    ("FROM introspection.instruction_loads", data["instructionLoads"]),
    ("FROM introspection.hook_executions", data["hookExecs"]),
    ("FROM introspection.probe_runs", data["probes"]),
    ("FROM introspection.prompt_labels", data["labelVersions"]),
    ("AS env_failure_calls", data["taskOutcomes"]),
    ("AS failure_signature", data["errorClusters"]),
    ("FROM introspection.tool_calls_snapshot", data["tools"]),
    ("safety_events", data["safetyEvents"]),
    ("FROM introspection.task_diagnostics_snapshot", data["tasks"]),
]

def mock_run(sql):
    for needle, rows in routes:
        if needle in sql:
            return jl(rows)
    return ""

ext = study.extract(
    Path(payload["repo"]),
    bucket="demo-repo",
    until="2026-06-16T00:00:00Z",
    run=None,
)
ext_dir = Path(payload["ext_dir"])
(ext_dir / "demo-repo.json").write_text(json.dumps(ext), encoding="utf-8")

def fake_jev(action_id, items):
    return {"action_id": action_id, "evaluated": len(items), "status": "ok"}

res = study.theme_packets(
    mock_run,
    bucket="demo-repo",
    days=90,
    recent_days=14,
    prior_days=42,
    window_mode="calendar",
    as_of="2026-06-16",
    extract_jsons=[ext_dir],
    jev_runner=fake_jev,
    portfolio=True,
)
print(json.dumps({"extract": ext, "themes": res}, sort_keys=True))
`;

const emptySqlRun = async (): Promise<string> => "";

describe("theme-runner and study Python parity", () => {
  test("themePackets + study.extract + extract_jsons dir + portfolio + jevRunner match Python with 0 diffs", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ai-theme-runner-test-"));
    try {
      const repo = makeTempRepo(tmp);
      const extDirPy = join(tmp, "ext-py");
      const extDirTs = join(tmp, "ext-ts");
      mkdirSync(extDirPy, { recursive: true });
      mkdirSync(extDirTs, { recursive: true });
      const data = buildMockDataset();

      const pyRes = runPythonJson(PY_THEME_RUNNER_SCRIPT, {
        data,
        repo,
        ext_dir: extDirPy,
      });

      const tsExtract = await study.extract(repo, {
        bucket: "demo-repo",
        until: "2026-06-16T00:00:00Z",
        run: null,
      });
      writeFileSync(
        join(extDirTs, "demo-repo.json"),
        JSON.stringify(tsExtract),
        "utf8",
      );
      const tsThemes = await study.themePackets(makeSqlRouter(data), {
        bucket: "demo-repo",
        days: 90,
        recentDays: 14,
        priorDays: 42,
        windowMode: "calendar",
        asOf: "2026-06-16",
        extractJsons: [extDirTs],
        jevRunner: async (actionId, items) => ({
          action_id: actionId,
          evaluated: items.length,
          status: "ok",
        }),
        portfolio: true,
      });

      expect(
        assertZeroDiffs(
          pyRes,
          { extract: tsExtract, themes: tsThemes },
          "theme-runner-study",
        ),
      ).toBe(0);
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
