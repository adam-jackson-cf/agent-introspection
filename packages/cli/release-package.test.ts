import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { buildReleasePackage } from "../../scripts/build-release";
import { PACKAGE_NAME, PACKAGE_VERSION } from "../core/version";
import { dashboardDirectory } from "../host/dashboard-service";
import { USER_SKILLS } from "../host/skills-install";
import { buildCliBundle } from "./build";

const tempDirs: string[] = [];
const TMP_BASE = process.env["TMPDIR"] || "/tmp";

function mkDir(prefix = "ai-release-test-"): string {
  const dir = fs.mkdtempSync(join(TMP_BASE, prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256(filePath: string): string {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function runNode(
  args: readonly string[],
  options: { cwd: string; home: string },
) {
  const res = spawnSync("node", [...args], {
    cwd: options.cwd,
    encoding: "utf8",
    env: { ...process.env, HOME: options.home, XDG_DATA_HOME: "" },
  });
  return {
    code: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("scoped zero-dep package release build and sibling-asset resolution", () => {
  test("buildCliBundle({ embedTelemetryBundles: false }) omits relay/gateway duplicates", async () => {
    const outDir = mkDir("ai-no-embed-");
    const embedded = await buildCliBundle({ checkOnly: true });
    const slim = await buildCliBundle({
      outDir,
      embedTelemetryBundles: false,
    });
    expect(slim.assetCounts.sql).toBe(embedded.assetCounts.sql);
    expect(slim.assetCounts.profiles).toBe(embedded.assetCounts.profiles);
    expect(slim.assetCounts.runtime).toBeLessThan(embedded.assetCounts.runtime);
    expect(slim.bytes).toBeLessThan(embedded.bytes - 150_000);
  });

  test("buildReleasePackage produces verified zero-dep tarball with working sibling telemetry, dashboard, and skills", async () => {
    const outDir = mkDir("ai-rel-out-");
    const result = await buildReleasePackage({ outDir, skipBuild: true });

    expect(fs.existsSync(result.tarballPath)).toBe(true);
    expect(fs.existsSync(result.checksumsPath)).toBe(true);
    expect(result.tarballName).toBe(
      `adam-jackson-cf-agent-introspection-${PACKAGE_VERSION}.tgz`,
    );

    const checksumLines = fs
      .readFileSync(result.checksumsPath, "utf8")
      .trim()
      .split("\n");
    expect(checksumLines).toHaveLength(3);
    for (const line of checksumLines) {
      const [expectedHex, filename] = line.split(/\s+/);
      expect(expectedHex).toBeDefined();
      expect(filename).toBeDefined();
      expect(sha256(join(outDir, filename!))).toBe(expectedHex!);
    }

    const extractRoot = mkDir("ai-rel-extract-");
    const untar = spawnSync(
      "tar",
      ["-xzf", result.tarballPath, "-C", extractRoot],
      { encoding: "utf8" },
    );
    expect(untar.status).toBe(0);

    const pkgDir = join(extractRoot, "package");
    const manifest = JSON.parse(
      fs.readFileSync(join(pkgDir, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(manifest["name"]).toBe(PACKAGE_NAME);
    expect(manifest["version"]).toBe(PACKAGE_VERSION);
    expect(manifest["dependencies"]).toEqual({});
    expect(manifest["bin"]).toEqual({
      "agent-introspection": "./bin/agent-introspection.mjs",
    });

    const shippedSkills = fs.readdirSync(join(pkgDir, "skills")).sort();
    expect(shippedSkills).toEqual([...USER_SKILLS].sort());
    expect(shippedSkills).not.toContain("test-guidance");
    expect(shippedSkills).not.toContain("qa-issue-tracker");

    const cliPath = join(pkgDir, "bin", "agent-introspection.mjs");
    const home = join(extractRoot, "home");
    const cwd = join(extractRoot, "workdir");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });

    expect(
      fs.realpathSync(
        dashboardDirectory(null, { cwd, scriptPath: cliPath, home, env: {} }),
      ),
    ).toBe(fs.realpathSync(join(pkgDir, "dashboard")));

    const probeRes = runNode([cliPath, "probe", "list"], { cwd, home });
    expect(probeRes.code).toBe(0);
    expect(JSON.parse(probeRes.stdout)).toMatchObject({ count: 5 });

    const relayDry = runNode(
      [
        cliPath,
        "relay",
        "install",
        "--endpoint",
        "http://127.0.0.1:4320",
        "--dry-run",
      ],
      { cwd, home },
    );
    expect(relayDry.code).toBe(0);
    const relayPayload = JSON.parse(relayDry.stdout) as {
      bundle: { sha256: string };
    };
    const expectedRelaySha = sha256(
      join(pkgDir, "telemetry", "relay.mjs"),
    ).slice(0, 16);
    expect(relayPayload.bundle.sha256).toBe(expectedRelaySha);

    const skillsInst = runNode([cliPath, "skills", "install"], { cwd, home });
    expect(skillsInst.code).toBe(0);
    const skillsStat = runNode([cliPath, "skills", "status"], { cwd, home });
    expect(skillsStat.code).toBe(0);
    const statusJson = JSON.parse(skillsStat.stdout) as {
      targets: Array<{ skills: Array<{ state: string }> }>;
    };
    expect(
      statusJson.targets[0]?.skills.every((item) => item.state === "installed"),
    ).toBe(true);

    const skillsRm = runNode([cliPath, "skills", "remove"], { cwd, home });
    expect(skillsRm.code).toBe(0);
    expect(
      fs.existsSync(
        join(home, ".agents", "skills", "introspection-onboarding"),
      ),
    ).toBe(false);
  }, 30_000);
});
