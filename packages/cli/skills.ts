/**
 * CLI parser and dispatcher for `agent-introspection skills ...`.
 */

import {
  SKILL_TARGETS,
  installSkills,
  removeSkills,
  skillsStatus,
  type SkillTargetName,
} from "../host/skills-install";
import {
  CliValidationError,
  boolArg,
  optStrArg,
  strArg,
  strListArg,
  type ParsedArgs,
  type SubparsersBuilder,
} from "./args";
import { defaultCliContext, type CliContext } from "./context";

function parseTargets(args: ParsedArgs): readonly SkillTargetName[] | null {
  const raw = strListArg(args, "target");
  if (raw.length === 0) return null;
  const out: SkillTargetName[] = [];
  for (const item of raw) {
    if (!(SKILL_TARGETS as readonly string[]).includes(item)) {
      throw new CliValidationError(
        `--target must be one of (${SKILL_TARGETS.join(", ")}), not '${item}'`,
      );
    }
    out.push(item as SkillTargetName);
  }
  return out;
}

/** Register `skills` subcommands on the root CLI parser. */
export function addSkillsParser(commands: SubparsersBuilder): void {
  const skills = commands
    .addParser("skills", {
      help: "install, inspect, or remove bundled Agent Introspection agent skills",
    })
    .addSubparsers("skills_command", { required: true });

  skills
    .addParser("install", {
      help: "register the bundled onboarding and diagnostic skills for coding agents",
    })
    .addFlag("--dry-run", "preview skill changes without modifying files")
    .addFlag("--copy", "copy skill directories instead of symlinking")
    .addFlag("--force", "replace pre-existing unmanaged skill directories")
    .addOption("--source", {
      defaultValue: null,
      help: "explicit skills source directory (default: auto-detect package or checkout)",
    })
    .addAppendOption("--target", {
      defaultValue: null,
      choices: SKILL_TARGETS,
      help: "target skill directory (agents or claude), repeatable",
    });

  skills
    .addParser("status", {
      help: "show installation status of the bundled agent skills",
    })
    .addOption("--source", {
      defaultValue: null,
      help: "explicit skills source directory (default: auto-detect)",
    })
    .addAppendOption("--target", {
      defaultValue: null,
      choices: SKILL_TARGETS,
      help: "target skill directory (agents or claude), repeatable",
    });

  skills
    .addParser("remove", {
      help: "remove managed Agent Introspection skills (leaves unmanaged skills untouched)",
    })
    .addFlag("--dry-run", "preview removals without modifying files")
    .addAppendOption("--target", {
      defaultValue: null,
      choices: SKILL_TARGETS,
      help: "target skill directory (agents or claude), repeatable",
    });
}

/** Execute a parsed `agent-introspection skills ...` command. */
export function skillsCommand(
  args: ParsedArgs,
  ctx: CliContext = defaultCliContext(),
): Record<string, unknown> {
  const sub = strArg(args, "skills_command");
  const targets = parseTargets(args);
  if (sub === "install") {
    return installSkills({
      source: optStrArg(args, "source"),
      home: ctx.home,
      targets,
      copy: boolArg(args, "copy"),
      force: boolArg(args, "force"),
      dryRun: boolArg(args, "dry_run"),
    });
  }
  if (sub === "status") {
    return skillsStatus({
      source: optStrArg(args, "source"),
      home: ctx.home,
      targets,
    });
  }
  if (sub === "remove") {
    return removeSkills({
      home: ctx.home,
      targets,
      dryRun: boolArg(args, "dry_run"),
    });
  }
  throw new CliValidationError(`unknown skills subcommand: '${sub}'`);
}
