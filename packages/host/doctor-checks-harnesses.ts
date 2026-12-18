/**
 * Harness, relay spool, and pipeline health checks for `doctor`.
 * Ported from `src/agent_introspection/host/doctor.py`.
 */

import { join } from "node:path";
import { ConfigurationError } from "../core/config";
import {
  enabledHarnesses,
  loadRegistry,
  type Registry,
} from "../facts/registry";
import { isQueryParseError } from "./doctor-checks-facts";
import {
  check,
  createTelemetry,
  harnessChecks,
  hookDivergenceCounts,
  hostResourceCounts,
  LAST_SEEN_DAYS,
  shownPath,
  telemetryCounts,
  type Check,
  type HarnessContext,
  type HostResourceCounts,
  type Telemetry,
} from "./doctor-harness";
import {
  fleetSpoolFindings,
  fleetSpoolSummary,
  pipelineHealthChecks,
} from "./doctor-pipeline";
import {
  doctorCmd,
  errorName,
  noRunReason,
  type DoctorState,
} from "./doctor-types";
import { loadProfiles, resolveProfile, type Profile } from "./profiles";
import { relaySpoolSummary, resolveRelayStateDir } from "./telemetry-install";

async function fetchTelemetry(
  state: DoctorState,
  registry: Registry,
): Promise<Telemetry> {
  if (state.run === null) {
    return createTelemetry({ skipped: noRunReason(state.config) });
  }
  const services = Object.keys(registry.harnesses);
  let counts: Telemetry["counts"];
  try {
    counts = await telemetryCounts(state.run, services);
  } catch (error) {
    if (isQueryParseError(error)) {
      return createTelemetry({ error: errorName(error) });
    }
    throw error;
  }
  let divergence: Record<string, number> = {};
  let divergenceError = "";
  try {
    divergence = await hookDivergenceCounts(state.run);
  } catch (error) {
    if (isQueryParseError(error)) {
      divergenceError = errorName(error);
    } else {
      throw error;
    }
  }
  let hostResources: Record<string, Readonly<HostResourceCounts>> = {};
  let hostResourcesError = "";
  try {
    hostResources = await hostResourceCounts(state.run, services);
  } catch (error) {
    if (isQueryParseError(error)) {
      hostResourcesError = errorName(error);
    } else {
      throw error;
    }
  }
  return createTelemetry({
    counts,
    divergence,
    hostResources,
    divergenceError,
    hostResourcesError,
  });
}

function disabledHarnessesCheck(
  state: DoctorState,
  registry: Registry,
  telemetry: Telemetry,
): Check {
  if (telemetry.skipped || telemetry.error) {
    return check(
      "disabled_harnesses",
      "info",
      "not counted: see the telemetry checks",
    );
  }
  const sending = Object.keys(registry.harnesses).filter(
    (harness) =>
      !state.enabled.includes(harness) &&
      (telemetry.counts[harness]?.last_seen ?? 0) > 0,
  );
  if (sending.length === 0) {
    return check(
      "disabled_harnesses",
      "pass",
      "no harness outside [harnesses] sends rows",
    );
  }
  return check(
    "disabled_harnesses",
    "warn",
    `${sending.join(", ")} sent rows in the last ${LAST_SEEN_DAYS} days ` +
      "but is not enabled, so the dashboard and diagnostics leave it out",
    `add it to [harnesses] enabled (preview with \`${doctorCmd(state.options, "harness impact <key>")}\`) ` +
      `and rerun \`${doctorCmd(state.options, "facts install")}\`, or stop its export`,
    { harnesses: sending },
  );
}

export async function harnessChecksStep(state: DoctorState): Promise<Check[]> {
  const registry = loadRegistry();
  try {
    state.enabled = enabledHarnesses(registry, state.config.harnessesEnabled);
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return [
        check(
          "harnesses",
          "fail",
          error.message,
          "correct [harnesses] enabled",
        ),
      ];
    }
    throw error;
  }
  const known = loadProfiles(registry);
  const chosen = new Map<string, Profile>();
  for (const key of state.enabled) {
    const profile = resolveProfile(key, known);
    chosen.set(profile.key, profile);
  }
  const telemetry = await fetchTelemetry(state, registry);
  const context: HarnessContext = {
    config: state.config,
    enabled: state.enabled,
    telemetry,
    probes: state.probes.harness,
    now: Date.now() / 1000,
    configPath: state.options.configPath,
  };
  const results: Check[] = [];
  for (const profile of chosen.values()) {
    results.push(...harnessChecks(profile, context));
  }
  results.push(disabledHarnessesCheck(state, registry, telemetry));
  return results;
}

export async function spoolCheck(state: DoctorState): Promise<Check> {
  const home = state.probes.harness.home;
  const stateDir =
    state.options.relayState ??
    resolveRelayStateDir(home, state.probes.harness.environ);
  const summary = relaySpoolSummary(stateDir);
  const pending = summary.pending;
  const rejected = summary.rejected;
  const last = summary.last_error_class;
  const spoolDir = summary.spool_dir;
  const fixes: string[] = [];
  if (rejected > 0) {
    fixes.push(
      `the endpoint refused ${rejected} relay spool file(s), kept in ` +
        `${shownPath(join(spoolDir, "rejected"), home)}: fix the cause, then ` +
        `move them back into ${shownPath(spoolDir, home)} and run ` +
        `\`${doctorCmd(state.options, "relay flush")}\``,
    );
  }
  let detail =
    `${pending} pending, ${rejected} rejected` +
    (last ? `; last send error ${last}` : "");
  const extra: Record<string, unknown> = {};
  if (state.run !== null) {
    const fleet = await fleetSpoolSummary(state.run);
    if (fleet !== null) {
      const [fleetDetail, fleetFixes, fleetExtra] = fleetSpoolFindings(
        fleet,
        (sub) => doctorCmd(state.options, sub),
      );
      detail += fleetDetail;
      fixes.push(...fleetFixes);
      Object.assign(extra, fleetExtra);
    }
  }
  return check(
    "spool",
    fixes.length > 0 ? "warn" : "pass",
    detail,
    fixes.join("; "),
    {
      pending,
      rejected,
      last_error_class: last,
      ...extra,
    },
  );
}

export async function pipelineHealthChecksStep(
  state: DoctorState,
): Promise<Check[]> {
  return pipelineHealthChecks(state.run, {
    noRun: noRunReason(state.config),
    configPath: state.options.configPath,
  });
}
