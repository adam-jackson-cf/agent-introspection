import { readFileSync } from "node:fs";

const FULL_SHA_RE = /^[0-9a-f]{40}$/;
const UNTRUSTED_RUN_EXPR_RE = /\$\{\{[^}]+\}\}/g;
const WORKFLOW_CODE = "SECURITY.workflow";

function stripYamlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quote !== null) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (
      ch === "#" &&
      (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")
    ) {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function checkActionPin(
  workflowPath: string,
  lineNo: number,
  usesVal: string,
): string | null {
  if (usesVal.startsWith("./") || usesVal.startsWith("docker://")) return null;
  const atIdx = usesVal.lastIndexOf("@");
  if (atIdx < 0) {
    return `${workflowPath}:${lineNo}: ${WORKFLOW_CODE}: action '${usesVal}' must pin a full 40-char commit SHA`;
  }
  const ref = usesVal.slice(atIdx + 1);
  if (!FULL_SHA_RE.test(ref)) {
    return `${workflowPath}:${lineNo}: ${WORKFLOW_CODE}: action '${usesVal}' uses mutable ref '${ref}'; pin a full 40-char commit SHA`;
  }
  return null;
}

function pushRunExprProblems(
  problems: string[],
  workflowPath: string,
  lineNo: number,
  text: string,
): void {
  for (const m of text.matchAll(UNTRUSTED_RUN_EXPR_RE)) {
    problems.push(
      `${workflowPath}:${lineNo}: ${WORKFLOW_CODE}: avoid interpolating ${m[0]} directly in run:; pass through env:`,
    );
  }
}

function checkTopLevelPermissionLine(
  workflowPath: string,
  lineNo: number,
  trimmed: string,
): { inBlock: boolean; problem: string | null } {
  const permMatch = /^permissions\s*:\s*(.*)$/.exec(trimmed);
  if (!permMatch) return { inBlock: false, problem: null };
  const inline = permMatch[1]?.trim() ?? "";
  if (inline === "") return { inBlock: true, problem: null };
  if (inline === "write-all") {
    return {
      inBlock: false,
      problem: `${workflowPath}:${lineNo}: ${WORKFLOW_CODE}: top-level permissions must not grant write-all; scope write permissions per job`,
    };
  }
  return { inBlock: false, problem: null };
}

function checkTopLevelPermissions(
  workflowPath: string,
  lines: readonly string[],
): string[] {
  const problems: string[] = [];
  let inTopPermissions = false;
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripYamlComment(lines[i]!);
    const trimmed = clean.trim();
    if (trimmed === "") continue;
    const indent = clean.length - clean.trimStart().length;
    if (indent === 0) {
      const res = checkTopLevelPermissionLine(workflowPath, i + 1, trimmed);
      inTopPermissions = res.inBlock;
      if (res.problem) problems.push(res.problem);
    } else if (inTopPermissions && /:\s*write\b/.test(trimmed)) {
      problems.push(
        `${workflowPath}:${i + 1}: ${WORKFLOW_CODE}: top-level permissions must not grant write (${trimmed}); scope write permissions per job`,
      );
    }
  }
  return problems;
}

function parseRunLine(
  clean: string,
): { keyIndent: number; rest: string } | null {
  const runMatch = /^(\s*)(?:-\s+)?run\s*:\s*(.*)$/.exec(clean);
  if (!runMatch) return null;
  const dashOffset = clean.trimStart().startsWith("-") ? 2 : 0;
  return {
    keyIndent: runMatch[1]!.length + dashOffset,
    rest: (runMatch[2] ?? "").trim(),
  };
}

function checkRunExpressions(
  workflowPath: string,
  lines: readonly string[],
): string[] {
  const problems: string[] = [];
  let runBlockIndent: number | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]!;
    const trimmed = raw.trim();
    const indent = raw.length - raw.trimStart().length;
    if (
      runBlockIndent !== null &&
      (trimmed === "" || indent > runBlockIndent)
    ) {
      pushRunExprProblems(problems, workflowPath, i + 1, raw);
      continue;
    }
    runBlockIndent = null;
    const parsed = parseRunLine(stripYamlComment(raw));
    if (!parsed) continue;
    if (/^[|>][+-]?\d*$/.test(parsed.rest)) {
      runBlockIndent = parsed.keyIndent;
    } else {
      pushRunExprProblems(problems, workflowPath, i + 1, parsed.rest);
    }
  }
  return problems;
}

export function checkWorkflowSecurityText(
  workflowPath: string,
  yamlText: string,
): string[] {
  const lines = yamlText.split(/\r?\n/);
  const problems: string[] = [
    ...checkTopLevelPermissions(workflowPath, lines),
    ...checkRunExpressions(workflowPath, lines),
  ];
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripYamlComment(lines[i]!);
    const usesMatch = /^\s*(?:-\s+)?uses\s*:\s*(.+)$/.exec(clean);
    if (!usesMatch?.[1]) continue;
    const issue = checkActionPin(
      workflowPath,
      i + 1,
      unquoteYaml(usesMatch[1]),
    );
    if (issue) problems.push(issue);
  }
  return problems;
}

export function checkWorkflowSecurity(workflowPath: string): string[] {
  return checkWorkflowSecurityText(
    workflowPath,
    readFileSync(workflowPath, "utf8"),
  );
}
