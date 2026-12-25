import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { parseToml } from "../packages/core/toml";
import {
  checkWorkflowSecurity,
  checkWorkflowSecurityText,
} from "./workflow_security";
import {
  BunLockError,
  extractSetupBunSteps,
  isPlainRecord,
  readBunLock,
  stableJson,
  walkProjectFiles,
} from "./bun_lock";

export {
  BunLockError,
  checkWorkflowSecurity,
  checkWorkflowSecurityText,
  extractSetupBunSteps,
  readBunLock,
};

const PACKAGE_MANAGER_RE = /^bun@(\d+\.\d+\.\d+)$/;
const FOREIGN_LOCKS = [
  "bun.lockb",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
] as const;
const FOREIGN_LOCK_SET: ReadonlySet<string> = new Set(FOREIGN_LOCKS);
const PACKAGE_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;
const LOCK_CODE = "PARITY.lock-version";
const MANAGER_CODE = "PARITY.package-manager";

function toPosix(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function isFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function hasAnyDependencySection(pkg: Record<string, unknown>): boolean {
  return PACKAGE_SECTIONS.some((section) => {
    const val = pkg[section];
    return isPlainRecord(val) && Object.keys(val).length > 0;
  });
}

function checkForeignLocks(packagePath: string): string[] {
  const dir = dirname(packagePath);
  const problems: string[] = [];
  for (const name of FOREIGN_LOCKS) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) {
      problems.push(
        `${candidate}: ${MANAGER_CODE}: ${name} beside a bun manifest; delete it and keep bun.lock`,
      );
    }
  }
  return problems;
}

function checkPackageManager(
  packagePath: string,
  pkg: Record<string, unknown>,
): string[] {
  const manager = pkg["packageManager"];
  if (typeof manager !== "string" || !PACKAGE_MANAGER_RE.test(manager)) {
    return [
      `${packagePath}: ${MANAGER_CODE}: packageManager ${JSON.stringify(manager ?? null)} is not an exact bun pin; declare "packageManager": "bun@<x.y.z>"`,
    ];
  }
  return [];
}

function checkWorkspaceParity(
  lockPath: string,
  pkg: Record<string, unknown>,
  workspace: Record<string, unknown>,
): string[] {
  const problems: string[] = [];
  for (const key of ["name", "version"] as const) {
    if (workspace[key] !== pkg[key]) {
      problems.push(
        `${lockPath}: ${LOCK_CODE}: workspace ${key} differs from package.json; run bun install`,
      );
    }
  }
  for (const section of PACKAGE_SECTIONS) {
    const locked = isPlainRecord(workspace[section]) ? workspace[section] : {};
    const declared = isPlainRecord(pkg[section]) ? pkg[section] : {};
    if (stableJson(locked) !== stableJson(declared)) {
      problems.push(
        `${lockPath}: ${LOCK_CODE}: ${section} differ from package.json; run bun install`,
      );
    }
  }
  return problems;
}

export function checkBun(packagePath: string): string[] {
  const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as Record<
    string,
    unknown
  >;
  const lockPath = join(dirname(packagePath), "bun.lock");
  const problems = checkForeignLocks(packagePath);
  if (!isFile(lockPath)) {
    if (hasAnyDependencySection(pkg)) {
      problems.push(
        `${packagePath}: ${LOCK_CODE}: bun.lock is missing; run bun install and commit it`,
      );
    }
    return problems;
  }
  problems.push(...checkPackageManager(packagePath, pkg));
  let lock: Record<string, unknown>;
  try {
    lock = readBunLock(lockPath);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return [
      ...problems,
      `${lockPath}: ${LOCK_CODE}: ${msg}; regenerate it with bun install`,
    ];
  }
  const workspaces = lock["workspaces"];
  const rootWs =
    isPlainRecord(workspaces) && isPlainRecord(workspaces[""])
      ? workspaces[""]
      : {};
  problems.push(...checkWorkspaceParity(lockPath, pkg, rootWs));
  return problems;
}

function collectPins(manifests: readonly string[]): Map<string, string> {
  const pins = new Map<string, string>();
  for (const manifest of manifests) {
    if (!isFile(join(dirname(manifest), "bun.lock"))) continue;
    const pkg = JSON.parse(readFileSync(manifest, "utf8")) as Record<
      string,
      unknown
    >;
    const manager = pkg["packageManager"];
    const match =
      typeof manager === "string" ? PACKAGE_MANAGER_RE.exec(manager) : null;
    if (match?.[1]) {
      pins.set(toPosix(manifest), match[1]);
    }
  }
  return pins;
}

