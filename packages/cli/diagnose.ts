/**
 * CLI command handlers for `agent-introspection diagnose ...`.
 *
 * Parity port of `src/agent_introspection/cli/diagnose.py`.
 */

import * as study from "../diagnosis/study";
import * as diagnose from "../diagnosis/summary";
import { runner as factsRunner, type SqlRunner } from "../facts/store";
import {
  CliValidationError,
  boolArg,
  intArg,
  optIntArg,
  optStrArg,
  strArg,
  strListArg,
  type ParsedArgs,
} from "./args";
import { appConfig, defaultCliContext, type CliContext } from "./context";
import {
  buildJevRunner,
  extractOutputSummary,
  jevUnavailableCaveat,
  normalizeThemesWindowMode,
  scopeOutputSummary,
  themesOutputSummary,
  writeDiagnoseOutput,
  type JevSliceEvaluator,
} from "./diagnose-helpers";
import { addDiagnoseParser } from "./diagnose-parser";
import {
  loadExtractJsons,
  parseAsOf,
  resolveThemesWindow,
} from "./diagnose-window";

export { addDiagnoseParser };

export interface DiagnoseCommandOptions {
  readonly jevEvaluator?: JevSliceEvaluator | undefined;
}

async function runScope(
  args: ParsedArgs,
  ctx: CliContext,
): Promise<Record<string, unknown>> {
  const run = factsRunner(appConfig(args), ctx.machine.clickhouse);
  const result = (await study.scopeStudy(run, {
    searchRoots: strListArg(args, "search_root"),
    overridesPath: optStrArg(args, "overrides"),
    days: optIntArg(args, "days"),
    includeHistory: !boolArg(args, "no_history"),
  })) as unknown as Record<string, unknown>;
  const outputPath = optStrArg(args, "output");
  if (outputPath !== null) {
    writeDiagnoseOutput(outputPath, result);
    return scopeOutputSummary(outputPath, result);
  }
  return result;
}

async function runExtract(
  args: ParsedArgs,
  ctx: CliContext,
): Promise<Record<string, unknown>> {
  let run: SqlRunner | null = null;
  if (!boolArg(args, "offline")) {
    run = factsRunner(appConfig(args), ctx.machine.clickhouse);
  }
  const result = (await study.extract(strArg(args, "repo"), {
    bucket: strArg(args, "bucket"),
    since: optStrArg(args, "since"),
    until: optStrArg(args, "until"),
    maxCommits: intArg(args, "max_commits", 200),
    run,
    agentRailsLogs: strListArg(args, "agent_rails_log"),
    jevAuditDir: optStrArg(args, "jev_audit_dir"),
    sessionJsonls: strListArg(args, "session_jsonl"),
    sessionHarness: strArg(args, "session_harness", "claude-code"),
    includeGh: boolArg(args, "include_gh"),
    ghRepo: optStrArg(args, "gh_repo"),
  })) as unknown as Record<string, unknown>;
  const outputPath = optStrArg(args, "output");
  if (outputPath !== null) {
    writeDiagnoseOutput(outputPath, result);
    return extractOutputSummary(outputPath, result);
  }
  return result;
}

