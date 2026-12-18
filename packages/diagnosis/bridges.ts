/**
 * P5-safe metadata-only external bridges for Diagnosis v2 (AE-01/03/10/11/12/17).
 *
 * All bridges strictly extract allowlisted numeric, boolean, timestamp, and
 * short categorical/ID metadata. Raw prompt text, assistant prose, review
 * comment bodies, code diffs, secrets, and unredacted personal home paths are
 * never returned, stored, or logged.
 *
 * Exact zero-dependency Node >=18 ESM port of
 * `src/agent_introspection/diagnosis/bridges.py`.
 */

export {
  fetchGhPrMetadata,
  type FetchGhPrOptions,
  type GhPrBridgeResult,
  type GhPrCaveat,
  type GhPrEntry,
  type GhPrSummary,
} from "./bridges-gh";
export {
  readJevGuardAudit,
  type JevGuardBridgeResult,
  type JevGuardEvent,
  type JevGuardSummary,
} from "./bridges-jev";
export {
  readAgentRailsEvents,
  type AgentRailsBridgeResult,
  type AgentRailsEvent,
  type AgentRailsSummary,
  type ReadAgentRailsOptions,
} from "./bridges-rails";
export {
  readSessionJsonlMetadata,
  type ReadSessionJsonlOptions,
  type SessionFileChurn,
  type SessionJsonlAggregate,
  type SessionJsonlBridgeResult,
  type SessionMetadataEntry,
  type SessionUncommittedEditChurn,
} from "./bridges-session";
export {
  type BridgeSourceStatus,
  type ByteDistribution,
  type CommandRunner,
  type TimeWindowOptions,
} from "./bridges-shared";
