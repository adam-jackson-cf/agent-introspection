/**
 * Subprocess git runner and commit/diff/blob parsing helpers.
 *
 * Parity port of git I/O helpers in `src/agent_introspection/diagnosis/git_extract.py`.
 */

import { spawnSync } from "node:child_process";
import { splitLines } from "./ast-metrics-types";
import { resolveTimeBounds } from "./extract-bridges-paths";
import type { GitRunResult } from "./git-cochange";
import { normalizeGitPath } from "./git-extract-session";

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 128 * 1024 * 1024;

export interface GitCommandResult extends GitRunResult {
  readonly stderr: string;
}

export interface CommitHeader {
  readonly sha: string;
  readonly parent_sha: string | null;
  readonly commit_ts: string;
  readonly commit_epoch: number;
  readonly subject: string;
}

export interface FileDiffLines {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("GIT_") && value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

export function runGit(
  repoPath: string,
  args: readonly string[],
): GitCommandResult {
  const res = spawnSync(
    "git",
    [
      "-c",
      "core.quotepath=false",
      "-c",
      "diff.noprefix=false",
      "-c",
      "diff.mnemonicPrefix=false",
      ...args,
    ],
    {
      cwd: repoPath,
      env: cleanGitEnv(),
      encoding: "utf8",
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
    },
  );
  return {
    returncode: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function splitMax(text: string, sep: string, maxSplits: number): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < maxSplits; i += 1) {
    const idx = text.indexOf(sep, start);
    if (idx < 0) break;
    parts.push(text.slice(start, idx));
    start = idx + sep.length;
  }
  parts.push(text.slice(start));
  return parts;
}

function parseCommitHeaderLine(line: string): CommitHeader | null {
  if (!line.trim()) return null;
  const parts = splitMax(line, "\x1f", 4);
  if (parts.length < 5) return null;
  const parents = parts[1]!.trim();
  return {
    sha: parts[0]!,
    parent_sha: parents ? (parents.split(/\s+/)[0] ?? null) : null,
    commit_ts: parts[2]!,
    commit_epoch: Number.parseInt(parts[3]!, 10),
    subject: parts[4]!,
  };
}

export function listCommitHeaders(
  repoPath: string,
  options: {
    readonly since?: string | null | undefined;
    readonly until?: string | null | undefined;
    readonly maxCommits: number;
  },
): CommitHeader[] {
  const [canonSince, canonUntil] = resolveTimeBounds(
    options.since || null,
    options.until || null,
  );
  const args = [
    "log",
    "--no-merges",
    `-n${Math.max(1, options.maxCommits)}`,
    "--format=%H%x1f%P%x1f%cI%x1f%ct%x1f%s",
  ];
  if (canonSince) args.push(`--since=${canonSince}`);
  if (canonUntil) args.push(`--until=${canonUntil}`);
  const res = runGit(repoPath, args);
  if (res.returncode !== 0) return [];
  const headers: CommitHeader[] = [];
  for (const line of splitLines(res.stdout)) {
    const header = parseCommitHeaderLine(line);
    if (header !== null) headers.push(header);
  }
  return headers;
}

export function commitFileStatuses(
  repoPath: string,
  header: CommitHeader,
): (readonly [string, string])[] {
  const args =
    header.parent_sha !== null
      ? [
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--name-status",
          "--no-renames",
          header.parent_sha,
          header.sha,
        ]
      : [
          "diff-tree",
          "--no-ext-diff",
          "--no-textconv",
          "--no-commit-id",
          "--name-status",
          "-r",
          "--root",
          "--no-renames",
          header.sha,
        ];
  const res = runGit(repoPath, args);
  if (res.returncode !== 0) return [];
  const items: (readonly [string, string])[] = [];
  for (const line of splitLines(res.stdout)) {
    const parts = line.split("\t");
    if (parts.length >= 2) {
      items.push([parts[0]!.slice(0, 1), normalizeGitPath(parts[1]!)]);
    }
  }
  return items;
}

function pushDiffLine(
  map: Map<string, string[]>,
  file: string,
  content: string,
): void {
  const list = map.get(file);
  if (list) list.push(content);
  else map.set(file, [content]);
}

function nextDiffFile(
  line: string,
  current: string | null,
): string | null | undefined {
  if (line.startsWith("diff --git ")) return null;
  if (line.startsWith("+++ b/")) return normalizeGitPath(line.slice(6));
  if (line.startsWith("--- a/") && current === null) {
    return normalizeGitPath(line.slice(6));
  }
  return undefined;
}

function isDiffMetaLine(line: string): boolean {
  return (
    line.startsWith("+++ ") ||
    line.startsWith("--- ") ||
    line.startsWith("@@") ||
    line.startsWith("\\")
  );
}

export function parseUnifiedDiff(
  stdout: string,
): Record<string, FileDiffLines> {
  const added = new Map<string, string[]>();
  const removed = new Map<string, string[]>();
  let currentFile: string | null = null;
  for (const line of splitLines(stdout)) {
    const headerFile = nextDiffFile(line, currentFile);
    if (headerFile !== undefined) {
      currentFile = headerFile;
      continue;
    }
    if (currentFile === null || isDiffMetaLine(line)) continue;
    if (line.startsWith("+")) pushDiffLine(added, currentFile, line.slice(1));
    else if (line.startsWith("-")) {
      pushDiffLine(removed, currentFile, line.slice(1));
    }
  }
  const allFiles = new Set<string>([...added.keys(), ...removed.keys()]);
  const out: Record<string, FileDiffLines> = {};
  for (const path of allFiles) {
    out[path] = {
      added: added.get(path) ?? [],
      removed: removed.get(path) ?? [],
    };
  }
  return out;
}

const DIFF_FLAGS = [
  "--unified=0",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;

export function commitDiffLines(
  repoPath: string,
  header: CommitHeader,
): Record<string, FileDiffLines> {
  const args =
    header.parent_sha !== null
      ? ["diff", ...DIFF_FLAGS, header.parent_sha, header.sha]
      : ["show", ...DIFF_FLAGS, "--format=", header.sha];
  const res = runGit(repoPath, args);
  if (res.returncode !== 0) return {};
  return parseUnifiedDiff(res.stdout);
}

export function readBlobText(
  repoPath: string,
  rev: string,
  filePath: string,
): string | null {
  const res = runGit(repoPath, ["show", "--no-textconv", `${rev}:${filePath}`]);
  if (res.returncode !== 0 || res.stdout.includes("\x00")) {
    return null;
  }
  return res.stdout;
}
