/**
 * Longitudinal daily rollups, share-shift regime markers, and portfolio theme health.
 *
 * Parity port of `src/agent_introspection/diagnosis/theme_rollups.py`.
 */

export {
  computePortfolioThemeHealth,
  type PortfolioThemeHealthEntry,
  type PortfolioThemeHealthOptions,
} from "./summary-theme-health";
export {
  POCKET_MIN_DEN,
  PORTFOLIO_THEME_META,
  ROLLUP_FLOAT_FIELDS,
  ROLLUP_INT_FIELDS,
  THEME_TITLES,
  emptyRollupAcc,
  portfolioThemePair,
  rowAssistantCorrections,
  rowExplicitOutcomeCalls,
  type PortfolioThemeMeta,
  type RollupTotals,
} from "./summary-theme-meta";
export {
  bucketPocketSummary,
  portfolioDailyPoints,
  portfolioThemeExtras,
  type PocketSummary,
} from "./summary-theme-pockets";
export {
  aggregateRollupsByBucket,
  aggregateRollupsByBucketDays,
  aggregateRollupsByDay,
  hasUnifiedTh13Rows,
  mergeSafetyDailyIntoByDay,
} from "./summary-theme-rollups";
export * from "./theme-rollups-regimes";
export * from "./theme-rollups-series";
export * from "./theme-rollups-sql";
