/**
 * Option validation and normalization for Stage 2 theme packet runner.
 *
 * Parity port of option validation in `src/agent_introspection/diagnosis/theme_runner.py`.
 */

import { type TrendWindowMode } from "../core/trends";
import { expandBucketClassFilter } from "../facts/project-buckets";
import { DATABASE } from "../facts/store";
import { validateDb, validatePositive } from "./sql";
import {
  type AsyncJevSliceRunner,
  type ExtractRecord,
  type PortfolioThemeHealthEntry,
} from "./theme-runner-assemble";
import {
  type ThemeFilterSpec,
  type ThemeQueryCaveat,
  hygieneClause,
} from "./theme-runner-load";
import {
  defaultThemeHygiene,
  resolveObservationWindow,
  resolveThemeSelection,
} from "./theme-runner-window";
import { type ThemePacket } from "./themes";

export interface ThemePacketsOptions {
  readonly bucket?: string | undefined;
  readonly bucketClass?: string | undefined;
  readonly includeUnattributed?: boolean | undefined;
  readonly themeIds?: readonly string[] | undefined;
  readonly days?: number | undefined;
  readonly recentDays?: number | undefined;
  readonly priorDays?: number | undefined;
  readonly windowMode?: string | undefined;
  readonly harness?: string | undefined;
  readonly since?: string | null | undefined;
  readonly until?: string | null | undefined;
  readonly hygiene?: string | undefined;
  readonly extractData?: ExtractRecord | null | undefined;
  readonly extractByBucket?:
    Readonly<Record<string, ExtractRecord>> | null | undefined;
  readonly jevRunner?: AsyncJevSliceRunner | null | undefined;
  readonly extraCaveats?: readonly ThemeQueryCaveat[] | undefined;
  readonly database?: string | undefined;
  readonly asOf?: Date | string | null | undefined;
  readonly portfolio?: boolean | undefined;
  readonly safetyFamilies?: readonly string[] | undefined;
  readonly excludePii?: boolean | undefined;
  readonly safetyTier?: string | undefined;
}

export interface ThemePacketsResult {
  readonly schema_version: string;
  readonly window_days: number;
  readonly windows: {
    readonly recent_days: number;
    readonly prior_days: number;
    readonly window_mode: string;
    readonly as_of: string;
  };
  readonly filters: {
    readonly bucket: string;
    readonly bucket_class: string;
    readonly include_unattributed: boolean;
    readonly themes: string[];
    readonly harness: string;
    readonly since: string | null;
    readonly until: string | null;
    readonly hygiene: string;
    readonly safety_tier: string;
  };
  readonly jev_enabled: boolean;
  readonly bucket_count: number;
  readonly packets: Record<string, ThemePacket[]>;
  readonly data_caveats?: Record<string, unknown>[];
  readonly portfolio_theme_health?: PortfolioThemeHealthEntry[];
}

export interface NormalizedRunnerOptions {
  readonly bucket: string;
  readonly bucketClass: string;
  readonly includeUnattributed: boolean;
  readonly days: number;
  readonly recentDays: number;
  readonly priorDays: number;
  readonly windowMode: TrendWindowMode;
  readonly harness: string;
  readonly since: string | null;
  readonly until: string | null;
  readonly effectiveHygiene: string;
  readonly safetyTier: string;
  readonly portfolio: boolean;
  readonly db: string;
  readonly selectedThemes: string[];
  readonly allowedClasses: Set<string>;
  readonly observationDate: string;
  readonly spec: ThemeFilterSpec;
}

const DEFAULT_RUNNER_FIELDS = {
  bucket: "",
  bucketClass: "",
  includeUnattributed: false,
  themeIds: [] as readonly string[],
  days: 90,
  recentDays: 14,
  priorDays: 42,
  windowMode: "calendar",
  harness: "",
  since: null as string | null,
  until: null as string | null,
  hygiene: "",
  database: DATABASE,
  asOf: null as Date | string | null,
  portfolio: false,
  safetyFamilies: [] as readonly string[],
  excludePii: false,
  safetyTier: "all",
};

function mergeRunnerDefaults(
  options: ThemePacketsOptions,
): typeof DEFAULT_RUNNER_FIELDS {
  const merged = { ...DEFAULT_RUNNER_FIELDS } as Record<string, unknown>;
  for (const [key, val] of Object.entries(options)) {
    if (val !== undefined && Object.hasOwn(DEFAULT_RUNNER_FIELDS, key)) {
      merged[key] = val;
    }
  }
  return merged as typeof DEFAULT_RUNNER_FIELDS;
}

export function normalizeRunnerOptions(
  options: ThemePacketsOptions,
): NormalizedRunnerOptions {
  const cfg = mergeRunnerDefaults(options);
  const days = validatePositive("days", cfg.days);
  const recentDays = validatePositive("recent_days", cfg.recentDays);
  const priorDays = validatePositive("prior_days", cfg.priorDays);
  const db = validateDb(cfg.database);
  const safetyTier = cfg.safetyTier || "all";
  const selectedThemes = resolveThemeSelection(
    cfg.themeIds,
    cfg.windowMode,
    cfg.safetyTier,
  );
  const [observationDate, effectiveSince, effectiveUntil] =
    resolveObservationWindow(cfg.asOf, cfg.since, cfg.until);
  const effectiveHygiene = defaultThemeHygiene(cfg.hygiene, {
    bucket: cfg.bucket,
    bucketClass: cfg.bucketClass,
    includeUnattributed: cfg.includeUnattributed,
  });
  const spec: ThemeFilterSpec = {
    days,
    database: db,
    harness: cfg.harness,
    since: effectiveSince,
    until: effectiveUntil,
    hygiene: effectiveHygiene,
    bucketClass: cfg.bucketClass,
    includeUnattributed: cfg.includeUnattributed,
    safetyFamilies: cfg.safetyFamilies,
    excludePii: cfg.excludePii,
    safetyTier,
  };
  hygieneClause(spec);
  return {
    bucket: cfg.bucket,
    bucketClass: cfg.bucketClass,
    includeUnattributed: cfg.includeUnattributed,
    days,
    recentDays,
    priorDays,
    windowMode: cfg.windowMode as TrendWindowMode,
    harness: cfg.harness,
    since: cfg.since,
    until: cfg.until,
    effectiveHygiene,
    safetyTier,
    portfolio: cfg.portfolio,
    db,
    selectedThemes,
    allowedClasses: new Set(
      expandBucketClassFilter(cfg.bucketClass, cfg.includeUnattributed),
    ),
    observationDate,
    spec,
  };
}
