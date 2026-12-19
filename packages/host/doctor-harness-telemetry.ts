/**
 * Telemetry freshness, hook-OTel divergence, and host-resource attribute checks.
 * Ported from `src/agent_introspection/host/doctor_harness.py`.
 */

import { age, cliCommand } from "./doctor-harness-format";
import {
  hookDivergenceCounts,
  hostResourceCounts,
  telemetryCounts,
} from "./doctor-harness-telemetry-sql";
import {
  check,
  LAST_SEEN_DAYS,
  type Check,
  type HarnessContext,
  type TelemetryServiceCounts,
} from "./doctor-harness-types";
import type { Profile } from "./profiles";

export { hookDivergenceCounts, hostResourceCounts, telemetryCounts };

export function telemetryCheck(
  profile: Profile,
  context: HarnessContext,
): Check {
  const { telemetry } = context;
  if (telemetry.skipped) {
    return check("telemetry", "info", `not counted: ${telemetry.skipped}`);
  }
  if (telemetry.error) {
    return check(
      "telemetry",
      "fail",
      `the telemetry query raised ${telemetry.error}`,
      "see the signoz check for ClickHouse access",
    );
  }
  const empty: TelemetryServiceCounts = { spans: 0, logs: 0, last_seen: 0 };
  const counts: Record<string, Readonly<TelemetryServiceCounts>> = {};
  for (const service of profile.registryKeys) {
    if (context.enabled.includes(service)) {
      counts[service] = telemetry.counts[service] ?? empty;
    }
  }
  let rows = 0;
  let last = 0;
  const parts: string[] = [];
  for (const [service, entry] of Object.entries(counts)) {
    rows += entry.spans + entry.logs;
    last = Math.max(last, entry.last_seen);
    parts.push(`${service} ${entry.spans} spans ${entry.logs} logs`);
  }
  const seen = last
    ? `last seen ${age(context.now - last)} ago`
    : `none in ${LAST_SEEN_DAYS} days`;
  if (rows > 0) {
    return check(
      "telemetry",
      "pass",
      `24 h: ${parts.join(", ")}; ${seen}`,
      "",
      {
        services: counts,
      },
    );
  }
  return check(
    "telemetry",
    "warn",
    `no rows in 24 h; ${seen}`,
    `${profile.title} is idle or its export is off: check export_settings, use ` +
      `${profile.title} once, then rerun doctor`,
    { services: counts },
  );
}

function ompDivergenceCheck(
  div: Readonly<Record<string, number>>,
  promptExportEnabled: boolean,
  configPath?: string | null,
): Check {
  const spans = div["omp_spans"] ?? 0;
  const hooksN = div["omp_hooks"] ?? 0;
  const prompts = div["omp_prompts"] ?? 0;
  if (spans > 0 && hooksN === 0) {
    return check(
      "hook_otel_parity",
      "warn",
      `oh-my-pi emitted ${spans} spans in 24 h but 0 hook events`,
      "check the omp activity plugin link and rerun " +
        `\`${cliCommand("harness configure omp", configPath)}\``,
      { spans_24h: spans, hooks_24h: hooksN },
    );
  }
  if (spans > 0 && prompts === 0) {
    if (!promptExportEnabled) {
      return check(
        "hook_otel_parity",
        "pass",
        `24 h: ${spans} spans, ${hooksN} hooks (prompt export off)`,
      );
    }
    return check(
      "hook_otel_parity",
      "warn",
      `oh-my-pi emitted ${spans} spans in 24 h but 0 omp.user_prompt logs`,
      "ensure AGENT_INTROSPECTION_OMP_PROMPT_EXPORT=1 is configured and rerun " +
        `\`${cliCommand("harness configure omp", configPath)}\` to update the omp activity extension and relay`,
      { spans_24h: spans, hooks_24h: hooksN, prompts_24h: prompts },
    );
  }
  return check(
    "hook_otel_parity",
    "pass",
    `24 h: ${spans} spans, ${hooksN} hooks, ${prompts} prompts`,
  );
}

