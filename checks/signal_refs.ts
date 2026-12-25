import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseToml } from "../packages/core/toml";
import {
  checkCssSafety,
  checkViewUiHygiene,
  lineNo,
  walkFiles,
} from "./signal_refs_hygiene";

const STRIP_SIGNALS_RE = /signals=\{\[\s*([^\]]+)\s*\]\}/g;
const SIGNAL_CALL_RE =
  /(?:notApplicable|signalCoverageNote|isSignalNotEmitted|supportForSignal|harnessSignalAbsence|absenceFor)\([^)]*["']([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)["']/g;
const SIGNAL_LITERAL_RE = /["']([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)["']/g;
const THEME_ID_RE = /["'](TH-\d{2})["']/g;
const CREATE_TABLE_RE =
  /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+introspection\.([a-z0-9_]+)/gi;
const INTERNAL_SERVICE_RE =
  /(?:service\.name|SERVICE_NAME)[^\n"']{0,40}["'](agent-introspection(?:-[a-z0-9-]+)?)["']/g;
const RAW_TABLES = new Set([
  "spans",
  "logs",
  "hook_events",
  "canonical_events",
]);

function isFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function loadValidSignals(rootDir: string): Set<string> {
  const tomlPath = join(
    rootDir,
    "packages",
    "facts",
    "sql",
    "signal_support.toml",
  );
  const data = parseToml(readFileSync(tomlPath, "utf8"));
  const ids = new Set<string>();
  for (const section of ["signal", "excluded"] as const) {
    const list = data[section];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry === "object" && entry !== null && "id" in entry) {
        ids.add(String((entry as Record<string, unknown>)["id"]));
      }
    }
  }
  return ids;
}

function checkStripSignalRefs(
  filePath: string,
  text: string,
  validSignals: ReadonlySet<string>,
): string[] {
  const violations: string[] = [];
  for (const block of text.matchAll(STRIP_SIGNALS_RE)) {
    const pos = block.index ?? 0;
    for (const lit of (block[1] ?? "").matchAll(SIGNAL_LITERAL_RE)) {
      const sig = lit[1] ?? "";
      if (!validSignals.has(sig)) {
        violations.push(
          `${filePath}:${lineNo(text, pos)}: unknown signal ID '${sig}'`,
        );
      }
    }
  }
  return violations;
}

function checkFileSignalRefs(
  filePath: string,
  validSignals: ReadonlySet<string>,
): string[] {
  const text = readFileSync(filePath, "utf8");
  const violations = checkStripSignalRefs(filePath, text, validSignals);
  for (const call of text.matchAll(SIGNAL_CALL_RE)) {
    const sig = call[1] ?? "";
    if (!validSignals.has(sig)) {
      violations.push(
        `${filePath}:${lineNo(text, call.index ?? 0)}: unknown signal ID '${sig}'`,
      );
    }
  }
  return violations;
}

function checkSignalRefs(
  rootDir: string,
  validSignals: ReadonlySet<string>,
): string[] {
  const dashboardSrc = join(rootDir, "dashboard", "src");
  const files = walkFiles(
    dashboardSrc,
    (name) =>
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.includes(".test."),
  );
  return files.flatMap((filePath) =>
    checkFileSignalRefs(filePath, validSignals),
  );
}

function checkThemeCopyCompleteness(rootDir: string): string[] {
  const serverViews = join(rootDir, "dashboard", "server", "views.ts");
  const serverViewsDir = join(rootDir, "dashboard", "server", "views");
  const overviewModel = join(
    rootDir,
    "dashboard",
    "src",
    "views",
    "overview",
    "model.ts",
  );
  if (!isFile(overviewModel)) return [];
  const serverParts = [
    isFile(serverViews) ? readFileSync(serverViews, "utf8") : "",
    ...walkFiles(
      serverViewsDir,
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    ).map((filePath) => readFileSync(filePath, "utf8")),
  ].filter(Boolean);
  if (serverParts.length === 0) return [];
  const serverText = serverParts.join("\n");
  const serverThemes = new Set(
    Array.from(serverText.matchAll(THEME_ID_RE), (m) => m[1]!),
  );
  const modelText = readFileSync(overviewModel, "utf8");
  const copyMatch = /export\s+const\s+THEME_COPY[\s\S]*?\n\};/.exec(modelText);
  if (!copyMatch) {
    return [`${overviewModel}:1: THEME_COPY table not found`];
  }
  const modelThemes = new Set(
    Array.from(copyMatch[0].matchAll(THEME_ID_RE), (m) => m[1]!),
  );
  const missing = Array.from(serverThemes)
    .filter((id) => !modelThemes.has(id))
    .toSorted();
  return missing.map(
    (id) => `${overviewModel}:1: THEME_COPY is missing theme ID '${id}'`,
  );
}

