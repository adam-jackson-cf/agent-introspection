import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type JsonObject,
  SCHEMA_VERSION,
  STRATIFIED_CATEGORIES,
  detectDriftFlips,
  detectThemeFlips,
  isValidIsoDate,
  main,
  parseBuckets,
  parseCliArgs,
  planCommands,
  resolveDefaultCliBin,
  runStudy,
  subprocessRunner,
} from "./collect_study";

const SAMPLE_CAVEAT = {
  code: "harness_attribution_drop",
  severity: "warning",
  message: "Harness 'oh-my-pi' dropped attribution.",
};

function makeFakeStudyRunner(
  seenCmds: string[][],
): (cmd: readonly string[]) => readonly [JsonObject, string] {
  return (cmd: readonly string[]): readonly [JsonObject, string] => {
    const args = [...cmd];
    seenCmds.push(args);
    if (args.includes("themes")) {
      const isUnattr = args.includes("--include-unattributed");
      return [
        {
          portfolio_theme_health: [
            {
              theme_id: "TH-01",
              title: "Verification",
              state: isUnattr ? "persistent_flat" : "improving_resolved",
              priority_route: isUnattr ? "act" : "monitor",
              recent_rate: isUnattr ? 0.25 : 0.08,
            },
          ],
          data_caveats: [SAMPLE_CAVEAT],
        },
        "Data completeness caveats:\n  warning [harness_attribution_drop]: ...",
      ];
    }
    if (args.includes("drift")) {
      return [
        {
          models: [
            {
              model: "m1",
              harness: "oh-my-pi",
              status: args.includes("--include-unattributed")
                ? "watch"
                : "stable",
            },
          ],
          data_caveats: [SAMPLE_CAVEAT],
        },
        "",
      ];
    }
    return [{ ok: true }, ""];
  };
}

