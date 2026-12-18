import { afterAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import * as br from "./bridges";
import * as fl from "./fault-linkage";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const PY = join(REPO_ROOT, ".venv/bin/python");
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

function pyJson<T>(code: string, payload: unknown = null): T {
  const out = execFileSync(PY, ["-c", code], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    input: JSON.stringify(payload),
  });
  return JSON.parse(out) as T;
}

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

describe("fault-linkage Python parity", () => {
  it("parses/formats UTC timestamps identically and validates errors", () => {
    const samples = [
      "2026-11-01",
      "2026-11-01T12:00:00",
      "2026-11-01 14:00:00+02:00",
      "2026-11-01T12:00:00.500000Z",
      -0.5,
      0,
      1_700_000_000.5,
    ];
    const pyRes = pyJson<Array<[number, string]>>(
      "import json,sys; from agent_introspection.diagnosis import fault_linkage as fl;" +
        "xs=json.load(sys.stdin); print(json.dumps([[fl.parse_timestamp_utc(x),fl.format_timestamp_utc(fl.parse_timestamp_utc(x))] for x in xs]))",
      samples,
    );
    expect(
      samples.map((x) => {
        const e = fl.parseTimestampUtc(x);
        return [e, fl.formatTimestampUtc(e)];
      }),
    ).toEqual(pyRes);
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

  it("matches Python link_faults & summarize_fault_linkage across windows, ratchets, drag, dedup, cutoff & unmeasured telemetry", () => {
    const raw = pyJson<{
      e: fl.RawMapping[];
      ev: fl.RawMapping[];
      c: fl.RawMapping[];
      cut: string;
      expected: unknown;
    }>(`
import json
from agent_introspection.diagnosis import fault_linkage as fl
base = fl.parse_timestamp_utc("2026-11-01T12:00:00Z")
ts = lambda s=0: fl.format_timestamp_utc(base + s)
D = 86400
e = [
  {"project_bucket":"repo","commit_sha":"c0","commit_ts":ts(0),"file_path":"./src/app.py","qualified_name":"app.run","change_type":"created","cognitive_delta":2,"sloc_delta":20,"session_id":"s0","harness":"claude-code","model":"claude-sonnet-4-6","effort":"high","post_compaction":True,"commit_author_mode":"agent_matched"},
  {"project_bucket":"repo","commit_sha":"c0","commit_ts":ts(0),"file_path":"src/app.py","qualified_name":"app.other","change_type":"created","cognitive_delta":1,"sloc_delta":5,"session_id":"s0","harness":"codex-app-server","model":"gpt-5.4","effort":"medium","post_compaction":False},
  {"project_bucket":"repo","commit_sha":"c_t1","commit_ts":ts(7200),"file_path":"tests/test_app.py","qualified_name":"test_run","is_test_file":True,"sloc_delta":8,"session_id":"s0"},
  {"project_bucket":"repo","commit_sha":"c1","commit_ts":ts(2*D),"file_path":"src/app.py","qualified_name":"app.run","cognitive_delta":3,"sloc_delta":10,"gross_churn_lines":12,"session_id":"s2"},
  {"project_bucket":"repo","commit_sha":"c2","commit_ts":ts(5*D),"file_path":"src/app.py","qualified_name":"app.run","cognitive_delta":-4,"sloc_delta":-6,"session_id":"s3"},
  {"project_bucket":"repo","commit_sha":"c3","commit_ts":ts(31*D),"file_path":"src/app.py","qualified_name":"app.run","cognitive_delta":5,"sloc_delta":9,"session_id":"s4"},
]
ev = [
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(-1),"event_kind":"tool_failure","session_id":"pre"},
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(0),"event_kind":"tool_failure","session_id":"eq"},
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(1),"event_kind":"AE-01","session_id":"s1"},
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(D),"event_kind":"user_correction","session_id":"s1"},
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(D+1),"event_kind":"verify_failure","session_id":"s2","qualified_name":"app.run"},
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(7*D),"event_kind":"AE-05","session_id":"s3","qualified_name":"app.other"},
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(30*D),"event_kind":"AE-04","session_id":"s5"},
  {"project_bucket":"repo","file_path":"src/app.py","ts":ts(30*D+1),"event_kind":"build_error","session_id":"late"},
]
c = [
  {"project_bucket":"repo","commit_sha":"c1","commit_ts":ts(2*D),"file_path":"src/app.py","commit_kind":"fixup","churn_lines":18,"session_id":"s2","qualified_name":"app.run","touched_test_files":["tests/test_edge.py"]},
  {"project_bucket":"repo","commit_sha":"c_file","commit_ts":ts(10*D),"file_path":"src/app.py","is_revert":True,"churn_lines":7,"session_id":"s6","touched_test_files":["tests/test_int.py"]},
]
cut = ts(20*D)
recs = fl.link_faults(e, ev, c)
expected = {
  "records": [r.to_dict() for r in recs],
  "summary": fl.summarize_fault_linkage(recs),
  "cutoff": fl.summarize_fault_linkage(recs, observation_cutoff=cut),
  "unmeasured": fl.summarize_fault_linkage(recs, observation_cutoff=cut, telemetry_measured=False),
  "empty": fl.summarize_fault_linkage([]),
}
print(json.dumps({"e": e, "ev": ev, "c": c, "cut": cut, "expected": expected}))
`);
    const recs = fl.linkFaults(raw.e, raw.ev, raw.c);
    expect(() => fl.faultLinkageWindowFor(recs[0]!, "90d")).toThrow(
      "Unknown window",
    );
    expect(fl.windowTotalFaults(recs[0]!.window_24h)).toBe(2);
    expect(fl.windowHasFault(recs[0]!.window_24h)).toBe(true);
    expect(
      fl.entityChangeToDict(fl.entityChangeFromMapping(raw.e[0]!)).file_path,
    ).toBe("src/app.py");
    expect<unknown>({
      records: recs.map(fl.faultLinkageRecordToDict),
      summary: fl.summarizeFaultLinkage(recs),
      cutoff: fl.summarizeFaultLinkage(recs, { observationCutoff: raw.cut }),
      unmeasured: fl.summarizeFaultLinkage(recs, {
        observationCutoff: raw.cut,
        telemetryMeasured: false,
      }),
      empty: fl.summarizeFaultLinkage([]),
    }).toEqual(raw.expected);
  });
});

describe("bridges Python parity & P5 safety", () => {
  it("matches Python read_agent_rails_events (JSONL, SQLite native & CLI, corrupt DB, dirs, bounds)", () => {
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
    const db = join(dir, "decisions.sqlite3");
    pyJson(
      "import json,sqlite3,sys; db=json.load(sys.stdin)['db']; c=sqlite3.connect(db);" +
        "c.execute('CREATE TABLE decisions (created_at TEXT, repo_dir TEXT, session_id TEXT, rule_id TEXT, decision TEXT, hook_event TEXT, latency_ms REAL, raw_prompt TEXT)');" +
        "c.executemany('INSERT INTO decisions VALUES (?,?,?,?,?,?,?,?)',[('2026-11-06T09:00:00Z','/home/secretuser/Projects/work/raidar','s2','r.ask','force_ask','PreToolUse',7.75,'CANARY_PROMPT')," +
        "('2026-11-06T10:00:00Z','/Users/secretuser/unknown/priv','s3','sk-canary1234567890abcdef','allow','PostToolUse',1.5,'CANARY_DIFF')," +
        "('2026-11-12T10:00:00Z','demo','s4','r.late','block','Stop',2.0,'')]); c.commit(); c.close(); print('true')",
      { db },
    );
    writeFileSync(join(dir, "corrupt.sqlite3"), "not a sqlite file");
    const paths = [dir, emptyDir, join(TMP, "missing.jsonl")];
    const opts = {
      since: "2026-11-02T00:00:00Z",
      until: "2026-11-08T00:00:00Z",
    };
    const tsNative = br.readAgentRailsEvents(paths, opts);
    const tsCli = br.readAgentRailsEvents(paths, {
      ...opts,
      sqliteOptions: { disableNativeSqlite: true },
    });
    const pyRes = pyJson<br.AgentRailsBridgeResult>(
      "import json,sys; from pathlib import Path; from agent_introspection.diagnosis import bridges; d=json.load(sys.stdin);" +
        "print(json.dumps(bridges.read_agent_rails_events([Path(p) for p in d['p']],since=d['s'],until=d['u'])))",
      { p: paths, s: opts.since, u: opts.until },
    );
    assertP5Clean(tsNative);
    expect(tsNative).toEqual(pyRes);
    expect(tsCli).toEqual(pyRes);
  });

  it("matches Python read_jev_guard_audit (label correlation, date-stem, empty & missing)", () => {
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
    const pyOut = pyJson<typeof tsOut>(
      "import json,sys; from pathlib import Path; from agent_introspection.diagnosis import bridges; d=json.load(sys.stdin);" +
        "print(json.dumps({'ok':bridges.read_jev_guard_audit(Path(d['r']),since='2026-11-01T00:00:00Z',until='2026-11-15T00:00:00Z')," +
        "'empty':bridges.read_jev_guard_audit(Path(d['e'])),'missing':bridges.read_jev_guard_audit(Path(d['m']))}))",
      { r: root, e: empty, m: missing },
    );
    assertP5Clean(tsOut);
    expect(tsOut).toEqual(pyOut);
  });

  it("matches Python read_session_jsonl_metadata (CC, OMP, structured blocks, bounded windows)", () => {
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
    const pyOut = pyJson<typeof tsOut>(
      "import json,sys; from pathlib import Path; from agent_introspection.diagnosis import bridges; d=json.load(sys.stdin);" +
        "print(json.dumps({'cc':bridges.read_session_jsonl_metadata([Path(d['cc'])],harness='cc',since='2026-11-01T00:00:00Z',until='2026-11-05T00:00:00Z')," +
        "'omp':bridges.read_session_jsonl_metadata([Path(d['omp']),Path(d['no'])],harness='omp')," +
        "'structured':bridges.read_session_jsonl_metadata([Path(d['st'])],harness='claude-code')}))",
      { cc, omp, st: structured, no: join(TMP, "nope.jsonl") },
    );
    assertP5Clean(tsOut);
    expect(tsOut).toEqual(pyOut);
  });

  it("matches Python fetch_gh_pr_metadata (cutoff, pagination >100, list check-runs, P5 & errors)", () => {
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
    const pyRes = pyJson<br.GhPrBridgeResult>(
      "import json,sys; from agent_introspection.diagnosis import bridges; p=json.load(sys.stdin);" +
        "print(json.dumps(bridges.fetch_gh_pr_metadata('acme/demo',since='2026-10-01T00:00:00Z',until='2026-11-05T00:00:00Z',runner=lambda c: p.get(c[2],'[]'))))",
      pages,
    );
    assertP5Clean(tsRes);
    expect(tsRes).toEqual(pyRes);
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
