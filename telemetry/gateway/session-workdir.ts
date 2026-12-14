/**
 * Bounded per-session workdir propagation for canonical v1 events.
 *
 * Native OTLP spans/logs (e.g. `codex.sse_event`, `codex.tool_decision`,
 * `oh-my-pi` `chat` / `execute_tool`) rarely repeat `cwd`/`workdir` on every
 * record, whereas turn/tool/hook records in the same session do. Remembering
 * the most recent non-empty workdir per `(harness, session_id)` lets every
 * canonical event in that session carry accurate `workdir` attribution.
 */

import type { CanonicalEvent } from "../protocol/canonical";

const MAX_SESSION_WORKDIRS = 4096;
const sessionWorkdirs = new Map<string, string>();

function sessionKey(harness: string, sessionId: string): string {
  return `${harness}\0${sessionId}`;
}

function rememberWorkdir(
  harness: string,
  sessionId: string,
  workdir: string,
): void {
  if (!harness || !sessionId || !workdir) return;
  const key = sessionKey(harness, sessionId);
  if (sessionWorkdirs.has(key)) {
    sessionWorkdirs.delete(key);
  } else if (sessionWorkdirs.size >= MAX_SESSION_WORKDIRS) {
    const oldest = sessionWorkdirs.keys().next().value;
    if (oldest !== undefined) sessionWorkdirs.delete(oldest);
  }
  sessionWorkdirs.set(key, workdir);
}

export function resetSessionWorkdirCache(): void {
  sessionWorkdirs.clear();
}

export function fillCanonicalWorkdirs(
  events: CanonicalEvent[],
): CanonicalEvent[] {
  for (const ev of events) {
    if (ev.workdir) {
      rememberWorkdir(ev.harness, ev.session_id, ev.workdir);
      if (ev.root_session_id && ev.root_session_id !== ev.session_id) {
        rememberWorkdir(ev.harness, ev.root_session_id, ev.workdir);
      }
    }
  }
  return events.map((ev) => {
    if (ev.workdir || !ev.session_id) return ev;
    const hit =
      sessionWorkdirs.get(sessionKey(ev.harness, ev.session_id)) ||
      (ev.root_session_id
        ? sessionWorkdirs.get(sessionKey(ev.harness, ev.root_session_id))
        : undefined);
    return hit ? { ...ev, workdir: hit } : ev;
  });
}
