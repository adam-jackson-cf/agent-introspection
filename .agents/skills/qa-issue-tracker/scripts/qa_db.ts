#!/usr/bin/env bun
/** Deterministic SQLite issue-tracker CLI for browser-qa and data-qa roles. */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CliUsageError,
  HELP_TEXT,
  extractDbAndCmd,
  parseAddOptions,
  parseFlagTokens,
  parseListOptions,
  parseUpdateOptions,
  requireIntFlag,
} from "./qa_db_args";
import { getIssue, listIssues, summaryIssues } from "./qa_db_read";
import { withDb } from "./qa_db_schema";
import { addIssue, deleteIssue, initCmd, updateIssue } from "./qa_db_write";

function selftestAddAndDedup(db: string, failures: string[]): void {
  const rc = main(["--db", db, "list"]);
  if (rc !== 0 || !existsSync(db)) {
    failures.push(
      `auto-instantiation on first run failed rc=${rc} exists=${existsSync(db)}`,
    );
  }
  const addRc = main([
    "--db",
    db,
    "add",
    "--source-role",
    "browser-qa",
    "--category",
    "layout-visual",
    "--severity",
    "P2",
    "--fingerprint",
    "browser:overview:test-fp",
    "--title",
    "Sample layout issue",
    "--summary",
    "Card wraps at 1024px",
    "--route",
    "/overview",
    "--scope",
    "range=14&viewport=1024",
    "--repro",
    "Open /overview at 1024x900",
    "--expected",
    "0px overflow",
    "--observed",
    "12px overflow",
    "--evidence",
    "captures/step1.png",
    "--suspected-file",
    "dashboard/src/views/Overview.tsx",
  ]);
  if (addRc !== 0) {
    failures.push("add failed");
  }
  const dedupRc = main([
    "--db",
    db,
    "add",
    "--source-role",
    "browser-qa",
    "--category",
    "layout-visual",
    "--severity",
    "P2",
    "--fingerprint",
    "browser:overview:test-fp",
    "--title",
    "Sample layout issue",
    "--summary",
    "Card wraps at 1024px",
    "--observed",
    "14px overflow",
  ]);
  if (dedupRc !== 0) {
    failures.push("dedup add failed");
  }
  withDb(db, (conn) => {
    const count =
      conn.query<{ c: number }, []>("SELECT COUNT(*) AS c FROM issues").get()
        ?.c ?? -1;
    const obs =
      conn
        .query<{ observed: string }, []>(
          "SELECT observed FROM issues WHERE id = 1",
        )
        .get()?.observed ?? "";
    if (count !== 1 || obs !== "14px overflow") {
      failures.push(`dedup state wrong: count=${count} obs=${obs}`);
    }
  });
}

function selftestUpdateReopenDelete(db: string, failures: string[]): void {
  const updRc = main([
    "--db",
    db,
    "update",
    "--id",
    "1",
    "--status",
    "fixed",
    "--actor",
    "fixer-agent",
    "--resolution-note",
    "Adjusted grid track minmax",
    "--fix-commit",
    "abc1234",
  ]);
  if (updRc !== 0) {
    failures.push("update failed");
  }
  withDb(db, (conn) => {
    const row = conn
      .query<
        { status: string; fix_commit: string; resolved_at: string | null },
        []
      >("SELECT status, fix_commit, resolved_at FROM issues WHERE id = 1")
      .get();
    const evCount =
      conn
        .query<{ c: number }, []>(
          "SELECT COUNT(*) AS c FROM issue_events WHERE issue_id = 1",
        )
        .get()?.c ?? -1;
    if (
      !row ||
      row.status !== "fixed" ||
      row.fix_commit !== "abc1234" ||
      !row.resolved_at
    ) {
      failures.push(`update state wrong: ${JSON.stringify(row)}`);
    }
    if (evCount !== 3) {
      failures.push(`expected 3 events got ${evCount}`);
    }
  });
  main([
    "--db",
    db,
    "add",
    "--source-role",
    "browser-qa",
    "--category",
    "layout-visual",
    "--severity",
    "P2",
    "--fingerprint",
    "browser:overview:test-fp",
    "--title",
    "Sample layout issue",
    "--summary",
    "Reappeared",
  ]);
  withDb(db, (conn) => {
    const st = conn
      .query<{ status: string }, []>("SELECT status FROM issues WHERE id = 1")
      .get()?.status;
    if (st !== "open") {
      failures.push(`expected reopen to open, got ${st}`);
    }
  });
  if (main(["--db", db, "summary"]) !== 0) {
    failures.push("summary failed");
  }
  if (main(["--db", db, "delete", "--id", "1"]) !== 0) {
    failures.push("delete failed");
  }
  if (main(["--db", db, "get", "--id", "1"]) !== 2) {
    failures.push("expected exit 2 for deleted id");
  }
}

