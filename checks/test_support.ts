import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as clickhouseLocalSmoke from "./clickhouse_local_smoke";
import { DOCTOR_MARKER, type CommandExecutor } from "./lever_isolation";

export { clickhouseLocalSmoke, join, readFileSync, rmSync, writeFileSync };

export function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function writeFixture(
  root: string,
  relPath: string,
  content: string,
): string {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

export function hasIssue(issues: readonly string[], needle: string): boolean {
  return issues.some((item) => item.includes(needle));
}

export const VALID_SQL_SCHEMA_QUERY = `
  WITH scoped AS (
    SELECT td.harness AS h, td.session_id AS sid
    FROM introspection.task_diagnostics_snapshot AS td
    WHERE td.is_structural_clean = 1
  )
  SELECT r.harness AS harness, arrayCount(x -> x != '', r.session_ids) AS n_sessions, sum(r.tasks) AS total_tasks
  FROM introspection.daily_anchor_rollups AS r FINAL
  WHERE r.is_clean_interactive = 1 AND r.date >= toDate({start:DateTime64(3, 'UTC')})
    AND r.session_ids[1] IN (SELECT session_id FROM introspection.session_buckets_cache)
  GROUP BY harness ORDER BY total_tasks DESC
`;

export const BAD_SQL_LINT_FIXTURE =
  "SELECT sum(r.compaction_count + r.inferred_compaction_count), " +
  "sum(failed_tool_calls) / sum(r.tool_calls) FROM introspection.daily_anchor_rollups;\n" +
  "SELECT harness, session_id FROM introspection.session_buckets_cache;\n" +
  "SELECT sb.harness FROM introspection.events AS r LEFT JOIN introspection.session_buckets_cache AS sb ON sb.session_id = r.session_id;\n" +
  "CREATE MATERIALIZED VIEW introspection.bad_mv REFRESH EVERY 20 MINUTE OFFSET 0 MINUTE TO introspection.dst AS SELECT 1;\n";

export function setupBunWorkflow(bunOption: string): string {
  return (
    "jobs:\n  ci:\n    steps:\n" +
    `      - uses: oven-sh/setup-bun@v2\n        with:\n          ${bunOption}\n`
  );
}

export function makeFakeLeverRunner(keepData: boolean): CommandExecutor {
  return (argv, _cwd, _timeout, env) => {
    if (argv[0] === "ps") {
      return { returncode: 0, stdout: "", stderr: "", timedOut: false };
    }
    const dataDir = argv[argv.indexOf("--data-dir") + 1]!;
    const evDir = argv[argv.indexOf("--evidence-dir") + 1]!;
    mkdirSync(evDir, { recursive: true });
    if (env?.["DOCKER_HOST"]?.includes("nonexistent")) {
      return {
        returncode: 1,
        stdout: "",
        stderr: `${DOCTOR_MARKER}\n`,
        timedOut: false,
      };
    }
    writeFileSync(join(evDir, "ports"), "19999\n");
    if (keepData) mkdirSync(dataDir, { recursive: true });
    else rmSync(dataDir, { recursive: true, force: true });
    return { returncode: 0, stdout: "ok\n", stderr: "", timedOut: false };
  };
}
