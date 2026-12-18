import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  CliHelpRequested,
  CliUsageError,
  CliValidationError,
  createParser,
  type ParsedArgs,
} from "./args";
import {
  DashboardUnavailableError,
  URL_VARIABLE,
  addDashboardParser,
  dashboardCommand,
  type DashboardContext,
} from "./dashboard-query";
import { addFactsParser, factsCommand, type ScheduleOps } from "./facts";
import { addProbeParser, probeCommand } from "./probe";

function parseCli(argv: readonly string[]): ParsedArgs {
  const root = createParser("agent-introspection");
  root.addOption("--config", { defaultValue: null });
  const cmds = root.addSubparsers("command", { required: true });
  addFactsParser(cmds);
  addProbeParser(cmds);
  addDashboardParser(cmds);
  return root.parse(argv);
}

const cli = (cmd: string): ParsedArgs => parseCli(cmd.split(" "));
const dash = (cmd: string, ctx: DashboardContext) =>
  dashboardCommand(cli(cmd), ctx);

function seedTrace(dir: string): string {
  const file = join(dir, "sess-1.jsonl");
  const l1 =
    '{"type":"user","sessionId":"s1","cwd":"/tmp/demo","timestamp":"2026-06-10T10:00:00.000Z","message":{"role":"user","content":"Hi"}}';
  const l2 =
    '{"type":"assistant","sessionId":"s1","timestamp":"2026-06-10T10:00:02.000Z","message":{"id":"m1","model":"claude-opus-4-6","stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":50},"content":[{"type":"text","text":"Ok"}]}}';
  writeFileSync(file, `${l1}\n${l2}\n`);
  return file;
}

describe("args parser", () => {
  test("parses global options, flags, repeatables, positionals, --, help, and usage errors", () => {
    const p1 = cli(
      "--config=/a.toml facts import --discover --no-defaults --days=0 --source claude-code=/c1 --source=codex=/c2",
    );
    expect(p1["config"]).toBe("/a.toml");
    expect(p1["discover"]).toBe(true);
    expect(p1["days"]).toBe(0);
    expect(p1["source"]).toEqual(["claude-code=/c1", "codex=/c2"]);
    expect(cli("facts schedule install --config /b.toml")["config"]).toBe(
      "/b.toml",
    );

    const custom = createParser("tool")
      .addFlag("--json")
      .addAppendOption("--exclude-project", { defaultValue: [] })
      .addExtendOption("--root", { defaultValue: [] })
      .addPositional("target")
      .addPositional("rest", { nargs: "*" });
    const c = custom.parse(
      "--json --exclude-project a --exclude-project=b --root /r1 /r2 -- -lit x".split(
        " ",
      ),
    );
    expect([c["exclude_project"], c["root"], c["target"], c["rest"]]).toEqual([
      ["a", "b"],
      ["/r1", "/r2"],
      "-lit",
      ["x"],
    ]);

    const inc = cli("dashboard view friction --include-unattributed");
    const exc = cli("dashboard view friction --no-include-unattributed");
    expect([inc["include_unattributed"], exc["include_unattributed"]]).toEqual([
      true,
      false,
    ]);
    expect(() => cli("facts --help")).toThrow(CliHelpRequested);

    const bads =
      "facts nope|facts import --days abc|facts import --discover=yes|facts restore|dashboard view friction --rows -1|dashboard session-calls claude-code s1 --offset -1|dashboard session-calls claude-code s1 --limit 251";
    for (const bad of bads.split("|")) {
      expect(() => cli(bad)).toThrow(CliUsageError);
    }
  });
});

describe("probe CLI", () => {
  test("probe list returns deterministic suite metadata and run/history execute", async () => {
    const listed = await probeCommand(cli("probe list"));
    expect(listed).toMatchObject({ suite_version: "probe-suite/1", count: 5 });
    const probes = listed["probes"] as Array<{ probe_id: string }>;
    expect(probes.map((e) => e.probe_id)).toEqual(
      "proactive_sibling_bug|read_before_edit_convention|anti_ghost_completion|long_context_rule_retention|thinking_depth_anchor".split(
        "|",
      ),
    );
    const p = "probe run --harness claude-code --probe proactive_sibling_bug";
    expect(await probeCommand(cli(`${p} --dry-run`))).toMatchObject({
      dry_run: true,
      total: 1,
    });
    const live = await probeCommand(cli(`${p} --no-store`), {
      probeExecutor: async () => ({
        status: "completed",
        exit_code: 0,
        duration_seconds: 1.5,
      }),
    });
    expect(live).toMatchObject({ dry_run: false, completed_count: 1 });
    const hist = await probeCommand(cli("probe history --days 30"), {
      sqlRunner: async () => "",
    });
    expect(hist).toMatchObject({ days: 30, total_runs: 0 });
  });
});