function claudeDivergenceCheck(
  div: Readonly<Record<string, number>>,
  configPath?: string | null,
): Check {
  const spans = div["cc_spans"] ?? 0;
  const hooksN = div["cc_hooks"] ?? 0;
  const hookOnly = div["cc_hook_only_sessions"] ?? 0;
  if (hookOnly > 0) {
    return check(
      "hook_otel_parity",
      "warn",
      `${hookOnly} Claude Code session(s) emitted hooks in 24 h with 0 OTel spans`,
      "check CLAUDE_CODE_ENABLE_TELEMETRY and OTEL_*_EXPORTER in alternate/repl envs",
      { hook_only_sessions_24h: hookOnly },
    );
  }
  if (spans > 0 && hooksN === 0) {
    return check(
      "hook_otel_parity",
      "warn",
      `claude-code emitted ${spans} spans in 24 h but 0 hook events`,
      `run \`${cliCommand("harness configure claude-code", configPath)}\``,
      { spans_24h: spans, hooks_24h: hooksN },
    );
  }
  return check(
    "hook_otel_parity",
    "pass",
    `24 h: ${spans} spans, ${hooksN} hooks`,
  );
}

export function hookDivergenceCheck(
  profile: Profile,
  context: HarnessContext,
  options?: { readonly promptExportEnabled?: boolean | undefined },
): Check[] {
  if (profile.hookAdapter !== "omp" && profile.hookAdapter !== "claude-code") {
    return [];
  }
  const { telemetry } = context;
  if (telemetry.skipped) {
    return [
      check("hook_otel_parity", "info", `not checked: ${telemetry.skipped}`),
    ];
  }
  if (telemetry.error) {
    return [
      check("hook_otel_parity", "info", "not checked: see the telemetry check"),
    ];
  }
  if (telemetry.divergenceError) {
    return [
      check(
        "hook_otel_parity",
        "warn",
        `not checked: telemetry query failed (${telemetry.divergenceError})`,
        `run \`${cliCommand("facts install", context.configPath)}\` or check ClickHouse ` +
          "health, then rerun doctor",
      ),
    ];
  }
  if (profile.hookAdapter === "omp") {
    return [
      ompDivergenceCheck(
        telemetry.divergence,
        options?.promptExportEnabled ?? true,
        context.configPath,
      ),
    ];
  }
  return [claudeDivergenceCheck(telemetry.divergence, context.configPath)];
}

export function otelHostResourceCheck(
  profile: Profile,
  context: HarnessContext,
): Check {
  const { telemetry } = context;
  if (telemetry.skipped) {
    return check(
      "otel_host_resource",
      "info",
      `not checked: ${telemetry.skipped}`,
    );
  }
  if (telemetry.error) {
    return check(
      "otel_host_resource",
      "info",
      "not checked: see the telemetry check",
    );
  }
  if (telemetry.hostResourcesError) {
    return check(
      "otel_host_resource",
      "warn",
      `not checked: telemetry query failed (${telemetry.hostResourcesError})`,
      "check ClickHouse and SigNoz tables, then rerun doctor",
    );
  }
  const missing = profile.registryKeys.filter((service) => {
    if (!context.enabled.includes(service)) return false;
    const entry = telemetry.hostResources[service];
    return (
      entry !== undefined && entry.total_spans > 0 && entry.with_host === 0
    );
  });
  if (missing.length > 0) {
    return check(
      "otel_host_resource",
      "warn",
      `missing host.name OTel resource attribute on: ${missing.join(", ")}`,
      "set OTEL_RESOURCE_ATTRIBUTES=host.name=<hostname> in the harness environment",
      { missing_services: missing },
    );
  }
  return check(
    "otel_host_resource",
    "pass",
    "host.name resource attribute present or idle",
  );
}
