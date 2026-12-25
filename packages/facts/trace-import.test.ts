import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { compareJson, formatDiffs } from "../../migration/compare";
import { FactsError, type SqlRunner } from "../core/clickhouse";
import {
  SCHEMA_VERSION,
  discoverTraces,
  importTraces,
  parseAgyFile,
  parseClaudeFile,
  parseCodexFile,
  parseOmpFile,
  parseSourceArg,
  resolveWindow,
} from "./trace-import";
import type { ParsedSession } from "./trace-import-rows";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const FIXED_NOW = new Date("2026-06-15T12:00:00.000Z");
const tempDirs: string[] = [];

interface TraceImportFixture {
  readonly host_name: string;
  readonly inputs: Record<
    "claude-code" | "codex" | "oh-my-pi" | "antigravity-cli",
    Record<string, unknown>[]
  >;
  readonly expected: Record<string, unknown>;
}

const FIXTURE = JSON.parse(
  readFileSync(
    join(REPO_ROOT, "tests/fixtures/migration/trace_import.json"),
    "utf8",
  ),
) as TraceImportFixture;

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "trace-import-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function writeJsonl(filePath: string, records: readonly unknown[]): string {
  mkdirSync(dirname(filePath), { recursive: true });
  const body = `${records.map((rec) => JSON.stringify(rec)).join("\n")}\n`;
  writeFileSync(filePath, body, "utf8");
  return filePath;
}

function materializeContentParts(
  records: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  return records.map((rec) => {
    const clone = structuredClone(rec);
    const msg = clone["message"] as Record<string, unknown> | null | undefined;
    if (msg && typeof msg === "object" && Array.isArray(msg["content_parts"])) {
      msg["content"] = msg["content_parts"].map(String).join("");
      delete msg["content_parts"];
    }
    return clone;
  });
}

function summarizeParsed(p: ParsedSession | null): Record<string, unknown> {
  if (p === null) return { parsed: null };
  return {
    harness: p.harness,
    session_id: p.session_id,
    turns: p.turns,
    model_calls: p.model_calls,
    tool_calls: p.tool_calls,
    malformed_lines: p.malformed_lines,
    spans: p.spans,
    logs: p.logs,
    hook_events: p.hook_events,
  };
}

describe("trace-import golden regression", () => {
  it("matches golden fixture with 0 diffs across all 4 parsers", () => {
    const root = makeTempDir();
    const claudePath = writeJsonl(
      join(root, "claude.jsonl"),
      materializeContentParts(FIXTURE.inputs["claude-code"]),
    );
    const codexPath = writeJsonl(
      join(root, "codex.jsonl"),
      FIXTURE.inputs.codex,
    );
    const ompPath = writeJsonl(
      join(root, "omp.jsonl"),
      FIXTURE.inputs["oh-my-pi"],
    );
    const agyPath = writeJsonl(
      join(root, "agy/sess-agy-golden/transcript.jsonl"),
      FIXTURE.inputs["antigravity-cli"],
    );
    const opts = { hostName: FIXTURE.host_name };
    const actual: Record<string, unknown> = {
      "claude-code": summarizeParsed(parseClaudeFile(claudePath, opts)),
      codex: summarizeParsed(parseCodexFile(codexPath, opts)),
      "oh-my-pi": summarizeParsed(parseOmpFile(ompPath, opts)),
      "antigravity-cli": summarizeParsed(parseAgyFile(agyPath, opts)),
    };
    const result = compareJson(FIXTURE.expected, actual, {
      suite: "trace-import",
    });
    if (!result.matched) {
      throw new Error(
        `trace-import parity mismatch:\n${formatDiffs(result.diffs)}`,
      );
    }
    expect(result.diffs).toHaveLength(0);
  });
});