async function runThemes(
  args: ParsedArgs,
  ctx: CliContext,
  options: DiagnoseCommandOptions,
): Promise<Record<string, unknown>> {
  const run = factsRunner(appConfig(args), ctx.machine.clickhouse);
  const extractPaths = strListArg(args, "extract_json");
  const extractPayloads = loadExtractJsons(extractPaths);
  const [since, until] = resolveThemesWindow(args, extractPayloads);
  const asOf = parseAsOf(optStrArg(args, "as_of"));
  const [jevRunner, caveats, jevUnavailable] = buildJevRunner(
    args,
    ctx,
    options.jevEvaluator,
  );
  const result = await study.themePackets(run, {
    bucket: strArg(args, "bucket"),
    bucketClass: optStrArg(args, "bucket_class") ?? "",
    includeUnattributed: boolArg(args, "include_unattributed"),
    themeIds: strListArg(args, "theme"),
    days: intArg(args, "days", 90),
    recentDays: intArg(args, "recent_days", 14),
    priorDays: intArg(args, "prior_days", 42),
    windowMode: normalizeThemesWindowMode(
      strArg(args, "window_mode", "calendar"),
    ),
    harness: strArg(args, "harness"),
    since,
    until,
    hygiene: optStrArg(args, "hygiene") ?? "",
    extractJsons: extractPaths.length > 0 ? extractPaths : null,
    asOf,
    jevRunner,
    extraCaveats: caveats,
    portfolio: boolArg(args, "portfolio"),
    safetyFamilies: strListArg(args, "family"),
    excludePii: boolArg(args, "exclude_pii"),
    safetyTier: strArg(args, "tier", "all") || "all",
  });
  if (jevUnavailable.length > 0) {
    const caveat = jevUnavailableCaveat(
      `Jev stopped mid-run: ${jevUnavailable[0]!}`,
    );
    for (const bucketPackets of Object.values(result.packets)) {
      for (const packet of bucketPackets) {
        packet.data_caveats.push({ ...caveat });
      }
    }
  }
  const outputPath = optStrArg(args, "output");
  const recordResult = result as unknown as Record<string, unknown>;
  if (outputPath !== null) {
    writeDiagnoseOutput(outputPath, recordResult);
    return themesOutputSummary(outputPath, recordResult);
  }
  return recordResult;
}

async function runSummary(
  args: ParsedArgs,
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  return (await diagnose.summary(run, {
    days: intArg(args, "days", 30),
    harness: strArg(args, "harness"),
    bucket: strArg(args, "bucket"),
    bucketClass: optStrArg(args, "bucket_class") ?? "",
    includeUnattributed: boolArg(args, "include_unattributed"),
    includeAllClasses: boolArg(args, "include_all_classes"),
    windowMode: normalizeThemesWindowMode(
      strArg(args, "window_mode", "calendar") || "calendar",
    ),
  })) as unknown as Record<string, unknown>;
}

async function runDrift(
  args: ParsedArgs,
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  return (await diagnose.drift(run, {
    model: strArg(args, "model"),
    harness: strArg(args, "harness"),
    bucket: strArg(args, "bucket"),
    bucketClass: optStrArg(args, "bucket_class") ?? "",
    includeUnattributed: boolArg(args, "include_unattributed"),
    includeAllClasses: boolArg(args, "include_all_classes"),
    baselineDays: intArg(args, "baseline_days", 60),
    recentDays: intArg(args, "recent_days", 14),
    byEffort: boolArg(args, "by_effort"),
  })) as unknown as Record<string, unknown>;
}

async function runSession(
  args: ParsedArgs,
  run: SqlRunner,
): Promise<Record<string, unknown>> {
  return (await diagnose.session(run, {
    harness: strArg(args, "harness"),
    sessionId: strArg(args, "session_id"),
    safetyPage: new diagnose.SafetyPage({
      limit: intArg(args, "safety_limit", 100),
      offset: intArg(args, "safety_offset", 0),
      family: strArg(args, "safety_family"),
      tier: strArg(args, "safety_tier"),
    }),
  })) as unknown as Record<string, unknown>;
}

/** Dispatch `agent-introspection diagnose <subcommand>` to the ported diagnosis engines. */
export async function diagnoseCommand(
  args: ParsedArgs,
  ctx: CliContext = defaultCliContext(),
  options: DiagnoseCommandOptions = {},
): Promise<Record<string, unknown>> {
  const sub = strArg(args, "diagnose_command");
  if (sub === "scope") return runScope(args, ctx);
  if (sub === "extract") return runExtract(args, ctx);
  if (sub === "themes") return runThemes(args, ctx, options);

  const run = factsRunner(appConfig(args), ctx.machine.clickhouse);
  if (sub === "summary") return runSummary(args, run);
  if (sub === "drift") return runDrift(args, run);
  if (sub === "session") return runSession(args, run);
  throw new CliValidationError(`unknown diagnose subcommand: '${sub}'`);
}
