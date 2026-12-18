#!/usr/bin/env bun
/** Collect a stratified, pinned-window study digest using only the official CLI. */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  CliUsageError,
  HELP_TEXT,
  expandHomePath,
  isValidIsoDate,
  parseCliArgs,
  subprocessRunner,
} from "./collect_study_cli";
import {
  type StudyDigest,
  buildWindowAnchorCaveats,
  classifyWindowAnchors,
  collectCaveats,
  detectDriftFlips,
  detectThemeFlips,
  sortJsonKeys,
} from "./collect_study_digest";
import {
  type CommandRunner,
  type JsonObject,
  SCHEMA_VERSION,
  STRATIFIED_CATEGORIES,
  type StratifiedCategory,
  type StudyOptions,
  planCommands,
  resolveDefaultCliBin,
  resolveStudyOptions,
} from "./collect_study_plan";

export * from "./collect_study_cli";
export * from "./collect_study_digest";
export * from "./collect_study_plan";

function requireOutput(
  outputs: Readonly<Record<string, JsonObject>>,
  key: string,
): JsonObject {
  const payload = outputs[key];
  if (!payload) {
    throw new Error(`missing planned command output: ${key}`);
  }
  return payload;
}

function buildCategories(
  outputs: Readonly<Record<string, JsonObject>>,
): StudyDigest["categories"] {
  const categories = {} as Record<
    StratifiedCategory,
    { readonly summary: JsonObject; readonly themes: JsonObject }
  >;
  for (const cat of STRATIFIED_CATEGORIES) {
    categories[cat] = {
      summary: requireOutput(outputs, `summary:${cat}`),
      themes: requireOutput(outputs, `themes:${cat}`),
    };
  }
  return categories;
}

function buildFlagshipBuckets(
  buckets: readonly string[],
  outputs: Readonly<Record<string, JsonObject>>,
): StudyDigest["flagship_buckets"] {
  const result: StudyDigest["flagship_buckets"] = {};
  for (const bucket of buckets) {
    result[bucket] = {
      summary: requireOutput(outputs, `bucket_summary:${bucket}`),
      themes: requireOutput(outputs, `bucket_themes:${bucket}`),
      drift: requireOutput(outputs, `bucket_drift:${bucket}`),
    };
  }
  return result;
}

export function runStudy(
  opts: StudyOptions,
  runner: CommandRunner = subprocessRunner,
): StudyDigest {
  const resolved = resolveStudyOptions(opts);
  const plan = planCommands(resolved);
  const outputs: Record<string, JsonObject> = {};
  const stderrNotes: Record<string, string> = {};
  for (const [key, cmd] of Object.entries(plan)) {
    const [payload, stderr] = runner(cmd);
    outputs[key] = payload;
    if (stderr) {
      stderrNotes[key] = stderr;
    }
  }

  const sensitivityFlips = [
    ...detectThemeFlips(
      requireOutput(outputs, "themes:code_generation"),
      requireOutput(outputs, "themes:code_generation:unattributed"),
      "code_generation",
    ),
    ...detectDriftFlips(
      requireOutput(outputs, "drift:code_generation"),
      requireOutput(outputs, "drift:code_generation:unattributed"),
      "code_generation",
    ),
  ];

  const windowAnchors = classifyWindowAnchors(plan);
  const dataCaveats = [
    ...collectCaveats(outputs),
    ...buildWindowAnchorCaveats(resolved.asOf, windowAnchors),
  ];

  return {
    schema_version: SCHEMA_VERSION,
    window: {
      as_of: resolved.asOf,
      days: resolved.days,
      recent_days: resolved.recentDays,
      prior_days: resolved.priorDays,
      baseline_days: resolved.baselineDays,
      window_mode: resolved.windowMode,
    },
    window_anchors: windowAnchors,
    data_caveats: dataCaveats,
    sensitivity_flips: sensitivityFlips,
    preflight: {
      facts_status: requireOutput(outputs, "facts_status"),
      scope: requireOutput(outputs, "scope"),
    },
    categories: buildCategories(outputs),
    sensitivity: {
      code_generation: {
        summary_with_unattributed: requireOutput(
          outputs,
          "summary:code_generation:unattributed",
        ),
        themes_with_unattributed: requireOutput(
          outputs,
          "themes:code_generation:unattributed",
        ),
        drift_attributed: requireOutput(outputs, "drift:code_generation"),
        drift_with_unattributed: requireOutput(
          outputs,
          "drift:code_generation:unattributed",
        ),
      },
    },
    flagship_buckets: buildFlagshipBuckets(resolved.buckets, outputs),
    error_clusters: requireOutput(outputs, "cluster_errors"),
    stderr_notes: stderrNotes,
  };
}

export function main(
  argv: readonly string[] = process.argv.slice(2),
  runner: CommandRunner = subprocessRunner,
): number {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    if (err instanceof CliUsageError) {
      process.stderr.write(`${err.message}\n`);
      return 2;
    }
    throw err;
  }
  if (parsed.kind === "help") {
    process.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }
  const { args } = parsed;
  if (!isValidIsoDate(args.asOf)) {
    process.stderr.write(
      `invalid --as-of date (expected YYYY-MM-DD): ${JSON.stringify(args.asOf)}\n`,
    );
    return 2;
  }
  const digest = runStudy(
    {
      asOf: args.asOf,
      days: args.days,
      buckets: args.buckets,
      config: args.config,
      cliBin: args.cliBin ?? resolveDefaultCliBin(),
      recentDays: args.recentDays,
      priorDays: args.priorDays,
      baselineDays: args.baselineDays,
      windowMode: args.windowMode,
    },
    runner,
  );
  const rendered = `${JSON.stringify(sortJsonKeys(digest), null, 2)}\n`;
  if (args.out !== null) {
    const resolvedOut = expandHomePath(args.out);
    mkdirSync(dirname(resolvedOut), { recursive: true });
    writeFileSync(resolvedOut, rendered, "utf8");
    const flips = digest.sensitivity_flips.length;
    const caveats = digest.data_caveats.length;
    process.stderr.write(
      `Wrote study digest to ${resolvedOut} (caveats=${caveats}, sensitivity_flips=${flips})\n`,
    );
  } else {
    process.stdout.write(rendered);
  }
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
