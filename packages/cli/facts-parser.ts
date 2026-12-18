/**
 * Argparse definitions for `agent-introspection facts ...` subcommands.
 *
 * Parity port of `add_facts_parser` in `src/agent_introspection/cli/facts.py`.
 */

import { DEFAULT_RETENTION_DAYS } from "../facts/backup";
import {
  DEFAULT_MAX_CLUSTERS,
  DEFAULT_MIN_CLUSTER_COUNT,
  DEFAULT_SIMILARITY_THRESHOLD,
} from "../facts/error-clustering";
import { DEFAULT_INVARIANT_DAYS } from "../facts/invariants";
import { DEFAULT_DAYS } from "../facts/trace-import";
import type { SubparsersBuilder } from "./args";

function addImportParser(factsSub: SubparsersBuilder): void {
  const imp = factsSub.addParser("import", {
    help: "discover, preview, or import existing local harness trace files into ClickHouse",
  });
  imp
    .addFlag(
      "--discover",
      "inspect candidate trace directories and report file counts and date spans only",
    )
    .addFlag(
      "--dry-run",
      "parse selected trace files and report import counts without writing to ClickHouse",
    )
    .addAppendOption("--harness", {
      defaultValue: [],
      help: "harness to include (repeatable: claude-code, codex, oh-my-pi, antigravity-cli)",
    })
    .addAppendOption("--source", {
      defaultValue: [],
      help: "agreed source path as <harness>=<path> (repeatable; overrides defaults for harness)",
    })
    .addFlag(
      "--no-defaults",
      "only use explicit --source paths and never fall back to default harness directories",
    )
    .addIntOption("--days", {
      defaultValue: DEFAULT_DAYS,
      help: "lookback window in UTC days (default: 30; pass 0 for all history)",
    })
    .addOption("--since", {
      defaultValue: null,
      help: "inclusive UTC start date (YYYY-MM-DD or ISO-8601)",
    })
    .addOption("--until", {
      defaultValue: null,
      help: "inclusive UTC end date (YYYY-MM-DD or ISO-8601)",
    })
    .addIntOption("--max-files", {
      defaultValue: 0,
      help: "optional cap on newest files imported per harness (0 = unlimited)",
    })
    .addOption("--host", {
      defaultValue: null,
      help: "override host attribution tag (default: local host)",
    })
    .addFlag(
      "--include-existing",
      "also re-import sessions already present in introspection.spans/logs (idempotent)",
    )
    .addFlag(
      "--no-refresh",
      "skip snapshot and daily rollup refreshes after importing rows",
    );
}

function addBackupAndClusterParsers(factsSub: SubparsersBuilder): void {
  const backupParser = factsSub.addParser("backup", {
    help: "export raw introspection history older than a retention cutoff",
  });
  backupParser
    .addOption("--dir", {
      defaultValue: null,
      help: "target backup directory (default: ~/.local/share/agent-introspection/backups)",
    })
    .addIntOption("--older-than-days", {
      defaultValue: DEFAULT_RETENTION_DAYS,
      help: "export rows older than this many days (default: 90)",
    });

  const restoreParser = factsSub.addParser("restore", {
    help: "restore raw introspection tables from a backup directory",
  });
  restoreParser.addOption("--dir", {
    required: true,
    help: "source backup directory containing manifest.json",
  });

  const clusterParser = factsSub.addParser("cluster-errors", {
    aliases: ["cluster"],
    help: "cluster sanitized tool failure signatures locally",
  });
  clusterParser
    .addIntOption("--days", { defaultValue: 30 })
    .addIntOption("--min-count", { defaultValue: DEFAULT_MIN_CLUSTER_COUNT })
    .addIntOption("--max-clusters", { defaultValue: DEFAULT_MAX_CLUSTERS })
    .addFloatOption("--threshold", {
      defaultValue: DEFAULT_SIMILARITY_THRESHOLD,
    })
    .addFlag("--all-categories");
}

function addScheduleParser(factsSub: SubparsersBuilder): void {
  const schedule = factsSub
    .addParser("schedule")
    .addSubparsers("schedule_command", { required: true });
  for (const action of ["install", "remove", "status"]) {
    schedule.addParser(action);
  }
}

/** Register the `facts` subcommand group on the root CLI subparsers builder. */
export function addFactsParser(commands: SubparsersBuilder): void {
  const factsSub = commands
    .addParser("facts")
    .addSubparsers("facts_command", { required: true });

  const verify = factsSub.addParser("verify", {
    help: "build the store in a scratch database to check every statement",
  });
  verify
    .addFlag(
      "--compare",
      "rebuild the live snapshots and check each matches a full read of its view",
    )
    .addFlag(
      "--invariants",
      "run read-only live data-invariant checks across snapshots and rollups",
    )
    .addIntOption("--days", { defaultValue: DEFAULT_INVARIANT_DAYS });

  factsSub.addParser("install");

  const refresh = factsSub.addParser("refresh", {
    help: "refresh and wait for one loader or snapshot refresher now",
  });
  refresh.addPositional("refresher", {
    help: "a name from `facts status`, e.g. refresh_tool_calls_recent",
  });

  const backfill = factsSub.addParser("backfill");
  backfill.addIntOption("--days", { defaultValue: 90 });

  factsSub.addParser("status");

  const sync = factsSub.addParser("sync");
  sync
    .addFlag(
      "--log",
      "log the summary and errors to the rotated, timestamped sync log (scheduled job)",
    )
    .addFlag(
      "--retry-failed",
      "retry prompts exhausted with request_failed at the current rubric version",
    );

  const classify = factsSub.addParser("classify", {
    help: "label exported prompts now",
  });
  classify
    .addIntOption("--days", { defaultValue: 2 })
    .addIntOption("--limit", { defaultValue: 60 })
    .addFlag(
      "--relabel",
      "relabel prompts classified under older classifier or question versions",
    )
    .addFlag(
      "--retry-failed",
      "retry prompts exhausted with request_failed at the current rubric version",
    );

  addScheduleParser(factsSub);
  addBackupAndClusterParsers(factsSub);
  addImportParser(factsSub);
}
