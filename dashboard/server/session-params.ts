import { isHarness, type Filters } from "../src/contracts";
import { jsonResponse } from "./trust";
import { SESSION_PAGE_SIZE } from "./views";

const badRequest = (message: string) => jsonResponse({ error: message }, 400);

const MAX_SESSION_PAGE_LIMIT = 250;
const MAX_SESSION_PAGE_OFFSET = 100_000;
const SHORT_TS = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/;

export type SessionPageKind = "calls" | "signals" | "safety";

export type SessionPageParams = {
  offset: number;
  limit: number;
  afterTs: string;
  beforeTs: string;
  idParam: string;
  outcome: string;
  signalType: string;
  eventFamily: string;
  exposureTier: string;
};

function parseShortFilter(
  raw: string | null,
  maxLen: number,
  message: string,
): string | Response {
  const value = raw ?? "";
  return value.length > maxLen ? badRequest(message) : value;
}

function parsePageInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number | Response {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw))
    return badRequest(`${name} must be a non-negative integer`);
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max)
    return badRequest(`${name} must be between ${min} and ${max}`);
  return parsed;
}

function parseOptionalTs(raw: string | null, name: string): string | Response {
  if (raw === null || raw === "") return "";
  return SHORT_TS.test(raw)
    ? raw.replace("T", " ")
    : badRequest(`${name} must be YYYY-MM-DD HH:MM:SS`);
}

function parseSessionPageFilters(
  url: URL,
  kind: SessionPageKind,
):
  | Pick<
      SessionPageParams,
      "idParam" | "outcome" | "signalType" | "eventFamily" | "exposureTier"
    >
  | Response {
  const idParam = parseShortFilter(
    url.searchParams.get(kind === "calls" ? "task_id" : "turn_id"),
    256,
    "task/turn id is too long",
  );
  if (idParam instanceof Response) return idParam;
  const outcome = parseShortFilter(
    url.searchParams.get("outcome"),
    64,
    "outcome filter is too long",
  );
  if (outcome instanceof Response) return outcome;
  const signalType = parseShortFilter(
    url.searchParams.get("signal") ?? url.searchParams.get("signal_type"),
    64,
    "signal filter is too long",
  );
  if (signalType instanceof Response) return signalType;
  const eventFamily = parseShortFilter(
    url.searchParams.get("event_family") ?? url.searchParams.get("family"),
    64,
    "event_family filter is too long",
  );
  if (eventFamily instanceof Response) return eventFamily;
  const exposureTier = parseShortFilter(
    url.searchParams.get("exposure_tier") ?? url.searchParams.get("tier"),
    32,
    "exposure_tier filter is too long",
  );
  if (exposureTier instanceof Response) return exposureTier;
  return { idParam, outcome, signalType, eventFamily, exposureTier };
}

export function parseSessionPageParams(
  url: URL,
  kind: SessionPageKind,
): SessionPageParams | Response {
  const offset = parsePageInt(
    url.searchParams.get("offset"),
    0,
    0,
    MAX_SESSION_PAGE_OFFSET,
    "offset",
  );
  if (offset instanceof Response) return offset;
  const limit = parsePageInt(
    url.searchParams.get("limit"),
    SESSION_PAGE_SIZE,
    1,
    MAX_SESSION_PAGE_LIMIT,
    "limit",
  );
  if (limit instanceof Response) return limit;
  const afterTs = parseOptionalTs(url.searchParams.get("after_ts"), "after_ts");
  if (afterTs instanceof Response) return afterTs;
  const beforeTs = parseOptionalTs(
    url.searchParams.get("before_ts"),
    "before_ts",
  );
  if (beforeTs instanceof Response) return beforeTs;
  const filters = parseSessionPageFilters(url, kind);
  if (filters instanceof Response) return filters;
  return { offset, limit, afterTs, beforeTs, ...filters };
}

export function buildSessionPageBound(
  kind: SessionPageKind,
  harness: string,
  session: string,
  page: SessionPageParams,
): Record<string, string> {
  const base = {
    harness,
    session,
    after_ts: page.afterTs,
    before_ts: page.beforeTs,
    limit: String(page.limit),
    offset: String(page.offset),
  };
  if (kind === "calls") {
    return { ...base, task_id: page.idParam, outcome: page.outcome };
  }
  if (kind === "safety") {
    return {
      ...base,
      event_family: page.eventFamily,
      exposure_tier: page.exposureTier,
    };
  }
  return { ...base, turn_id: page.idParam, signal_type: page.signalType };
}

export function parseSessionIdentity(url: URL):
  | {
      harness: ReturnType<typeof isHarness> extends true
        ? never
        : Filters["harness"];
      session: string;
    }
  | Response {
  const harness = url.searchParams.get("harness") ?? "";
  const session = url.searchParams.get("session") ?? "";
  if (!isHarness(harness) || session === "" || session.length > 256)
    return badRequest("harness and session are required");
  return { harness, session };
}
