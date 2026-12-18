import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";

export const PACKAGES_ROOT = "packages";
export const TELEMETRY_ROOT = "telemetry";

export const PACKAGE_TIERS = new Set([
  "core",
  "facts",
  "diagnosis",
  "host",
  "cli",
]);

export const ALLOWED_TIER_IMPORTS: Readonly<
  Record<string, ReadonlySet<string>>
> = {
  core: new Set(["core"]),
  facts: new Set(["core", "facts"]),
  diagnosis: new Set(["core", "facts", "diagnosis"]),
  host: new Set(["core", "facts", "host"]),
  cli: PACKAGE_TIERS,
};

const TELEMETRY_TIERS = new Set(["protocol", "relay", "gateway"]);
const CLI_EGRESS_EXEMPT = new Set(["app.ts", "main.ts", "build.ts"]);
const TEST_HELPER_RE = /-test-(?:fixtures|fakes|helpers|sql-oracle)\.ts$/;
const TS_IMPORT_RE =
  /(?:^|;|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
const RAW_CLI_JSON_LOG_RE = /\bconsole\.log\s*\(\s*JSON\.stringify\s*\(/g;

function toPosix(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

function lineNumber(text: string, index: number): number {
  let count = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === "\n") count += 1;
  }
  return count;
}

function maskComments(source: string): string {
  return source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, " "),
  );
}

function walkTsFiles(rootDir: string): string[] {
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) return [];
  const results: string[] = [];
  const entries = readdirSync(rootDir, { withFileTypes: true }).toSorted(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (entry.name.endsWith(".ts")) {
      results.push(full);
    }
  }
  return results;
}

function isPackageTestFile(filePath: string): boolean {
  const name = basename(filePath);
  return name.endsWith(".test.ts") || TEST_HELPER_RE.test(name);
}

function isTelemetryTestFile(filePath: string): boolean {
  const name = basename(filePath);
  return name.endsWith(".test.ts") || name === "support.ts";
}

function isAllowedCoreExternal(repoRelTarget: string): boolean {
  const clean = repoRelTarget.replace(/\.ts$/, "");
  return (
    clean.startsWith("telemetry/protocol/") ||
    clean === "dashboard/server/trend-classifier"
  );
}

interface PackageEdgeInput {
  readonly filePath: string;
  readonly line: number;
  readonly sourceTier: string;
  readonly spec: string;
  readonly packagesRootAbs: string;
  readonly repoRootAbs: string;
}

function relativeImports(masked: string): { spec: string; line: number }[] {
  const found: { spec: string; line: number }[] = [];
  for (const match of masked.matchAll(TS_IMPORT_RE)) {
    const spec = match[1];
    if (spec?.startsWith(".")) {
      found.push({ spec, line: lineNumber(masked, match.index ?? 0) });
    }
  }
  return found;
}

function checkPackageImportEdge(input: PackageEdgeInput): string | null {
  const { filePath, line, sourceTier, spec, packagesRootAbs, repoRootAbs } =
    input;
  const resolved = resolve(dirname(filePath), spec);
  const relToPkg = toPosix(relative(packagesRootAbs, resolved));
  if (!relToPkg.startsWith("..") && relToPkg !== "") {
    const targetTier = relToPkg.split("/")[0] ?? "";
    if (!PACKAGE_TIERS.has(targetTier)) return null;
    const allowed = ALLOWED_TIER_IMPORTS[sourceTier];
    if (allowed && !allowed.has(targetTier)) {
      return `${filePath}:${line}: ${sourceTier}-tier module must not import ${targetTier}-tier module (${spec})`;
    }
    return null;
  }
  const relToRepo = toPosix(relative(repoRootAbs, resolved));
  if (sourceTier === "core" && isAllowedCoreExternal(relToRepo)) {
    return null;
  }
  return `${filePath}:${line}: ${sourceTier}-tier module must not import outside packages/ (${spec})`;
}

function checkCliEgress(
  filePath: string,
  text: string,
  sourceTier: string,
): string[] {
  if (sourceTier !== "cli" || CLI_EGRESS_EXEMPT.has(basename(filePath))) {
    return [];
  }
  const violations: string[] = [];
  for (const match of text.matchAll(RAW_CLI_JSON_LOG_RE)) {
    const line = lineNumber(text, match.index ?? 0);
    violations.push(
      `${filePath}:${line}: CLI module must return payloads via cli/app.ts egress gate instead of raw console.log(JSON.stringify(...))`,
    );
  }
  return violations;
}

