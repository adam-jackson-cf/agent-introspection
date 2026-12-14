/**
 * Wall-clock span timing resolution for Antigravity CLI (`agy`) planner steps.
 *
 * `transcript.jsonl` records `PLANNER_RESPONSE.created_at` truncated to whole
 * seconds at step creation, whereas `PreInvocation` / `PostInvocation` /
 * `PreToolUse` / `Stop` hooks observe millisecond-precision boundaries.
 */

const MAX_STEP_SPAN_NS = 600_000_000_000n;

export interface StepTimingWindow {
  startNs: bigint;
  endNs: bigint;
}

function withinStepWindow(startNs: bigint, endNs: bigint): boolean {
  return endNs >= startNs && endNs - startNs <= MAX_STEP_SPAN_NS;
}

export function resolvePlannerStepTimings(params: {
  createdAtList: readonly bigint[];
  prevStart: bigint;
  effectiveEndNs: bigint;
}): StepTimingWindow[] {
  const { createdAtList, prevStart, effectiveEndNs } = params;
  const count = createdAtList.length;
  const out: StepTimingWindow[] = [];
  for (let i = 0; i < count; i += 1) {
    const createdAt = createdAtList[i]!;
    const rawEnd = i === count - 1 ? effectiveEndNs : createdAtList[i + 1]!;
    const useHookStart =
      i === 0 && prevStart < rawEnd && withinStepWindow(prevStart, rawEnd);
    const startNs = useHookStart ? prevStart : createdAt;
    const endNs = withinStepWindow(startNs, rawEnd) ? rawEnd : startNs;
    out.push({ startNs, endNs });
  }
  return out;
}
