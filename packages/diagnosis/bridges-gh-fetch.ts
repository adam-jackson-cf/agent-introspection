/**
 * Low-level `gh api` paging and per-PR metadata extraction helpers (AE-11).
 */

import { execFileSync } from "node:child_process";
import {
  extractTsEpoch,
  incrementCounter,
  isRecord,
  sanitizeMetaStr,
  sortedCounterRecord,
  type CommandRunner,
  type EpochBounds,
} from "./bridges-shared";
import { roundHalfEven } from "./fault-linkage-time";

export interface GhPrEntry {
  readonly number: number;
  readonly state: string;
  readonly created_at: string;
  readonly closed_at: string | null;
  readonly merged_at: string | null;
  readonly review_count: number;
  readonly review_comment_count: number;
  readonly review_turnaround_seconds: number | null;
  readonly check_run_conclusions: Record<string, number>;
}

export const GH_PER_PAGE = 100;
const HEAD_SHA_RE = /^[0-9a-fA-F]{7,40}$/;
const GH_CHECK_CONCLUSIONS: ReadonlySet<string> = new Set([
  "success",
  "failure",
  "neutral",
  "cancelled",
  "skipped",
  "timed_out",
  "action_required",
  "stale",
  "startup_failure",
  "pending",
]);

export function defaultGhRunner(command: readonly string[]): string {
  const [exe, ...args] = command;
  if (!exe) throw new Error("Empty gh command");
  return execFileSync(exe, args, { encoding: "utf8" });
}

export function runGhJson(runner: CommandRunner, endpoint: string): unknown {
  return JSON.parse(runner(["gh", "api", endpoint]));
}

function runGhPagedItems(
  runner: CommandRunner,
  endpoint: string,
  itemsKey?: string,
): unknown[] {
  const items: unknown[] = [];
  let page = 1;
  for (;;) {
    const payload = runGhJson(
      runner,
      `${endpoint}?per_page=${GH_PER_PAGE}&page=${page}`,
    );
    const pageItems =
      itemsKey !== undefined && isRecord(payload) ? payload[itemsKey] : payload;
    if (!Array.isArray(pageItems)) {
      throw new Error(`unexpected gh api payload for ${endpoint}`);
    }
    items.push(...pageItems);
    if (pageItems.length < GH_PER_PAGE) return items;
    page += 1;
  }
}

function checkRunConclusion(
  run: Readonly<Record<string, unknown>>,
  untilEpoch: number | null,
): string | null {
  if (untilEpoch !== null) {
    const started = extractTsEpoch(run, ["started_at"]);
    if (started !== null && started[0] > untilEpoch) return null;
    const completed = extractTsEpoch(run, ["completed_at"]);
    if (completed === null || completed[0] > untilEpoch) return "pending";
  }
  const rawConc = run["conclusion"];
  const conc = rawConc ? String(rawConc).trim().toLowerCase() : "pending";
  return GH_CHECK_CONCLUSIONS.has(conc) ? conc : "other";
}

function extractCheckConclusions(
  runs: readonly unknown[],
  untilEpoch: number | null,
): Record<string, number> {
  const counts = new Map<string, number>();
  for (const run of runs) {
    if (!isRecord(run)) continue;
    const conc = checkRunConclusion(run, untilEpoch);
    if (conc !== null) incrementCounter(counts, conc);
  }
  return sortedCounterRecord(counts);
}

function eventsAtOrBefore(
  payload: readonly unknown[],
  keys: readonly string[],
  untilEpoch: number | null,
): Record<string, unknown>[] {
  const items = payload.filter(isRecord);
  if (untilEpoch === null) return items;
  return items.filter((item) => {
    const ts = extractTsEpoch(item, keys);
    return ts !== null && ts[0] <= untilEpoch;
  });
}

function computeReviewTurnaround(
  createdEpoch: number,
  reviews: readonly unknown[],
  untilEpoch: number | null,
): readonly [number, number | null] {
  const visible = eventsAtOrBefore(reviews, ["submitted_at"], untilEpoch);
  let earliest: number | null = null;
  for (const item of visible) {
    const submitted = extractTsEpoch(item, ["submitted_at"]);
    if (submitted !== null && (earliest === null || submitted[0] < earliest)) {
      earliest = submitted[0];
    }
  }
  if (earliest === null) return [visible.length, null];
  return [
    visible.length,
    roundHalfEven(Math.max(0.0, earliest - createdEpoch), 2),
  ];
}