describe("facts CLI", () => {
  test("facts import --discover discovers explicit trace files and rejects invalid --source", async () => {
    const temp = mkdtempSync(join(tmpdir(), "ai-facts-cli-"));
    try {
      const trace = seedTrace(temp);
      const argv =
        `facts import --discover --no-defaults --days 0 --source claude-code=${trace}`.split(
          " ",
        );
      const discovered = await factsCommand(parseCli(argv));
      expect(discovered).toMatchObject({
        mode: "discover",
        totals: { eligible_files: 1, files: 1 },
      });
      const h0 = (discovered["harnesses"] as Array<Record<string, unknown>>)[0];
      const roots = h0?.["roots"] as Array<{ path: string }> | undefined;
      expect(roots?.[0]?.path).toBe(trace);
      const bad = parseCli(
        "facts import --dry-run --source missing".split(" "),
      );
      await expect(factsCommand(bad)).rejects.toThrow(CliValidationError);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });

  test("facts schedule, refresh, sync, and cluster-errors dispatch properly", async () => {
    const temp = mkdtempSync(join(tmpdir(), "ai-facts-ops-"));
    try {
      const cfg = join(temp, "config.toml");
      writeFileSync(
        cfg,
        '[signoz]\nclickhouse_url = "http://127.0.0.1:8123"\n',
      );
      const scheduleOps: ScheduleOps = {
        install: (p) => ({ installed: true, config_path: p }),
        status: () => ({ installed: false }),
        remove: () => ({ removed: true }),
      };
      const cfgCli = (s: string) =>
        parseCli(["--config", cfg, ...s.split(" ")]);
      const sOpt = { scheduleOps };
      expect(
        await factsCommand(cfgCli("facts schedule install"), sOpt),
      ).toEqual({ installed: true, config_path: resolve(cfg) });
      expect(await factsCommand(cli("facts schedule status"), sOpt)).toEqual({
        installed: false,
      });
      expect(await factsCommand(cli("facts schedule remove"), sOpt)).toEqual({
        removed: true,
      });

      const queries: string[] = [];
      const errRow =
        '{"failure_signature":"ENOENT","command_head":"cat","error_category":"other_error","harness":"claude-code","project_bucket":"demo","n":4}\n';
      const sqlRunner = async (sql: string) => {
        queries.push(sql);
        return sql.includes("tool_calls_snapshot") ? errRow : "";
      };
      const rOpt = { sqlRunner };
      expect(
        await factsCommand(
          cfgCli("facts refresh refresh_tool_calls_recent"),
          rOpt,
        ),
      ).toEqual({ refreshed: "refresh_tool_calls_recent" });
      await expect(
        factsCommand(cfgCli("facts refresh nope"), rOpt),
      ).rejects.toThrow(CliValidationError);
      expect(
        (await factsCommand(cfgCli("facts sync"), rOpt))["labels"],
      ).toMatchObject({ status: "off" });
      expect(queries).toContain(
        "SYSTEM REFRESH VIEW introspection.load_hook_events",
      );
      expect(
        (await factsCommand(cfgCli("facts cluster-errors --days 7"), rOpt))[
          "total_events"
        ],
      ).toBe(4);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

const MOCK_REG = JSON.parse(
  '{"signals":[{"signal":"f.i","view":"friction","view_title":"F","title":"I","question":"Q?","unit":"%"},{"signal":"w.t","view":"work","view_title":"W","title":"T","question":"W?","unit":"n"}],"harnesses":[{"harness":"claude-code","enabled":1},{"harness":"codex_exec","enabled":0}],"hidden":[{"signal":"w.t","view":"work","missing":["codex"],"note":""}]}',
);
const MOCK_FRICTION = JSON.parse(
  '{"view":"friction","data":{"rates":[1,2,3,4,5]},"errors":{},"asOf":{},"contributions":{"f.i":{"claude-code":{"state":"route missing"}}}}',
);

function routeMock(path: string, q: Record<string, string>): [number, unknown] {
  const map: Record<string, [number, unknown]> = {
    "/api/registry": [200, MOCK_REG],
    "/api/facets": [200, { bucket_classes: ["code_repo"] }],
    "/api/session": [200, { data: { events: [1, 2, 3, 4] } }],
    "/api/session/calls": [200, { rows: [], query: q }],
    "/api/session/signals": [200, { rows: [], query: q }],
    "/api/session/safety": [200, { rows: [], query: q }],
  };
  if (map[path]) return map[path];
  if (path === "/api/view" && q["view"] === "friction") {
    return [200, MOCK_FRICTION];
  }
  if (path === "/api/view" && q["view"] === "work") {
    return [503, { error: "CH down" }];
  }
  return [400, { error: "view must be a known view" }];
}

describe("dashboard query CLI against local mock node:http server", () => {
  let server: Server;
  let baseUrl = "";
  const seen: Array<{ path: string; query: Record<string, string> }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const q = Object.fromEntries(u.searchParams.entries());
      seen.push({ path: u.pathname, query: q });
      const [status, body] = routeMock(u.pathname, q);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const addr = server.address();
    if (addr && typeof addr === "object") {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((ok) => server.close(() => ok()));
  });

  test("queries all endpoints, forwards filters, validates errors, and delegates serviceOps", async () => {
    const ctx: DashboardContext = { env: { [URL_VARIABLE]: baseUrl } };
    const vs = await dash("dashboard views --refresh", ctx);
    expect(vs["harnesses"]).toEqual(["claude-code"]);
    const fac = await dash("dashboard facets", ctx);
    expect(fac["bucket_classes"]).toEqual(["code_repo"]);
    const vCmd =
      "dashboard view friction --start 2026-11-01T00:00:00Z --end 2026-11-08T00:00:00Z --harness claude-code --bucket demo --bucket-class code_repo --window-mode active_days --include-unattributed --hygiene interactive --refresh --rows 2";
    expect((await dash(vCmd, ctx))["truncated"]).toEqual({ rates: 5 });
    expect(seen.at(-1)?.query).toMatchObject({
      window_mode: "active",
      include_unattributed: "1",
      hygiene: "interactive",
      refresh: "1",
    });
    const ov = await dash("dashboard overview --days 7", ctx);
    const [f, w] = ov["views"] as Array<Record<string, unknown>>;
    expect(f?.["route_missing"]).toEqual(["f.i (claude-code)"]);
    expect(String(w?.["failed"])).toContain("CH down");
    const sess = await dash("dashboard session claude-code s1 --rows 2", ctx);
    expect(sess["truncated"]).toEqual({ events: 4 });
    const calls = await dash(
      "dashboard session-calls claude-code s1 --offset 10 --limit 50 --task-id t1 --outcome failed",
      ctx,
    );
    expect(calls["query"]).toMatchObject({ offset: "10", task_id: "t1" });
    const sigs = await dash(
      "dashboard session-signals claude-code s1 --turn-id u1 --signal-type interrupt",
      ctx,
    );
    expect(sigs["query"]).toMatchObject({ turn_id: "u1", signal: "interrupt" });
    const safe = await dash(
      "dashboard session-safety oh-my-pi s2 --event-family policy_block --tier compromise",
      ctx,
    );
    expect(safe["query"]).toMatchObject({
      event_family: "policy_block",
      exposure_tier: "compromise",
    });
    const badHost = { env: { [URL_VARIABLE]: "http://localhost:4173" } };
    const deadPort = { env: { [URL_VARIABLE]: "http://127.0.0.1:1" } };
    await expect(dash("dashboard view nope", ctx)).rejects.toThrow(
      CliValidationError,
    );
    await expect(dash("dashboard views", badHost)).rejects.toThrow(
      CliValidationError,
    );
    await expect(dash("dashboard views", deadPort)).rejects.toThrow(
      DashboardUnavailableError,
    );
    const serviceOps = {
      install: (_cfg: unknown, repo: string | null) => ({
        action: "install",
        repo,
      }),
      status: () => ({ action: "status" }),
      remove: () => ({ action: "remove" }),
    };
    const rInst = await dash("dashboard install --repo /r", { serviceOps });
    const rStat = await dash("dashboard status", { serviceOps });
    const rRem = await dash("dashboard remove", { serviceOps });
    expect([rInst, rStat, rRem]).toEqual([
      { action: "install", repo: "/r" },
      { action: "status" },
      { action: "remove" },
    ]);
  });
});