describe("collect_study", () => {
  test("planCommands uses only official CLI and stratified scopes", () => {
    const buckets = parseBuckets(["repo-a, repo-b", "repo-a"]);
    expect(buckets).toEqual(["repo-a", "repo-b"]);

    const plan = planCommands({
      asOf: "2026-12-08",
      days: 90,
      buckets,
      config: "/tmp/custom.toml",
    });

    for (const cmd of Object.values(plan)) {
      expect(cmd[0]).toBe("agent-introspection");
      expect(cmd.slice(1, 3)).toEqual(["--config", "/tmp/custom.toml"]);
      expect(["facts", "diagnose"]).toContain(cmd[3] ?? "");
    }

    expect(plan["themes:code_generation"]).toContain("--bucket-class");
    expect(plan["themes:code_generation"]).toContain("code_generation");
    expect(plan["themes:code_generation"]).not.toContain(
      "--include-unattributed",
    );
    expect(plan["themes:code_generation:unattributed"]).toContain(
      "--include-unattributed",
    );
    expect(plan["themes:prose_generation"]).toContain("--portfolio");
    expect(plan["themes:sandbox_automation"]).toContain("--as-of");
    expect(plan["themes:sandbox_automation"]).toContain("2026-12-08");
    expect(plan["drift:code_generation:unattributed"]).toContain(
      "--include-unattributed",
    );
    expect(plan["bucket_themes:repo-a"]).toContain("repo-a");
    expect(plan["bucket_drift:repo-b"]).toContain("repo-b");
  });

  test("detectThemeFlips and detectDriftFlips flag changes under unattributed", () => {
    const attrThemes: JsonObject = {
      portfolio_theme_health: [
        {
          theme_id: "TH-01",
          title: "Verification",
          state: "improving_resolved",
          priority_route: "monitor",
          recent_rate: 0.1,
        },
        {
          theme_id: "TH-03",
          title: "Tool errors",
          state: "persistent_flat",
          priority_route: "investigate",
          recent_rate: 0.12,
        },
      ],
    };
    const unattrThemes: JsonObject = {
      portfolio_theme_health: [
        {
          theme_id: "TH-01",
          title: "Verification",
          state: "worsening_emerging",
          priority_route: "act_now",
          recent_rate: 0.28,
        },
        {
          theme_id: "TH-03",
          title: "Tool errors",
          state: "persistent_flat",
          priority_route: "investigate",
          recent_rate: 0.13,
        },
      ],
    };
    const themeFlips = detectThemeFlips(attrThemes, unattrThemes);
    expect(themeFlips).toHaveLength(1);
    expect(themeFlips[0]?.theme_id).toBe("TH-01");
    expect(themeFlips[0]?.attributed_state).toBe("improving_resolved");
    expect(themeFlips[0]?.unattributed_state).toBe("worsening_emerging");

    const attrDrift: JsonObject = {
      models: [
        {
          model: "claude-opus-4-6",
          harness: "claude-code",
          status: "stable",
        },
        {
          model: "gpt-5",
          harness: "oh-my-pi",
          status: "insufficient_data",
        },
      ],
    };
    const unattrDrift: JsonObject = {
      models: [
        {
          model: "claude-opus-4-6",
          harness: "claude-code",
          status: "stable",
        },
        {
          model: "gpt-5",
          harness: "oh-my-pi",
          status: "step_regression",
        },
      ],
    };
    const driftFlips = detectDriftFlips(attrDrift, unattrDrift);
    expect(driftFlips).toHaveLength(1);
    expect(driftFlips[0]?.harness).toBe("oh-my-pi");
    expect(driftFlips[0]?.attributed_status).toBe("insufficient_data");
    expect(driftFlips[0]?.unattributed_status).toBe("step_regression");
  });

  test("runStudy assembles digest, flips, and deduplicates caveats", () => {
    const seenCmds: string[][] = [];
    const opts = { asOf: "2026-12-08", days: 60, buckets: ["core-repo"] };
    const digest = runStudy(opts, makeFakeStudyRunner(seenCmds));

    expect(digest.schema_version).toBe(SCHEMA_VERSION);
    expect(seenCmds).toHaveLength(Object.keys(planCommands(opts)).length);
    expect(digest.data_caveats).toHaveLength(2);
    expect(digest.data_caveats[0]?.code).toBe("harness_attribution_drop");
    expect(digest.data_caveats[1]?.code).toBe("current_context_now_anchor");
    expect(digest.data_caveats[0]?.sources.length).toBeGreaterThanOrEqual(2);
    expect(new Set(digest.sensitivity_flips.map((f) => f.kind))).toEqual(
      new Set(["theme_state_flip", "drift_status_flip"]),
    );
    expect(digest.flagship_buckets["core-repo"]).toBeDefined();
    expect(Object.keys(digest.categories).toSorted()).toEqual(
      [...STRATIFIED_CATEGORIES].toSorted(),
    );
  });

  test("CLI resolution prefers AGENT_INTROSPECTION_BIN, then dist bundle, then PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "collect-study-cli-"));
    try {
      expect(
        resolveDefaultCliBin({
          env: { AGENT_INTROSPECTION_BIN: "node /custom/cli.mjs" },
          cwd: dir,
          scriptDir: dir,
        }),
      ).toEqual(["node", "/custom/cli.mjs"]);

      expect(
        resolveDefaultCliBin({ env: {}, cwd: dir, scriptDir: dir }),
      ).toEqual(["agent-introspection"]);

      const distDir = join(dir, "dist");
      const bundlePath = join(distDir, "agent-introspection.mjs");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(bundlePath, "#!/usr/bin/env node\n", "utf8");
      expect(
        resolveDefaultCliBin({ env: {}, cwd: dir, scriptDir: dir }),
      ).toEqual(["node", bundlePath]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("CLI parser supports --cli, --cli-bin, repeated --buckets, and date validation", () => {
    const parsed = parseCliArgs(
      [
        "--as-of",
        "2026-12-08",
        "--days=45",
        "--buckets",
        "repo-a,repo-b",
        "--buckets",
        "repo-b,repo-c",
        "--window-mode",
        "active_days",
        "--cli",
        "node dist/agent-introspection.mjs",
      ],
      { todayIso: "2026-12-18" },
    );
    expect(parsed.kind).toBe("run");
    if (parsed.kind !== "run") return;
    expect(parsed.args.asOf).toBe("2026-12-08");
    expect(parsed.args.days).toBe(45);
    expect(parsed.args.buckets).toEqual(["repo-a", "repo-b", "repo-c"]);
    expect(parsed.args.windowMode).toBe("active_days");
    expect(parsed.args.cliBin).toBe("node dist/agent-introspection.mjs");

    expect(isValidIsoDate("2026-12-08")).toBe(true);
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("not-a-date")).toBe(false);
  });

  test("main writes sorted JSON digest to --out and rejects bad --as-of", () => {
    const dir = mkdtempSync(join(tmpdir(), "collect-study-out-"));
    try {
      expect(main(["--as-of", "2026-02-30"])).toBe(2);

      const outPath = join(dir, "nested", "digest.json");
      const seenCmds: string[][] = [];
      const rc = main(
        [
          "--as-of",
          "2026-12-08",
          "--days",
          "30",
          "--buckets",
          "repo-a",
          "--cli-bin",
          "custom-cli",
          "--out",
          outPath,
        ],
        makeFakeStudyRunner(seenCmds),
      );
      expect(rc).toBe(0);
      expect(seenCmds[0]?.[0]).toBe("custom-cli");
      const parsed = JSON.parse(readFileSync(outPath, "utf8")) as JsonObject;
      expect(parsed["schema_version"]).toBe(SCHEMA_VERSION);
      expect(Object.keys(parsed)).toEqual(Object.keys(parsed).toSorted());
      const anchors = parsed["window_anchors"] as {
        as_of_pinned: string[];
        current_context_now: string[];
      };
      expect(anchors.as_of_pinned).toContain("themes:code_generation");
      expect(anchors.current_context_now).toContain("drift:code_generation");
      expect(anchors.current_context_now).toContain("cluster_errors");
      const caveats = parsed["data_caveats"] as { code: string }[];
      expect(caveats.some((c) => c.code === "current_context_now_anchor")).toBe(
        true,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("subprocessRunner strips GIT_* env vars and parses JSON stdout", () => {
    const prev = process.env["GIT_DIR"];
    process.env["GIT_DIR"] = "/should/be/stripped";
    try {
      const [payload, stderr] = subprocessRunner([
        "node",
        "-e",
        'console.log(JSON.stringify({ hasGit: "GIT_DIR" in process.env })); console.error("note");',
      ]);
      expect(payload).toEqual({ hasGit: false });
      expect(stderr).toBe("note");
    } finally {
      if (prev === undefined) {
        delete process.env["GIT_DIR"];
      } else {
        process.env["GIT_DIR"] = prev;
      }
    }
  });
});
