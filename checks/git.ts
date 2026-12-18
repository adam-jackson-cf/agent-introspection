import { spawnSync } from "node:child_process";

export const GIT_TIMEOUT_MS = 60_000;

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitError";
  }
}

function lsFiles(root: string, args: readonly string[]): string[] {
  const result = spawnSync("git", ["ls-files", "-z", ...args], {
    cwd: root,
    timeout: GIT_TIMEOUT_MS,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) {
    throw new GitError(`git ls-files failed: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const message = (result.stderr ?? "").trim();
    throw new GitError(`git ls-files failed: ${message}`);
  }
  return (result.stdout ?? "").split("\0").filter((item) => item.length > 0);
}

export function indexPaths(
  root: string,
  pathspecs: readonly string[],
): string[] {
  return lsFiles(root, ["--", ...pathspecs]);
}

export function listedPaths(
  root: string,
  pathspecs: readonly string[],
): string[] {
  const args = [
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ...pathspecs,
  ];
  return Array.from(new Set(lsFiles(root, args))).toSorted();
}
