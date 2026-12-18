/**
 * CLI dispatcher for `agent-introspection dashboard ...` commands.
 *
 * Parity port of `dashboard_command` in `src/agent_introspection/cli/dashboard.py`
 * with injectable `serviceOps` for `install|status|remove` (zero Wave 1
 * dependency on `packages/host/`).
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { loadConfig, type AppConfig } from "../core/config";
import {
  CliValidationError,
  boolArg,
  optBoolArg,
  optIntArg,
  optStrArg,
  strArg,
  type ParsedArgs,
} from "./args";
import {
  defaultDashboardOpener,
  facets,
  overview,
  session,
  sessionCalls,
  sessionSafety,
  sessionSignals,
  view,
  views,
} from "./dashboard-query-http";
import {
  createSessionPage,
  dashboardUrl,
  normalizeWindowMode,
  windowFor,
  type DashboardOpener,
  type DashboardServiceOps,
  type DashboardWindow,
  type SessionPage,
} from "./dashboard-query-types";

export {
  defaultDashboardOpener,
  facets,
  overview,
  session,
  sessionCalls,
  sessionSafety,
  sessionSignals,
  view,
  views,
} from "./dashboard-query-http";
export { addDashboardParser } from "./dashboard-query-parser";
export {
  DASHBOARD_ADDRESS,
  DEFAULT_DAYS,
  EXPOSURE_TIER_CHOICES,
  HYGIENE_CHOICES,
  MAX_DAYS,
  MAX_SESSION_PAGE_LIMIT,
  MAX_SESSION_PAGE_OFFSET,
  OVERVIEW_WORKERS,
  TIMEOUT_SECONDS,
  URL_VARIABLE,
  WINDOW_MODE_CHOICES,
  DashboardRuntimeError,
  DashboardUnavailableError,
  createSessionPage,
  dashboardUrl,
  formatUtcTimestamp,
  normalizeWindowMode,
  windowFor,
  type DashboardHttpResponse,
  type DashboardOpener,
  type DashboardServiceOps,
  type DashboardWindow,
  type SessionPage,
  type SessionPageInput,
  type WindowForInput,
} from "./dashboard-query-types";

export interface DashboardContext {
  readonly opener?: DashboardOpener | undefined;
  readonly serviceOps?: DashboardServiceOps | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly now?: Date | undefined;
}

function expandConfigPath(raw: string | null): string | null {
  if (!raw) return null;
  if (raw === "~") return resolve(homedir());
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return resolve(join(homedir(), raw.slice(2)));
  }
  return resolve(raw);
}

function appConfig(args: ParsedArgs): AppConfig {
  const cfgPath = optStrArg(args, "config");
  return loadConfig(cfgPath ?? undefined);
}

function resolveBase(args: ParsedArgs, ctx: DashboardContext): string {
  return dashboardUrl(appConfig(args).dashboard.port, ctx.env);
}

function buildWindow(args: ParsedArgs, ctx: DashboardContext): DashboardWindow {
  return windowFor({
    days: optIntArg(args, "days"),
    start: optStrArg(args, "start"),
    end: optStrArg(args, "end"),
    harness: strArg(args, "harness"),
    project_bucket: strArg(args, "bucket"),
    bucket_class: strArg(args, "bucket_class"),
    window_mode: normalizeWindowMode(optStrArg(args, "window_mode")),
    include_unattributed: optBoolArg(args, "include_unattributed"),
    hygiene: strArg(args, "hygiene"),
    refresh: boolArg(args, "refresh"),
    now: ctx.now,
  });
}

function buildSessionPage(args: ParsedArgs): SessionPage {
  return createSessionPage({
    offset: optIntArg(args, "offset"),
    limit: optIntArg(args, "limit"),
    after_ts: strArg(args, "after_ts"),
    before_ts: strArg(args, "before_ts"),
    task_id: strArg(args, "task_id"),
    turn_id: strArg(args, "turn_id"),
    outcome: strArg(args, "outcome"),
    signal: strArg(args, "signal"),
    family: strArg(args, "family"),
    exposure_tier: strArg(args, "exposure_tier"),
  });
}

function requireServiceOps(ctx: DashboardContext): DashboardServiceOps {
  if (ctx.serviceOps === undefined) {
    throw new Error(
      "serviceOps must be provided to run dashboard service commands",
    );
  }
  return ctx.serviceOps;
}

async function dispatchServiceSubcommand(
  sub: string,
  args: ParsedArgs,
  ctx: DashboardContext,
): Promise<Record<string, unknown>> {
  const ops = requireServiceOps(ctx);
  const configPath = expandConfigPath(optStrArg(args, "config"));
  if (sub === "status") {
    const port = configPath !== null ? appConfig(args).dashboard.port : null;
    return await ops.status({ port, configPath });
  }
  if (sub === "remove") {
    return await ops.remove();
  }
  return await ops.install(
    appConfig(args),
    strArg(args, "repo", "."),
    configPath,
  );
}

/** Execute a parsed `agent-introspection dashboard ...` command. */
export async function dashboardCommand(
  args: ParsedArgs,
  ctx: DashboardContext = {},
): Promise<Record<string, unknown>> {
  const sub = strArg(args, "dashboard_command");
  if (sub === "install" || sub === "status" || sub === "remove") {
    return dispatchServiceSubcommand(sub, args, ctx);
  }
  const opener = ctx.opener ?? defaultDashboardOpener;
  const queries: Record<string, () => Promise<Record<string, unknown>>> = {
    views: () =>
      views(resolveBase(args, ctx), {
        refresh: boolArg(args, "refresh"),
        opener,
      }),
    facets: () =>
      facets(resolveBase(args, ctx), {
        refresh: boolArg(args, "refresh"),
        opener,
      }),
    view: () =>
      view(
        resolveBase(args, ctx),
        strArg(args, "view"),
        buildWindow(args, ctx),
        optIntArg(args, "rows"),
        opener,
      ),
    overview: () =>
      overview(resolveBase(args, ctx), buildWindow(args, ctx), opener),
    session: () =>
      session(
        resolveBase(args, ctx),
        strArg(args, "harness"),
        strArg(args, "session"),
        optIntArg(args, "rows"),
        opener,
      ),
    "session-calls": () =>
      sessionCalls(
        resolveBase(args, ctx),
        strArg(args, "harness"),
        strArg(args, "session"),
        buildSessionPage(args),
        opener,
      ),
    "session-signals": () =>
      sessionSignals(
        resolveBase(args, ctx),
        strArg(args, "harness"),
        strArg(args, "session"),
        buildSessionPage(args),
        opener,
      ),
    "session-safety": () =>
      sessionSafety(
        resolveBase(args, ctx),
        strArg(args, "harness"),
        strArg(args, "session"),
        buildSessionPage(args),
        opener,
      ),
  };
  const handler = queries[sub];
  if (handler === undefined) {
    throw new CliValidationError(`unknown dashboard subcommand: '${sub}'`);
  }
  return handler();
}
