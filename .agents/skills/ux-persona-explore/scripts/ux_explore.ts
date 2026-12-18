#!/usr/bin/env bun
/** Deterministic workspace helper for UX persona exploration runs and R1-R6 aggregation. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { aggregateRuns } from "./ux_explore_aggregate";
import { runSelfTest } from "./ux_explore_selftest";
import {
  appendJsonl,
  initRun,
  isPlainObject,
  loadJsonArg,
  validatePersonasDoc,
  validateStep,
  validateVerdict,
} from "./ux_explore_validate";

class CliUsageError extends Error {}

const HELP_TEXT: Record<string, string> = {
  root: [
    "Usage: bun ux_explore.ts <command> [options]",
    "",
    "Commands: validate-personas, init-run, log-step, log-verdict, aggregate, self-test",
  ].join("\n"),
  "validate-personas":
    "Usage: bun ux_explore.ts validate-personas [--root .ux-explore]",
  "init-run":
    "Usage: bun ux_explore.ts init-run [--root .ux-explore] [--timestamp <YYYY-MM-DDTHHMMSSZ>]",
  "log-step":
    "Usage: bun ux_explore.ts log-step --log <path> --payload-json <json|->",
  "log-verdict":
    "Usage: bun ux_explore.ts log-verdict --log <path> --payload-json <json|->",
  aggregate:
    "Usage: bun ux_explore.ts aggregate --run-dir <dir> [--run-dir <dir> ...] [--out-dir <dir>]",
  "self-test": "Usage: bun ux_explore.ts self-test",
};

interface ParsedArgs {
  values: Map<string, string>;
  multi: Map<string, string[]>;
}

function splitOption(token: string): {
  flag: string;
  inlineVal: string | undefined;
} {
  if (!token.startsWith("--")) {
    throw new CliUsageError(`Unexpected positional argument: ${token}`);
  }
  const eq = token.indexOf("=");
  return eq >= 0
    ? { flag: token.slice(0, eq), inlineVal: token.slice(eq + 1) }
    : { flag: token, inlineVal: undefined };
}

function parseOptions(
  tokens: readonly string[],
  single: readonly string[],
  multi: readonly string[] = [],
): ParsedArgs {
  const singleSet = new Set(single);
  const multiSet = new Set(multi);
  const values = new Map<string, string>();
  const multiMap = new Map<string, string[]>();

  for (let i = 0; i < tokens.length; i += 1) {
    const { flag, inlineVal } = splitOption(tokens[i] ?? "");
    const isMulti = multiSet.has(flag);
    if (!singleSet.has(flag) && !isMulti) {
      throw new CliUsageError(`Unknown option: ${flag}`);
    }
    const val = inlineVal ?? tokens[++i];
    if (val === undefined) {
      throw new CliUsageError(`Missing value for ${flag}`);
    }
    if (isMulti) {
      const list = multiMap.get(flag) ?? [];
      list.push(val);
      multiMap.set(flag, list);
    } else {
      values.set(flag, val);
    }
  }
  return { values, multi: multiMap };
}

function requireOption(parsed: ParsedArgs, flag: string): string {
  const val = parsed.values.get(flag);
  if (val === undefined) {
    throw new CliUsageError(`Missing required option: ${flag}`);
  }
  return val;
}

type Handler = (rest: readonly string[]) => void;

function runSelfTestCommand(rest: readonly string[]): void {
  parseOptions(rest, []);
  console.log(JSON.stringify(runSelfTest()));
}

const HELP_FLAGS = new Set(["--help", "-h"]);

const COMMANDS: ReadonlyMap<string, Handler> = new Map([
  [
    "validate-personas",
    (rest) => {
      const parsed = parseOptions(rest, ["--root"]);
      const root = parsed.values.get("--root") ?? ".ux-explore";
      const raw: unknown = JSON.parse(
        readFileSync(join(root, "personas.json"), "utf8"),
      );
      if (!isPlainObject(raw)) {
        throw new Error("personas.json must contain a JSON object");
      }
      console.log(JSON.stringify(validatePersonasDoc(raw)));
    },
  ],
  [
    "init-run",
    (rest) => {
      const parsed = parseOptions(rest, ["--root", "--timestamp"]);
      const root = parsed.values.get("--root") ?? ".ux-explore";
      console.log(
        JSON.stringify(initRun(root, parsed.values.get("--timestamp"))),
      );
    },
  ],
  [
    "log-step",
    (rest) => {
      const parsed = parseOptions(rest, ["--log", "--payload-json"]);
      const rec = validateStep(
        loadJsonArg(requireOption(parsed, "--payload-json")),
      );
      appendJsonl(requireOption(parsed, "--log"), rec);
      console.log(JSON.stringify({ appended: "step", step: rec.step }));
    },
  ],
  [
    "log-verdict",
    (rest) => {
      const parsed = parseOptions(rest, ["--log", "--payload-json"]);
      const rec = validateVerdict(
        loadJsonArg(requireOption(parsed, "--payload-json")),
      );
      appendJsonl(requireOption(parsed, "--log"), rec);
      console.log(
        JSON.stringify({ appended: "verdict", task_outcome: rec.task_outcome }),
      );
    },
  ],
  [
    "aggregate",
    (rest) => {
      const parsed = parseOptions(rest, ["--out-dir"], ["--run-dir"]);
      const dirs = parsed.multi.get("--run-dir") ?? [];
      const lastDir = dirs[dirs.length - 1];
      if (!lastDir) {
        throw new CliUsageError("Missing required option: --run-dir");
      }
      const agg = aggregateRuns(
        dirs,
        parsed.values.get("--out-dir") ?? lastDir,
      );
      console.log(
        JSON.stringify({
          total_trials: agg.total_trials,
          steps: agg.step_count,
        }),
      );
    },
  ],
  ["self-test", runSelfTestCommand],
  ["--self-test", runSelfTestCommand],
]);

function runHandler(handler: Handler, rest: readonly string[]): number {
  try {
    handler(rest);
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return err instanceof CliUsageError ? 2 : 1;
  }
}

export function main(argv: readonly string[]): number {
  const [cmd, ...rest] = argv;
  if (!cmd) {
    console.error(HELP_TEXT["root"]);
    return 2;
  }
  if (HELP_FLAGS.has(cmd)) {
    console.log(HELP_TEXT["root"]);
    return 0;
  }
  if (rest.some((tok) => HELP_FLAGS.has(tok))) {
    console.log(HELP_TEXT[cmd] ?? HELP_TEXT["root"]);
    return 0;
  }
  const handler = COMMANDS.get(cmd);
  if (!handler) {
    console.error(`Unknown command: ${cmd}`);
    return 2;
  }
  return runHandler(handler, rest);
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
