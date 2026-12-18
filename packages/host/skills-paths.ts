/**
 * Source and target path discovery helpers for Agent Introspection agent skills.
 */

import { existsSync, lstatSync, readlinkSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expandHomePath, safeRealpath } from "./telemetry-install-types";

export const USER_SKILLS = [
  "introspection-onboarding",
  "introspection-health",
  "introspection-import-traces",
  "introspection-study",
] as const;

export const SKILL_TARGETS = ["agents", "claude"] as const;
export type SkillTargetName = (typeof SKILL_TARGETS)[number];
export const MANAGED_MARKER = ".agent-introspection-managed";
const CANARY_SKILL = "introspection-onboarding";

export interface SkillsLocateOptions {
  readonly cwd?: string | undefined;
  readonly scriptPath?: string | undefined;
}

export function isDir(target: string): boolean {
  try {
    return existsSync(target) && statSync(target).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(target: string): boolean {
  try {
    return existsSync(target) && statSync(target).isFile();
  } catch {
    return false;
  }
}

export function isSymlink(target: string): boolean {
  try {
    return lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

export function entryExists(target: string): boolean {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

export function isManagedCopy(dest: string): boolean {
  return !isSymlink(dest) && isFile(join(dest, MANAGED_MARKER));
}

export function linkMatchesSource(dest: string, src: string): boolean {
  try {
    const target = resolve(dirname(dest), readlinkSync(dest));
    return safeRealpath(target) === safeRealpath(src);
  } catch {
    return false;
  }
}

function isValidSkillsDir(dir: string): boolean {
  return isFile(join(dir, CANARY_SKILL, "SKILL.md"));
}

function resolveExplicitSkillsDir(source: string): string {
  const base = resolve(expandHomePath(source));
  for (const dir of [
    base,
    join(base, "skills"),
    join(base, ".agents", "skills"),
  ]) {
    if (isValidSkillsDir(dir)) return dir;
  }
  throw new Error(
    `${source} does not contain ${CANARY_SKILL}/SKILL.md: pass --source <skills-dir>`,
  );
}

function findPackagedSkillsDir(options?: SkillsLocateOptions): string | null {
  const anchors = [
    options?.scriptPath ?? process.argv[1],
    fileURLToPath(import.meta.url),
  ];
  for (const anchor of anchors) {
    if (!anchor) continue;
    const dir = join(dirname(dirname(safeRealpath(anchor))), "skills");
    if (isValidSkillsDir(dir)) return dir;
  }
  return null;
}

function walkAncestorsForSkills(startDir: string): string | null {
  let current = resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(current, ".agents", "skills");
    if (isValidSkillsDir(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

/** Locate the directory containing the user-facing `introspection-*` skills. */
export function skillsSourceDirectory(
  source?: string | null,
  options?: SkillsLocateOptions,
): string {
  if (source != null) return resolveExplicitSkillsDir(source);
  const packaged = findPackagedSkillsDir(options);
  if (packaged !== null) return packaged;
  const starts = [
    options?.cwd ?? process.cwd(),
    dirname(fileURLToPath(import.meta.url)),
  ];
  for (const start of starts) {
    const found = walkAncestorsForSkills(start);
    if (found !== null) return found;
  }
  throw new Error(
    "no bundled skills directory found: install @adam-jackson-cf/agent-introspection " +
      "or pass --source <skills-dir>",
  );
}

export function resolveSkillTargets(
  home: string,
  targets?: readonly SkillTargetName[] | null,
): readonly { readonly target: SkillTargetName; readonly root: string }[] {
  const resolvedHome = resolve(expandHomePath(home));
  const includeClaude =
    isDir(join(resolvedHome, ".claude")) &&
    !isSymlink(join(resolvedHome, ".claude", "skills"));
  const selected: SkillTargetName[] =
    targets && targets.length > 0
      ? [...new Set(targets)]
      : includeClaude
        ? ["agents", "claude"]
        : ["agents"];
  return selected.map((target) => ({
    target,
    root: join(
      resolvedHome,
      target === "claude" ? ".claude" : ".agents",
      "skills",
    ),
  }));
}