function checkPersistentTables(rootDir: string): string[] {
  const factsDir = join(rootDir, "packages", "facts");
  const pipelinePath = join(rootDir, "dashboard", "server", "pipeline.ts");
  const factsText = existsSync(factsDir)
    ? readdirSync(factsDir)
        .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
        .toSorted()
        .map((name) => readFileSync(join(factsDir, name), "utf8"))
        .join("\n")
    : "";
  const pipelineDir = join(rootDir, "dashboard", "server", "pipeline");
  const pipelineParts = [
    isFile(pipelinePath) ? readFileSync(pipelinePath, "utf8") : "",
    ...(existsSync(pipelineDir)
      ? readdirSync(pipelineDir)
          .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
          .toSorted()
          .map((name) => readFileSync(join(pipelineDir, name), "utf8"))
      : []),
  ];
  const pipelineText = pipelineParts.join("\n");
  const sqlFiles = [
    join(factsDir, "sql", "001_tables.sql"),
    join(factsDir, "sql", "006_rollups.sql"),
  ];
  const violations: string[] = [];
  for (const sqlFile of sqlFiles) {
    if (!isFile(sqlFile)) continue;
    const text = readFileSync(sqlFile, "utf8");
    for (const match of text.matchAll(CREATE_TABLE_RE)) {
      const table = match[1]!;
      if (!factsText.includes(table)) {
        violations.push(
          `${factsDir}:1: persistent table introspection.${table} missing from facts pkg`,
        );
      }
      if (RAW_TABLES.has(table) && !pipelineText.includes(table)) {
        violations.push(
          `${pipelinePath}:1: raw table introspection.${table} missing from pipeline audit`,
        );
      }
    }
  }
  return violations;
}

function checkInternalServices(rootDir: string): string[] {
  const hostDir = join(rootDir, "packages", "host");
  const telemetryDir = join(rootDir, "telemetry");
  const producersFiles = existsSync(hostDir)
    ? readdirSync(hostDir)
        .filter(
          (name) =>
            name.startsWith("producers") &&
            name.endsWith(".ts") &&
            !name.endsWith(".test.ts"),
        )
        .toSorted()
    : [];
  const producersText = producersFiles
    .map((name) => readFileSync(join(hostDir, name), "utf8"))
    .join("\n");
  const seen = new Set<string>();
  const telemetryFiles = walkFiles(
    telemetryDir,
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  );
  for (const tsFile of telemetryFiles) {
    const text = readFileSync(tsFile, "utf8");
    for (const match of text.matchAll(INTERNAL_SERVICE_RE)) {
      if (match[1]) seen.add(match[1]);
    }
  }
  const violations: string[] = [];
  for (const svc of Array.from(seen).toSorted()) {
    if (!producersText.includes(svc)) {
      violations.push(
        `${join(hostDir, "producers.ts")}:1: internal OTel service '${svc}' not registered in packages/host/producers*.ts`,
      );
    }
  }
  return violations;
}

export function checkAll(rootDir: string = process.cwd()): string[] {
  const validSignals = loadValidSignals(rootDir);
  return [
    ...checkSignalRefs(rootDir, validSignals),
    ...checkThemeCopyCompleteness(rootDir),
    ...checkViewUiHygiene(rootDir),
    ...checkCssSafety(rootDir),
    ...checkPersistentTables(rootDir),
    ...checkInternalServices(rootDir),
  ];
}

export function main(rootDir: string = process.cwd()): number {
  const violations = checkAll(rootDir);
  if (violations.length > 0) {
    console.error(violations.join("\n"));
    return 1;
  }
  console.log(
    "checks.signal_refs: registry, UI copy/sort, CSS, and schema checks passed",
  );
  return 0;
}

if (import.meta.main) {
  process.exit(main());
}
