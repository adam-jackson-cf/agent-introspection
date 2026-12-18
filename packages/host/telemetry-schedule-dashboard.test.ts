import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseConfig } from "../core/config";
import * as dash from "./dashboard-service";
import * as assets from "./runtime-assets";
import { agyOtelProblems } from "./runtime-constants";
import * as schedule from "./schedule";
import * as ti from "./telemetry-install";

const tempDirs: string[] = [];
const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const TMP_BASE = process.env["TMPDIR"] || "/tmp";
const probe = (fn: dash.HttpGet) => dash.checkHttpReadiness(4173, fn);
const HEALTHY = (): dash.HttpResponse => [200, '{"signals":[],"harnesses":[]}'];
const THROW_GET: dash.HttpGet = () => {
  throw new Error("ECONNREFUSED");
};
const NODE_LOC = (): string => "/bin/node";
const NEVER_RUN: schedule.SchedulerCommand = (...a) => {
  throw new Error(`unexpected: ${a.join(" ")}`);
};
const res = (returncode = 0, stdout = "", stderr = ""): ti.CommandResult => ({
  returncode,
  stdout,
  stderr,
});

function mkDir(prefix = "ai-host-"): string {
  const dir = fs.mkdtempSync(join(TMP_BASE, prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, text: string): void {
  fs.mkdirSync(dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
}

afterEach(() => {
  assets.clearRuntimeAssets();
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function fakeHost(
  home: string,
  platform: string,
  ctrl: schedule.SchedulerCommand,
) {
  return schedule.createSchedulerHost({
    platform,
    executablePath: join(home, "node"),
    scriptPath: join(home, "agent-introspection.mjs"),
    lingerDirectory: join(home, "linger"),
    home,
    uid: 501,
    user: "tester",
    launchctl: platform === "darwin" ? ctrl : NEVER_RUN,
    systemctl: platform === "linux" ? ctrl : NEVER_RUN,
    which: (n) => `/opt/tools/${n}`,
  });
}

function fakeLaunchd(home: string, loaded: Set<string>) {
  let refuseOnce = false;
  const ctrl: schedule.SchedulerCommand = (...args) => {
    if (args[0] === "list") return loaded.has(args[1]!) ? res() : res(113);
    if (args[0] === "bootout") {
      const label = args[1]!.split("/").pop()!;
      if (!loaded.has(label)) return res(3, "", "No such process");
      loaded.delete(label);
      return res();
    }
    if (refuseOnce && args[2] === schedule.plistFile(home)) {
      refuseOnce = false;
      return res(5, "", "boom");
    }
    const xml = fs.readFileSync(args[2]!, "utf8");
    const m = /<key>Label<\/key>\s*<string>([^<]+)<\/string>/.exec(xml);
    if (m?.[1]) loaded.add(m[1]);
    return res();
  };
  return { ctrl, refuseNext: () => (refuseOnce = true) };
}

function fakeSystemd() {
  let active = false;
  let failEnable = false;
  const ctrl: schedule.SchedulerCommand = (...args) => {
    if (args[0] === "enable" && failEnable) return res(1, "", "bad unit");
    if (args[0] === "is-active") return active ? res(0, "active") : res(3);
    if (args[0] === "is-enabled") return active ? res(0, "enabled") : res(1);
    if (args[0] === "enable" || args[0] === "restart") active = true;
    if (args[0] === "disable") active = false;
    return res();
  };
  return { ctrl, setFail: (v: boolean) => (failEnable = v) };
}

test("relay status matches Python CLI JSON in isolated temp HOME", () => {
  const home = mkDir("ai-relay-parity-");
  const cli = join(REPO_ROOT, ".venv", "bin", "agent-introspection");
  const env = { PATH: process.env["PATH"] ?? "", HOME: home };

  const py0 = spawnSync(cli, ["relay", "status"], { encoding: "utf8", env });
  expect(py0.status).toBe(0);
  expect(ti.relayStatus({ home, env: {} })).toEqual(JSON.parse(py0.stdout));

  const root = join(home, ti.RELAY_STATE_REL_PATH);
  writeFile(join(root, "spool", "a.json"), "{}");
  writeFile(join(root, "spool", "rejected", "b.json"), "{}");
  writeFile(join(root, "spool-state.json"), '{"last_error_class":"timeout"}');
  const py1 = spawnSync(cli, ["relay", "status"], { encoding: "utf8", env });
  expect(py1.status).toBe(0);
  expect(ti.relayStatus({ home, env: {} })).toEqual(JSON.parse(py1.stdout));
});

test("runtime-assets resolves disk bundles and supports overrides", () => {
  expect(assets.loadRuntimeAsset("relay.mjs").length).toBeGreaterThan(100);
  expect(assets.loadRuntimeAsset("gateway.mjs").length).toBeGreaterThan(100);
  expect(assets.loadRuntimeAsset("omp/activity.ts")).toContain("emitOmpEvent");
  assets.setRuntimeAssets({ "relay.mjs": "// override" });
  expect(assets.loadRuntimeAsset("relay.mjs")).toBe("// override");
  expect(() => assets.loadRuntimeAsset("../x.mjs")).toThrow("invalid runtime");
  assets.clearRuntimeAssets();
  expect(assets.loadRuntimeAsset("relay.mjs")).not.toBe("// override");
});

test("telemetry-install wires relay, preserves hooks/TOML, dry-run & idempotent", () => {
  const home = mkDir();
  const claude = join(home, ".claude", "settings.json");
  const guard =
    '{"hooks":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"/bin/guard"}]}]}}';
  writeFile(claude, guard);
  const cfg = join(home, ti.RELAY_CONFIG_REL_PATH);
  const oldToml =
    '[relay]\nendpoint = "https://old"\nauth_token_env = "TOK"\n[relay.tls]\nca_file = "/ca.pem"\n';
  writeFile(cfg, oldToml);
  const opts: ti.RelayInstallOptions = {
    home,
    endpoint: "https://telemetry.corp",
    proxyEnabled: true,
    runtimeBinary: "/usr/local/bin/node",
    activateService: false,
  };
  const macEnv = { platformName: "darwin", env: {} };
  const dry = ti.installRelay({ ...opts, dryRun: true }, macEnv);
  expect(dry.dry_run).toBe(true);
  expect(fs.existsSync(join(home, ti.RELAY_REL_PATH))).toBe(false);

  const harnesses = ["claude-code", "agy", "omp", "codex"];
  const r1 = ti.installRelay(opts, { ...macEnv, harnesses });
  expect(r1.bundle.action).toBe("add");
  expect(r1.proxy_service?.state).toBe("installed");
  expect(agyOtelProblems(home)).toEqual([]);
  const toml = fs.readFileSync(cfg, "utf8");
  expect(toml).toContain('endpoint = "https://telemetry.corp"');
  expect(toml).toContain('auth_token_env = "TOK"');
  expect(toml).toContain('ca_file = "/ca.pem"');
  expect(fs.readFileSync(claude, "utf8")).toContain("/bin/guard");
  const ompRel = ".omp/plugins/node_modules/agent-introspection-activity";
  expect(fs.lstatSync(join(home, ompRel)).isSymbolicLink()).toBe(true);

  const r2 = ti.installRelay(opts, { ...macEnv, harnesses: ["claude-code"] });
  expect(r2.bundle.action).toBe("unchanged");
  expect(r2.config.action).toBe("unchanged");
});

test("telemetry-install gateway, doctor, flush, and harness hooks with fakes", () => {
  const home = mkDir();
  const base = {
    home,
    installService: true,
    activateService: false,
    runtimeBinary: "/usr/bin/node",
    platformName: "darwin",
  };
  const tokEnv = { INTROSPECTION_GATEWAY_AUTH_TOKENS: "a, b" };
  const gw = ti.installGatewayBundle(home, {
    options: { ...base, env: tokEnv },
  });
  const tok = join(home, ".config/agent-introspection/gateway-auth-tokens");
  expect(fs.statSync(tok).mode & 0o777).toBe(0o600);
  expect(gw.auth_token_file?.path).toBe(tok);
  const kept = ti.installGatewayBundle(home, { options: { ...base, env: {} } });
  expect(kept.auth_token_file?.action).toBe("keep");

  ti.installRelayBundle({ home, endpoint: "http://127.0.0.1:4320" });
  const calls: string[][] = [];
  const runner: ti.CommandRunner = (c) => {
    calls.push([...c]);
    return res(0, '{"passed":true}');
  };
  const cliOpt = { locate: NODE_LOC, runner };
  expect(ti.relayDoctor(home, { ...cliOpt, offline: true })["passed"]).toBe(
    true,
  );
  expect(ti.relayFlush(home, { ...cliOpt, heartbeat: true })["passed"]).toBe(
    true,
  );
  const srv = ti.serveGateway(home, { ...cliOpt, noPromptExport: true });
  expect(srv.returncode).toBe(0);
  const flags = ["--offline", "--heartbeat", "--no-prompt-export"];
  expect(calls.flat()).toEqual(expect.arrayContaining(flags));

  const ompCalls: string[][] = [];
  const omp: ti.OmpProgram = {
    locate: (n) => (n === "omp" ? "/usr/bin/omp" : "/usr/bin/node"),
    run: (c) => (ompCalls.push([...c]), res()),
  };
  const claude = join(home, ".claude/settings.json");
  ti.installHarnessHooks("claude-code", [claude], { home, omp });
  const rm = ti.removeHarnessHooks("claude-code", [claude], { home, omp });
  expect((rm["settings"] as ti.ClaudeHookResult[])[0]?.action).toBe("remove");
  ti.installHarnessHooks("omp", [], { home, omp });
  ti.removeHarnessHooks("omp", [], { home, omp });
  expect(ompCalls[0]?.slice(1)).toEqual(["plugin", "uninstall", ti.OMP_PLUGIN]);
  const ep = ti.resolveInstallEndpointAndMode(
    null,
    null,
    "http://127.0.0.1:4318",
  );
  expect(ep).toEqual(["http://127.0.0.1:4318", "direct_otlp"]);
});

test("schedule launchd & systemd install, status, remove, rollback, logLine", () => {
  const home = mkDir();
  writeFile(join(home, "node"), "");
  writeFile(join(home, "agent-introspection.mjs"), "");
  const cfg = join(home, "config.toml");
  writeFile(cfg, '[labels]\ntypesafe_key_command = ["tool", "key"]\n');
  const legacy = schedule
    .plist("/old/ai", ["/usr/bin"], null, home)
    .replace(schedule.LABEL, schedule.LEGACY_LABEL);
  writeFile(schedule.legacyPlistFile(home), legacy);

  const ld = fakeLaunchd(home, new Set([schedule.LEGACY_LABEL]));
  const mac = fakeHost(home, "darwin", ld.ctrl);
  const inst = schedule.install(cfg, mac);
  expect(inst["scheduler"]).toBe("launchd");
  expect((inst["legacy"] as { unloaded: boolean }).unloaded).toBe(true);
  expect(schedule.status(mac)["loaded"]).toBe(true);
  ld.refuseNext();
  expect(() => schedule.install(cfg, mac)).toThrow("back in place and loaded");
  expect(schedule.remove(mac)["removed"]).toBe(true);

  writeFile(join(home, "linger", "tester"), "");
  const sd = fakeSystemd();
  const linux = fakeHost(home, "linux", sd.ctrl);
  expect(schedule.install(null, linux)["linger"]).toBe(true);
  expect(schedule.status(linux)["loaded"]).toBe(true);
  expect(schedule.remove(linux)["removed"]).toBe(true);
  sd.setFail(true);
  expect(() => schedule.install(null, linux)).toThrow("bad unit");
  const su = schedule.serviceUnit("/bin/ai", ["/usr/bin"], "/a/50%$H.toml");
  expect(su).toContain('"/a/50%%$$H.toml"');

  const log = join(home, "sync.log");
  schedule.logLine("a\nb", log, new Date("2026-10-12T08:30:05Z"));
  const lines = fs.readFileSync(log, "utf8").trim().split("\n");
  expect(lines).toEqual(["2026-10-12T08:30:05Z a", "2026-10-12T08:30:05Z b"]);
});

test("dashboard-service install, status, remove, and readiness probes", async () => {
  const states = [
    (await probe(HEALTHY)).state,
    (await probe(() => [503, '{"error":"down"}'])).state,
    (await probe(() => [200, "<html>x</html>"])).state,
    (await probe(THROW_GET)).state,
  ];
  expect(states).toEqual([
    "ready",
    "backend_error",
    "non_dashboard",
    "unreachable",
  ]);

  const home = mkDir();
  const repo = mkDir("ai-dash-");
  writeFile(join(repo, "dashboard", "package.json"), "{}\n");
  writeFile(join(repo, "dashboard", "server.ts"), "export {};\n");
  writeFile(join(repo, "dashboard", "dist", "server.mjs"), ";\n");
  writeFile(join(repo, "dashboard", "dist", "index.html"), "<html/>\n");

  const bunCalls: string[][] = [];
  const mac = fakeHost(home, "darwin", fakeLaunchd(home, new Set()).ctrl);
  const bunProg: dash.BunProgram = {
    locate: () => "/opt/bun/bin/bun",
    run: (c) => (bunCalls.push([...c]), res()),
  };
  const baseOpt = { httpGet: HEALTHY, readyTimeout: 0 };
  const portCfg = parseConfig({ dashboard: { port: 5174 } });
  const m = await dash.install(portCfg, repo, {
    ...baseOpt,
    host: mac,
    program: bunProg,
  });
  expect(m.url).toBe("http://127.0.0.1:5174");
  expect(bunCalls).toHaveLength(2);
  const stMac = await dash.status(mac, { port: 5174, httpGet: HEALTHY });
  expect(stMac.ready).toBe(true);
  expect(dash.remove(mac)).toEqual({ removed: true, scheduler: "launchd" });

  const sd = fakeSystemd();
  const linux = fakeHost(home, "linux", sd.ctrl);
  const nodeOnly: dash.BunProgram = {
    locate: (n) => (n === "node" ? "/usr/bin/node" : null),
    run: () => res(),
  };
  const l = await dash.install(parseConfig({}), repo, {
    ...baseOpt,
    host: linux,
    program: nodeOnly,
  });
  expect(l.scheduler).toBe("systemd");
  const svcText = fs.readFileSync(dash.serviceFile(home), "utf8");
  expect(svcText).toContain('ExecStart="/usr/bin/node" dist/server.mjs');
  expect(dash.remove(linux)).toEqual({ removed: true, scheduler: "systemd" });
  const winSt = await dash.status(fakeHost(home, "win32", sd.ctrl));
  expect(winSt.scheduler).toBeNull();
  const u = dash.serviceUnit(parseConfig({}), "/a/50%d", "/bin/$HOME/bun");
  expect(u).toContain("WorkingDirectory=/a/50%%d\n");
  expect(u).toContain('ExecStart="/bin/$$HOME/bun" server.ts\n');
});