describe("parseAgyFile parent SQLite lookup and tool spans", () => {
  it("reads parent_id from conversation_summaries.db and emits planner + tool spans", () => {
    const agyDir = join(makeTempDir(), ".gemini/antigravity-cli");
    mkdirSync(agyDir, { recursive: true });
    const db = new Database(join(agyDir, "conversation_summaries.db"));
    db.run(
      "CREATE TABLE conversation_parents (conversation_id TEXT, parent_id TEXT)",
    );
    db.run("INSERT INTO conversation_parents VALUES (?, ?)", [
      "agy-child-1",
      "agy-parent-0",
    ]);
    db.close();

    const transcript = writeJsonl(
      join(agyDir, "brain/agy-child-1/.system_generated/logs/transcript.jsonl"),
      [
        {
          type: "SYSTEM_MESSAGE",
          content: "Command Working Directory: /Users/alice/Projects/demo",
        },
        {
          type: "USER_INPUT",
          created_at: "2026-06-13T10:00:00.000Z",
          content: "Run tests",
        },
        {
          type: "PLANNER_RESPONSE",
          created_at: "2026-06-13T10:00:03.000Z",
          step_index: 1,
          model: "gemini-3-pro-high",
          input_tokens: 300,
          cache_read_tokens: 4000,
          output_tokens: 80,
          tool_calls: [
            {
              id: "tc-1",
              name: "run_command",
              args: { CommandLine: "pytest tests/" },
            },
          ],
        },
        {
          type: "GENERIC",
          created_at: "2026-06-13T10:00:05.000Z",
          status: "ERROR",
          exit_code: 1,
          content: "AssertionError: boom",
        },
      ],
    );
    const parsed = parseAgyFile(transcript, { hostName: "devbox" });
    expect(parsed?.turns).toBe(1);
    expect(parsed?.model_calls).toBe(1);
    expect(parsed?.tool_calls).toBe(1);
    const chat = parsed?.spans.find((s) => s.name === "chat");
    expect(chat?.attrs_string["agy.parent_conversation_id"]).toBe(
      "agy-parent-0",
    );
    expect(chat?.attrs_number["gen_ai.usage.input_tokens"]).toBe(4300);
    const tool = parsed?.spans.find(
      (s) => s.name === "execute_tool run_command",
    );
    expect(tool?.has_error).toBe(true);
    expect(tool?.attrs_string["agy.command.head"]).toBe("pytest");
  });
});

describe("parseSourceArg and resolveWindow", () => {
  it("parses harness aliases, expands ~, and rejects invalid arguments", () => {
    expect(parseSourceArg("cc=~/traces/claude")).toEqual({
      harness: "claude-code",
      path: join(homedir(), "traces/claude"),
    });
    expect(parseSourceArg("codex_cli_rs=/tmp/codex")).toEqual({
      harness: "codex",
      path: "/tmp/codex",
    });
    expect(parseSourceArg("omp=/tmp/omp").harness).toBe("oh-my-pi");
    expect(parseSourceArg("agy=/tmp/agy").harness).toBe("antigravity-cli");
    expect(() => parseSourceArg("no-equals")).toThrow(
      /expected <harness>=<path>/,
    );
    expect(() => parseSourceArg("claude-code=   ")).toThrow(/empty path/);
    expect(() => parseSourceArg("unknown=/tmp/x")).toThrow(
      /unsupported harness/,
    );
    expect(() =>
      resolveWindow({ since: "2026-06-01", days: 7, now: FIXED_NOW }),
    ).toThrow(/not both/);
    expect(() => resolveWindow({ days: -1, now: FIXED_NOW })).toThrow(
      /--days must be >= 0/,
    );
    expect(() =>
      resolveWindow({
        since: "2026-06-15",
        until: "2026-06-01",
        now: FIXED_NOW,
      }),
    ).toThrow(/must not be later/);
  });
});

