import {
  NOT_SUPPORTED,
  type CanonicalEvent,
  type TurnEvent,
} from "../protocol/canonical";
import { computeCanonicalEventId, putBounded } from "./enrich-common";

const MAX_TOOL_CORRELATIONS = 2000;
const claudeTurnSpanCache = new Map<string, TurnEvent>();
const claudeTurnHookCache = new Map<string, TurnEvent>();

function takeClaudeTurnMatch(
  cache: Map<string, TurnEvent>,
  sessionId: string,
  promptId: string,
): TurnEvent | undefined {
  const keys = promptId
    ? [`${sessionId}\0${promptId}`, `${sessionId}\0`]
    : [`${sessionId}\0`];
  for (const key of keys) {
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.delete(`${sessionId}\0`);
      if (hit.prompt_id) cache.delete(`${sessionId}\0${hit.prompt_id}`);
      return hit;
    }
  }
  return undefined;
}

function storeClaudeTurn(cache: Map<string, TurnEvent>, ev: TurnEvent): void {
  if (!ev.session_id) return;
  if (ev.prompt_id)
    putBounded(
      cache,
      `${ev.session_id}\0${ev.prompt_id}`,
      ev,
      MAX_TOOL_CORRELATIONS,
    );
  putBounded(cache, `${ev.session_id}\0`, ev, MAX_TOOL_CORRELATIONS);
}

function mergeClaudeTurnFields(
  spanEv: TurnEvent,
  hookEv: TurnEvent,
  eventId: string,
): TurnEvent {
  return {
    ...hookEv,
    event_id: eventId,
    duration_ms:
      spanEv.duration_ms !== NOT_SUPPORTED
        ? spanEv.duration_ms
        : hookEv.duration_ms,
    errored: hookEv.errored || spanEv.errored,
    interrupted: hookEv.interrupted || spanEv.interrupted,
    thinking_tokens:
      hookEv.thinking_tokens !== NOT_SUPPORTED
        ? hookEv.thinking_tokens
        : spanEv.thinking_tokens,
    prompt_id: hookEv.prompt_id || spanEv.prompt_id,
    turn_id: hookEv.turn_id || spanEv.turn_id,
    workdir: hookEv.workdir || spanEv.workdir,
  };
}

export function correlateClaudeTurnSpan(
  events: CanonicalEvent[],
): CanonicalEvent[] {
  return events.map((ev) => {
    if (
      ev.event_type !== "turn" ||
      ev.phase !== "end" ||
      ev.harness !== "claude-code"
    ) {
      return ev;
    }
    const hit = takeClaudeTurnMatch(
      claudeTurnHookCache,
      ev.session_id,
      ev.prompt_id,
    );
    if (hit) {
      return mergeClaudeTurnFields(
        ev,
        hit,
        hit.event_id || computeCanonicalEventId(hit),
      );
    }
    const stamped: TurnEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    storeClaudeTurn(claudeTurnSpanCache, stamped);
    return stamped;
  });
}

export function correlateClaudeTurnHook(
  events: CanonicalEvent[],
): CanonicalEvent[] {
  return events.map((ev) => {
    if (
      ev.event_type !== "turn" ||
      ev.phase !== "end" ||
      ev.harness !== "claude-code"
    ) {
      return ev;
    }
    const hit = takeClaudeTurnMatch(
      claudeTurnSpanCache,
      ev.session_id,
      ev.prompt_id,
    );
    if (hit) {
      return mergeClaudeTurnFields(
        hit,
        ev,
        hit.event_id || computeCanonicalEventId(hit),
      );
    }
    const stamped: TurnEvent = {
      ...ev,
      event_id: ev.event_id || computeCanonicalEventId(ev),
    };
    storeClaudeTurn(claudeTurnHookCache, stamped);
    return stamped;
  });
}
