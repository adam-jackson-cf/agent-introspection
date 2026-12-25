import { describe, expect, test } from "bun:test";
import * as architecture from "./architecture";
import * as budget from "./budget";
import * as leverIsolation from "./lever_isolation";
import * as lockParity from "./lock_parity";
import * as renderHarnesses from "./render_harnesses";
import * as signalRefs from "./signal_refs";
import * as sqlLint from "./sql_lint";
import * as sqlSchema from "./sql_schema";
import {
  BAD_SQL_LINT_FIXTURE,
  BAD_WORKFLOW_FIXTURE,
  checkFormalSpecs,
  clickhouseLocalSmoke,
  hasIssue,
  join,
  makeFakeLeverRunner,
  makeTempDir,
  readFileSync,
  resolve,
  rmSync,
  setupBunWorkflow,
  VALID_SQL_SCHEMA_QUERY,
  writeFileSync,
  writeFixture,
} from "./test_support";

describe("architecture", () => {
  test("blocks upward, sibling, flat, external, and raw CLI JSON imports", () => {
    const root = makeTempDir("arch-");
    try {
      const pkg = join(root, "packages");
      const cases = [
        writeFixture(
          pkg,
          "facts/a.ts",
          'import { x } from "../diagnosis/t";\n',
        ),
        writeFixture(pkg, "diagnosis/a.ts", 'import { x } from "../host/d";\n'),
        writeFixture(pkg, "host/a.ts", 'import { x } from "../diagnosis/t";\n'),
        writeFixture(pkg, "core/a.ts", 'import { x } from "../facts/s";\n'),
      ];
      for (const file of cases) {
        expect(architecture.checkPackageFile(file, pkg, root)).toHaveLength(1);
      }
      const okCore = writeFixture(
        pkg,
        "core/b.ts",
        'import { r } from "../../telemetry/protocol/redact";\n',
      );
      const flat = writeFixture(pkg, "stray.ts", "export const x = 1;\n");
      const badCli = writeFixture(
        pkg,
        "cli/cmd.ts",
        "console.log(JSON.stringify({ ok: true }));\n",
      );
      const okApp = writeFixture(
        pkg,
        "cli/app.ts",
        "console.log(JSON.stringify({ ok: true }));\n",
      );
      expect(architecture.checkPackageFile(okCore, pkg, root)).toEqual([]);
      expect(architecture.checkPackageFile(flat, pkg, root)[0]).toContain(
        "tier folder",
      );
      expect(architecture.checkPackageFile(badCli, pkg, root)[0]).toContain(
        "egress gate",
      );
      expect(architecture.checkPackageFile(okApp, pkg, root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("enforces telemetry isolation and passes on repo", () => {
    const root = makeTempDir("arch-tel-");
    try {
      const tel = join(root, "telemetry");
      const badFiles = [
        writeFixture(tel, "protocol/a.ts", 'import { x } from "../relay/s";\n'),
        writeFixture(tel, "relay/a.ts", 'import { y } from "../gateway/s";\n'),
        writeFixture(tel, "gateway/a.ts", 'import { z } from "../relay/s";\n'),
        writeFixture(
          tel,
          "relay/out.ts",
          'import { z } from "../../packages/core/c";\n',
        ),
      ];
      for (const file of badFiles) {
        expect(architecture.checkTelemetryFile(file, tel)).toHaveLength(1);
      }
      const ok = writeFixture(
        tel,
        "relay/ok.ts",
        'import { c } from "../protocol/config";\n',
      );
      expect(architecture.checkTelemetryFile(ok, tel)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(architecture.main([])).toBe(0);
  });
});

describe("lock_parity", () => {
  test("validates bun.lock parity, pin, foreign locks, mise, and workflows", () => {
    const root = makeTempDir("lock-");
    try {
      const ws = { name: "app", dependencies: { a: "1.0.0" } };
      const manifest = writeFixture(
        root,
        "app/package.json",
        JSON.stringify({ ...ws, packageManager: "bun@1.3.0" }),
      );
      writeFixture(
        root,
        "app/bun.lock",
        JSON.stringify({ lockfileVersion: 1, workspaces: { "": ws } }),
      );
      const mise = writeFixture(root, "mise.toml", '[tools]\nbun = "1.4.0"\n');
      const wf = writeFixture(
        root,
        ".github/workflows/ci.yml",
        setupBunWorkflow("bun-version: 1.3.0"),
      );
      expect(lockParity.checkFiles([manifest])).toEqual([]);
      const drift = lockParity.checkFiles([manifest, mise, wf]);
      expect(hasIssue(drift, "bun 1.4.0 differs")).toBe(true);
      expect(hasIssue(drift, "bun-version-file")).toBe(true);

      writeFileSync(mise, '[tools]\nbun = "1.3.0"\n');
      writeFileSync(
        wf,
        setupBunWorkflow(`bun-version-file: ${manifest.replaceAll("\\", "/")}`),
      );
      expect(lockParity.checkFiles([manifest, mise, wf])).toEqual([]);

      writeFixture(root, "app/yarn.lock", "");
      expect(hasIssue(lockParity.checkFiles([manifest]), "yarn.lock")).toBe(
        true,
      );
      const wfIssues = lockParity.checkWorkflowSecurityText(
        ".github/workflows/bad.yml",
        BAD_WORKFLOW_FIXTURE,
      );
      for (const needle of [
        "top-level permissions must not grant write",
        "mutable ref 'v4'",
        "pass through env:",
      ]) {
        expect(hasIssue(wfIssues, needle)).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(
      lockParity.main(["--exclude", ":(exclude)tests/fixtures/**", "."]),
    ).toBe(0);
  });
});

describe("sql_lint", () => {
  test("flags compaction, denominator, cache harness, RMT FINAL, union order, subagent guard", () => {
    const root = makeTempDir("sqllint-");
    try {
      const badSql = writeFixture(root, "bad.sql", BAD_SQL_LINT_FIXTURE);
      const issues = sqlLint.checkPaths([badSql]);
      expect(hasIssue(issues, "no-compaction-double-count")).toBe(true);
      expect(hasIssue(issues, "explicit_outcome_calls")).toBe(true);
      expect(hasIssue(issues, "session_buckets_cache has no harness")).toBe(
        true,
      );
      for (const needle of [
        "alias 'sb'",
        "omit OFFSET 0",
        "leading-wildcard-like",
        "not-in-subquery",
        "rate-scale",
      ]) {
        expect(hasIssue(issues, needle)).toBe(true);
      }
      for (const paths of [sqlLint.defaultPaths(), sqlSchema.defaultPaths()]) {
        expect(paths.some((p) => p.includes("dashboard/server/views/"))).toBe(
          true,
        );
        expect(
          paths.some((p) => p.includes("dashboard/server/pipeline/")),
        ).toBe(true);
      }

      const badTsTemplate = writeFixture(
        root,
        "bad-plan.ts",
        "const ddl = `REFRESH EVERY ${PERIOD} MINUTE OFFSET 0 MINUTE DEPENDS ON x`;\n",
      );
      expect(
        hasIssue(sqlLint.checkPaths([badTsTemplate]), "omit OFFSET 0"),
      ).toBe(true);

      const pipe = sqlLint.checkDashboardPipeline(
        "pipeline.ts",
        "const BAD_COUNT = `SELECT count() FROM introspection.logs WHERE ts > now()`;\n" +
          "const BAD_UNION = `SELECT 'a' AS k UNION ALL SELECT 'b' AS k`;\n",
      );
      expect(hasIssue(pipe, "must use FINAL")).toBe(true);
      expect(hasIssue(pipe, "UNION ALL without an outer ORDER BY")).toBe(true);

      const views = sqlLint.checkDashboardViews(
        "views.ts",
        "const Q = `SELECT sum(total_tokens) FROM introspection.task_diagnostics_snapshot WHERE harness = 'claude-code'`;\n",
      );
      expect(hasIssue(views, "subagent-guard")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(sqlLint.main([])).toBe(0);
  });
});

describe("sql_schema", () => {
  test("builds authoritative catalog and catches unknown columns", () => {
    const catalog = sqlSchema.buildCatalog();
    expect(
      Array.from(catalog.get("session_buckets_cache") ?? []).toSorted(),
    ).toEqual(["bucket_class", "project_bucket", "session_id"]);
    expect(
      catalog.get("daily_anchor_rollups")?.has("is_clean_interactive"),
    ).toBe(true);
    expect(
      catalog.get("daily_anchor_rollups")?.has("is_structural_clean"),
    ).toBe(false);

    expect(
      sqlSchema.checkSqlText(
        "SELECT harness, session_id FROM introspection.session_buckets_cache",
        catalog,
        { source: "synthetic.sql", line: 10 },
      ),
    ).toEqual([
      "synthetic.sql:10: unknown column harness on introspection.session_buckets_cache",
    ]);
    expect(
      sqlSchema.checkSqlText(
        "SELECT r.is_structural_clean FROM introspection.daily_anchor_rollups AS r FINAL",
        catalog,
        { source: "synthetic.sql", line: 20 },
      ),
    ).toEqual([
      "synthetic.sql:20: unknown column r.is_structural_clean on introspection.daily_anchor_rollups",
    ]);
    expect(sqlSchema.checkSqlText(VALID_SQL_SCHEMA_QUERY, catalog)).toEqual([]);

    const root = makeTempDir("sqlschema-");
    try {
      const badTs = writeFixture(
        root,
        "bad_views.ts",
        'const ROLLUPS = "introspection.daily_anchor_rollups";\n' +
          "export const Q = `SELECT r.is_structural_clean FROM ${ROLLUPS} AS r FINAL`;\n",
      );
      expect(
        hasIssue(sqlSchema.checkPaths([badTs], catalog), "is_structural_clean"),
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(sqlSchema.main([])).toBe(0);
  });
});

describe("signal_refs and render_harnesses", () => {
  test("signal_refs passes on repo and flags bad signals and UI hygiene", () => {
    expect(signalRefs.main()).toBe(0);
    const root = makeTempDir("sigrefs-");
    try {
      writeFixture(
        root,
        "packages/facts/sql/signal_support.toml",
        '[[signal]]\nid = "tool.ok"\n',
      );
      writeFixture(
        root,
        "dashboard/src/views/sample.tsx",
        'export const X = () => <Strip signals={["tool.missing"]} title="Prior 42d AE-19" />;\n' +
          'export const Y = (tok: string) => document.querySelector(`[data-focus-id="${tok}"]`);\n' +
          "export const cmp = (a: number | null, b: number | null) => [a, b].toSorted((x, y) => (x ?? -1) - (y ?? -1));\n",
      );
      const issues = signalRefs.checkAll(root);
      expect(hasIssue(issues, "tool.missing")).toBe(true);
      expect(hasIssue(issues, "Prior 42d")).toBe(true);
      expect(hasIssue(issues, "AE-19")).toBe(true);
      expect(hasIssue(issues, "?? -1")).toBe(true);
      expect(hasIssue(issues, "interpolated-selector")).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("render_harnesses matches dashboard/src/harnesses.generated.ts byte-for-byte", () => {
    const rendered = renderHarnesses.renderHarnesses();
    expect(rendered).toBe(
      readFileSync(renderHarnesses.HARNESSES_MODULE, "utf8"),
    );
    expect(renderHarnesses.main(["--check"])).toBe(0);
    const root = makeTempDir("harnesses-");
    try {
      const stale = writeFixture(root, "harnesses.generated.ts", "// stale\n");
      expect(renderHarnesses.main(["--check"], stale)).toBe(1);
      expect(renderHarnesses.main([], stale)).toBe(0);
      expect(renderHarnesses.main(["--check"], stale)).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("budget, lever_isolation, and clickhouse_local_smoke", () => {
  test("budget returns child exit code and kills timed-out groups with 124", async () => {
    expect(await budget.run(5, "ok", ["bun", "-e", "process.exit(0)"])).toBe(0);
    expect(await budget.run(5, "fail", ["bun", "-e", "process.exit(7)"])).toBe(
      7,
    );
    const timed = await budget.run(0.15, "timeout", [
      "bun",
      "-e",
      "setTimeout(() => {}, 10_000)",
    ]);
    expect(timed).toBe(124);
  });

  test("lever_isolation reports clean pass and flags leaks", async () => {
    const ok = await leverIsolation.check(".", {
      runCmd: makeFakeLeverRunner(false),
      isListening: async () => false,
    });
    expect(ok).toEqual([]);

    const bad = await leverIsolation.check(".", {
      runCmd: makeFakeLeverRunner(true),
      isListening: async () => true,
    });
    expect(hasIssue(bad, "survives cleanup")).toBe(true);
    expect(hasIssue(bad, "port 19999 still listens")).toBe(true);
  });

  test("clickhouse_local_smoke skips cleanly and runs with mock executor", () => {
    expect(
      clickhouseLocalSmoke.runSmoke({}, { which: () => null }).skipped,
    ).toBe(true);
    expect(clickhouseLocalSmoke.main([], { which: () => null })).toBe(0);
    expect(
      clickhouseLocalSmoke.main(["--require-binary"], { which: () => null }),
    ).toBe(2);
    const report = clickhouseLocalSmoke.runSmoke(
      { scope: "diagnosis" },
      { executor: () => undefined },
    );
    expect(report.passed).toBe(true);
    expect(report.ddlStatements).toBeGreaterThan(50);
    expect(report.queriesChecked).toBeGreaterThan(5);
  });

  test("formal specs exist, declare Quint invariants, and map only live TS/SQL files", () => {
    const repoRoot = resolve(import.meta.dir, "..");
    expect(checkFormalSpecs(repoRoot)).toEqual([]);

    const tmp = makeTempDir("formal-specs-");
    try {
      writeFixture(
        tmp,
        "specs/README.md",
        "Legacy ref: `src/agent_introspection/facts/rollups.py` and `packages/facts/missing.ts`\n",
      );
      const issues = checkFormalSpecs(tmp);
      expect(hasIssue(issues, "legacy Python reference")).toBe(true);
      expect(hasIssue(issues, "Missing Quint spec")).toBe(true);
      expect(
        hasIssue(issues, "maps missing file: packages/facts/missing.ts"),
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