function fetchPrCommentCount(
  pr: Readonly<Record<string, unknown>>,
  repoSlug: string,
  prNumber: number,
  runner: CommandRunner,
  untilEpoch: number | null,
): number {
  const rawCount = pr["review_comments"];
  if (
    untilEpoch === null &&
    typeof rawCount === "number" &&
    Number.isInteger(rawCount)
  ) {
    return Math.max(0, rawCount);
  }
  const comments = runGhPagedItems(
    runner,
    `repos/${repoSlug}/pulls/${prNumber}/comments`,
  );
  return eventsAtOrBefore(comments, ["created_at"], untilEpoch).length;
}

function fetchPrCheckConclusions(
  pr: Readonly<Record<string, unknown>>,
  repoSlug: string,
  runner: CommandRunner,
  untilEpoch: number | null,
): Record<string, number> {
  const head = pr["head"];
  const headSha = isRecord(head) ? head["sha"] : null;
  if (typeof headSha === "string" && HEAD_SHA_RE.test(headSha)) {
    const checkRuns = runGhPagedItems(
      runner,
      `repos/${repoSlug}/commits/${headSha}/check-runs`,
      "check_runs",
    );
    return extractCheckConclusions(checkRuns, untilEpoch);
  }
  return {};
}

function prLifecycleAsOf(
  pr: Readonly<Record<string, unknown>>,
  untilEpoch: number | null,
): {
  readonly state: string;
  readonly closed: readonly [number, string] | null;
  readonly merged: readonly [number, string] | null;
} {
  let closed = extractTsEpoch(pr, ["closed_at"]);
  let merged = extractTsEpoch(pr, ["merged_at"]);
  if (untilEpoch === null) {
    const rawState = sanitizeMetaStr(pr["state"], {
      defaultValue: "open",
      lower: true,
    });
    return {
      state: merged !== null ? "merged" : rawState,
      closed,
      merged,
    };
  }
  closed = closed !== null && closed[0] <= untilEpoch ? closed : null;
  merged = merged !== null && merged[0] <= untilEpoch ? merged : null;
  const state =
    merged !== null ? "merged" : closed !== null ? "closed" : "open";
  return { state, closed, merged };
}

interface PrTimeWindowInfo {
  readonly prNumber: number;
  readonly created: readonly [number, string];
  readonly updated: readonly [number, string] | null;
}

function resolvePrInWindow(
  pr: Readonly<Record<string, unknown>>,
  bounds: EpochBounds,
): PrTimeWindowInfo | null {
  const prNumber = pr["number"];
  const created = extractTsEpoch(pr, ["created_at"]);
  if (
    typeof prNumber !== "number" ||
    !Number.isInteger(prNumber) ||
    created === null
  ) {
    return null;
  }
  const [sinceEpoch, untilEpoch] = bounds;
  const updated = extractTsEpoch(pr, ["updated_at", "created_at"]);
  if (sinceEpoch !== null && updated !== null && updated[0] < sinceEpoch) {
    return null;
  }
  if (untilEpoch !== null && created[0] > untilEpoch) return null;
  return { prNumber, created, updated };
}

export function fetchSinglePrMetadata(
  pr: Readonly<Record<string, unknown>>,
  repoSlug: string,
  runner: CommandRunner,
  bounds: EpochBounds,
): {
  readonly meta: GhPrEntry;
  readonly checksUnreconstructable: boolean;
} | null {
  const info = resolvePrInWindow(pr, bounds);
  if (info === null) return null;
  const { prNumber, created, updated } = info;
  const untilEpoch = bounds[1];

  const { state, closed, merged } = prLifecycleAsOf(pr, untilEpoch);
  const reviews = runGhPagedItems(
    runner,
    `repos/${repoSlug}/pulls/${prNumber}/reviews`,
  );
  const [reviewCount, turnaround] = computeReviewTurnaround(
    created[0],
    reviews,
    untilEpoch,
  );
  const checksUnreconstructable =
    untilEpoch !== null && (updated === null || updated[0] > untilEpoch);
  const checks = checksUnreconstructable
    ? {}
    : fetchPrCheckConclusions(pr, repoSlug, runner, untilEpoch);

  return {
    meta: {
      number: prNumber,
      state,
      created_at: created[1],
      closed_at: closed?.[1] ?? null,
      merged_at: merged?.[1] ?? null,
      review_count: reviewCount,
      review_comment_count: fetchPrCommentCount(
        pr,
        repoSlug,
        prNumber,
        runner,
        untilEpoch,
      ),
      review_turnaround_seconds: turnaround,
      check_run_conclusions: checks,
    },
    checksUnreconstructable,
  };
}