describe("discoverTraces and importTraces", () => {
  it("discovers files respecting mtime cutoffs, overrides, and useDefaults=false", () => {
    const home = makeTempDir();
    const claudeFile = writeJsonl(
      join(home, ".claude/projects/demo/s1.jsonl"),
      [{ type: "user" }],
    );
    const codexFile = writeJsonl(join(home, ".codex/sessions/2026/r1.jsonl"), [
      { type: "session_meta" },
    ]);
    const oldDate = new Date("2025-01-01T00:00:00Z");
    const recentDate = new Date("2026-06-14T00:00:00Z");
    utimesSync(claudeFile, oldDate, oldDate);
    utimesSync(codexFile, recentDate, recentDate);

    const report = discoverTraces({
      homeDir: home,
      env: {},
      days: 30,
      now: FIXED_NOW,
    });
    expect(report.schema_version).toBe(SCHEMA_VERSION);
    const byH = new Map(report.harnesses.map((h) => [h.harness, h]));
    expect(byH.get("claude-code")?.total_files).toBe(1);
    expect(byH.get("claude-code")?.eligible_files).toBe(0);
    expect(byH.get("codex")?.eligible_files).toBe(1);

    const custom = discoverTraces({
      sources: [{ harness: "claude-code", path: claudeFile }],
      useDefaults: false,
      days: 0,
      now: FIXED_NOW,
    });
    const byC = new Map(custom.harnesses.map((h) => [h.harness, h]));
    expect(byC.get("claude-code")?.eligible_files).toBe(1);
    expect(byC.get("claude-code")?.roots[0]?.origin).toBe("agreed");
    expect(byC.get("codex")?.roots).toEqual([]);
  });

  it("supports dryRun, live inserts, dedup, and refresh callbacks", async () => {
    const home = makeTempDir();
    writeJsonl(
      join(home, ".claude/projects/demo/golden.jsonl"),
      materializeContentParts(FIXTURE.inputs["claude-code"]),
    );
    await expect(
      importTraces(null, { homeDir: home, env: {}, dryRun: false }),
    ).rejects.toThrow(FactsError);
    const queries: string[] = [];
    const existing = new Set<string>();
    const fakeRun: SqlRunner = async (sql) => {
      queries.push(sql);
      if (sql.includes("FROM system.tables")) {
        return '{"name":"spans"}\n{"name":"logs"}\n{"name":"hook_events"}';
      }
      if (sql.includes("SELECT DISTINCT sid")) {
        return [...existing].map((sid) => JSON.stringify({ sid })).join("\n");
      }
      return "";
    };
    const baseOpts = {
      homeDir: home,
      env: {},
      days: 30,
      hostName: "devbox",
      now: FIXED_NOW,
    };
    const dry = await importTraces(fakeRun, { ...baseOpts, dryRun: true });
    expect(dry.mode).toBe("dry_run");
    expect(dry.totals.sessions_imported).toBe(1);
    expect(queries.some((q) => q.startsWith("INSERT INTO"))).toBe(false);
    const existingQuery = queries.find((q) =>
      q.startsWith("SELECT DISTINCT sid"),
    );
    expect(existingQuery).toBeDefined();
    const unionBranches = existingQuery!.split(/\bUNION\s+ALL\b/i);
    expect(unionBranches.length).toBeGreaterThanOrEqual(2);
    for (const branch of unionBranches) {
      expect(branch).toMatch(/\bts\s*>=\s*toDateTime64\(/);
    }

    queries.length = 0;
    let refreshed = false;
    const live = await importTraces(fakeRun, baseOpts, {
      refreshSnapshots: async () => {
        refreshed = true;
      },
    });
    expect(live.mode).toBe("import");
    expect(live.refresh.snapshots_refreshed).toBe(true);
    expect(refreshed).toBe(true);
    expect(
      queries.some((q) => q.startsWith("INSERT INTO introspection.spans")),
    ).toBe(true);

    existing.add("sess-claude-golden");
    const second = await importTraces(fakeRun, baseOpts);
    expect(second.totals.sessions_imported).toBe(0);
    expect(second.totals.sessions_skipped_existing).toBe(1);
  });
});