function checkMise(
  misePath: string,
  pins: ReadonlyMap<string, string>,
): string[] {
  const doc = parseToml(readFileSync(misePath, "utf8"));
  const tools = doc["tools"];
  const pinned = isPlainRecord(tools) ? tools["bun"] : undefined;
  if (pinned === undefined) return [];
  const problems: string[] = [];
  const entries = Array.from(pins.entries()).toSorted((a, b) =>
    a[0].localeCompare(b[0]),
  );
  for (const [manifest, version] of entries) {
    if (String(pinned) !== version) {
      problems.push(
        `${misePath}: ${MANAGER_CODE}: bun ${String(pinned)} differs from ${manifest} packageManager bun@${version}; set bun = "${version}"`,
      );
    }
  }
  if (problems.length === 0 && pins.size === 0) {
    problems.push(
      `${misePath}: ${MANAGER_CODE}: pins bun ${String(pinned)} but no bun manifest declares packageManager`,
    );
  }
  return problems;
}

function checkWorkflow(
  workflowPath: string,
  pins: ReadonlyMap<string, string>,
): string[] {
  const steps = extractSetupBunSteps(readFileSync(workflowPath, "utf8"));
  const firstPin = Array.from(pins.keys()).toSorted()[0] ?? "<package.json>";
  const problems: string[] = [...checkWorkflowSecurity(workflowPath)];
  for (const step of steps) {
    if (step.bunVersionFile === null || !pins.has(step.bunVersionFile)) {
      problems.push(
        `${workflowPath}: ${MANAGER_CODE}: setup-bun does not read a pinned packageManager; use bun-version-file: ${firstPin} instead of bun-version`,
      );
    }
  }
  return problems;
}

function isWorkflowPath(filePath: string): boolean {
  const posix = toPosix(filePath);
  const parent = dirname(posix);
  const ext = extname(posix);
  return (
    parent.endsWith(".github/workflows") && (ext === ".yml" || ext === ".yaml")
  );
}

export function checkFiles(files: readonly string[]): string[] {
  const problems: string[] = [];
  const manifests = files.filter((p) => basename(p) === "package.json");
  for (const filePath of files) {
    const name = basename(filePath);
    if (name === "package.json") {
      problems.push(...checkBun(filePath));
    } else if (
      FOREIGN_LOCK_SET.has(name) &&
      !isFile(join(dirname(filePath), "package.json"))
    ) {
      problems.push(
        `${filePath}: ${MANAGER_CODE}: ${name} is a foreign lockfile; delete it`,
      );
    }
  }
  const pins = collectPins(manifests);
  if (new Set(pins.values()).size > 1) {
    for (const [manifest, version] of Array.from(pins.entries()).toSorted(
      (a, b) => a[0].localeCompare(b[0]),
    )) {
      problems.push(
        `${manifest}: ${MANAGER_CODE}: bun@${version} differs from other manifests; use one pin`,
      );
    }
  }
  for (const filePath of files) {
    if (basename(filePath) === "mise.toml") {
      problems.push(...checkMise(filePath, pins));
    } else if (isWorkflowPath(filePath)) {
      problems.push(...checkWorkflow(filePath, pins));
    }
  }
  return problems;
}

function parseCliArgs(argv: readonly string[]): {
  paths: string[];
  excludes: string[];
} {
  const paths: string[] = [];
  const excludes: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--exclude" && i + 1 < argv.length) {
      excludes.push(argv[i + 1]!);
      i += 1;
    } else if (arg.startsWith("--exclude=")) {
      excludes.push(arg.slice("--exclude=".length));
    } else {
      paths.push(arg);
    }
  }
  return { paths: paths.length > 0 ? paths : ["."], excludes };
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const { paths, excludes } = parseCliArgs(argv);
  const files = walkProjectFiles(process.cwd(), paths, excludes);
  const problems = Array.from(new Set(checkFiles(files))).toSorted();
  for (const problem of problems) {
    console.error(problem);
  }
  console.error(
    `checks.lock_parity: ${files.length} files, ${problems.length} violations`,
  );
  return problems.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(main());
}
