/**
 * Human-readable CLI summary lines for `doctor` and `setup` JSON reports.
 *
 * Parity port of `src/agent_introspection/host/report_summary.py`.
 */

const ORDER = ["fail", "warn", "info", "off"] as const;
const PAST: Readonly<Record<string, string>> = {
  add: "added",
  change: "changed",
  remove: "removed",
};
const NEXT =
  "Use each enabled harness once, then rerun `agent-introspection doctor`: a fresh " +
  "install's telemetry warnings clear once each harness has sent data.";
const RUNNING =
  "To find running sessions: `pgrep -fl claude` and `pgrep -fl codex` " +
  "(and `pgrep -fl omp` when omp is enabled).";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkLine(item: Readonly<Record<string, unknown>>): string[] {
  const harness = item["harness"] ? ` (${String(item["harness"])})` : "";
  const status = String(item["status"] ?? "");
  const name = String(item["name"] ?? "");
  const detail = String(item["detail"] ?? "");
  const lines = [`  ${status.padEnd(4)} ${name}${harness}: ${detail}`];
  const fix = item["fix"];
  if (fix && (status === "fail" || status === "warn")) {
    lines.push(`       fix: ${String(fix)}`);
  }
  return lines;
}

export function doctorLines(
  report: Readonly<Record<string, unknown>>,
): string[] {
  const summary = isRecord(report["summary"]) ? report["summary"] : {};
  const counts = Object.entries(summary)
    .filter(([, count]) => Boolean(count))
    .map(([status, count]) => `${String(count)} ${status}`)
    .join(", ");
  const verdict = report["passed"] ? "passed" : "FAILED";
  const rawChecks = Array.isArray(report["checks"])
    ? report["checks"]
    : Array.isArray(report["not_passing"])
      ? report["not_passing"]
      : [];
  const rest = rawChecks
    .filter(
      (item): item is Record<string, unknown> =>
        isRecord(item) &&
        (ORDER as readonly string[]).includes(String(item["status"])),
    )
    .sort(
      (a, b) =>
        (ORDER as readonly string[]).indexOf(String(a["status"])) -
        (ORDER as readonly string[]).indexOf(String(b["status"])),
    );
  const lines = [`doctor: ${verdict} (${counts})`];
  for (const item of rest) lines.push(...checkLine(item));
  return lines;
}

function harnessFileAction(item: Readonly<Record<string, unknown>>): string {
  const changes = Array.isArray(item["changes"]) ? item["changes"] : [];
  const changed = changes.some(
    (change) =>
      isRecord(change) &&
      (change["action"] === "add" || change["action"] === "change"),
  );
  if (!changed) return "unchanged";
  return item["exists"] ? "change" : "add";
}

interface FileEntry {
  readonly path: string;
  readonly action: string;
  readonly backup: string | null;
}

function readBackup(node: Readonly<Record<string, unknown>>): string | null {
  return typeof node["backup"] === "string" && node["backup"].length > 0
    ? node["backup"]
    : null;
}

function collectFiles(node: unknown, out: FileEntry[]): void {
  if (Array.isArray(node)) {
    for (const value of node) collectFiles(value, out);
    return;
  }
  if (!isRecord(node)) return;
  if (Object.hasOwn(node, "path") && Object.hasOwn(node, "action")) {
    out.push({
      path: String(node["path"]),
      action: String(node["action"]),
      backup: readBackup(node),
    });
    return;
  }
  if (Object.hasOwn(node, "path") && Object.hasOwn(node, "changes")) {
    out.push({
      path: String(node["path"]),
      action: harnessFileAction(node),
      backup: readBackup(node),
    });
    return;
  }
  for (const value of Object.values(node)) collectFiles(value, out);
}

function fileLines(
  report: Readonly<Record<string, unknown>>,
  dryRun: boolean,
): string[] {
  const entries: FileEntry[] = [];
  collectFiles(report["steps"] ?? {}, entries);
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.action === "unchanged" || seen.has(entry.path)) continue;
    seen.add(entry.path);
    if (dryRun) {
      const note = entry.action === "add" ? "new file" : "backed up first";
      lines.push(`  would ${entry.action} ${entry.path} (${note})`);
    } else {
      const note = entry.backup
        ? `backup: ${entry.backup}`
        : entry.action === "add"
          ? "new file"
          : "no backup";
      const verb = PAST[entry.action] ?? entry.action;
      lines.push(`  ${verb} ${entry.path} (${note})`);
    }
  }
  return lines;
}

function nextSteps(report: Readonly<Record<string, unknown>>): string[] {
  const steps = isRecord(report["steps"]) ? report["steps"] : {};
  const harnesses = isRecord(steps["harnesses"]) ? steps["harnesses"] : {};
  const collected: string[] = [];
  for (const result of Object.values(harnesses)) {
    if (!isRecord(result)) continue;
    const list = Array.isArray(result["next_steps"])
      ? result["next_steps"]
      : [];
    for (const step of list) collected.push(String(step));
  }
  return [...collected, ...(collected.length > 0 ? [RUNNING] : []), NEXT];
}

function dryRunSetupLines(
  report: Readonly<Record<string, unknown>>,
  files: readonly string[],
): string[] {
  const steps = isRecord(report["steps"]) ? report["steps"] : {};
  const configStep = isRecord(steps["config"]) ? steps["config"] : {};
  const diff = String(configStep["diff"] ?? "");
  const diffLines = diff ? diff.replace(/\r?\n$/, "").split(/\r?\n/) : [];
  return [
    "setup --dry-run: every step can run; nothing was changed.",
    ...(files.length > 0 ? ["files:", ...files] : ["files: none would change"]),
    ...(diffLines.length > 0 ? ["config diff:", ...diffLines] : []),
    "Rerun without --dry-run to apply.",
  ];
}

export function setupLines(
  report: Readonly<Record<string, unknown>>,
): string[] {
  if (!report["passed"] && report["stopped_at"]) {
    return [
      `setup: stopped at ${String(report["stopped_at"])}: ${String(report["error"] ?? "")}`,
      "  fix that and rerun setup: every step is idempotent.",
    ];
  }
  const dryRun = Boolean(report["dry_run"]);
  const files = fileLines(report, dryRun);
  if (dryRun) return dryRunSetupLines(report, files);
  const lines = [
    "setup: every step ran.",
    ...(files.length > 0 ? ["files:", ...files] : ["files: none changed"]),
  ];
  if (isRecord(report["doctor"])) {
    lines.push(...doctorLines(report["doctor"]));
  }
  return [...lines, "next:", ...nextSteps(report).map((step) => `  ${step}`)];
}
