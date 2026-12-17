/**
 * Zero-dependency Node.js >=18 foundation layer (`packages/core/`).
 */

export * from "./clickhouse";
export {
  commandShape,
  detectGateBypass,
  classifyExposureTier,
  isSubstantiveVerification,
  fill,
  sqlParts as commandShapeSqlParts,
  SUBSTANTIVE_VERIFICATION_KINDS,
  NON_SUBSTANTIVE_VERIFICATION_KINDS,
  type CommandShape,
  type ExposureTier,
} from "./command-shape";
export * from "./config";
export {
  FORMATS,
  NEW_FILE_MODE,
  ConfigFileError,
  renderJson,
  updateJson,
  updateToml,
  removeTomlKeys,
  updateDotenv,
  readTable,
  updateTable,
  updateText,
  backup,
  backupFile,
  atomicWrite,
  writeConfigUpdate,
  type TableUpdate,
} from "./config-writers";
export * from "./egress";
export {
  redactCoreSecrets,
  redactHomePaths,
  redactEgress,
  redactLongTokens,
  detectSecretKinds,
  detectExposureKinds,
  detectExposureKindsStrict,
  buildExposureSnippet,
  buildExposureSnippetStrict,
  sqlParts as redactSqlParts,
} from "./redact";
export * from "./sqlite";
export * from "./stats";
export * from "./toml";
export {
  TREND_STATES,
  NOT_APPLICABLE_ROUTE,
  VALID_PRIORITY_ROUTES,
  PRIORITY_ROUTES,
  DEFAULT_RECENT_DAYS,
  DEFAULT_PRIOR_DAYS,
  MIN_TREND_TASKS,
  MIN_TREND_ACTIVE_DAYS,
  mannKendallTest,
  theilSenSlope,
  weightedRatioInterval,
  selectActiveDayWindows,
  selectActiveDayWindowsWithAsOf,
  alignRegimeMarkers,
  classifyTrend,
  classifyTrendWindows,
  classifyTrendWithRegimes,
} from "./trends";
