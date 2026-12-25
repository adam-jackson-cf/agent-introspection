import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CALENDAR_COPY_RE =
  /\b(?:Prior 42d|prior 42-day|14d vs\.? 42d|Trailing 14d)\b/g;
const AE19_RE = /\bAE-19\b/g;
const NULL_SENTINEL_RE = /\?\?\s*-1\b/g;
const SORT_FN_RE =
  /(?:function\s+compare\w*|\.(?:sort|toSorted)\s*\()[\s\S]{0,600}/g;
const INTERPOLATED_SELECTOR_RE =
  /\bquerySelector(?:All)?\s*\(\s*`[^`]*\$\{[^}]+\}[^`]*`/g;
const CSS_FORBIDDEN_HIDDEN_RE =
  /(\.highlight-dl-row\s+dt|\.highlight-meta-dd)[^{]*\{[^}]*overflow\s*:\s*hidden/g;
const PANEL_POPOVER_BLOCK_RE = /\.panel-popover\s*\{([^}]*)\}/g;

export function lineNo(text: string, pos: number): number {
  let count = 1;
  for (let i = 0; i < pos; i += 1) {
    if (text[i] === "\n") count += 1;
  }
  return count;
}

export function lineText(text: string, pos: number): string {
  const start = text.lastIndexOf("\n", pos - 1) + 1;
  const end = text.indexOf("\n", pos);
  return text.slice(start, end < 0 ? text.length : end);
}

export function walkFiles(
  rootDir: string,
  predicate: (name: string) => boolean,
): string[] {
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) return [];
  const out: string[] = [];
  const entries = readdirSync(rootDir, { withFileTypes: true }).toSorted(
    (a, b) => a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (predicate(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function checkCalendarCopy(filePath: string, text: string): string[] {
  const violations: string[] = [];
  for (const m of text.matchAll(CALENDAR_COPY_RE)) {
    const pos = m.index ?? 0;
    const line = lineText(text, pos);
    if (
      line.trimStart().startsWith("//") ||
      line.includes("ui-lint: allow(calendar-copy)")
    ) {
      continue;
    }
    violations.push(
      `${filePath}:${lineNo(text, pos)}: hardcoded calendar baseline copy '${m[0]}'; use windowBaselineLabels()`,
    );
  }
  return violations;
}

function checkAe19Leak(filePath: string, text: string): string[] {
  const violations: string[] = [];
  for (const m of text.matchAll(AE19_RE)) {
    const pos = m.index ?? 0;
    const line = lineText(text, pos);
    const trimmed = line.trimStart();
    const isComment =
      trimmed.startsWith("//") ||
      trimmed.startsWith("*") ||
      trimmed.startsWith("/*");
    if (isComment || line.includes("ui-lint: allow(ae19)")) continue;
    violations.push(
      `${filePath}:${lineNo(text, pos)}: internal 'AE-19' code leaked in view copy`,
    );
  }
  return violations;
}

function checkNullSentinelSort(filePath: string, text: string): string[] {
  const violations: string[] = [];
  for (const block of text.matchAll(SORT_FN_RE)) {
    const blockStart = block.index ?? 0;
    for (const m of block[0].matchAll(NULL_SENTINEL_RE)) {
      const pos = blockStart + (m.index ?? 0);
      if (lineText(text, pos).includes("ui-lint: allow(null-sentinel)")) {
        continue;
      }
      violations.push(
        `${filePath}:${lineNo(text, pos)}: '?? -1' inside comparator sorts nulls first on ascending; use compareNullableNumber()`,
      );
    }
  }
  return violations;
}

function checkInterpolatedSelectors(filePath: string, text: string): string[] {
  const violations: string[] = [];
  for (const m of text.matchAll(INTERPOLATED_SELECTOR_RE)) {
    const pos = m.index ?? 0;
    if (lineText(text, pos).includes("ui-lint: allow(interpolated-selector)")) {
      continue;
    }
    violations.push(
      `${filePath}:${lineNo(text, pos)}: avoid template interpolation in querySelector/querySelectorAll; match via getAttribute() or CSS.escape() (interpolated-selector)`,
    );
  }
  return violations;
}

export function checkViewUiHygiene(rootDir: string): string[] {
  const dashboardSrc = join(rootDir, "dashboard", "src");
  const viewsDir = join(dashboardSrc, "views");
  const viewFiles = walkFiles(
    viewsDir,
    (name) =>
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.includes(".test."),
  );
  const allSrcFiles = walkFiles(
    dashboardSrc,
    (name) =>
      (name.endsWith(".ts") || name.endsWith(".tsx")) &&
      !name.includes(".test."),
  );
  return [
    ...viewFiles.flatMap((filePath) => {
      const text = readFileSync(filePath, "utf8");
      return [
        ...checkCalendarCopy(filePath, text),
        ...checkAe19Leak(filePath, text),
        ...checkNullSentinelSort(filePath, text),
      ];
    }),
    ...allSrcFiles.flatMap((filePath) =>
      checkInterpolatedSelectors(filePath, readFileSync(filePath, "utf8")),
    ),
  ];
}

export function checkCssSafety(rootDir: string): string[] {
  const dashboardSrc = join(rootDir, "dashboard", "src");
  const cssFiles = walkFiles(dashboardSrc, (name) => name.endsWith(".css"));
  const violations: string[] = [];
  const popoverBlocks: { path: string; line: number; body: string }[] = [];
  for (const filePath of cssFiles) {
    const text = readFileSync(filePath, "utf8");
    for (const m of text.matchAll(CSS_FORBIDDEN_HIDDEN_RE)) {
      violations.push(
        `${filePath}:${lineNo(text, m.index ?? 0)}: ${m[1]} must not set overflow: hidden (clips HoverTip tooltips and right-aligned text)`,
      );
    }
    for (const m of text.matchAll(PANEL_POPOVER_BLOCK_RE)) {
      popoverBlocks.push({
        path: filePath,
        line: lineNo(text, m.index ?? 0),
        body: m[1] ?? "",
      });
    }
  }
  if (popoverBlocks.length > 0) {
    const combined = popoverBlocks.map((b) => b.body).join("\n");
    if (!combined.includes("max-height") || !combined.includes("overflow-y")) {
      const first = popoverBlocks[0]!;
      violations.push(
        `${first.path}:${first.line}: .panel-popover must define max-height and overflow-y: auto`,
      );
    }
  }
  return violations;
}
