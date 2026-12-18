/**
 * Stage 1 extract path normalization, AE-16 fault linkage, and external bridge scoping.
 *
 * Parity port of `src/agent_introspection/diagnosis/extract_bridges.py`.
 */

import {
  fetchGhPrMetadata,
  readAgentRailsEvents,
  readJevGuardAudit,
  readSessionJsonlMetadata,
  type AgentRailsBridgeResult,
  type AgentRailsEvent,
  type CommandRunner,
  type GhPrBridgeResult,
  type JevGuardBridgeResult,
  type JevGuardEvent,
  type SessionJsonlBridgeResult,
} from "./bridges";
import { compareCodePoints } from "./fault-linkage-time";

export {
  attachTaskProvenance,
  buildFaultLinkage,
  splitMeasuredTestDeltas,
  type BuildFaultLinkageOptions,
  type ExtractFaultLinkageBlock,
  type ExtractFaultLinkageRecord,
  type ExtractFaultLinkageSummary,
} from "./extract-bridges-linkage";
export {
  canonicalizeIsoBound,
  normalizeExtractTelemetry,
  repoPathPrefixes,
  resolveObservationCutoff,
  resolveRealPath,
  resolveTimeBounds,
  toPosixPath,
  toRepoRelativePath,
  validateIsoTimestamp,
  type RawRecord,
} from "./extract-bridges-paths";

export interface ExtractBridgeConfig {
  readonly project_bucket: string;
  readonly since: string | null;
  readonly until: string | null;
  readonly agent_rails_logs: readonly string[];
  readonly jev_audit_dir: string | null;
  readonly session_jsonls: readonly string[];
  readonly session_harness: string;
  readonly include_gh: boolean;
  readonly gh_repo: string | null;
  readonly gh_runner: CommandRunner | null;
}

export interface ScopedAgentRailsBridgeResult extends AgentRailsBridgeResult {
  readonly project_bucket: string;
}

export interface ScopedJevGuardEvent extends JevGuardEvent {
  readonly project_bucket: string;
}

export interface ScopedJevGuardBridgeResult extends Omit<
  JevGuardBridgeResult,
  "events"
> {
  readonly project_bucket: string;
  readonly events: ScopedJevGuardEvent[];
}

export interface MissingGhRepoBridgeResult {
  readonly bridge: "gh_pr";
  readonly anchor: "AE-11";
  readonly status: "missing_gh_repo";
  readonly pr_count: 0;
  readonly prs: readonly [];
}

export interface ExtractBridgesOutput {
  agent_rails?: ScopedAgentRailsBridgeResult;
  jev_guard?: ScopedJevGuardBridgeResult;
  session_jsonl?: SessionJsonlBridgeResult;
  gh_pr?: GhPrBridgeResult | MissingGhRepoBridgeResult;
}

function sortedCounts(
  map: ReadonlyMap<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of [...map.keys()].sort(compareCodePoints)) {
    out[key] = map.get(key)!;
  }
  return out;
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

export function scopeAgentRailsBridge(
  rails: AgentRailsBridgeResult,
  projectBucket: string,
): ScopedAgentRailsBridgeResult {
  const events: AgentRailsEvent[] = rails.events
    .filter((ev) => (ev.project_bucket || "") === projectBucket)
    .map((ev) => ({ ...ev }));
  const byDecision = new Map<string, number>();
  const byRuleId = new Map<string, number>();
  const byHookEvent = new Map<string, number>();
  for (const ev of events) {
    bump(byDecision, ev.decision || "unknown");
    if (ev.rule_id) bump(byRuleId, ev.rule_id);
    if (ev.hook_event) bump(byHookEvent, ev.hook_event);
  }
  return {
    ...rails,
    project_bucket: projectBucket,
    event_count: events.length,
    events,
    summary: {
      by_decision: sortedCounts(byDecision),
      by_rule_id: sortedCounts(byRuleId),
      by_hook_event: sortedCounts(byHookEvent),
    },
  };
}

export function scopeJevGuardBridge(
  jev: JevGuardBridgeResult,
): ScopedJevGuardBridgeResult {
  const events: ScopedJevGuardEvent[] = jev.events.map((ev) => {
    const raw = ev as JevGuardEvent & { readonly project_bucket?: string };
    return {
      ...ev,
      project_bucket: raw.project_bucket || "unattributed",
    };
  });
  return {
    ...jev,
    project_bucket: "unattributed",
    event_count: events.length,
    events,
  };
}

export function runExtractBridges(
  cfg: ExtractBridgeConfig,
): ExtractBridgesOutput {
  const out: ExtractBridgesOutput = {};
  if (cfg.agent_rails_logs.length > 0) {
    const rawRails = readAgentRailsEvents(cfg.agent_rails_logs, {
      since: cfg.since,
      until: cfg.until,
    });
    out.agent_rails = scopeAgentRailsBridge(rawRails, cfg.project_bucket);
  }
  if (cfg.jev_audit_dir !== null) {
    const rawJev = readJevGuardAudit(cfg.jev_audit_dir, {
      since: cfg.since,
      until: cfg.until,
    });
    out.jev_guard = scopeJevGuardBridge(rawJev);
  }
  if (cfg.session_jsonls.length > 0) {
    out.session_jsonl = readSessionJsonlMetadata(cfg.session_jsonls, {
      harness: cfg.session_harness,
      since: cfg.since,
      until: cfg.until,
    });
  }
  if (cfg.include_gh) {
    out.gh_pr = cfg.gh_repo
      ? fetchGhPrMetadata(cfg.gh_repo, {
          since: cfg.since,
          until: cfg.until,
          runner: cfg.gh_runner,
        })
      : {
          bridge: "gh_pr",
          anchor: "AE-11",
          status: "missing_gh_repo",
          pr_count: 0,
          prs: [],
        };
  }
  return out;
}