export function runSelftest(): number {
  const failures: string[] = [];
  const tempDir = mkdtempSync(join(tmpdir(), "qa-db-selftest-"));
  try {
    const db = join(tempDir, ".qa", "issues.sqlite3");
    selftestAddAndDedup(db, failures);
    selftestUpdateReopenDelete(db, failures);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    for (const item of failures) {
      console.error(`FAIL: ${item}`);
    }
    console.log(`qa_db selftest: ${failures.length} failed`);
    return 1;
  }
  console.log("qa_db selftest: 0 failed");
  return 0;
}

type CommandHandler = (dbPath: string, rest: readonly string[]) => number;

const SELFTEST_CMDS = new Set(["selftest", "self-test", "--self-test"]);
const HELP_FLAGS = new Set(["--help", "-h"]);

const COMMAND_HANDLERS: ReadonlyMap<string, CommandHandler> = new Map<
  string,
  CommandHandler
>([
  [
    "init",
    (dbPath, rest) => {
      parseFlagTokens(rest, {});
      return initCmd(dbPath);
    },
  ],
  ["add", (dbPath, rest) => addIssue(dbPath, parseAddOptions(rest))],
  ["update", (dbPath, rest) => updateIssue(dbPath, parseUpdateOptions(rest))],
  [
    "delete",
    (dbPath, rest) => {
      const flags = parseFlagTokens(rest, { values: ["--id"] });
      return deleteIssue(dbPath, requireIntFlag(flags, "--id"));
    },
  ],
  [
    "get",
    (dbPath, rest) => {
      const flags = parseFlagTokens(rest, { values: ["--id"] });
      return getIssue(dbPath, requireIntFlag(flags, "--id"));
    },
  ],
  ["list", (dbPath, rest) => listIssues(dbPath, parseListOptions(rest))],
  [
    "summary",
    (dbPath, rest) => {
      parseFlagTokens(rest, {});
      return summaryIssues(dbPath);
    },
  ],
  ["selftest", () => runSelftest()],
  ["self-test", () => runSelftest()],
  ["--self-test", () => runSelftest()],
]);

function dispatchCommand(
  cmd: string,
  dbPath: string,
  rest: readonly string[],
): number {
  if (rest.some((tok) => HELP_FLAGS.has(tok))) {
    console.log(HELP_TEXT[cmd] ?? HELP_TEXT["root"]);
    return 0;
  }
  const handler = COMMAND_HANDLERS.get(cmd);
  if (!handler) {
    throw new CliUsageError(`Unknown command: ${cmd}`);
  }
  return handler(dbPath, rest);
}

export function main(argv: readonly string[]): number {
  const first = argv[0];
  if (first === undefined) {
    console.log(HELP_TEXT["root"]);
    return 2;
  }
  if (SELFTEST_CMDS.has(first)) {
    return runSelftest();
  }
  if (HELP_FLAGS.has(first)) {
    console.log(HELP_TEXT["root"]);
    return 0;
  }
  try {
    const { dbPath, cmd, rest } = extractDbAndCmd(argv);
    if (!cmd) {
      console.error(HELP_TEXT["root"]);
      return 2;
    }
    return dispatchCommand(cmd, dbPath, rest);
  } catch (err) {
    if (err instanceof CliUsageError) {
      console.error(err.message);
      return 2;
    }
    throw err;
  }
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
