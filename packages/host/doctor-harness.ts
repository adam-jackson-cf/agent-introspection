/**
 * Per-harness doctor checks, probe primitives, and public barrel exports.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { binaryCheck, installedVersion } from "./doctor-harness-binary";
import {
  configPaths,
  exportCheck,
  exportChecks,
  filesCheck,
  loadFile,
  loadFiles,
  settingResult,
  type SettingCheckResult,
} from "./doctor-harness-config";
import {
  age,
  cliCommand,
  pointedConfig,
  resolveStrictFalse,
  shellPath,
  shownPath,
  shownText,
  shownValue,
} from "./doctor-harness-format";
import {
  claudeHooksCheck,
  exporterChecks,
  hookChecks,
  ompPluginCheck,
  relayCheck,
} from "./doctor-harness-hooks";
import { promptCheck, promptExportEnabled } from "./doctor-harness-prompt";
import {
  hookDivergenceCheck,
  hookDivergenceCounts,
  hostResourceCounts,
  otelHostResourceCheck,
  telemetryCheck,
  telemetryCounts,
} from "./doctor-harness-telemetry";
import {
  check,
  createTelemetry,
  deepEqual,
  guarded,
  guardedAsync,
  isPlainRecord,
  LAST_SEEN_DAYS,
  MISSING,
  RAISED_FIX,
  STATUSES,
  SYSTEM_HARNESS,
  VERSION_TIMEOUT_SECONDS,
  worst,
  type Check,
  type CheckStatus,
  type HarnessContext,
  type HarnessProbes,
  type HostResourceCounts,
  type LoadedFile,
  type Telemetry,
  type TelemetryServiceCounts,
  type VersionProbe,
  type VersionRunner,
  type VersionRunResult,
  type Which,
} from "./doctor-harness-types";
import type { Profile } from "./profiles";
import {
  AGY_OTEL_FIX,
  AGY_OTEL_HOOK_EVENTS,
  AGY_OTEL_PLUGIN_DIR,
  AGY_OTEL_SETTINGS,
  agyOtelProblems,
  CLAUDE_HOOK_EVENTS,
  MANAGED_RUNTIME,
  OMP_PLUGIN_FILES,
  OMP_PLUGIN_LINK,
  RELAY_BUNDLE,
  type RuntimeLocator,
} from "./runtime-constants";

export {
  AGY_OTEL_FIX,
  AGY_OTEL_HOOK_EVENTS,
  AGY_OTEL_PLUGIN_DIR,
  AGY_OTEL_SETTINGS,
  CLAUDE_HOOK_EVENTS,
  LAST_SEEN_DAYS,
  MANAGED_RUNTIME,
  MISSING,
  OMP_PLUGIN_FILES,
  OMP_PLUGIN_LINK,
  RAISED_FIX,
  RELAY_BUNDLE,
  STATUSES,
  SYSTEM_HARNESS,
  VERSION_TIMEOUT_SECONDS,
  age,
  agyOtelProblems,
  binaryCheck,
  check,
  claudeHooksCheck,
  cliCommand,
  configPaths,
  createTelemetry,
  deepEqual,
  exportCheck,
  exportChecks,
  exporterChecks,
  filesCheck,
  guarded,
  guardedAsync,
  hookChecks,
  hookDivergenceCheck,
  hookDivergenceCounts,
  hostResourceCounts,
  installedVersion,
  isPlainRecord,
  loadFile,
  loadFiles,
  ompPluginCheck,
  otelHostResourceCheck,
  pointedConfig,
  promptCheck,
  promptExportEnabled,
  relayCheck,
  resolveStrictFalse,
  settingResult,
  shellPath,
  shownPath,
  shownText,
  shownValue,
  telemetryCheck,
  telemetryCounts,
  worst,
  type Check,
  type CheckStatus,
  type HarnessContext,
  type HarnessProbes,
  type HostResourceCounts,
  type LoadedFile,
  type RuntimeLocator,
  type SettingCheckResult,
  type Telemetry,
  type TelemetryServiceCounts,
  type VersionProbe,
  type VersionRunner,
  type VersionRunResult,
  type Which,
};

/** Run the complete ordered suite of doctor checks for a single harness profile. */
export function harnessChecks(
  profile: Profile,
  context: HarnessContext,
): Check[] {
  const files: LoadedFile[] = [];
  const configFiles = (): Check => {
    files.push(...loadFiles(profile, context));
    return filesCheck(profile, files, context.probes, context.configPath);
  };
  const { home } = context.probes;
  const tag = { harness: profile.key };
  return [
    ...guarded(
      "binary",
      () => binaryCheck(profile, context.probes, context.configPath),
      tag,
    ),
    ...guarded("config_files", configFiles, tag),
    ...guarded(
      "export_settings",
      () => exportChecks(profile, files, context),
      tag,
    ),
    ...guarded(
      "prompt_export",
      () => promptCheck(profile, files, context),
      tag,
    ),
    ...hookChecks(profile, files, home, context.configPath).map((item) => ({
      ...item,
      ...tag,
    })),
    ...(profile.exporter
      ? guarded("exporter", () => exporterChecks(profile, context.probes), tag)
      : []),
    ...guarded("telemetry", () => telemetryCheck(profile, context), tag),
    ...guarded(
      "hook_otel_parity",
      () =>
        hookDivergenceCheck(profile, context, {
          promptExportEnabled: promptExportEnabled(profile, files, context),
        }),
      tag,
    ),
    ...guarded(
      "otel_host_resource",
      () => otelHostResourceCheck(profile, context),
      tag,
    ),
  ];
}
