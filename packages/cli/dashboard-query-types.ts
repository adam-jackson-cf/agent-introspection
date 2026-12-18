/**
 * Types, constants, URL/window/pagination validators, and error classes for
 * `agent-introspection dashboard` CLI commands.
 *
 * Parity port of data models and validators in
 * `src/agent_introspection/cli/dashboard.py`.
 */

import type { AppConfig } from "../core/config";
import { CliValidationError, EXIT_CONFLICT } from "./args";

export const URL_VARIABLE = "INTROSPECTION_DASHBOARD_URL";
export const DASHBOARD_ADDRESS = "127.0.0.1";
export const TIMEOUT_SECONDS = 120;
export const MAX_DAYS = 730;
export const DEFAULT_DAYS = 7;
export const OVERVIEW_WORKERS = 4;
export const MAX_SESSION_PAGE_LIMIT = 250;
export const MAX_SESSION_PAGE_OFFSET = 100_000;

export const WINDOW_MODE_CHOICES = [
  "calendar",
  "active",
  "active_days",
] as const;
export const HYGIENE_CHOICES = ["all", "interactive"] as const;
export const EXPOSURE_TIER_CHOICES = [
  "all",
  "compromise",
  "test_fixture_warning",
] as const;

const MS_PER_DAY = 86_400_000;

export class DashboardRuntimeError extends Error {
  readonly exitCode = EXIT_CONFLICT;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DashboardRuntimeError";
  }
}

export class DashboardUnavailableError extends DashboardRuntimeError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DashboardUnavailableError";
  }
}

export interface DashboardHttpResponse {
  readonly status: number;
  readonly statusText: string;
  readonly body: string;
}

export type DashboardOpener = (
  url: string,
  timeoutSeconds: number,
) => Promise<DashboardHttpResponse>;

export interface DashboardWindow {
  readonly start: string;
  readonly end: string;
  readonly harness: string;
  readonly project_bucket: string;
  readonly bucket_class: string;
  readonly window_mode: string;
  readonly include_unattributed: boolean | null;
  readonly hygiene: string;
  readonly refresh: boolean;
}

export interface WindowForInput {
  readonly days?: number | null | undefined;
  readonly start?: string | null | undefined;
  readonly end?: string | null | undefined;
  readonly harness?: string | undefined;
  readonly project_bucket?: string | undefined;
  readonly bucket_class?: string | undefined;
  readonly window_mode?: string | null | undefined;
  readonly include_unattributed?: boolean | null | undefined;
  readonly hygiene?: string | undefined;
  readonly refresh?: boolean | undefined;
  readonly now?: Date | undefined;
}

export interface SessionPage {
  readonly offset: number | null;
  readonly limit: number | null;
  readonly after_ts: string;
  readonly before_ts: string;
  readonly task_id: string;
  readonly turn_id: string;
  readonly outcome: string;
  readonly signal: string;
  readonly family: string;
  readonly exposure_tier: string;
}

export type SessionPageInput = Partial<SessionPage>;

export interface DashboardServiceOps {
  readonly install: (
    config: AppConfig,
    repoPath: string | null,
    configPath: string | null,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  readonly status: (options: {
    readonly port: number | null;
    readonly configPath: string | null;
  }) => Record<string, unknown> | Promise<Record<string, unknown>>;
  readonly remove: () =>
    Record<string, unknown> | Promise<Record<string, unknown>>;
}

export function formatUtcTimestamp(instant: Date): string {
  return `${instant.toISOString().slice(0, 19)}Z`;
}

export function normalizeWindowMode(mode: string | null | undefined): string {
  if (!mode) return "";
  return mode === "active_days" ? "active" : mode;
}

function buildWindowFilters(
  input: WindowForInput,
): Omit<DashboardWindow, "start" | "end"> {
  const hygiene = input.hygiene ?? "";
  if (hygiene && !(HYGIENE_CHOICES as readonly string[]).includes(hygiene)) {
    throw new CliValidationError(
      `hygiene must be one of ('all', 'interactive'), not '${hygiene}'`,
    );
  }
  return {
    harness: input.harness ?? "",
    project_bucket: input.project_bucket ?? "",
    bucket_class: input.bucket_class ?? "",
    window_mode: normalizeWindowMode(input.window_mode),
    include_unattributed: input.include_unattributed ?? null,
    hygiene,
    refresh: Boolean(input.refresh),
  };
}

function resolveWindowBounds(input: WindowForInput): {
  readonly start: string;
  readonly end: string;
} {
  if (input.start != null || input.end != null) {
    if (input.start == null || input.end == null || input.days != null) {
      throw new CliValidationError(
        "give --start and --end together, without --days",
      );
    }
    return { start: input.start, end: input.end };
  }
  const span = input.days ?? DEFAULT_DAYS;
  if (span < 1 || span > MAX_DAYS) {
    throw new CliValidationError(`--days must be between 1 and ${MAX_DAYS}`);
  }
  const now = input.now ?? new Date();
  const start = new Date(now.getTime() - span * MS_PER_DAY);
  return { start: formatUtcTimestamp(start), end: formatUtcTimestamp(now) };
}

/** Build and validate a dashboard query time window and filter set. */
export function windowFor(input: WindowForInput): DashboardWindow {
  const filters = buildWindowFilters(input);
  const bounds = resolveWindowBounds(input);
  return { ...bounds, ...filters };
}

function validateSessionBounds(
  offset: number | null,
  limit: number | null,
  exposureTier: string,
): void {
  if (offset !== null && (offset < 0 || offset > MAX_SESSION_PAGE_OFFSET)) {
    throw new CliValidationError(
      `--offset must be between 0 and ${MAX_SESSION_PAGE_OFFSET}`,
    );
  }
  if (limit !== null && (limit < 1 || limit > MAX_SESSION_PAGE_LIMIT)) {
    throw new CliValidationError(
      `--limit must be between 1 and ${MAX_SESSION_PAGE_LIMIT}`,
    );
  }
  if (
    exposureTier &&
    !(EXPOSURE_TIER_CHOICES as readonly string[]).includes(exposureTier)
  ) {
    throw new CliValidationError(`unknown exposure_tier: '${exposureTier}'`);
  }
}

/** Validate and normalize pagination + filter parameters for session endpoints. */
export function createSessionPage(input: SessionPageInput = {}): SessionPage {
  const offset = input.offset ?? null;
  const limit = input.limit ?? null;
  const exposureTier = input.exposure_tier ?? "";
  validateSessionBounds(offset, limit, exposureTier);
  const defaults: SessionPage = {
    offset,
    limit,
    after_ts: "",
    before_ts: "",
    task_id: "",
    turn_id: "",
    outcome: "",
    signal: "",
    family: "",
    exposure_tier: exposureTier,
  };
  return {
    ...defaults,
    ...input,
    offset,
    limit,
    exposure_tier: exposureTier,
  };
}

/** Resolve and validate the loopback-only dashboard HTTP base URL. */
export function dashboardUrl(
  port: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const override = (env[URL_VARIABLE] ?? "").replace(/\/+$/, "");
  const url = override || `http://127.0.0.1:${port}`;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new CliValidationError(
      `${URL_VARIABLE} must be an http URL on ${DASHBOARD_ADDRESS}, the only address ` +
        `the dashboard serves, not ${url}`,
    );
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== DASHBOARD_ADDRESS) {
    throw new CliValidationError(
      `${URL_VARIABLE} must be an http URL on ${DASHBOARD_ADDRESS}, the only address ` +
        `the dashboard serves, not ${url}`,
    );
  }
  return url;
}
