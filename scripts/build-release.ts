/**
 * Deterministic zero-dependency npm package & fleet-bundle release packager.
 *
 * Run with: `bun scripts/build-release.ts [--out dist/release] [--version X.Y.Z] [--skip-build]`
 *
 * Produces:
 *   - `adam-jackson-cf-agent-introspection-<version>.tgz` (standard npm tarball, zero dependencies)
 *   - `relay.mjs` + `relay.mjs.sha256` (standalone laptop fleet bundle)
 *   - `gateway.mjs` + `gateway.mjs.sha256` (standalone gateway VM bundle)
 *   - `SHA256SUMS`
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { buildCliBundle } from "../packages/cli/build";
import { resolveRepoRoot } from "../packages/cli/bundle-assets";
import { PACKAGE_NAME, PACKAGE_VERSION } from "../packages/core/version";
import { USER_SKILLS } from "../packages/host/skills-install";

export interface BuildReleaseOptions {
  readonly repoRoot?: string | undefined;
  readonly outDir?: string | undefined;
  readonly version?: string | undefined;
  readonly skipBuild?: boolean | undefined;
}

export interface BuildReleaseResult {
  readonly outDir: string;
  readonly stageDir: string;
  readonly tarballPath: string;
  readonly tarballName: string;
  readonly checksumsPath: string;
  readonly files: readonly string[];
}

function runChecked(
  cmd: readonly string[],
  cwd: string,
  extraEnv?: Readonly<Record<string, string>>,
): void {
  const [exe, ...args] = cmd;
  if (!exe) throw new Error("command must not be empty");
  const res = spawnSync(exe, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv },
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "").trim();
    throw new Error(`${cmd.join(" ")} failed (exit ${res.status}): ${detail}`);
  }
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function requireFile(filePath: string, hint: string): void {
  if (!existsSync(filePath)) {
    throw new Error(`missing required build artifact ${filePath}; ${hint}`);
  }
}

function runBuilds(repoRoot: string): void {
  runChecked(["bun", "telemetry/build.ts"], repoRoot);
  runChecked(["bun", "packages/cli/build.ts"], repoRoot);
  if (!existsSync(join(repoRoot, "dashboard", "node_modules", "react"))) {
    runChecked(
      ["bun", "install", "--cwd", "dashboard", "--frozen-lockfile"],
      repoRoot,
    );
  }
  runChecked(["bun", "run", "--cwd", "dashboard", "build"], repoRoot);
}

function renderPackageManifest(version: string): string {
  const manifest = {
    name: PACKAGE_NAME,
    version,
    description:
      "Self-hosted telemetry, diagnostics, and dashboard for AI coding agents",
    type: "module",
    engines: { node: ">=18.0.0" },
    bin: { "agent-introspection": "./bin/agent-introspection.mjs" },
    files: [
      "bin",
      "dashboard",
      "skills",
      "telemetry",
      "README.md",
      "SECURITY.md",
    ],
    dependencies: {},
    publishConfig: { access: "public" },
    repository: "github:adam-jackson-cf/agent-introspection",
    homepage: "https://github.com/adam-jackson-cf/agent-introspection#readme",
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function copyTelemetryBundles(
  repoRoot: string,
  stageDir: string,
  outDir: string,
): void {
  const srcDir = join(repoRoot, "telemetry", "dist");
  const destDir = join(stageDir, "telemetry");
  mkdirSync(destDir, { recursive: true });
  for (const name of [
    "relay.mjs",
    "relay.mjs.sha256",
    "gateway.mjs",
    "gateway.mjs.sha256",
  ]) {
    const src = join(srcDir, name);
    requireFile(src, "run `bun telemetry/build.ts`");
    cpSync(src, join(destDir, name));
    cpSync(src, join(outDir, name));
  }
}

function copyDashboardDist(repoRoot: string, stageDir: string): void {
  const srcDir = join(repoRoot, "dashboard", "dist");
  requireFile(
    join(srcDir, "server.mjs"),
    "run `bun run --cwd dashboard build`",
  );
  requireFile(
    join(srcDir, "index.html"),
    "run `bun run --cwd dashboard build`",
  );
  cpSync(srcDir, join(stageDir, "dashboard"), { recursive: true });
}

function copyUserSkills(repoRoot: string, stageDir: string): void {
  const srcRoot = join(repoRoot, ".agents", "skills");
  const destRoot = join(stageDir, "skills");
  mkdirSync(destRoot, { recursive: true });
  for (const skill of USER_SKILLS) {
    const src = join(srcRoot, skill);
    requireFile(join(src, "SKILL.md"), `missing user skill ${skill}`);
    cpSync(src, join(destRoot, skill), { recursive: true });
  }
}

function copyDocs(repoRoot: string, stageDir: string): void {
  for (const name of ["README.md", "SECURITY.md"]) {
    const src = join(repoRoot, name);
    if (existsSync(src)) cpSync(src, join(stageDir, name));
  }
}

function tarballFilename(version: string): string {
  const slug = PACKAGE_NAME.replace(/^@/, "").replace("/", "-");
  return `${slug}-${version}.tgz`;
}

/** Build the scoped zero-dep npm package tarball and standalone fleet bundles. */
export async function buildReleasePackage(
  options: BuildReleaseOptions = {},
): Promise<BuildReleaseResult> {
  const repoRoot = resolveRepoRoot(options.repoRoot);
  const outDir = resolve(options.outDir ?? join(repoRoot, "dist", "release"));
  const version = options.version ?? PACKAGE_VERSION;
  if (!options.skipBuild) runBuilds(repoRoot);

  const stageDir = join(outDir, "package");
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const cliBuilt = await buildCliBundle({
    repoRoot,
    outDir: join(stageDir, "bin"),
    embedTelemetryBundles: false,
  });
  rmSync(cliBuilt.shaFile, { force: true });

  copyTelemetryBundles(repoRoot, stageDir, outDir);
  copyDashboardDist(repoRoot, stageDir);
  copyUserSkills(repoRoot, stageDir);
  copyDocs(repoRoot, stageDir);
  writeFileSync(
    join(stageDir, "package.json"),
    renderPackageManifest(version),
    "utf8",
  );

  const tarballName = tarballFilename(version);
  const tarballPath = join(outDir, tarballName);
  rmSync(tarballPath, { force: true });
  runChecked(["tar", "-C", outDir, "-czf", tarballPath, "package"], repoRoot, {
    COPYFILE_DISABLE: "1",
  });

  const files = [tarballName, "gateway.mjs", "relay.mjs"].toSorted();
  const checksumLines = files.map(
    (name) => `${sha256File(join(outDir, name))}  ${name}`,
  );
  const checksumsPath = join(outDir, "SHA256SUMS");
  writeFileSync(checksumsPath, `${checksumLines.join("\n")}\n`, "utf8");

  return {
    outDir,
    stageDir,
    tarballPath,
    tarballName,
    checksumsPath,
    files,
  };
}

function parseCliFlags(argv: readonly string[]): BuildReleaseOptions {
  let outDir: string | undefined;
  let version: string | undefined;
  let skipBuild = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--out" && i + 1 < argv.length) {
      outDir = argv[i + 1];
      i += 1;
    } else if (arg === "--version" && i + 1 < argv.length) {
      version = argv[i + 1];
      i += 1;
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { outDir, version, skipBuild };
}

if (import.meta.main) {
  const result = await buildReleasePackage(
    parseCliFlags(process.argv.slice(2)),
  );
  console.log(`Release artifacts written to ${result.outDir}:`);
  console.log(`  - ${result.tarballName}`);
  for (const name of result.files.filter((f) => f !== result.tarballName)) {
    console.log(`  - ${name}`);
  }
  console.log(`  - SHA256SUMS`);
}
