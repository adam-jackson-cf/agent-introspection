/**
 * Pure-Node installer, status checker, and remover for bundled Agent Introspection skills.
 */

import {
  cpSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PACKAGE_VERSION } from "../core/version";
import {
  MANAGED_MARKER,
  USER_SKILLS,
  entryExists,
  isFile,
  isManagedCopy,
  isSymlink,
  linkMatchesSource,
  resolveSkillTargets,
  skillsSourceDirectory,
  type SkillTargetName,
  type SkillsLocateOptions,
} from "./skills-paths";

export {
  MANAGED_MARKER,
  SKILL_TARGETS,
  USER_SKILLS,
  resolveSkillTargets,
  skillsSourceDirectory,
  type SkillTargetName,
  type SkillsLocateOptions,
} from "./skills-paths";

export interface SkillsInstallOptions extends SkillsLocateOptions {
  readonly source?: string | null | undefined;
  readonly home?: string | undefined;
  readonly targets?: readonly SkillTargetName[] | null | undefined;
  readonly copy?: boolean | undefined;
  readonly force?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
}

export interface SkillsStatusOptions extends SkillsLocateOptions {
  readonly source?: string | null | undefined;
  readonly home?: string | undefined;
  readonly targets?: readonly SkillTargetName[] | null | undefined;
}

export interface SkillsRemoveOptions {
  readonly home?: string | undefined;
  readonly targets?: readonly SkillTargetName[] | null | undefined;
  readonly dryRun?: boolean | undefined;
}

export interface SkillEntryResult {
  readonly name: string;
  readonly path: string;
  readonly action: string;
  readonly mode?: "symlink" | "copy" | undefined;
  readonly detail?: string | undefined;
}

function writeSkill(
  src: string,
  dest: string,
  skill: string,
  copy: boolean,
): void {
  mkdirSync(dirname(dest), { recursive: true });
  if (entryExists(dest)) rmSync(dest, { recursive: true, force: true });
  if (!copy) {
    symlinkSync(src, dest, "dir");
    return;
  }
  cpSync(src, dest, { recursive: true });
  const marker = JSON.stringify(
    {
      managed_by: "agent-introspection",
      skill,
      version: PACKAGE_VERSION,
      mode: "copy",
    },
    null,
    2,
  );
  writeFileSync(join(dest, MANAGED_MARKER), `${marker}\n`, "utf8");
}

function planInstall(
  src: string,
  dest: string,
  copy: boolean,
  force: boolean,
): { readonly action: string; readonly detail?: string | undefined } {
  if (!entryExists(dest)) return { action: "add" };
  if (isSymlink(dest)) {
    return !copy && linkMatchesSource(dest, src)
      ? { action: "unchanged" }
      : { action: "update" };
  }
  if (isManagedCopy(dest) || force) return { action: "update" };
  return {
    action: "skipped_existing",
    detail: "existing unmanaged directory (pass --force to replace)",
  };
}

/** Install user-facing skills into agent skill directories (idempotent, `--dry-run` safe). */
export function installSkills(
  options: SkillsInstallOptions = {},
): Record<string, unknown> {
  const sourceDir = skillsSourceDirectory(options.source, options);
  const copy = Boolean(options.copy);
  const force = Boolean(options.force);
  const dryRun = Boolean(options.dryRun);
  const mode: "symlink" | "copy" = copy ? "copy" : "symlink";
  const targets = resolveSkillTargets(
    options.home ?? homedir(),
    options.targets,
  ).map(({ target, root }) => ({
    target,
    root,
    skills: USER_SKILLS.map((skill): SkillEntryResult => {
      const src = join(sourceDir, skill);
      const dest = join(root, skill);
      const plan = planInstall(src, dest, copy, force);
      if (!dryRun && (plan.action === "add" || plan.action === "update")) {
        writeSkill(src, dest, skill, copy);
      }
      return {
        name: skill,
        path: dest,
        action: plan.action,
        mode,
        ...(plan.detail ? { detail: plan.detail } : {}),
      };
    }),
  }));
  return { dry_run: dryRun, mode, source: sourceDir, targets };
}

function inspectSkill(
  dest: string,
  src: string | null,
): SkillEntryResult & { readonly state: string } {
  const name = basename(dest);
  if (!entryExists(dest)) {
    return { name, path: dest, action: "missing", state: "missing" };
  }
  if (isSymlink(dest)) {
    const ok =
      isFile(join(dest, "SKILL.md")) &&
      (src === null || linkMatchesSource(dest, src));
    const state = ok ? "installed" : "stale";
    return { name, path: dest, action: state, state, mode: "symlink" };
  }
  if (isManagedCopy(dest)) {
    const state = isFile(join(dest, "SKILL.md")) ? "installed" : "stale";
    return { name, path: dest, action: state, state, mode: "copy" };
  }
  return { name, path: dest, action: "unmanaged", state: "unmanaged" };
}

/** Report installed status for every user-facing skill across configured target roots. */
export function skillsStatus(
  options: SkillsStatusOptions = {},
): Record<string, unknown> {
  let sourceDir: string | null = null;
  try {
    sourceDir = skillsSourceDirectory(options.source, options);
  } catch {
    sourceDir = null;
  }
  const targets = resolveSkillTargets(
    options.home ?? homedir(),
    options.targets,
  ).map(({ target, root }) => ({
    target,
    root,
    skills: USER_SKILLS.map((skill) =>
      inspectSkill(
        join(root, skill),
        sourceDir ? join(sourceDir, skill) : null,
      ),
    ),
  }));
  return { source: sourceDir, targets };
}

function removeOneSkill(
  skill: string,
  dest: string,
  dryRun: boolean,
): SkillEntryResult {
  if (!entryExists(dest)) return { name: skill, path: dest, action: "absent" };
  if (isSymlink(dest)) {
    if (!dryRun) unlinkSync(dest);
    return { name: skill, path: dest, action: "remove", mode: "symlink" };
  }
  if (isManagedCopy(dest)) {
    if (!dryRun) rmSync(dest, { recursive: true, force: true });
    return { name: skill, path: dest, action: "remove", mode: "copy" };
  }
  return {
    name: skill,
    path: dest,
    action: "skipped_unmanaged",
    detail: "unmanaged directory left untouched",
  };
}

/** Remove managed Agent Introspection skills without touching user-authored skills. */
export function removeSkills(
  options: SkillsRemoveOptions = {},
): Record<string, unknown> {
  const dryRun = Boolean(options.dryRun);
  const targets = resolveSkillTargets(
    options.home ?? homedir(),
    options.targets,
  ).map(({ target, root }) => ({
    target,
    root,
    skills: USER_SKILLS.map((skill) =>
      removeOneSkill(skill, join(root, skill), dryRun),
    ),
  }));
  return { dry_run: dryRun, targets };
}
