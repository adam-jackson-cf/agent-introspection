/**
 * Argparse definitions for `agent-introspection dashboard ...` subcommands.
 *
 * Parity port of `add_dashboard_parser` in `src/agent_introspection/cli/dashboard.py`.
 */

import {
  CliUsageError,
  parseIntArg,
  type CommandParser,
  type SubparsersBuilder,
} from "./args";
import {
  DEFAULT_DAYS,
  EXPOSURE_TIER_CHOICES,
  HYGIENE_CHOICES,
  MAX_DAYS,
  MAX_SESSION_PAGE_LIMIT,
  MAX_SESSION_PAGE_OFFSET,
  WINDOW_MODE_CHOICES,
} from "./dashboard-query-types";

function parseRowCount(raw: string): number {
  const rows = parseIntArg(raw);
  if (rows < 0) {
    throw new CliUsageError("--rows must be 0 or more");
  }
  return rows;
}

function parsePageOffset(raw: string): number {
  const offset = parseIntArg(raw);
  if (offset < 0 || offset > MAX_SESSION_PAGE_OFFSET) {
    throw new CliUsageError(
      `--offset must be between 0 and ${MAX_SESSION_PAGE_OFFSET}`,
    );
  }
  return offset;
}

function parsePageLimit(raw: string): number {
  const limit = parseIntArg(raw);
  if (limit < 1 || limit > MAX_SESSION_PAGE_LIMIT) {
    throw new CliUsageError(
      `--limit must be between 1 and ${MAX_SESSION_PAGE_LIMIT}`,
    );
  }
  return limit;
}

function addWindowArguments(parser: CommandParser): void {
  parser
    .addIntOption("--days", {
      defaultValue: null,
      help: `the range ending now, in days (default ${DEFAULT_DAYS}, at most ${MAX_DAYS})`,
    })
    .addOption("--start", {
      defaultValue: null,
      help: "range start, RFC 3339 UTC (with --end)",
    })
    .addOption("--end", {
      defaultValue: null,
      help: "range end, RFC 3339 UTC (with --start)",
    })
    .addOption("--harness", {
      defaultValue: "",
      help: "one enabled harness (default: All)",
    })
    .addOption("--bucket", {
      defaultValue: "",
      help: "one project bucket (default: All)",
    })
    .addOption("--bucket-class", {
      defaultValue: "",
      help: "one bucket class (default: All)",
    })
    .addOption("--window-mode", {
      choices: WINDOW_MODE_CHOICES,
      defaultValue: null,
      help: "trend window mode: calendar or active/active_days (default: server default)",
    })
    .addBooleanOptional(
      "--include-unattributed",
      "include or exclude unattributed buckets (maps to include_unattributed=1/0)",
    )
    .addOption("--hygiene", {
      choices: HYGIENE_CHOICES,
      defaultValue: "",
      help: "safety hygiene scope: all or interactive (default: server default)",
    })
    .addFlag("--refresh", "bypass server cache (refresh=1)");
}

function addRowsArgument(parser: CommandParser): void {
  parser.addOption("--rows", {
    defaultValue: null,
    parse: parseRowCount,
    help: "keep the first N rows of each dataset (default: all)",
  });
}

function addSessionPageArguments(parser: CommandParser): void {
  parser
    .addPositional("harness")
    .addPositional("session")
    .addOption("--offset", {
      defaultValue: null,
      parse: parsePageOffset,
      help: `row offset (0..${MAX_SESSION_PAGE_OFFSET}, default: 0)`,
    })
    .addOption("--limit", {
      defaultValue: null,
      parse: parsePageLimit,
      help: `page size (1..${MAX_SESSION_PAGE_LIMIT}, default: 100)`,
    })
    .addOption("--after-ts", {
      defaultValue: "",
      help: "inclusive lower timestamp bound (YYYY-MM-DD HH:MM:SS)",
    })
    .addOption("--before-ts", {
      defaultValue: "",
      help: "exclusive upper timestamp bound (YYYY-MM-DD HH:MM:SS)",
    });
}

function addSessionPageParsers(dashboard: SubparsersBuilder): void {
  const calls = dashboard.addParser("session-calls", {
    aliases: ["calls"],
    help: "paginated tool calls for one session (/api/session/calls)",
  });
  addSessionPageArguments(calls);
  calls
    .addOption("--task-id", {
      defaultValue: "",
      help: "filter calls by task_id",
    })
    .addOption("--outcome", {
      defaultValue: "",
      help: "filter calls by outcome",
    });

  const signals = dashboard.addParser("session-signals", {
    aliases: ["signals"],
    help: "paginated user signals for one session (/api/session/signals)",
  });
  addSessionPageArguments(signals);
  signals
    .addOption("--turn-id", {
      defaultValue: "",
      help: "filter signals by turn_id",
    })
    .addOption(["--signal", "--signal-type"], {
      dest: "signal",
      defaultValue: "",
      help: "filter signals by signal type",
    });

  const safety = dashboard.addParser("session-safety", {
    aliases: ["safety"],
    help: "paginated safety events for one session (/api/session/safety)",
  });
  addSessionPageArguments(safety);
  safety
    .addOption(["--family", "--event-family"], {
      dest: "family",
      defaultValue: "",
      help: "filter safety events by event_family",
    })
    .addOption(["--exposure-tier", "--tier"], {
      dest: "exposure_tier",
      choices: EXPOSURE_TIER_CHOICES,
      defaultValue: "",
      help: "filter safety events by exposure tier",
    });
}

/** Register the `dashboard` subcommand group on the root CLI subparsers builder. */
export function addDashboardParser(commands: SubparsersBuilder): void {
  const dashboard = commands
    .addParser("dashboard", {
      help: "run the dashboard as a user service, and read what its views show as JSON",
    })
    .addSubparsers("dashboard_command", { required: true });

  const install = dashboard.addParser("install", {
    help:
      "build or serve the dashboard and (re)start its service on 127.0.0.1 at " +
      "[dashboard] port (default 4173)",
  });
  install.addOption("--repo", {
    defaultValue: null,
    help: "agent-introspection checkout or pre-built dashboard directory (default: auto-detect)",
  });

  dashboard.addParser("status", {
    help: "whether the dashboard service is installed and running",
  });
  dashboard.addParser("remove", {
    help: "stop the dashboard service and delete its file",
  });

  dashboard
    .addParser("views", {
      help: "every view and the questions its signals answer",
    })
    .addFlag("--refresh", "bypass server registry cache (refresh=1)");

  dashboard
    .addParser("facets", {
      help: "available project buckets and bucket classes (/api/facets)",
    })
    .addFlag("--refresh", "bypass server facets cache (refresh=1)");

  const one = dashboard.addParser("view", {
    help: "one view's datasets, as the dashboard shows them",
  });
  one.addPositional("view", { help: "a view id from `dashboard views`" });
  addWindowArguments(one);
  addRowsArgument(one);

  const overviewCmd = dashboard.addParser("overview", {
    help: "every view's dataset sizes, failed queries, missing routes and freshness",
  });
  addWindowArguments(overviewCmd);

  const sessionCmd = dashboard.addParser("session", {
    help: "one session's drill-down",
  });
  sessionCmd.addPositional("harness").addPositional("session");
  addRowsArgument(sessionCmd);

  addSessionPageParsers(dashboard);
}