export function checkPackageFile(
  filePath: string,
  packagesRoot: string = PACKAGES_ROOT,
  repoRoot?: string,
): string[] {
  if (isPackageTestFile(filePath)) return [];
  const packagesRootAbs = resolve(packagesRoot);
  const repoRootAbs = resolve(repoRoot ?? dirname(packagesRootAbs));
  const parts = toPosix(relative(packagesRootAbs, resolve(filePath))).split(
    "/",
  );
  const sourceTier = parts[0] ?? "";
  if (parts.length < 2 || !PACKAGE_TIERS.has(sourceTier)) {
    const tiers = Array.from(PACKAGE_TIERS).toSorted().join(", ");
    return [
      `${filePath}:1: TypeScript modules under packages/ must live in a tier folder (${tiers})`,
    ];
  }
  const masked = maskComments(readFileSync(filePath, "utf8"));
  const violations = checkCliEgress(filePath, masked, sourceTier);
  for (const { spec, line } of relativeImports(masked)) {
    const issue = checkPackageImportEdge({
      filePath,
      line,
      sourceTier,
      spec,
      packagesRootAbs,
      repoRootAbs,
    });
    if (issue !== null) violations.push(issue);
  }
  return violations;
}

function checkTelemetryEdge(
  filePath: string,
  line: number,
  sourceTier: string,
  spec: string,
  telemetryAbs: string,
): string | null {
  const resolved = resolve(dirname(filePath), spec);
  const targetRel = toPosix(relative(telemetryAbs, resolved));
  if (targetRel.startsWith("..") || targetRel === "") {
    return `${filePath}:${line}: telemetry module must not import outside telemetry/ (${spec})`;
  }
  const targetTier = targetRel.split("/")[0] ?? "";
  if (sourceTier === "protocol" && targetTier !== "protocol") {
    return `${filePath}:${line}: telemetry/protocol must not import ${targetTier} (${spec})`;
  }
  if (sourceTier === "relay" && targetTier === "gateway") {
    return `${filePath}:${line}: telemetry/relay must not import sibling gateway (${spec})`;
  }
  if (sourceTier === "gateway" && targetTier === "relay") {
    return `${filePath}:${line}: telemetry/gateway must not import sibling relay (${spec})`;
  }
  return null;
}

export function checkTelemetryFile(
  filePath: string,
  telemetryRoot: string = TELEMETRY_ROOT,
): string[] {
  if (isTelemetryTestFile(filePath)) return [];
  const telemetryAbs = resolve(telemetryRoot);
  const parts = toPosix(relative(telemetryAbs, resolve(filePath))).split("/");
  const sourceTier = parts[0] ?? "";
  if (parts.length < 2 || !TELEMETRY_TIERS.has(sourceTier)) return [];
  const masked = maskComments(readFileSync(filePath, "utf8"));
  const violations: string[] = [];
  for (const { spec, line } of relativeImports(masked)) {
    const issue = checkTelemetryEdge(
      filePath,
      line,
      sourceTier,
      spec,
      telemetryAbs,
    );
    if (issue !== null) violations.push(issue);
  }
  return violations;
}

function isUnderDir(filePath: string, rootDir: string): boolean {
  const rel = toPosix(relative(resolve(rootDir), resolve(filePath)));
  return rel !== "" && !rel.startsWith("..");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const pkgFiles =
    argv.length > 0
      ? argv.filter((p) => extname(p) === ".ts" && isUnderDir(p, PACKAGES_ROOT))
      : walkTsFiles(PACKAGES_ROOT);
  const telemetryFiles =
    argv.length > 0
      ? argv.filter(
          (p) => extname(p) === ".ts" && isUnderDir(p, TELEMETRY_ROOT),
        )
      : walkTsFiles(TELEMETRY_ROOT);

  const violations = [
    ...pkgFiles.flatMap((file) => checkPackageFile(file)),
    ...telemetryFiles.flatMap((file) => checkTelemetryFile(file)),
  ];
  if (violations.length > 0) {
    console.error(violations.join("\n"));
    return 1;
  }
  console.log("Architecture import boundaries passed");
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
