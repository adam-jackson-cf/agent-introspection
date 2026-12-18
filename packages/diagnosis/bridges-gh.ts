/**
 * Opt-in read-only `gh api` PR/CI metadata bridge (AE-11, P5-safe).
 */

import {
  GH_PER_PAGE,
  defaultGhRunner,
  fetchSinglePrMetadata,
  runGhJson,
  type GhPrEntry,
} from "./bridges-gh-fetch";
import {
  REPO_SLUG_RE,
  extractTsEpoch,
  incrementCounter,
  isRecord,
  parseEpochBounds,
  sanitizeMetaStr,
  sortedCounterRecord,
  type CommandRunner,
  type EpochBounds,
  type TimeWindowOptions,
} from "./bridges-shared";
import { roundHalfEven } from "./fault-linkage-time";

export type { GhPrEntry } from "./bridges-gh-fetch";

export interface GhPrSummary {
  readonly by_state: Record<string, number>;
  readonly total_review_comments: number;
  readonly median_review_turnaround_seconds: number | null;
  readonly check_run_conclusions: Record<string, number>;
}

export interface GhPrCaveat {
  readonly code: string;
  readonly severity: string;
  readonly message: string;
  readonly pr_numbers: readonly number[];
}

export interface GhPrBridgeResult {
  readonly bridge: "gh_pr";
  readonly anchor: "AE-11";
  readonly repo_slug: string;
  readonly status: "ok" | "invalid_repo" | "unavailable" | "error";
  readonly pr_count: number;
  readonly prs: readonly GhPrEntry[];
  readonly summary: GhPrSummary;
  readonly caveats: readonly GhPrCaveat[];
}

export interface FetchGhPrOptions extends TimeWindowOptions {
  readonly runner?: CommandRunner | null | undefined;
  readonly limit?: number | undefined;
}

function medianFloat(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) return roundHalfEven(ordered[mid]!, 2);
  return roundHalfEven((ordered[mid - 1]! + ordered[mid]!) / 2.0, 2);
}

function summarizeGhPrs(prs: readonly GhPrEntry[]): GhPrSummary {
  const turnarounds: number[] = [];
  const byState = new Map<string, number>();
  const conclusions = new Map<string, number>();
  let totalComments = 0;
  for (const entry of prs) {
    incrementCounter(byState, entry.state);
    totalComments += entry.review_comment_count;
    if (entry.review_turnaround_seconds !== null) {
      turnarounds.push(entry.review_turnaround_seconds);
    }
    for (const [key, count] of Object.entries(entry.check_run_conclusions)) {
      conclusions.set(key, (conclusions.get(key) ?? 0) + count);
    }
  }
  return {
    by_state: sortedCounterRecord(byState),
    total_review_comments: totalComments,
    median_review_turnaround_seconds: medianFloat(turnarounds),
    check_run_conclusions: sortedCounterRecord(conclusions),
  };
}

function emptyGhResult(
  repoSlug: string,
  status: "invalid_repo" | "unavailable" | "error",
): GhPrBridgeResult {
  return {
    bridge: "gh_pr",
    anchor: "AE-11",
    repo_slug: sanitizeMetaStr(repoSlug, { defaultValue: "invalid" }),
    status,
    pr_count: 0,
    prs: [],
    summary: {
      by_state: {},
      total_review_comments: 0,
      median_review_turnaround_seconds: null,
      check_run_conclusions: {},
    },
    caveats: [],
  };
}

function ghCutoffCaveats(unreconstructable: readonly number[]): GhPrCaveat[] {
  if (unreconstructable.length === 0) return [];
  return [
    {
      code: "gh_checks_unreconstructable_at_cutoff",
      severity: "warning",
      message:
        "These PRs changed after the until cutoff; their check runs at the cutoff cannot be reconstructed, so check_run_conclusions is omitted for them.",
      pr_numbers: [...unreconstructable].sort((a, b) => a - b),
    },
  ];
}

function shouldStopPaging(
  payload: readonly unknown[],
  sinceEpoch: number | null,
): boolean {
  if (payload.length < GH_PER_PAGE) return true;
  if (sinceEpoch === null) return false;
  const last = payload[payload.length - 1];
  const lastUpdated = isRecord(last)
    ? extractTsEpoch(last, ["updated_at", "created_at"])
    : null;
  return lastUpdated !== null && lastUpdated[0] < sinceEpoch;
}

function collectGhPrs(
  slug: string,
  execRunner: CommandRunner,
  bounds: EpochBounds,
  effectiveLimit: number,
): { readonly prs: GhPrEntry[]; readonly unreconstructable: number[] } | null {
  const prs: GhPrEntry[] = [];
  const unreconstructable: number[] = [];
  const seen = new Set<number>();
  let page = 1;
  while (prs.length < effectiveLimit) {
    const endpoint = `repos/${slug}/pulls?state=all&sort=updated&direction=desc&per_page=${GH_PER_PAGE}&page=${page}`;
    const payload = runGhJson(execRunner, endpoint);
    if (!Array.isArray(payload)) return null;
    for (const item of payload) {
      if (prs.length >= effectiveLimit) break;
      if (!isRecord(item) || seen.has(item["number"] as number)) continue;
      const fetched = fetchSinglePrMetadata(item, slug, execRunner, bounds);
      if (fetched === null) continue;
      seen.add(fetched.meta.number);
      prs.push(fetched.meta);
      if (fetched.checksUnreconstructable) {
        unreconstructable.push(fetched.meta.number);
      }
    }
    if (shouldStopPaging(payload, bounds[0])) break;
    page += 1;
  }
  const ordered = [...prs].sort((a, b) => a.number - b.number);
  return { prs: ordered, unreconstructable };
}

function isNotFoundError(err: unknown): boolean {
  if (err === null || typeof err !== "object") return false;
  const errno = (err as NodeJS.ErrnoException).code;
  return errno === "ENOENT";
}

/** Opt-in read-only `gh api` PR/CI metadata fetcher (AE-11, strips all prose bodies). */
export function fetchGhPrMetadata(
  repoSlug: string,
  options: FetchGhPrOptions = {},
): GhPrBridgeResult {
  const slug = repoSlug.trim();
  if (!REPO_SLUG_RE.test(slug)) return emptyGhResult(slug, "invalid_repo");

  const bounds = parseEpochBounds(options.since, options.until);
  const effectiveLimit = Math.max(1, options.limit ?? 50);
  const execRunner = options.runner ?? defaultGhRunner;

  let collected: {
    readonly prs: GhPrEntry[];
    readonly unreconstructable: number[];
  } | null;
  try {
    collected = collectGhPrs(slug, execRunner, bounds, effectiveLimit);
  } catch (err) {
    return emptyGhResult(slug, isNotFoundError(err) ? "unavailable" : "error");
  }
  if (collected === null) return emptyGhResult(slug, "error");

  return {
    bridge: "gh_pr",
    anchor: "AE-11",
    repo_slug: slug,
    status: "ok",
    pr_count: collected.prs.length,
    prs: collected.prs,
    summary: summarizeGhPrs(collected.prs),
    caveats: ghCutoffCaveats(collected.unreconstructable),
  };
}
