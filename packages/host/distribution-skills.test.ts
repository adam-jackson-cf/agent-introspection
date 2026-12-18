import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { parseConfig } from "../core/config";
import { PACKAGE_VERSION } from "../core/version";
import { renderSelect } from "../facts/schema-ddl";
import { main } from "../cli/app";
import * as dash from "./dashboard-service";
import { createSchedulerHost } from "./schedule-host";
import * as skills from "./skills-install";

const tempDirs: string[] = [];
const TMP_BASE = process.env["TMPDIR"] || "/tmp";

function mkDir(prefix = "ai-dist-"): string {
  const dir = fs.mkdtempSync(join(TMP_BASE, prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(filePath: string, text: string): void {
  fs.mkdirSync(dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
}

function createFakeSkillsSource(root: string): string {
  for (const name of skills.USER_SKILLS) {
    writeFile(join(root, name, "SKILL.md"), `---\nname: ${name}\n---\n`);
  }
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("managed pre-built dashboard discovery", () => {
  test("discovers sibling package dashboard and XDG fallback without --repo", () => {
    const root = mkDir();
    const pkg = join(root, "pkg");
    const script = join(pkg, "bin", "agent-introspection.mjs");
    const symlinkBin = join(root, "bin", "agent-introspection");
    const prebuilt = join(pkg, "dashboard");
    writeFile(script, "#!/usr/bin/env node\n");
    fs.mkdirSync(dirname(symlinkBin), { recursive: true });
    fs.symlinkSync(script, symlinkBin);
    writeFile(join(prebuilt, "server.mjs"), "export {};\n");
    writeFile(join(prebuilt, "index.html"), "<html/>\n");

    const emptyCwd = join(root, "empty");
    fs.mkdirSync(emptyCwd, { recursive: true });

    const foundFromPkg = dash.dashboardDirectory(null, {
      cwd: emptyCwd,
      scriptPath: symlinkBin,
      home: root,
      env: {},
    });
    expect(fs.realpathSync(foundFromPkg)).toBe(fs.realpathSync(prebuilt));

    const xdgDir = join(root, "xdg");
    const xdgDash = join(xdgDir, "agent-introspection", "dashboard");
    writeFile(join(xdgDash, "server.mjs"), "export {};\n");
    writeFile(join(xdgDash, "index.html"), "<html/>\n");
    const foundFromXdg = dash.dashboardDirectory(null, {
      cwd: emptyCwd,
      scriptPath: join(root, "no-pkg", "bin", "cli.mjs"),
      home: root,
      env: { XDG_DATA_HOME: xdgDir },
    });
    expect(foundFromXdg).toBe(xdgDash);

    expect(dash.dashboardDirectory(prebuilt)).toBe(prebuilt);
    expect(() =>
      dash.dashboardDirectory(null, {
        cwd: emptyCwd,
        scriptPath: join(root, "no-pkg", "bin", "cli.mjs"),
        home: join(root, "empty-home"),
        env: {},
      }),
    ).toThrow("@adam-jackson-cf/agent-introspection");
  });

  test("prefers node server.mjs with needsBuild=false for pre-built bundles even when bun exists", () => {
    const bundle = mkDir("ai-prebuilt-");
    writeFile(join(bundle, "server.mjs"), "export {};\n");
    writeFile(join(bundle, "index.html"), "<html/>\n");

    const both: dash.BunProgram = {
      locate: (name) => `/usr/bin/${name}`,
      run: () => {
        throw new Error("should not build pre-built bundle");
      },
    };
    const [runtime, entry, needsBuild] = dash.resolveDashboardRuntime(
      bundle,
      both,
    );
    expect([runtime, entry, needsBuild]).toEqual([
      "/usr/bin/node",
      "server.mjs",
      false,
    ]);

    const cmd = dash.manualStartCommand(parseConfig({}), bundle, null, entry);
    expect(cmd).toContain("node ");
    expect(cmd).toContain(join(bundle, "server.mjs"));
    expect(cmd).not.toContain("bun run");
  });
});

describe("CLI skills install, status, and remove", () => {
  test("installs, preserves unmanaged dirs, supports --copy, and cleanly removes", () => {
    const root = mkDir();
    const home = join(root, "home");
    const src = createFakeSkillsSource(join(root, "pkg", "skills"));
    fs.mkdirSync(join(home, ".claude"), { recursive: true });

    const unmanaged = join(home, ".agents", "skills", "introspection-health");
    writeFile(join(unmanaged, "SKILL.md"), "user custom skill\n");

    const dry = skills.installSkills({ source: src, home, dryRun: true });
    expect(dry["dry_run"]).toBe(true);
    expect(
      fs.existsSync(
        join(home, ".agents", "skills", "introspection-onboarding"),
      ),
    ).toBe(false);

    const applied = skills.installSkills({ source: src, home });
    const targets = applied["targets"] as Array<{
      target: string;
      skills: Array<{ name: string; action: string }>;
    }>;
    expect(targets.map((t) => t.target)).toEqual(["agents", "claude"]);
    const agentsMap = new Map(
      targets[0]!.skills.map((item) => [item.name, item.action]),
    );
    expect(agentsMap.get("introspection-onboarding")).toBe("add");
    expect(agentsMap.get("introspection-health")).toBe("skipped_existing");
    expect(fs.readFileSync(join(unmanaged, "SKILL.md"), "utf8")).toBe(
      "user custom skill\n",
    );

    const status = skills.skillsStatus({ source: src, home });
    const statusTargets = status["targets"] as Array<{
      skills: Array<{ name: string; state: string }>;
    }>;
    const stMap = new Map(
      statusTargets[0]!.skills.map((item) => [item.name, item.state]),
    );
    expect(stMap.get("introspection-onboarding")).toBe("installed");
    expect(stMap.get("introspection-health")).toBe("unmanaged");

    const copied = skills.installSkills({
      source: src,
      home,
      targets: ["claude"],
      copy: true,
    });
    expect(copied["mode"]).toBe("copy");
    expect(
      fs.existsSync(
        join(
          home,
          ".claude",
          "skills",
          "introspection-onboarding",
          skills.MANAGED_MARKER,
        ),
      ),
    ).toBe(true);

    const removed = skills.removeSkills({ home });
    const rmTargets = removed["targets"] as Array<{
      skills: Array<{ name: string; action: string }>;
    }>;
    const rmAgents = new Map(
      rmTargets[0]!.skills.map((item) => [item.name, item.action]),
    );
    expect(rmAgents.get("introspection-onboarding")).toBe("remove");
    expect(rmAgents.get("introspection-health")).toBe("skipped_unmanaged");
    expect(fs.existsSync(join(unmanaged, "SKILL.md"))).toBe(true);
    expect(
      fs.existsSync(
        join(home, ".claude", "skills", "introspection-onboarding"),
      ),
    ).toBe(false);
  });

  test("does not double-write when ~/.claude/skills is already a symlink", () => {
    const root = mkDir();
    const home = join(root, "home");
    const src = createFakeSkillsSource(join(root, "skills"));
    fs.mkdirSync(join(home, ".agents", "skills"), { recursive: true });
    fs.mkdirSync(join(home, ".claude"), { recursive: true });
    fs.symlinkSync(
      join(home, ".agents", "skills"),
      join(home, ".claude", "skills"),
      "dir",
    );

    const resolved = skills.resolveSkillTargets(home);
    expect(resolved.map((item) => item.target)).toEqual(["agents"]);
    const res = skills.installSkills({ source: src, home });
    expect((res["targets"] as unknown[]).length).toBe(1);
  });

  test("CLI `skills install|status|remove` dispatches cleanly via main()", async () => {
    const root = mkDir();
    const home = join(root, "home");
    const src = createFakeSkillsSource(join(root, "skills"));
    const out: string[] = [];
    const code = await main(
      ["skills", "install", "--source", src, "--target", "agents", "--dry-run"],
      { home, stdout: (line) => out.push(line), diagnostic: () => undefined },
    );
    expect(code).toBe(0);
    const payload = JSON.parse(out.join("\n")) as Record<string, unknown>;
    expect(payload["dry_run"]).toBe(true);
    expect(payload["mode"]).toBe("symlink");
  });

  test("CLI supports --version, relay install --no-activate, graceful dashboard status ENOENT, and Codex Desktop span aliasing", async () => {
    const verOut: string[] = [];
    const verCode = await main(["--version"], {
      stdout: (line) => verOut.push(line),
      diagnostic: () => undefined,
    });
    expect(verCode).toBe(0);
    expect(verOut).toEqual([`agent-introspection ${PACKAGE_VERSION}`]);

    const root = mkDir();
    const relayOut: string[] = [];
    const relayCode = await main(
      [
        "relay",
        "install",
        "--endpoint",
        "http://127.0.0.1:4320",
        "--proxy",
        "--no-activate",
        "--dry-run",
      ],
      {
        home: root,
        stdout: (line) => relayOut.push(line),
        diagnostic: () => undefined,
      },
    );
    expect(relayCode).toBe(0);
    expect(JSON.parse(relayOut.join("\n"))).toMatchObject({ dry_run: true });

    const missingSystemctlHost = createSchedulerHost({
      platform: "linux",
      home: root,
      systemctl: () => {
        const err = new Error(
          "spawnSync systemctl ENOENT",
        ) as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      },
    });
    const st = await dash.status(missingSystemctlHost);
    expect(st).toEqual({
      scheduler: "systemd",
      installed: false,
      loaded: false,
      ready: false,
      readiness: null,
    });

    const spanSql = renderSelect("select_spans.sql", "1 = 1");
    expect(spanSql).toContain("'Codex Desktop'");
    expect(spanSql).toContain("'codex-app-server'");
  });
});
