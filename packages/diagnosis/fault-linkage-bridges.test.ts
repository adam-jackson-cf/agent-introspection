import { Database } from "bun:sqlite";
import { afterAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as br from "./bridges";
import * as fl from "./fault-linkage";
import { buildFaultLinkageFixture } from "./fault-linkage-test-fixtures";

const TMP = mkdtempSync(join(tmpdir(), "diag-fl-br-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const CANARIES = [
  "CANARY_PROMPT",
  "CANARY_PROSE",
  "CANARY_DIFF",
  "CANARY_REVIEW",
  "sk-canary1234567890abcdef",
  "ghp_CanarySecretToken1234567890",
  "AKIAIOSFODNN7CANARY1",
  "/Users/secretuser",
  "/home/secretuser",
];

function assertP5Clean(payload: unknown): void {
  const text = JSON.stringify(payload);
  for (const canary of CANARIES) expect(text).not.toContain(canary);
}

function throwEnoent(): string {
  const err = new Error("missing") as NodeJS.ErrnoException;
  err.code = "ENOENT";
  throw err;
}

function writeLines(filePath: string, lines: readonly string[]): void {
  writeFileSync(filePath, `${lines.join("\n")}\n`);
}

const BASE = fl.parseTimestampUtc("2026-11-01T12:00:00Z");
const ts = (sec = 0): string => fl.formatTimestampUtc(BASE + sec);

describe("fault-linkage deterministic behavior", () => {
  it("parses/formats UTC timestamps deterministically and validates errors", () => {
    const samples: ReadonlyArray<readonly [string | number, number, string]> = [
      ["2026-11-01", 1793491200, "2026-11-01T00:00:00Z"],
      ["2026-11-01T12:00:00", 1793534400, "2026-11-01T12:00:00Z"],
      ["2026-11-01 14:00:00+02:00", 1793534400, "2026-11-01T12:00:00Z"],
      ["2026-11-01T12:00:00.500000Z", 1793534400.5, "2026-11-01T12:00:00Z"],
      [-0.5, -0.5, "1969-12-31T23:59:59Z"],
      [0, 0, "1970-01-01T00:00:00Z"],
      [1_700_000_000.5, 1_700_000_000.5, "2023-11-14T22:13:20Z"],
    ];
    for (const [raw, expEpoch, expIso] of samples) {
      const e = fl.parseTimestampUtc(raw);
      expect(e).toBe(expEpoch);
      expect(fl.formatTimestampUtc(e)).toBe(expIso);
    }
    expect(fl.parseTimestampUtc(new Date("2026-11-01T12:00:00Z"))).toBe(BASE);
    expect(() => fl.parseTimestampUtc("   ")).toThrow("Empty timestamp");
    expect(() => fl.parseTimestampUtc("2026-02-30T00:00:00Z")).toThrow();
    expect(() => fl.parseTimestampUtc(null as unknown as string)).toThrow(
      TypeError,
    );
    expect(() =>
      fl.telemetryFailureEventFromMapping({
        project_bucket: "r",
        file_path: "a.py",
        ts: ts(),
        event_kind: "bad_kind",
      }),
    ).toThrow("Unsupported telemetry failure");
  });

  it("links faults & summarizes across windows, ratchets, drag, dedup, cutoff & unmeasured telemetry", () => {
    const { e, ev, c, cut } = buildFaultLinkageFixture(ts);
    const recs = fl.linkFaults(e, ev, c);
    expect(recs).toHaveLength(6);
    expect(() => fl.faultLinkageWindowFor(recs[0]!, "90d")).toThrow(
      "Unknown window",
    );
    expect(fl.windowTotalFaults(recs[0]!.window_24h)).toBe(2);
    expect(fl.windowHasFault(recs[0]!.window_24h)).toBe(true);
    expect(fl.windowTotalFaults(recs[0]!.window_30d)).toBeGreaterThan(
      fl.windowTotalFaults(recs[0]!.window_24h),
    );
    expect(
      fl.entityChangeToDict(fl.entityChangeFromMapping(e[0]!)).file_path,
    ).toBe("src/app.py");
    const sum = fl.summarizeFaultLinkage(recs);
    const sumCut = fl.summarizeFaultLinkage(recs, { observationCutoff: cut });
    const sumUnm = fl.summarizeFaultLinkage(recs, {
      observationCutoff: cut,
      telemetryMeasured: false,
    });
    const sumEmpty = fl.summarizeFaultLinkage([]);
    expect(sum.total_entities).toBe(6);
    expect(sum.overall.windows["24h"].tool_failures).not.toBeNull();
    expect(sumCut.observation_cutoff).toBe(cut);
    expect(sumUnm.overall.windows["24h"].tool_failures).toBeNull();
    expect(sumEmpty.total_entities).toBe(0);
  });
});

describe("bridges deterministic parsing & P5 safety", () => {
  it("reads agent-rails events (JSONL, SQLite native & CLI parity, corrupt DB, dirs, bounds)", () => {
    const dir = join(TMP, "rails");
    const emptyDir = join(TMP, "rails-empty");
    mkdirSync(dir, { recursive: true });
    mkdirSync(emptyDir, { recursive: true });
    writeLines(join(dir, "audit.jsonl"), [
      '{"ts":"2026-11-01T10:00:00Z","repoDir":"/Users/secretuser/Projects/work/agent-introspection","session_id":"old","rule_id":"r.old","decision":"allow","prompt":"CANARY_PROMPT"}',
      '{"timestamp":"2026-11-05T14:30:00Z","workdir":"/Users/secretuser/Projects/work/agent-introspection-worktrees/wt","sessionId":"s1","ruleId":"r.deny","decision":"DENY","hookEvent":"PreToolUse","duration_ms":12.5,"diff":"CANARY_DIFF"}',
      "{bad json",
      '["not-object"]',
    ]);
    const dbPath = join(dir, "decisions.sqlite3");
    const db = new Database(dbPath);
    db.run(
      "CREATE TABLE decisions (created_at TEXT, repo_dir TEXT, session_id TEXT, rule_id TEXT, decision TEXT, hook_event TEXT, latency_ms REAL, raw_prompt TEXT)",
    );
    const ins = db.prepare("INSERT INTO decisions VALUES (?,?,?,?,?,?,?,?)");
    ins.run(
      "2026-11-06T09:00:00Z",
      "/home/secretuser/Projects/work/raidar",
      "s2",
      "r.ask",
      "force_ask",
      "PreToolUse",
      7.75,
      "CANARY_PROMPT",
    );
    ins.run(
      "2026-11-06T10:00:00Z",
      "/Users/secretuser/unknown/priv",
      "s3",
      "sk-canary1234567890abcdef",
      "allow",
      "PostToolUse",
      1.5,
      "CANARY_DIFF",
    );
    ins.run(
      "2026-11-12T10:00:00Z",
      "demo",
      "s4",
      "r.late",
      "block",
      "Stop",
      2.0,
      "",
    );
    db.close();
    writeFileSync(join(dir, "corrupt.sqlite3"), "not a sqlite file");
    const paths = [dir, emptyDir, join(TMP, "missing.jsonl")];
    const opts = {
      since: "2026-11-02T00:00:00Z",
      until: "2026-11-08T00:00:00Z",
    };
    const tsNative = br.readAgentRailsEvents(paths, opts);
    assertP5Clean(tsNative);
    if (spawnSync("sqlite3", ["--version"], { stdio: "ignore" }).status === 0) {
      const tsCli = br.readAgentRailsEvents(paths, {
        ...opts,
        sqliteOptions: { disableNativeSqlite: true },
      });
      expect(tsNative).toEqual(tsCli);
    }
    expect(tsNative.status).toBe("partial");
    expect(tsNative.event_count).toBe(3);
    expect(tsNative.events.map((ev) => ev.project_bucket)).toEqual([
      "agent-introspection",
      "raidar",
      "unattributed",
    ]);
  });

  it("reads jev guard audit (label correlation, date-stem, empty & missing)", () => {
    const root = join(TMP, "jev");
    const pdir = join(root, "scope-guard");
    mkdirSync(pdir, { recursive: true });
    writeLines(join(pdir, "2026-11-10.jsonl"), [
      '{"id":"e1","ts":"2026-11-10T08:00:00Z","decision":"BLOCK","score":0.91234,"shadow_mode":true,"latency_ms":43.2,"prompt":"CANARY_PROMPT"}',
      '{"id":"e2","decision":"allow","score":0.12,"label":"clean","shadow_mode":false,"duration_ms":18,"state":"CANARY_PROSE"}',
      "corrupt",
    ]);
    writeFileSync(
      join(root, "labels.jsonl"),
      '{"event_id":"e1","ts":"2026-11-10T09:00:00Z","policy":"scope-guard","decision":"block","human_label":"true_positive","shadow_mode":true,"latency_ms":0,"notes":"CANARY_REVIEW"}\n',
    );
    const empty = join(TMP, "jev-empty");
    mkdirSync(empty, { recursive: true });
    const missing = join(TMP, "jev-missing");
    const tsOut = {
      ok: br.readJevGuardAudit(root, {
        since: "2026-11-01T00:00:00Z",
        until: "2026-11-15T00:00:00Z",
      }),
      empty: br.readJevGuardAudit(empty),
      missing: br.readJevGuardAudit(missing),
    };
    assertP5Clean(tsOut);
    expect(tsOut.ok.status).toBe("ok");
    expect(tsOut.ok.event_count).toBe(2);
    expect(tsOut.ok.events.some((e) => e.label === "true_positive")).toBe(true);
    expect(tsOut.empty.status).toBe("empty");
    expect(tsOut.missing.status).toBe("missing");
  });

  it("reads session JSONL metadata (CC, OMP, structured blocks, bounded windows)", () => {
    const dir = join(TMP, "sessions");
    mkdirSync(dir, { recursive: true });
    const cc = join(dir, "cc.jsonl");
    const omp = join(dir, "omp.jsonl");
    const structured = join(dir, "structured.jsonl");
    writeLines(cc, [
      '{"sessionId":"cc-1","timestamp":"2026-11-01T10:00:00Z","type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/Users/secretuser/app/a.py","old_string":"CANARY_DIFF"}},{"type":"tool_use","name":"Edit","input":{"file_path":"/Users/secretuser/app/a.py"}}]}}',
      '{"sessionId":"cc-1","timestamp":"2026-11-01T10:01:00Z","type":"user","message":{"role":"user","content":[{"type":"tool_result","output_length":512,"content":"CANARY_PROMPT"},{"type":"tool_result","content":"héllo"}]}}',
      '{"sessionId":"cc-1","timestamp":"2026-11-01T10:02:00Z","type":"user","message":{"role":"user","content":"[Request interrupted by user]"}}',
      '{"sessionId":"cc-1","type":"assistant","message":{"role":"assistant","content":[]}}',
      '{"sessionId":"cc-1","timestamp":"2026-12-01T00:00:00Z","type":"system","interrupted":true}',
      "bad",
    ]);
    writeLines(omp, [
      '{"type":"session","id":"omp-1","timestamp":"2026-11-02T10:00:00Z"}',
      '{"type":"message","timestamp":"2026-11-02T10:00:01Z","message":{"role":"assistant","content":[{"type":"toolCall","name":"edit","arguments":{"path":"/home/secretuser/scout/main.go"}}]}}',
      '{"type":"message","timestamp":"2026-11-02T10:00:02Z","message":{"role":"toolResult","content":[{"type":"text","text":"ok-bytes"}]}}',
      '{"type":"message","timestamp":"2026-11-02T10:00:03Z","message":{"role":"assistant","stopReason":"aborted","content":[]}}',
    ]);
    writeLines(structured, [
      '{"type":"tool_result","content":[{"type":"text","text":"12345"},"67890"]}',
      '{"type":"tool_result","content":{"text":"abc"}}',
      '{"type":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}',
    ]);
    const tsOut = {
      cc: br.readSessionJsonlMetadata([cc], {
        harness: "cc",
        since: "2026-11-01T00:00:00Z",
        until: "2026-11-05T00:00:00Z",
      }),
      omp: br.readSessionJsonlMetadata([omp, join(TMP, "nope.jsonl")], {
        harness: "omp",
      }),
      structured: br.readSessionJsonlMetadata([structured], {
        harness: "claude-code",
      }),
    };
    assertP5Clean(tsOut);
    expect(tsOut.cc.status).toBe("ok");
    expect(tsOut.cc.sessions[0]).toMatchObject({
      session_id: "cc-1",
      terminal_interrupt_count: 1,
    });
    expect(tsOut.omp.status).toBe("partial");
    expect(tsOut.omp.sessions[0]).toMatchObject({
      session_id: "omp-1",
      terminal_interrupt_count: 1,
    });
    expect(tsOut.structured.status).toBe("ok");
  });

  it("fetches gh PR metadata (cutoff, pagination >100, list check-runs, P5 & errors)", () => {
    const pages: Record<string, string> = {
      "repos/acme/demo/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1":
        '[{"number":20,"state":"closed","created_at":"2026-11-01T10:00:00Z","updated_at":"2026-11-10T10:00:00Z","closed_at":"2026-11-10T10:00:00Z","merged_at":"2026-11-10T10:00:00Z","title":"CANARY_PROMPT","body":"ghp_CanarySecretToken1234567890","review_comments":2,"head":{"sha":"aaaa1111bbbb"}},{"number":21,"state":"closed","created_at":"2026-11-02T10:00:00Z","updated_at":"2026-11-04T10:00:00Z","closed_at":"2026-11-04T10:00:00Z","merged_at":null,"review_comments":7,"head":{"sha":"cccc2222dddd"}}]',
      "repos/acme/demo/pulls/20/reviews?per_page=100&page=1": JSON.stringify(
        Array.from({ length: 100 }, () => ({
          submitted_at: "2026-11-02T10:00:00Z",
        })),
      ),
      "repos/acme/demo/pulls/20/reviews?per_page=100&page=2":
        '[{"submitted_at":"2026-11-01T10:30:00Z","body":"CANARY_REVIEW"}]',
      "repos/acme/demo/pulls/20/comments?per_page=100&page=1":
        '[{"id":1,"created_at":"2026-11-02T11:00:00Z"},{"id":2,"created_at":"2026-11-09T11:00:00Z"}]',
      "repos/acme/demo/pulls/21/reviews?per_page=100&page=1":
        '[{"submitted_at":"2026-11-02T10:30:00Z"}]',
      "repos/acme/demo/pulls/21/comments?per_page=100&page=1":
        '[{"id":3,"created_at":"2026-11-03T11:00:00Z"}]',
      "repos/acme/demo/commits/cccc2222dddd/check-runs?per_page=100&page=1":
        '[{"conclusion":"success","started_at":"2026-11-03T10:00:00Z","completed_at":"2026-11-03T10:05:00Z"},{"conclusion":"failure","started_at":"2026-11-04T10:00:00Z","completed_at":"2026-11-06T10:00:00Z"},{"conclusion":"custom_state","started_at":"2026-11-04T10:00:00Z","completed_at":"2026-11-04T10:05:00Z"}]',
    };
    const runner: br.CommandRunner = (cmd) => pages[cmd[2]!] ?? "[]";
    const tsRes = br.fetchGhPrMetadata("acme/demo", {
      since: "2026-10-01T00:00:00Z",
      until: "2026-11-05T00:00:00Z",
      runner,
    });
    assertP5Clean(tsRes);
    expect(tsRes.status).toBe("ok");
    expect(tsRes.pr_count).toBe(2);
    expect(tsRes.prs.find((p) => p.number === 20)?.review_count).toBe(101);
    const bad = [
      br.fetchGhPrMetadata("bad slug; rm -rf /").status,
      br.fetchGhPrMetadata("acme/demo", { runner: throwEnoent }).status,
      br.fetchGhPrMetadata("acme/demo", { runner: () => "not-json" }).status,
      br.fetchGhPrMetadata("acme/demo", { runner: () => '{"msg":"rate"}' })
        .status,
    ];
    expect(bad).toEqual(["invalid_repo", "unavailable", "error", "error"]);
  });
});
